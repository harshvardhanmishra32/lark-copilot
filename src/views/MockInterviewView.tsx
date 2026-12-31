import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  Check,
  Clock,
  Download,
  FileText,
  Loader2,
  Mic,
  MicOff,
  Play,
  RotateCcw,
  Save,
  Send,
  Square,
} from 'lucide-react';
import { AudioVisualizer } from '../components/AudioVisualizer';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { MarkdownView } from '../components/MarkdownView';
import {interviewTurn,interviewScore} from '../services/mockProvider';
import {buildMockTranscriptForScoring} from '../shared/promptBuilder';
import {defaultChoice,providers} from '../../electron/providers';
import { downloadOrSavePdf } from '../services/pdfReport';
import { SpeechController } from '../services/speechService';
import { getModelInfo } from '../shared/models';
import { buildMockInterviewerSystemPrompt } from '../shared/promptBuilder';
import { createId } from '../shared/storage';
import type {
  AuthoritativeRuntimeSnapshot,
  CommandAck,
  MockSessionConfig,
  MockTurn,
  RubricScore,
  SavedSession,
  SessionCommand,
  SpeechEngineMode,
} from '../shared/types';

export interface MockInterviewViewProps {
  snapshot: AuthoritativeRuntimeSnapshot;
  sendCommand: (cmd: SessionCommand) => Promise<CommandAck>;
  onNotify: (msg: string, tone?: 'ok' | 'warn' | 'err') => void;
}

type MockPhase = 'setup' | 'active' | 'summary';

const INTERVIEW_TYPES: Array<{ value: MockSessionConfig['interviewType']; label: string }> = [
  { value: 'mixed', label: 'Mixed' },
  { value: 'behavioral', label: 'Behavioral' },
  { value: 'technical', label: 'Technical' },
  { value: 'system-design', label: 'System design' },
  { value: 'coding', label: 'Coding' },
];

const DIFFICULTIES: Array<{ value: MockSessionConfig['difficulty']; label: string }> = [
  { value: 'junior', label: 'Junior' },
  { value: 'mid', label: 'Mid' },
  { value: 'senior', label: 'Senior' },
  { value: 'staff', label: 'Staff' },
];

const RUBRIC_DIMS: Array<{ key: keyof Pick<RubricScore, 'technicalDepth' | 'clarity' | 'structure' | 'relevance' | 'conciseness'>; label: string }> = [
  { key: 'technicalDepth', label: 'Technical depth' },
  { key: 'clarity', label: 'Clarity' },
  { key: 'structure', label: 'Structure' },
  { key: 'relevance', label: 'Relevance' },
  { key: 'conciseness', label: 'Conciseness' },
];

function formatClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function scoreColorClass(score: number): string {
  if (score >= 80) return 'text-[var(--ok)]';
  if (score >= 60) return 'text-[var(--warn)]';
  return 'text-[var(--err)]';
}

function scoreBarColor(score: number): string {
  if (score >= 80) return 'var(--ok)';
  if (score >= 60) return 'var(--warn)';
  return 'var(--err)';
}

function aggregateRubrics(scores: RubricScore[]): RubricScore | undefined {
  if (scores.length === 0) return undefined;
  const avg = (fn: (s: RubricScore) => number) =>
    Math.round(scores.reduce((sum, s) => sum + fn(s), 0) / scores.length);

  const unique = (items: string[]) => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of items) {
      const cleaned = raw.trim();
      if (!cleaned) continue;
      const key = cleaned.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(cleaned);
      }
      if (out.length >= 5) break;
    }
    return out;
  };

  return {
    overall: avg((s) => s.overall),
    technicalDepth: avg((s) => s.technicalDepth),
    clarity: avg((s) => s.clarity),
    structure: avg((s) => s.structure),
    relevance: avg((s) => s.relevance),
    conciseness: avg((s) => s.conciseness),
    strengths: unique(scores.flatMap((s) => s.strengths)),
    improvements: unique(scores.flatMap((s) => s.improvements)),
    scoredWith: scores[scores.length - 1]?.scoredWith ?? 'gemini',
  };
}

function buildCoachingPlan(score: RubricScore | undefined): string[] {
  if (!score) return ['Complete at least one scored answer to generate a coaching plan.'];
  const ranked = RUBRIC_DIMS.map((d) => ({ label: d.label, value: score[d.key] })).sort(
    (a, b) => a.value - b.value
  );
  const lowest = ranked.slice(0, 2);
  const plan: string[] = [];

  for (const item of lowest) {
    if (item.label === 'Technical depth') {
      plan.push('Add concrete trade-offs, failure modes, and specific metrics from past systems you built.');
    } else if (item.label === 'Clarity') {
      plan.push('Lead with a one-sentence summary before unpacking details so the listener can follow immediately.');
    } else if (item.label === 'Structure') {
      plan.push('Frame behavioral answers with Situation, Action, Result, and technical answers with constraints then design.');
    } else if (item.label === 'Relevance') {
      plan.push('Anchor your first two sentences directly to the asked prompt before broadening context.');
    } else if (item.label === 'Conciseness') {
      plan.push('Trim preamble phrases and aim for tight 60 to 90 second spoken answers with a pause at the end.');
    }
  }

  if (score.improvements[0]) {
    plan.push(`Priority drill: ${score.improvements[0]}`);
  }
  return plan;
}

