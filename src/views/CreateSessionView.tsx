import {label as providerLabel} from '../../electron/providers';
import { useState } from 'react';
import { ArrowLeft, ArrowRight, Check, FileText, Play } from 'lucide-react';
import { GEMINI_MODELS, getModelInfo } from '../shared/models';
import {
  SUPPORTED_LANGUAGES,
  createDefaultSessionConfig,
  type AnswerMode,
  type AuthoritativeRuntimeSnapshot,
  type CommandAck,
  type GeminiModelId,
  type SessionCommand,
  type SessionConfig,
} from '../shared/types';

interface CreateSessionViewProps {
  snapshot: AuthoritativeRuntimeSnapshot;
  sendCommand: (cmd: SessionCommand) => Promise<CommandAck>;
  onCreated: (sessionId: string, activated: boolean) => void;
  onCancel: () => void;
  onNotify: (msg: string, tone?: 'ok' | 'warn' | 'err') => void;
}

const STEPS = [
  { id: 1, title: 'Details' },
  { id: 2, title: 'Language' },
  { id: 3, title: 'Context' },
  { id: 4, title: 'AI & Privacy' },
  { id: 5, title: 'Review' },
] as const;

const ANSWER_MODES: Array<{ id: AnswerMode; label: string; hint: string }> = [
  { id: 'short', label: 'Short', hint: '2–4 concise spoken sentences' },
  { id: 'bullets', label: 'Bullets', hint: 'Scannable talking points' },
  { id: 'detailed', label: 'Detailed', hint: 'Structured depth and trade-offs' },
  { id: 'coding', label: 'Coding', hint: 'Approach, code, complexity, edge cases' },
];