function resolveSpeechEngine(mode: SpeechEngineMode): SpeechEngineMode {
  return mode;
}

function RubricCard({ score, title }: { score: RubricScore; title: string }) {
  return (
    <div className="mt-3 border-t border-[var(--border)] pt-3">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <div className="flex items-baseline gap-2">
          <span className="text-[12px] font-medium text-[var(--ink)]">{title}</span>
          <span className="text-[11px] text-[var(--ink-muted)]">{score.scoredWith}</span>
        </div>
        <span className={`font-mono text-[14px] font-semibold tabular-nums ${scoreColorClass(score.overall)}`}>
          {score.overall}/100
        </span>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {RUBRIC_DIMS.map((dim) => {
          const val = score[dim.key];
          return (
            <div key={dim.key} className="flex items-center gap-3">
              <span className="w-28 shrink-0 text-[12px] text-[var(--ink-secondary)]">
                {dim.label}
              </span>
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--surface-raised)]">
                <div
                  className="h-full rounded-full transition-[width] duration-300 ease-out"
                  style={{ width: `${Math.max(0, Math.min(100, val))}%`, backgroundColor: scoreBarColor(val) }}
                />
              </div>
              <span className="w-8 shrink-0 text-right font-mono text-[12px] text-[var(--ink)] tabular-nums">
                {val}
              </span>
            </div>
          );
        })}
      </div>

      {(score.strengths.length > 0 || score.improvements.length > 0) && (
        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          {score.strengths.length > 0 && (
            <div>
              <div className="mb-1.5 text-[12px] font-medium text-[var(--ok)]">Strengths</div>
              <ul className="space-y-1 text-[12px] leading-relaxed text-[var(--ink-secondary)]">
                {score.strengths.map((item, idx) => (
                  <li key={idx} className="flex gap-2">
                    <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-[var(--ok)]" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {score.improvements.length > 0 && (
            <div>
              <div className="mb-1.5 text-[12px] font-medium text-[var(--warn)]">Improvements</div>
              <ul className="space-y-1 text-[12px] leading-relaxed text-[var(--ink-secondary)]">
                {score.improvements.map((item, idx) => (
                  <li key={idx} className="flex gap-2">
                    <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-[var(--warn)]" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {score.sampleUpgrade && (
        <div className="mt-3 rounded-lg bg-[var(--surface-raised)] px-3 py-2.5">
          <div className="mb-1 text-[11px] font-medium text-[var(--ink-muted)]">
            Stronger phrasing
          </div>
          <p className="text-[12px] leading-relaxed text-[var(--ink)]">{score.sampleUpgrade}</p>
        </div>
      )}
    </div>
  );
}

export function MockInterviewView({ snapshot, sendCommand, onNotify }: MockInterviewViewProps) {
  const settings = snapshot.app.settings;
  const documents = snapshot.app.documents;
  const selected=defaultChoice(settings);
  const [ready,setReady]=useState('');
  const controller=useRef<AbortController | null>(null);
  const [speechConsent,setSpeechConsent]=useState(false);
  const [locked,setLocked]=useState<{choice:typeof selected;model:typeof settings.selectedModel}>();
  const route=locked ? locked.choice : selected;
  const model=locked?.model ?? settings.selectedModel;
  const modelLabel=route ? providers[route.provider].label+' · '+route.model : getModelInfo(model).label;
  const hasApiKey=route ? ready===route.provider : !!settings.geminiApiKey.trim();
  useEffect(()=>{
    let stale=false;
    setReady('');
    const provider=route?.provider;
    if (provider) void window.larkDesktop?.hosted({provider,action:'status'}).then(status=>{
      if (!stale && status.configured) setReady(provider);
    }).catch(()=>{});
    return ()=>{stale=true;};
  },[route?.provider]);

  const [phase, setPhase] = useState<MockPhase>('setup');
  const [role, setRole] = useState('Senior Software Engineer');
  const [company, setCompany] = useState('');
  const [interviewType, setInterviewType] = useState<MockSessionConfig['interviewType']>('mixed');
  const [difficulty, setDifficulty] = useState<MockSessionConfig['difficulty']>('senior');
  const [questionCount, setQuestionCount] = useState(5);
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>(() =>
    selected ? [] : documents.filter((d) => d.kind === 'resume' || d.kind === 'job_description').map((d) => d.id)
  );

  const [sessionId, setSessionId] = useState<string>('');
  const [createdAt, setCreatedAt] = useState<number>(0);
  const [turns, setTurns] = useState<MockTurn[]>([]);
  const [draftAnswer, setDraftAnswer] = useState('');
  const [interimText, setInterimText] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [isScoring, setIsScoring] = useState(false);
  const [isDictating, setIsDictating] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isSaved, setIsSaved] = useState(false);
  const [confirmRestartOpen, setConfirmRestartOpen] = useState(false);
  const [confirmNewMockOpen, setConfirmNewMockOpen] = useState(false);

  const runIdRef = useRef(0);
  const mountedRef = useRef(true);
  const timerAnchorRef = useRef<number | null>(null);
  const interactionIdRef = useRef<string | undefined>(undefined);
  const speechRef = useRef<SpeechController | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  const selectedDocuments = useMemo(
    () => documents.filter((d) => selectedDocIds.includes(d.id)),
    [documents, selectedDocIds]
  );

  const currentConfig: MockSessionConfig = useMemo(
    () => ({
      role: role.trim() || 'Software Engineer',
      company: company.trim(),
      interviewType,
      difficulty,
      questionCount: Math.max(3, Math.min(10, questionCount)),
    }),
    [role, company, interviewType, difficulty, questionCount]
  );

  const answeredCount = useMemo(
    () => turns.filter((t) => t.role === 'candidate').length,
    [turns]
  );

  const scoredRubrics = useMemo(
    () => turns.map((t) => t.score).filter((s): s is RubricScore => Boolean(s)),
    [turns]
  );

  const overallScore = useMemo(() => aggregateRubrics(scoredRubrics), [scoredRubrics]);
  const coachingPlan = useMemo(() => buildCoachingPlan(overallScore), [overallScore]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      controller.current?.abort();
      runIdRef.current += 1;
      speechRef.current?.stop();
    };
  }, []);

  useEffect(() => {
    if (phase !== 'active') return;
    if (timerAnchorRef.current === null) {
      timerAnchorRef.current = performance.now();
    }
    const baseElapsed = elapsedSeconds;
    const anchor = timerAnchorRef.current;
    const id = window.setInterval(() => {
      const delta = Math.floor((performance.now() - anchor) / 1000);
      setElapsedSeconds(baseElapsed + delta);
    }, 1000);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  useEffect(() => {
    if (phase === 'active') {
      const reduced =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      scrollEndRef.current?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'end' });
    }
  }, [turns, isGenerating, phase]);

  const stopDictation = () => {
    speechRef.current?.stop();
    speechRef.current = null;
    setIsDictating(false);
    setInterimText('');
    setMicLevel(0);
  };

  const toggleDocSelection = (id: string) => {
    setSelectedDocIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const buildSavedSession = (): SavedSession => {
    const now = Date.now();
    const titleParts = [
      `${currentConfig.difficulty[0].toUpperCase()}${currentConfig.difficulty.slice(1)} ${currentConfig.role}`,
      currentConfig.company ? `@ ${currentConfig.company}` : '',
    ].filter(Boolean);

    return {
      id: sessionId || createId('mock'),
      kind: 'mock',
      status: 'completed',
      title: `${titleParts.join(' ')} mock`,
      createdAt: createdAt || now,
      updatedAt: now,
      elapsedSeconds,
      model,
      answerMode: settings.answerMode,
      mockConfig: {...currentConfig,externalAnswer:route},
      mockTurns: turns,
      overallScore,
      transcript: [],
      qaList: [],
      savedExplicitly: true,
    };
  };

  const handleStartMock = async () => {
    if (!hasApiKey) {
      onNotify('Add the selected provider key in Settings before starting a mock interview', 'warn');
      return;
    }

    stopDictation();
    controller.current?.abort();
    controller.current=new AbortController();
    setLocked({choice:route,model});
    const nextRunId = runIdRef.current + 1;
    runIdRef.current = nextRunId;
    interactionIdRef.current = undefined;

    const newId = createId('mock');
    const startedAt = Date.now();
    timerAnchorRef.current = performance.now();

    setSessionId(newId);
    setCreatedAt(startedAt);
    setTurns([]);
    setDraftAnswer('');
    setInterimText('');
    setElapsedSeconds(0);
    setErrorText(null);
    setIsSaved(false);
    setIsSaving(false);
    setPhase('active');
    setIsGenerating(true);

    try {
      const systemInstruction = buildMockInterviewerSystemPrompt(currentConfig, selectedDocuments);
      const res = await interviewTurn(route,{
        apiKey: route ? '' : settings.geminiApiKey,
        signal:controller.current?.signal,
        model,
        systemInstruction,
        prompt: `Start the ${currentConfig.interviewType} interview now. Briefly welcome the candidate in one sentence and ask question 1 of ${currentConfig.questionCount}.`,
      });

      if (!mountedRef.current || runIdRef.current !== nextRunId) return;
      interactionIdRef.current = res.interactionId;
      setTurns([
        {
          id: createId('turn'),
          role: 'interviewer',
          content: res.text || 'Tell me about a challenging technical problem you solved recently and how you approached it.',
          timestamp: Date.now(),
        },
      ]);
    } catch (err) {
      if (!mountedRef.current || runIdRef.current !== nextRunId) return;
      setLocked(undefined);
      setPhase('setup');
      const msg = err instanceof Error ? err.message : 'Unable to start mock interview.';
      setErrorText(msg);
      onNotify(msg, 'err');
    } finally {
      if (mountedRef.current && runIdRef.current === nextRunId) {
        setIsGenerating(false);
      }
    }
  };

  const handleSubmitAnswer = async () => {
    const answerText = (draftAnswer.trim() || interimText.trim()).trim();
    if (!answerText || isGenerating || isScoring) return;

    const activeRunId = runIdRef.current;
    stopDictation();

    const lastQuestion =
      [...turns].reverse().find((t) => t.role === 'interviewer')?.content ??
      'General interview question';

    const candidateTurnId = createId('turn');
    const candidateTurn: MockTurn = {
      id: candidateTurnId,
      role: 'candidate',
      content: answerText,
      timestamp: Date.now(),
    };

    const nextAnsweredCount = answeredCount + 1;
    const isFinalQuestion = nextAnsweredCount >= currentConfig.questionCount;

    setTurns((prev) => [...prev, candidateTurn]);
    setDraftAnswer('');
    setInterimText('');
    setErrorText(null);
    setIsScoring(true);
    if (!isFinalQuestion) {
      setIsGenerating(true);
    }

    const systemInstruction = buildMockInterviewerSystemPrompt(currentConfig, selectedDocuments);

    const scorePromise = interviewScore(route,{
      apiKey: route ? '' : settings.geminiApiKey,
      signal:controller.current?.signal,
      model,
      useDecisionModel: !route && settings.useDecisionModel,
      question: lastQuestion,
      answer: answerText,
      config: currentConfig,
    })
      .then((rubric) => {
        if (!mountedRef.current || runIdRef.current !== activeRunId) return;
        setTurns((prev) =>
          prev.map((t) => (t.id === candidateTurnId ? { ...t, score: rubric } : t))
        );
      })
      .catch((err) => {
        if (!mountedRef.current || runIdRef.current !== activeRunId) return;
        onNotify(err instanceof Error ? err.message : 'Unable to score this answer', 'warn');
      })
      .finally(() => {
        if (mountedRef.current && runIdRef.current === activeRunId) {
          setIsScoring(false);
        }
      });

    if (isFinalQuestion) {
      await scorePromise;
      if (mountedRef.current && runIdRef.current === activeRunId) {
        setPhase('summary');
      }
      return;
    }

    try {
      const nextTurnPromise = interviewTurn(route,{
        apiKey: route ? '' : settings.geminiApiKey,
        signal:controller.current?.signal,
        model,
        systemInstruction,
        previousInteractionId: interactionIdRef.current,
        prompt: `Candidate answered: "${answerText}". React briefly in one sentence and ask question ${nextAnsweredCount + 1} of ${currentConfig.questionCount}.`,
      },route ? buildMockTranscriptForScoring(turns,currentConfig) : '');

      const res = await nextTurnPromise;
      if (!mountedRef.current || runIdRef.current !== activeRunId) return;
      interactionIdRef.current = res.interactionId ?? interactionIdRef.current;
      setTurns((prev) => [
        ...prev,
        {
          id: createId('turn'),
          role: 'interviewer',
          content: res.text,
          timestamp: Date.now(),
        },
      ]);
    } catch (err) {
      if (!mountedRef.current || runIdRef.current !== activeRunId) return;
      const msg = err instanceof Error ? err.message : 'Unable to generate next question.';
      setErrorText(msg);
      onNotify(msg, 'err');
    } finally {
      if (mountedRef.current && runIdRef.current === activeRunId) {
        setIsGenerating(false);
      }
    }

    await scorePromise;
  };

  const handleToggleDictation = async () => {
    if (route && !speechConsent) return;
    if (isDictating) {
      stopDictation();
      return;
    }

    const controller = new SpeechController({
      onSegment: (seg) => {
        if (!mountedRef.current) return;
        if (seg.isFinal) {
          setDraftAnswer((prev) => (prev.trim() ? `${prev.trim()} ${seg.text}` : seg.text));
          setInterimText('');
        } else {
          setInterimText(seg.text);
        }
      },
      onLevel: (level) => {
        if (mountedRef.current) setMicLevel(level);
      },
      onStatus: () => {
        // Silent status inside compact dictation control
      },
      onError: (msg) => {
        if (!mountedRef.current) return;
        const isFatal = /permission|denied|notallowed|not found|no microphone|unavailable|api key/i.test(msg);
        onNotify(msg, isFatal ? 'err' : 'warn');
        if (isFatal) {
          stopDictation();
        }
      },
    });

    speechRef.current = controller;
    setIsDictating(true);
    try {
      await controller.start({
        engine: resolveSpeechEngine(settings.speechEngine),
        audioSource: 'mic',
        language: settings.interviewLanguage,
        apiKey: settings.speechEngine==='web-speech' ? '' : settings.geminiApiKey,
        deviceId: settings.selectedMicDeviceId || undefined,
      });
    } catch (err) {
      if (mountedRef.current) {
        onNotify(err instanceof Error ? err.message : 'Unable to access microphone', 'err');
        stopDictation();
      }
    }
  };

  const handleFinishEarly = () => {
    stopDictation();
    controller.current?.abort();
    runIdRef.current += 1;
    setIsGenerating(false);
    setIsScoring(false);
    setPhase('summary');
  };

  const handleReset = () => {
    stopDictation();
    controller.current?.abort();
    runIdRef.current += 1;
    interactionIdRef.current = undefined;
    timerAnchorRef.current = null;
    setIsGenerating(false);
    setIsScoring(false);
    setErrorText(null);
    setTurns([]);
    setDraftAnswer('');
    setInterimText('');
    setElapsedSeconds(0);
    setIsSaved(false);
    setIsSaving(false);
    setLocked(undefined);
    setSpeechConsent(false);
    setPhase('setup');
  };

  const handleSaveSession = async () => {
    if (isSaving || isSaved) return;
    setIsSaving(true);
    try {
      const ack = await sendCommand({
        type: 'session:saveMock',
        session: buildSavedSession(),
      });
      if (!mountedRef.current) return;
      if (ack.ok) {
        setIsSaved(true);
        onNotify('Saved', 'ok');
      } else {
        onNotify(ack.error || 'Failed to save mock session', 'err');
      }
    } catch (err) {
      if (mountedRef.current) {
        onNotify(err instanceof Error ? err.message : 'Failed to save mock session', 'err');
      }
    } finally {
      if (mountedRef.current) setIsSaving(false);
    }
  };

  const handleExportPdf = async () => {
    try {
      const result = await downloadOrSavePdf(buildSavedSession());
      if (result.saved) {
        onNotify('PDF report exported', 'ok');
      } else if (result.error) {
        onNotify(result.error, 'err');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to export PDF', 'err');
    }
  };

  const isMacPlatform = /mac|darwin/i.test(
    snapshot.overlay.platform ||
      (typeof navigator !== 'undefined' ? navigator.platform || navigator.userAgent : '')
  );
  const sendShortcutLabel = isMacPlatform ? 'Cmd+Enter' : 'Ctrl+Enter';

  const handleTextareaKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      void handleSubmitAnswer();
    }
  };

  if (phase === 'setup') {
    const resumeDocs = documents.filter((d) => d.kind === 'resume');
    const jdDocs = documents.filter((d) => d.kind === 'job_description');
    const refDocs = documents.filter((d) => d.kind === 'reference');

    return (
      <div className="mx-auto w-full max-w-3xl px-6 py-8">
        <div className="mb-6">
          <h1 className="text-[20px] font-semibold tracking-tight text-[var(--ink)]">
            Mock interview
          </h1>
          <p className="mt-1 text-[13px] text-[var(--ink-secondary)]">
            Questions, follow-ups and scoring · {modelLabel}
          </p>
        </div>

        {!hasApiKey && (
          <div className="mb-5 rounded-xl border border-[var(--warn)]/30 bg-[var(--surface)] px-4 py-3 text-[13px] text-[var(--ink-secondary)]">
            Add a {route ? providers[route.provider].label : 'Gemini'} API key in Settings → AI to start.
          </div>
        )}

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="mock-role" className="mb-1.5 block text-[12px] font-medium text-[var(--ink-secondary)]">
                Target role
              </label>
              <input
                id="mock-role"
                type="text"
                value={role}
                onChange={(e) => setRole(e.target.value)}
                placeholder="Senior Software Engineer"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="mock-company" className="mb-1.5 block text-[12px] font-medium text-[var(--ink-secondary)]">
                Company
              </label>
              <input
                id="mock-company"
                type="text"
                value={company}
                onChange={(e) => setCompany(e.target.value)}
                placeholder="Optional"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
          </div>

          <div className="mt-5 grid grid-cols-1 gap-5 sm:grid-cols-2">
            <div>
              <div className="mb-2 text-[12px] font-medium text-[var(--ink-secondary)]">
                Interview type
              </div>
              <div className="flex flex-wrap gap-2">
                {INTERVIEW_TYPES.map((t) => {
                  const selected = interviewType === t.value;
                  return (
                    <button
                      key={t.value}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setInterviewType(t.value)}
                      className={`rounded-lg border px-3 py-1.5 text-[12px] font-medium transition-colors ${
                        selected
                          ? 'border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'border-[var(--border)] bg-[var(--bg)] text-[var(--ink-secondary)] hover:bg-[var(--surface-raised)] hover:text-[var(--ink)]'
                      }`}
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <div className="mb-2 text-[12px] font-medium text-[var(--ink-secondary)]">
                Difficulty
              </div>
              <div className="flex flex-wrap gap-2">
                {DIFFICULTIES.map((d) => {
                  const selected = difficulty === d.value;
                  return (
                    <button
                      key={d.value}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setDifficulty(d.value)}
                      className={`rounded-lg border px-3 py-1.5 text-[12px] font-medium transition-colors ${
                        selected
                          ? 'border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'border-[var(--border)] bg-[var(--bg)] text-[var(--ink-secondary)] hover:bg-[var(--surface-raised)] hover:text-[var(--ink)]'
                      }`}
                    >
                      {d.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="mt-5 border-t border-[var(--border)] pt-5">
            <div className="mb-2 flex items-center justify-between">
              <label htmlFor="mock-question-count" className="text-[12px] font-medium text-[var(--ink-secondary)]">
                Question count
              </label>
              <span className="font-mono text-[13px] font-medium text-[var(--ink)] tabular-nums">
                {questionCount} questions
              </span>
            </div>
            <input
              id="mock-question-count"
              type="range"
              min={3}
              max={10}
              step={1}
              value={questionCount}
              onChange={(e) => setQuestionCount(Number(e.target.value))}
              className="w-full cursor-pointer accent-[var(--accent)]"
            />
            <div className="mt-1 flex justify-between text-[11px] text-[var(--ink-muted)] tabular-nums">
              <span>3</span>
              <span>6</span>
              <span>10</span>
            </div>
          </div>

          <div className="mt-5 border-t border-[var(--border)] pt-5">
            <div className="mb-2 text-[12px] font-medium text-[var(--ink-secondary)]">
              Context documents
            </div>
            {documents.length === 0 ? (
              <p className="text-[12px] text-[var(--ink-muted)]">
                No resumes or job descriptions uploaded yet. Add them in Documents to tailor questions.
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {[...resumeDocs, ...jdDocs, ...refDocs].map((doc) => {
                  const selected = selectedDocIds.includes(doc.id);
                  const kindLabel =
                    doc.kind === 'resume'
                      ? 'Resume'
                      : doc.kind === 'job_description'
                        ? 'JD'
                        : 'Doc';
                  return (
                    <button
                      key={doc.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => toggleDocSelection(doc.id)}
                      className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-[12px] transition-colors ${
                        selected
                          ? 'border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--ink)]'
                          : 'border-[var(--border)] bg-[var(--bg)] text-[var(--ink-secondary)] hover:bg-[var(--surface-raised)] hover:text-[var(--ink)]'
                      }`}
                    >
                      <FileText className="h-3.5 w-3.5 shrink-0" strokeWidth={1.6} />
                      <span className="max-w-[200px] truncate">{doc.name}</span>
                      <span className="text-[11px] text-[var(--ink-muted)]">{kindLabel}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {route && <label className="mt-4 block text-xs">
            <input type="checkbox" checked={speechConsent} onChange={e=>setSpeechConsent(e.target.checked)}/> Enable optional dictation via {settings.speechEngine==='web-speech'?'Web Speech':'configured speech service (may send audio to Gemini)'}. Typed answers need no speech key.
          </label>}
          <div className="mt-6 flex items-center justify-between gap-4 border-t border-[var(--border)] pt-5">
            <span className="text-[12px] text-[var(--ink-muted)]">
              Model: {modelLabel}
              {!route && settings.useDecisionModel ? ' with calibrated rubric scoring' : ''}
            </span>
            <button
              type="button"
              onClick={() => void handleStartMock()}
              disabled={!hasApiKey}
              className="inline-flex items-center gap-2 rounded-lg bg-[var(--ink)] px-4 py-2 text-[13px] font-medium text-[var(--bg)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Play className="h-4 w-4" strokeWidth={1.6} />
              <span>Start mock</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (phase === 'summary') {
    return (
      <div className="mx-auto w-full max-w-4xl px-6 py-8">
        <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-[20px] font-semibold tracking-tight text-[var(--ink)]">
              Mock summary
            </h1>
            <p className="mt-1 text-[13px] text-[var(--ink-secondary)]">
              {currentConfig.role}
              {currentConfig.company ? ` at ${currentConfig.company}` : ''} · {answeredCount} of {currentConfig.questionCount} answered · {formatClock(elapsedSeconds)}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleSaveSession()}
              disabled={isSaving || isSaved}
              className="inline-flex items-center gap-2 rounded-lg bg-[var(--ink)] px-3.5 py-2 text-[13px] font-medium text-[var(--bg)] transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              {isSaving ? (
                <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.6} />
              ) : isSaved ? (
                <Check className="h-4 w-4" strokeWidth={1.6} />
              ) : (
                <Save className="h-4 w-4" strokeWidth={1.6} />
              )}
              <span>{isSaved ? 'Saved' : isSaving ? 'Saving...' : 'Save session'}</span>
            </button>

            <button
              type="button"
              onClick={() => void handleExportPdf()}
              className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2 text-[13px] font-medium text-[var(--ink)] transition-colors hover:bg-[var(--surface-raised)]"
            >
              <Download className="h-4 w-4" strokeWidth={1.6} />
              <span>Export PDF</span>
            </button>

            <button
              type="button"
              onClick={() => {
                if (!isSaved && turns.length > 0) setConfirmNewMockOpen(true);
                else handleReset();
              }}
              className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2 text-[13px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink)]"
            >
              <RotateCcw className="h-4 w-4" strokeWidth={1.6} />
              <span>Start new mock</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 lg:col-span-2">
            {overallScore ? (
              <RubricCard score={overallScore} title="Aggregate rubric score" />
            ) : (
              <p className="text-[13px] text-[var(--ink-secondary)]">
                No scored answers were recorded in this mock run.
              </p>
            )}
          </div>

          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5">
            <h2 className="mb-3 text-[14px] font-medium text-[var(--ink)]">Coaching plan</h2>
            <ul className="space-y-3 text-[13px] leading-relaxed text-[var(--ink-secondary)]">
              {coachingPlan.map((step, idx) => (
                <li key={idx} className="flex gap-2.5">
                  <span className="mt-0.5 font-mono text-[11px] font-medium text-[var(--accent)] tabular-nums">
                    {idx + 1}.
                  </span>
                  <span>{step}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div className="mt-6 rounded-xl border border-[var(--border)] bg-[var(--surface)]">
          <div className="border-b border-[var(--border)] px-5 py-3">
            <h2 className="text-[13px] font-medium text-[var(--ink)]">Round review</h2>
          </div>
          <div className="divide-y divide-[var(--border)]">
            {turns.map((turn) => (
              <div key={turn.id} className="px-5 py-4">
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span
                    className={`text-[12px] font-medium ${
                      turn.role === 'interviewer' ? 'text-[var(--accent)]' : 'text-[var(--ink-secondary)]'
                    }`}
                  >
                    {turn.role === 'interviewer' ? 'Interviewer' : 'You'}
                  </span>
                  {turn.score && (
                    <span className={`font-mono text-[12px] font-medium tabular-nums ${scoreColorClass(turn.score.overall)}`}>
                      {turn.score.overall}/100
                    </span>
                  )}
                </div>
                <div className="text-[13px] text-[var(--ink)]">
                  <MarkdownView content={turn.content} compact />
                </div>
                {turn.score && <RubricCard score={turn.score} title="Turn breakdown" />}
              </div>
            ))}
          </div>
        </div>

        <ConfirmDialog
          open={confirmNewMockOpen}
          title="Discard unsaved mock interview?"
          description="You have not saved this mock interview yet. Starting a new mock will discard the dialogue and rubric scores."
          confirmLabel="Discard & start new"
          tone="danger"
          onConfirm={() => {
            setConfirmNewMockOpen(false);
            handleReset();
          }}
          onCancel={() => setConfirmNewMockOpen(false)}
        />
      </div>
    );
  }

  const progressPct = Math.min(100, Math.round((answeredCount / currentConfig.questionCount) * 100));

  return (
    <div className="flex h-full flex-col">
      <div className="shrink-0 border-b border-[var(--border)] bg-[var(--surface)] px-6 py-3">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-[14px] font-semibold text-[var(--ink)]">
                {currentConfig.role}
                {currentConfig.company ? ` at ${currentConfig.company}` : ''}
              </h1>
              <span className="text-[12px] text-[var(--ink-muted)]">
                {currentConfig.difficulty} · {currentConfig.interviewType} · {modelLabel}
              </span>
            </div>
            <div className="mt-2 flex items-center gap-3">
              <div className="h-1.5 w-44 overflow-hidden rounded-full bg-[var(--surface-raised)]">
                <div
                  className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-300 ease-out"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              <span className="font-mono text-[12px] text-[var(--ink-secondary)] tabular-nums">
                {answeredCount}/{currentConfig.questionCount}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="inline-flex items-center gap-1.5 font-mono text-[13px] text-[var(--ink)] tabular-nums">
              <Clock className="h-3.5 w-3.5 text-[var(--ink-muted)]" strokeWidth={1.6} />
              <span>{formatClock(elapsedSeconds)}</span>
            </div>

            <button
              type="button"
              onClick={handleFinishEarly}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink)]"
            >
              <Square className="h-3.5 w-3.5" strokeWidth={1.6} />
              <span>Finish</span>
            </button>

            <button
              type="button"
              onClick={() => setConfirmRestartOpen(true)}
              aria-label="Restart mock interview"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink)]"
            >
              <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.6} />
              <span>Restart</span>
            </button>
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-6">
        <div className="mx-auto max-w-4xl space-y-4">
          {errorText && (
            <div className="rounded-lg border border-[var(--err)]/30 bg-[var(--surface)] px-4 py-3 text-[13px] text-[var(--err)]">
              {errorText}
            </div>
          )}

          {turns.map((turn) => (
            <div
              key={turn.id}
              className={`rounded-xl border px-5 py-4 ${
                turn.role === 'interviewer'
                  ? 'border-[var(--border)] bg-[var(--surface)]'
                  : 'border-[var(--border)] bg-[var(--surface-raised)]'
              }`}
            >
              <div className="mb-2 flex items-center justify-between gap-2">
                <span
                  className={`text-[12px] font-medium ${
                    turn.role === 'interviewer' ? 'text-[var(--accent)]' : 'text-[var(--ink-secondary)]'
                  }`}
                >
                  {turn.role === 'interviewer' ? 'Interviewer' : 'Your answer'}
                </span>
                <span className="font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                  {new Date(turn.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
              </div>

              <div className="text-[13px] text-[var(--ink)]">
                <MarkdownView content={turn.content} />
              </div>

              {turn.role === 'candidate' && turn.score && (
                <RubricCard score={turn.score} title="Rubric score" />
              )}
            </div>
          ))}

          {(isGenerating || isScoring) && (
            <div className="flex items-center gap-2.5 px-1 text-[12px] text-[var(--ink-secondary)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" strokeWidth={1.6} />
              <span>
                {isGenerating && isScoring
                  ? 'Scoring answer and preparing next question...'
                  : isScoring
                    ? 'Scoring answer...'
                    : 'Interviewer is thinking...'}
              </span>
            </div>
          )}

          <div ref={scrollEndRef} />
        </div>
      </div>

      <div className="shrink-0 border-t border-[var(--border)] bg-[var(--surface)] px-6 py-4">
        <div className="mx-auto max-w-4xl">
          <label htmlFor="mock-answer-input" className="sr-only">
            Your interview answer
          </label>
          <textarea
            id="mock-answer-input"
            rows={3}
            value={interimText ? `${draftAnswer}${draftAnswer.trim() ? ' ' : ''}${interimText}` : draftAnswer}
            onChange={(e) => {
              setInterimText('');
              setDraftAnswer(e.target.value);
            }}
            onKeyDown={handleTextareaKeyDown}
            placeholder={`Type your answer or use voice dictation. Press ${sendShortcutLabel} to send.`}
            className="w-full resize-none rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-[13px] leading-relaxed text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent)] focus:outline-none"
          />

          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <button
                type="button"
                disabled={!!route && !speechConsent}
                onClick={() => void handleToggleDictation()}
                className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-[12px] font-medium transition-colors ${
                  isDictating
                    ? 'border-[var(--err)]/40 bg-[var(--surface-raised)] text-[var(--err)]'
                    : 'border-[var(--border)] bg-[var(--bg)] text-[var(--ink-secondary)] hover:bg-[var(--surface-raised)] hover:text-[var(--ink)]'
                }`}
              >
                {isDictating ? (
                  <>
                    <MicOff className="h-3.5 w-3.5" strokeWidth={1.6} />
                    <span>Stop mic</span>
                  </>
                ) : (
                  <>
                    <Mic className="h-3.5 w-3.5" strokeWidth={1.6} />
                    <span>Dictate</span>
                  </>
                )}
              </button>
              <AudioVisualizer level={micLevel} status={isDictating ? 'active' : 'off'} size="sm" />
            </div>

            <button
              type="button"
              onClick={() => void handleSubmitAnswer()}
              disabled={(!draftAnswer.trim() && !interimText.trim()) || isGenerating || isScoring}
              className="inline-flex items-center gap-2 rounded-lg bg-[var(--ink)] px-4 py-1.5 text-[13px] font-medium text-[var(--bg)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Send className="h-3.5 w-3.5" strokeWidth={1.6} />
              <span>Send answer</span>
            </button>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmRestartOpen}
        title="Restart mock interview?"
        description="Restarting will end this run and discard all turns and scores recorded so far."
        confirmLabel="Restart"
        tone="danger"
        onConfirm={() => {
          setConfirmRestartOpen(false);
          handleReset();
        }}
        onCancel={() => setConfirmRestartOpen(false)}
      />
    </div>
  );
}