export function CreateSessionView({
  snapshot,
  sendCommand,
  onCreated,
  onCancel,
  onNotify,
}: CreateSessionViewProps) {
  const { settings, documents } = snapshot.app;
  const [step, setStep] = useState(1);
  const [submitting, setSubmitting] = useState(false);
  const [config, setConfig] = useState<SessionConfig>(() => createDefaultSessionConfig(settings));

  const resumes = documents.filter((d) => d.kind === 'resume');
  const supportingDocs = documents.filter((d) => d.kind !== 'resume');

  const update = <K extends keyof SessionConfig>(key: K, value: SessionConfig[K]) => {
    setConfig((prev) => ({ ...prev, [key]: value }));
  };

  const toggleDocId = (id: string) => {
    setConfig((prev) => ({
      ...prev,
      documentIds: prev.documentIds.includes(id)
        ? prev.documentIds.filter((item) => item !== id)
        : [...prev.documentIds, id],
    }));
  };

  const derivedTitle =
    [config.position.trim(), config.company.trim()].filter(Boolean).join(' · ') ||
    'Interview session';

  const handleSubmit = async (activateNow: boolean) => {
    if (providerLabel(config) && (config.resumeId || config.documentIds.length)) {
      onNotify('Text-only sessions do not support file attachments. Remove files in Context or select Gemini in Settings.', 'warn');
      return;
    }
    setSubmitting(true);
    try {
      const ack = await sendCommand({
        type: 'session:create',
        title: derivedTitle,
        config,
        activateNow,
      });
      if (!ack.ok) {
        onNotify(ack.error || 'Could not create session', 'err');
        return;
      }
      onNotify(
        activateNow ? 'Session created and activated' : 'Session created',
        'ok'
      );
      onCreated(ack.sessionId ?? '', activateNow);
    } finally {
      setSubmitting(false);
    }
  };

  const langLabel = (code: string) =>
    SUPPORTED_LANGUAGES.find((l) => l.code === code)?.label ?? code;

  return (
    <div className="mx-auto flex w-full max-w-[760px] flex-col gap-6 p-6">
      {/* Top heading */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-[22px] font-semibold leading-7 text-[var(--ink)]">Create session</h1>
          <p className="mt-1 text-[13px] text-[var(--ink-secondary)]">
            Configure context and preferences. Audio capture stays off until you activate and toggle it.
          </p>
        </div>
        {step !== 1 && <button
          type="button"
          onClick={onCancel}
          className="rounded-[7px] border border-[var(--border)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
        >
          Cancel
        </button>}
      </div>

      {/* 5-step indicator */}
      <nav aria-label="Session setup steps" className="flex items-center gap-1 overflow-x-auto pb-1">
        {STEPS.map((s, idx) => {
          const isCurrent = s.id === step;
          const isDone = s.id < step;
          return (
            <div key={s.id} className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => setStep(s.id)}
                aria-current={isCurrent ? 'step' : undefined}
                className={`inline-flex h-8 items-center gap-2 rounded-[7px] px-2.5 text-[12px] font-medium transition-colors ${
                  isCurrent
                    ? 'bg-[var(--surface-raised)] text-[var(--ink)] border border-[var(--border-strong)]'
                    : isDone
                      ? 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]'
                      : 'text-[var(--ink-muted)] hover:bg-[var(--surface-hover)]'
                }`}
              >
                <span
                  className={`inline-flex h-5 w-5 items-center justify-center rounded-full font-mono text-[11px] tabular-nums ${
                    isDone
                      ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                      : isCurrent
                        ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                        : 'bg-[var(--surface-raised)] text-[var(--ink-muted)]'
                  }`}
                >
                  {isDone ? <Check className="h-3 w-3" strokeWidth={2} /> : s.id}
                </span>
                <span>{s.title}</span>
              </button>
              {idx < STEPS.length - 1 && (
                <span className="h-px w-4 bg-[var(--border)]" aria-hidden="true" />
              )}
            </div>
          );
        })}
      </nav>

      {/* Step surface */}
      <section className="rounded-[12px] border border-[var(--border)] bg-[var(--surface)] p-5">
        {step === 1 && (
          <div className="space-y-4">
            <div>
              <h2 className="text-[15px] font-semibold text-[var(--ink)]">Interview details</h2>
              <p className="mt-0.5 text-[12px] text-[var(--ink-muted)]">
                These details name the session and tailor answer framing.
              </p>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className="flex flex-col gap-1.5">
                <span className="text-[12px] font-medium text-[var(--ink-secondary)]">Company</span>
                <input
                  type="text"
                  value={config.company}
                  onChange={(e) => update('company', e.target.value)}
                  placeholder="Acme Systems"
                  className="h-9 rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg)] px-3 text-[13px] text-[var(--ink)] placeholder:text-[var(--ink-muted)]"
                />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className="text-[12px] font-medium text-[var(--ink-secondary)]">Position</span>
                <input
                  type="text"
                  value={config.position}
                  onChange={(e) => update('position', e.target.value)}
                  placeholder="Senior Backend Engineer"
                  className="h-9 rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg)] px-3 text-[13px] text-[var(--ink)] placeholder:text-[var(--ink-muted)]"
                />
              </label>
            </div>
            <label className="flex flex-col gap-1.5">
              <span className="text-[12px] font-medium text-[var(--ink-secondary)]">
                Job description
              </span>
              <textarea
                rows={6}
                value={config.jobDescription}
                onChange={(e) => update('jobDescription', e.target.value)}
                placeholder="Paste the role description, responsibilities, or key technologies"
                className="resize-y rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg)] px-3 py-2 text-[13px] leading-[1.55] text-[var(--ink)] placeholder:text-[var(--ink-muted)]"
              />
            </label>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4">
            <div>
              <h2 className="text-[15px] font-semibold text-[var(--ink)]">
                Languages and instructions
              </h2>
              <p className="mt-0.5 text-[12px] text-[var(--ink-muted)]">
                Choose the spoken interview language and how answers should be phrased.
              </p>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className="flex flex-col gap-1.5">
                <span className="text-[12px] font-medium text-[var(--ink-secondary)]">
                  Interview language
                </span>
                <select
                  value={config.interviewLanguage}
                  onChange={(e) => update('interviewLanguage', e.target.value)}
                  className="h-9 rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg)] px-3 text-[13px] text-[var(--ink)]"
                >
                  {SUPPORTED_LANGUAGES.map((lang) => (
                    <option key={lang.code} value={lang.code}>
                      {lang.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1.5">
                <span className="text-[12px] font-medium text-[var(--ink-secondary)]">
                  Answer language
                </span>
                <select
                  value={config.answerLanguage}
                  onChange={(e) => update('answerLanguage', e.target.value)}
                  className="h-9 rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg)] px-3 text-[13px] text-[var(--ink)]"
                >
                  {SUPPORTED_LANGUAGES.map((lang) => (
                    <option key={lang.code} value={lang.code}>
                      {lang.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="flex items-start justify-between gap-4 rounded-[8px] border border-[var(--border)] bg-[var(--surface-raised)] p-3">
              <div>
                <div className="text-[13px] font-medium text-[var(--ink)]">Simple language</div>
                <div className="mt-0.5 text-[12px] text-[var(--ink-muted)]">
                  Prefer plain, direct vocabulary that is quick to read aloud.
                </div>
              </div>
              <input
                type="checkbox"
                checked={config.simpleLanguage}
                onChange={(e) => update('simpleLanguage', e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
              />
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-[12px] font-medium text-[var(--ink-secondary)]">
                Custom instructions
              </span>
              <textarea
                rows={4}
                value={config.customInstructions}
                onChange={(e) => update('customInstructions', e.target.value)}
                placeholder="Style guidance, focus areas, or things to emphasize"
                className="resize-y rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg)] px-3 py-2 text-[13px] leading-[1.55] text-[var(--ink)] placeholder:text-[var(--ink-muted)]"
              />
            </label>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-5">
            <div>
              <h2 className="text-[15px] font-semibold text-[var(--ink)]">Context documents</h2>
              <p className="mt-0.5 text-[12px] text-[var(--ink-muted)]">
                Attach a saved resume and supporting documents to ground answers.
              </p>
            </div>

            <div className="space-y-2">
              <div className="text-[12px] font-medium text-[var(--ink-secondary)]">Resume</div>
              {resumes.length === 0 ? (
                <p className="rounded-[8px] border border-dashed border-[var(--border-strong)] px-3 py-2.5 text-[12px] text-[var(--ink-muted)]">
                  No saved resumes yet. Upload one anytime from Documents.
                </p>
              ) : (
                <div className="space-y-1.5">
                  <label className="flex items-center gap-2.5 rounded-[8px] border border-[var(--border)] px-3 py-2 text-[13px]">
                    <input
                      type="radio"
                      name="resume"
                      checked={!config.resumeId}
                      onChange={() => update('resumeId', undefined)}
                      className="accent-[var(--accent)]"
                    />
                    <span className="text-[var(--ink-secondary)]">No resume attached</span>
                  </label>
                  {resumes.map((doc) => (
                    <label
                      key={doc.id}
                      className="flex items-center gap-2.5 rounded-[8px] border border-[var(--border)] px-3 py-2 text-[13px]"
                    >
                      <input
                        type="radio"
                        name="resume"
                        checked={config.resumeId === doc.id}
                        onChange={() => update('resumeId', doc.id)}
                        className="accent-[var(--accent)]"
                      />
                      <FileText className="h-3.5 w-3.5 text-[var(--ink-muted)]" strokeWidth={1.6} />
                      <span className="truncate font-medium text-[var(--ink)]">{doc.name}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2">
              <div className="text-[12px] font-medium text-[var(--ink-secondary)]">
                Supporting documents
              </div>
              {supportingDocs.length === 0 ? (
                <p className="text-[12px] text-[var(--ink-muted)]">
                  No reference documents or job descriptions uploaded yet.
                </p>
              ) : (
                <div className="space-y-1.5">
                  {supportingDocs.map((doc) => (
                    <label
                      key={doc.id}
                      className="flex items-center gap-2.5 rounded-[8px] border border-[var(--border)] px-3 py-2 text-[13px]"
                    >
                      <input
                        type="checkbox"
                        checked={config.documentIds.includes(doc.id)}
                        onChange={() => toggleDocId(doc.id)}
                        className="h-4 w-4 accent-[var(--accent)]"
                      />
                      <span className="truncate text-[var(--ink)]">{doc.name}</span>
                      <span className="ml-auto font-mono text-[11px] text-[var(--ink-muted)]">
                        {doc.kind === 'job_description' ? 'JD' : 'Ref'}
                      </span>
                    </label>
                  ))}
                </div>
              )}
            </div>

            <label className="flex flex-col gap-1.5">
              <span className="text-[12px] font-medium text-[var(--ink-secondary)]">
                Additional notes
              </span>
              <textarea
                rows={3}
                value={config.additionalNotes}
                onChange={(e) => update('additionalNotes', e.target.value)}
                placeholder="Project highlights, metrics, or reminders for this interview"
                className="resize-y rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg)] px-3 py-2 text-[13px] leading-[1.55] text-[var(--ink)] placeholder:text-[var(--ink-muted)]"
              />
            </label>
          </div>
        )}

        {step === 4 && (
          <div className="space-y-5">
            <div>
              <h2 className="text-[15px] font-semibold text-[var(--ink)]">AI and privacy</h2>
              <p className="mt-0.5 text-[12px] text-[var(--ink-muted)]">
                Select model behavior, transcript saving, and default audio sources.
              </p>
            </div>

            {providerLabel(config) ? (
              <div className="space-y-2 text-[13px]">
                <strong>{providerLabel(config)}</strong>
                <p>Text answers only. This provider receives your question, written context and recent conversation. Change the default in Settings → AI before starting a new session.</p>
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={!!config.allowGeminiSpeech} onChange={e=>update('allowGeminiSpeech',e.target.checked)}/>
                  Enable audio with Gemini transcription. Audio goes to Google and transcript context goes to the selected provider.
                </label>
              </div>
            ) : <label className="flex flex-col gap-1.5">
              <span className="text-[12px] font-medium text-[var(--ink-secondary)]">Gemini model</span>
              <select
                value={config.model}
                onChange={(e) => update('model', e.target.value as GeminiModelId)}
                className="h-9 rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg)] px-3 text-[13px] text-[var(--ink)]"
              >
                {GEMINI_MODELS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} — {m.tier}
                  </option>
                ))}
              </select>
              <span className="text-[11px] text-[var(--ink-muted)]">
                {getModelInfo(config.model).description}
              </span>
            </label>}

            <div className="space-y-2">
              <div className="text-[12px] font-medium text-[var(--ink-secondary)]">Answer mode</div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {ANSWER_MODES.map((m) => {
                  const selected = config.answerMode === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => update('answerMode', m.id)}
                      aria-pressed={selected}
                      className={`rounded-[8px] border px-3 py-2.5 text-left transition-colors ${
                        selected
                          ? 'border-[var(--accent-border)] bg-[var(--accent-soft)]'
                          : 'border-[var(--border)] bg-[var(--bg)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <div className="text-[13px] font-medium text-[var(--ink)]">{m.label}</div>
                      <div className="mt-0.5 text-[11px] text-[var(--ink-muted)]">{m.hint}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="divide-y divide-[var(--border)] rounded-[8px] border border-[var(--border)]">
              <label className="flex items-center justify-between gap-4 px-3 py-2.5">
                <div>
                  <div className="text-[13px] font-medium text-[var(--ink)]">Auto-answer</div>
                  <div className="text-[11px] text-[var(--ink-muted)]">
                    Automatically draft answers when interviewer questions are detected.
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={config.autoAnswer}
                  onChange={(e) => update('autoAnswer', e.target.checked)}
                  className="h-4 w-4 accent-[var(--accent)]"
                />
              </label>

              <label className="flex items-center justify-between gap-4 px-3 py-2.5">
                <div>
                  <div className="text-[13px] font-medium text-[var(--ink)]">Save transcript</div>
                  <div className="text-[11px] text-[var(--ink-muted)]">
                    Persist captured speech when saving or ending this session.
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={config.saveTranscript}
                  onChange={(e) => update('saveTranscript', e.target.checked)}
                  className="h-4 w-4 accent-[var(--accent)]"
                />
              </label>

              <label className="flex items-center justify-between gap-4 px-3 py-2.5">
                <div>
                  <div className="text-[13px] font-medium text-[var(--ink)]">
                    Default system audio
                  </div>
                  <div className="text-[11px] text-[var(--ink-muted)]">
                    Recommended on so interviewer audio is ready when you start listening.
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={config.defaultSystemAudio}
                  onChange={(e) => update('defaultSystemAudio', e.target.checked)}
                  className="h-4 w-4 accent-[var(--accent)]"
                />
              </label>

              <label className="flex items-center justify-between gap-4 px-3 py-2.5">
                <div>
                  <div className="text-[13px] font-medium text-[var(--ink)]">
                    Default microphone
                  </div>
                  <div className="text-[11px] text-[var(--ink-muted)]">
                    Off by default so your voice is only captured when you enable Mic.
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={config.defaultMic}
                  onChange={(e) => update('defaultMic', e.target.checked)}
                  className="h-4 w-4 accent-[var(--accent)]"
                />
              </label>
            </div>
          </div>
        )}

        {step === 5 && (
          <div className="space-y-4">
            <div>
              <h2 className="text-[15px] font-semibold text-[var(--ink)]">Review and create</h2>
              <p className="mt-0.5 text-[12px] text-[var(--ink-muted)]">
                Creating saves the session cleanly without starting audio capture.
              </p>
            </div>

            <dl className="divide-y divide-[var(--border)] rounded-[8px] border border-[var(--border)] text-[13px]">
              <div className="flex justify-between gap-4 px-3.5 py-2.5">
                <dt className="shrink-0 text-[var(--ink-secondary)]">Session title</dt>
                <dd className="min-w-0 break-words text-right font-medium text-[var(--ink)]">{derivedTitle}</dd>
              </div>
              <div className="flex justify-between gap-4 px-3.5 py-2.5">
                <dt className="text-[var(--ink-secondary)]">Languages</dt>
                <dd className="text-[var(--ink)]">
                  {langLabel(config.interviewLanguage)} → {langLabel(config.answerLanguage)}
                </dd>
              </div>
              <div className="flex justify-between gap-4 px-3.5 py-2.5">
                <dt className="text-[var(--ink-secondary)]">Context attached</dt>
                <dd className="font-mono text-[12px] text-[var(--ink)] tabular-nums">
                  {config.resumeId ? '1 resume' : 'No resume'} · {config.documentIds.length} docs
                </dd>
              </div>
              <div className="flex justify-between gap-4 px-3.5 py-2.5">
                <dt className="text-[var(--ink-secondary)]">Model &amp; mode</dt>
                <dd className="text-[var(--ink)]">
                  {providerLabel(config) || getModelInfo(config.model).label} ·{' '}
                  {ANSWER_MODES.find((m) => m.id === config.answerMode)?.label}
                </dd>
              </div>
              <div className="flex justify-between gap-4 px-3.5 py-2.5">
                <dt className="text-[var(--ink-secondary)]">Defaults</dt>
                <dd className="text-[var(--ink)]">
                  System {config.defaultSystemAudio ? 'on' : 'off'} · Mic{' '}
                  {config.defaultMic ? 'on' : 'off'} · Auto-answer{' '}
                  {config.autoAnswer ? 'on' : 'off'}
                </dd>
              </div>
              <div className="flex justify-between gap-4 px-3.5 py-2.5">
                <dt className="text-[var(--ink-secondary)]">Save transcript</dt>
                <dd className="text-[var(--ink)]">{config.saveTranscript ? 'Enabled' : 'Disabled'}</dd>
              </div>
            </dl>
          </div>
        )}
      </section>

      {/* Wizard footer actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => (step === 1 ? onCancel() : setStep((s) => Math.max(1, s - 1)))}
          className="inline-flex h-9 items-center gap-1.5 rounded-[8px] border border-[var(--border-strong)] px-3.5 text-[13px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
        >
          <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.7} />
          <span>{step === 1 ? 'Cancel' : 'Back'}</span>
        </button>

        <div className="flex items-center gap-2">
          {step < 5 ? (
            <button
              type="button"
              onClick={() => setStep((s) => Math.min(5, s + 1))}
              className="inline-flex h-9 items-center gap-1.5 rounded-[8px] bg-[var(--accent)] px-4 text-[13px] font-medium text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)]"
            >
              <span>Next</span>
              <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.7} />
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleSubmit(false)}
                className="inline-flex h-9 items-center gap-1.5 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 text-[13px] font-medium text-[var(--ink)] transition-colors hover:bg-[var(--surface-hover)] disabled:opacity-50"
              >
                <span>Create session</span>
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleSubmit(true)}
                className="inline-flex h-9 items-center gap-1.5 rounded-[8px] bg-[var(--accent)] px-4 text-[13px] font-medium text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" strokeWidth={1.7} />
                <span>Create &amp; activate</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
