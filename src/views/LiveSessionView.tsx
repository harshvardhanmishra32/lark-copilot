import {label as providerLabel} from '../../electron/providers';
import { useChatDraft } from '../hooks/useChatDraft';
import { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  LogOut,
  Mic,
  MicOff,
  Pause,
  Play,
  Plus,
  Power,
  Save,
  Send,
  Square,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { AudioVisualizer } from '../components/AudioVisualizer';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { MarkdownView } from '../components/MarkdownView';
import { getModelInfo } from '../shared/models';
import type {
  AnswerMode,
  AppRoute,
  AudioSourceStatus,
  AuthoritativeRuntimeSnapshot,
  CommandAck,
  SessionCommand,
} from '../shared/types';

interface LiveSessionViewProps {
  snapshot: AuthoritativeRuntimeSnapshot;
  sendCommand: (cmd: SessionCommand) => Promise<CommandAck>;
  onNavigate: (route: AppRoute) => void;
  onNotify: (msg: string, tone?: 'ok' | 'warn' | 'err') => void;
}

function formatElapsed(elapsedSeconds: number, timerRunning: boolean, timerStartedAt: number | null, nowMs: number): string {
  const extra = timerRunning && timerStartedAt ? Math.max(0, Math.floor((nowMs - timerStartedAt) / 1000)) : 0;
  const total = Math.max(0, elapsedSeconds + extra);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

function statusDotColor(status: AudioSourceStatus): string {
  switch (status) {
    case 'active':
      return 'var(--ok)';
    case 'silence':
      return 'var(--ink-secondary)';
    case 'starting':
      return 'var(--warn)';
    case 'permission-required':
    case 'unavailable':
    case 'disconnected':
    case 'error':
      return 'var(--err)';
    default:
      return 'var(--ink-muted)';
  }
}

function formatTiming(firstTokenMs?: number, durationMs?: number): string {
  const fmt = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`);
  if (firstTokenMs !== undefined && durationMs !== undefined) {
    return `${fmt(firstTokenMs)} → ${fmt(durationMs)}`;
  }
  if (firstTokenMs !== undefined) return `${fmt(firstTokenMs)} first token`;
  if (durationMs !== undefined) return fmt(durationMs);
  return '';
}

const MODE_OPTIONS: Array<{ id: AnswerMode; label: string }> = [
  { id: 'short', label: 'Short' },
  { id: 'bullets', label: 'Bullets' },
  { id: 'detailed', label: 'Detailed' },
  { id: 'coding', label: 'Coding' },
];

export function LiveSessionView({
  snapshot,
  sendCommand,
  onNavigate,
  onNotify,
}: LiveSessionViewProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmEndOpen, setConfirmEndOpen] = useState(false);
  const [confirmClearTranscriptOpen, setConfirmClearTranscriptOpen] = useState(false);
  const [confirmClearAnswersOpen, setConfirmClearAnswersOpen] = useState(false);
  const [followStream, setFollowStream] = useState(true);
  const transcriptContainerRef = useRef<HTMLDivElement | null>(null);

  const { app, live, overlay, audio } = snapshot;
  const { settings } = app;
  const { chatDraft, setChatDraft } = useChatDraft(snapshot, sendCommand, message => onNotify(message, 'err'));
  const inactive = live.status !== 'active';
  const streamingRequestId = live.streaming?.requestId ?? null;

  useEffect(() => {
    if (!live.timerRunning) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [live.timerRunning]);

  useEffect(() => {
    setFollowStream(true);
  }, [streamingRequestId]);

  useEffect(() => {
    if (!overlay.autoScrollTranscript) return;
    const el = transcriptContainerRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [live.transcript.length, live.interimSystem?.text, live.interimMic?.text, overlay.autoScrollTranscript]);

  if (!live.sessionId) {
    return (
      <div className="mx-auto flex h-full w-full max-w-[640px] flex-col items-center justify-center p-6 text-center">
        <h1 className="text-[20px] font-semibold text-[var(--ink)]">No active session</h1>
        <p className="mt-2 text-[13px] text-[var(--ink-secondary)]">
          Create a new interview session or activate one from Home to start live transcription and answers.
        </p>
        <div className="mt-5 flex items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate('home')}
            className="h-9 rounded-[8px] border border-[var(--border-strong)] px-4 text-[13px] font-medium text-[var(--ink)] transition-colors hover:bg-[var(--surface-hover)]"
          >
            Go to Home
          </button>
          <button
            type="button"
            onClick={() => onNavigate('create')}
            className="inline-flex h-9 items-center gap-1.5 rounded-[8px] bg-[var(--accent)] px-4 text-[13px] font-medium text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)]"
          >
            <Plus className="h-4 w-4" strokeWidth={1.8} />
            <span>Create session</span>
          </button>
        </div>
      </div>
    );
  }

  const isSystemOn = audio.system === 'active' || audio.system === 'silence' || audio.system === 'starting';
  const isMicOn = audio.mic === 'active' || audio.mic === 'silence' || audio.mic === 'starting';
  const combinedLevel = Math.max(isSystemOn ? audio.systemLevel : 0, isMicOn ? audio.micLevel : 0);
  const combinedStatus: AudioSourceStatus =
    audio.system === 'active' || audio.mic === 'active'
      ? 'active'
      : audio.system === 'starting' || audio.mic === 'starting'
        ? 'starting'
        : audio.system === 'error' || audio.mic === 'error'
          ? 'error'
          : audio.system === 'permission-required' || audio.mic === 'permission-required'
            ? 'permission-required'
            : audio.system === 'unavailable' || audio.mic === 'unavailable'
              ? 'unavailable'
              : audio.system === 'disconnected' || audio.mic === 'disconnected'
                ? 'disconnected'
                : audio.system === 'silence' || audio.mic === 'silence'
                  ? 'silence'
                  : 'off';

  const isStreaming = Boolean(live.streaming);
  const elapsedStr = formatElapsed(live.elapsedSeconds, live.timerRunning, live.timerStartedAt, nowMs);
  const activeModel = providerLabel(live.config) || getModelInfo(live.config?.model ?? settings.selectedModel).label;
  const activeMode = live.config?.answerMode ?? settings.answerMode;
  const autoAnswer = live.config?.autoAnswer ?? settings.autoAnswer;

  const totalAnswers = live.qaList.length;
  const showingStream = isStreaming && (followStream || totalAnswers === 0);
  const safeAnswerIdx =
    totalAnswers === 0 ? -1 : Math.max(0, Math.min(totalAnswers - 1, overlay.activeAnswerIndex));
  const viewedQA = !showingStream && safeAnswerIdx >= 0 ? live.qaList[safeAnswerIdx] : null;
  const totalSlots = totalAnswers + (isStreaming ? 1 : 0);
  const currentSlot = totalSlots === 0 ? -1 : showingStream ? totalAnswers : safeAnswerIdx;
  const hasTranscript = live.transcript.length > 0 || Boolean(live.interimSystem?.text) || Boolean(live.interimMic?.text);
  const hasAnswers = totalAnswers > 0 || isStreaming;

  const handlePrevAnswer = () => {
    if (showingStream) {
      if (totalAnswers === 0) return;
      setFollowStream(false);
      void sendCommand({ type: 'answers:navigate', index: totalAnswers - 1 });
      return;
    }
    if (safeAnswerIdx > 0) {
      void sendCommand({ type: 'answers:navigate', index: safeAnswerIdx - 1 });
    }
  };

  const handleNextAnswer = () => {
    if (showingStream) return;
    if (safeAnswerIdx < totalAnswers - 1) {
      void sendCommand({ type: 'answers:navigate', index: safeAnswerIdx + 1 });
    } else if (isStreaming) {
      setFollowStream(true);
    }
  };

  const handleSave = async () => {
    const ack = await sendCommand({ type: 'session:save', explicit: true });
    if (ack.ok) onNotify('Session saved locally', 'ok');
    else onNotify(ack.error || 'Could not save session', 'err');
  };

  const handleExit = async () => {
    const ack = await sendCommand({ type: 'session:exit' });
    if (ack.ok) {
      onNotify('Session saved and exited', 'ok');
      onNavigate('home');
    } else {
      onNotify(ack.error || 'Could not exit session', 'err');
    }
  };

  const handleEnd = async () => {
    setConfirmEndOpen(false);
    const ack = await sendCommand({ type: 'session:end' });
    if (ack.ok) {
      onNotify('Session completed and saved', 'ok');
      onNavigate('history');
    } else {
      onNotify(ack.error || 'Could not end session', 'err');
    }
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1500);
    } catch {
      // ignore
    }
  };

  const handleChatSubmit = async () => {
    const trimmed = chatDraft.trim();
    if (inactive || !trimmed) return;
    if (!window.larkDesktop && (!settings.geminiApiKey.trim() || !live.networkOnline)) {
      onNotify('Check your network and Gemini API key before sending.', 'warn');
      return;
    }
    try {
      const ack = await sendCommand({ type: 'live:request', action: 'chatSubmit', payload: { text: trimmed } });
      if (!ack.ok) onNotify(ack.error || 'Could not submit prompt.', 'err');
      else if (!window.larkDesktop) setChatDraft('');
    } catch {
      onNotify('Could not submit prompt.', 'err');
    }
  };

  const handleTranscriptScroll = () => {
    const el = transcriptContainerRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (dist > 32 && overlay.autoScrollTranscript) {
      void sendCommand({ type: 'overlay:set', patch: { autoScrollTranscript: false } });
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col [&_button:disabled]:cursor-not-allowed [&_button:disabled]:opacity-40">
      {/* Synchronized Studio session control bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--surface)] px-4 py-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 pr-2">
            <AudioVisualizer level={combinedLevel} status={combinedStatus} bars={5} height={14} />
            <span className="max-w-[200px] truncate text-[13px] font-semibold text-[var(--ink)]">
              {live.title}
            </span>
            <span className="font-mono text-[12px] text-[var(--ink-secondary)] tabular-nums">
              {elapsedStr}
            </span>
          </div>

          <span className="h-5 w-px bg-[var(--border)]" aria-hidden="true" />

          {/* System audio toggle */}
          <button
            type="button"
            disabled={inactive}
            onClick={() => void sendCommand({ type: 'live:request', action: 'toggleSystemAudio' })}
            aria-pressed={isSystemOn}
            title={audio.systemMessage || `System audio: ${audio.system}`}
            className={`inline-flex h-8 items-center gap-1.5 rounded-[7px] border px-2.5 text-[12px] font-medium transition-colors ${
              isSystemOn
                ? 'border-[var(--border-strong)] bg-[var(--surface-raised)] text-[var(--ink)]'
                : 'border-[var(--border)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${audio.system === 'active' ? 'live-dot' : ''}`}
              style={{ backgroundColor: statusDotColor(audio.system) }}
              aria-hidden="true"
            />
            {isSystemOn ? (
              <Volume2 className="h-3.5 w-3.5" strokeWidth={1.6} />
            ) : (
              <VolumeX className="h-3.5 w-3.5" strokeWidth={1.6} />
            )}
            <span>System</span>
          </button>

          {/* Mic toggle */}
          <button
            type="button"
            disabled={inactive}
            onClick={() => void sendCommand({ type: 'live:request', action: 'toggleMic' })}
            aria-pressed={isMicOn}
            title={audio.micMessage || `Microphone: ${audio.mic}`}
            className={`inline-flex h-8 items-center gap-1.5 rounded-[7px] border px-2.5 text-[12px] font-medium transition-colors ${
              isMicOn
                ? 'border-[var(--border-strong)] bg-[var(--surface-raised)] text-[var(--ink)]'
                : 'border-[var(--border)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${audio.mic === 'active' ? 'live-dot' : ''}`}
              style={{ backgroundColor: statusDotColor(audio.mic) }}
              aria-hidden="true"
            />
            {isMicOn ? (
              <Mic className="h-3.5 w-3.5" strokeWidth={1.6} />
            ) : (
              <MicOff className="h-3.5 w-3.5" strokeWidth={1.6} />
            )}
            <span>Mic</span>
          </button>

          {/* Auto-answer toggle */}
          <button
            type="button"
            disabled={inactive}
            onClick={() => void sendCommand({ type: 'live:request', action: 'toggleAutoAnswer' })}
            aria-pressed={autoAnswer}
            className={`inline-flex h-8 items-center gap-1.5 rounded-[7px] border px-2.5 text-[12px] font-medium transition-colors ${
              autoAnswer
                ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-[var(--border)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]'
            }`}
          >
            <span>Auto {autoAnswer ? 'On' : 'Off'}</span>
          </button>

          {/* AI Answer / Stop */}
          {isStreaming ? (
            <button
              type="button"
              onClick={() => void sendCommand({ type: 'live:request', action: 'cancelGeneration' })}
              className="inline-flex h-8 items-center gap-1.5 rounded-[7px] border border-[var(--err-border)] bg-[var(--err-soft)] px-3 text-[12px] font-medium text-[var(--err)] transition-colors hover:opacity-90"
            >
              <Square className="h-3 w-3 fill-current" strokeWidth={1.6} />
              <span>Stop</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={inactive}
              onClick={() => void sendCommand({ type: 'live:request', action: 'aiAnswer' })}
              className="inline-flex h-8 items-center gap-1.5 rounded-[7px] bg-[var(--accent)] px-3 text-[12px] font-medium text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)]"
            >
              <span>AI Answer</span>
            </button>
          )}

          {/* Screen */}
          <button
            type="button"
            disabled={inactive}
            onClick={() => void sendCommand({ type: 'live:request', action: 'analyzeScreen' })}
            className="inline-flex h-8 items-center gap-1.5 rounded-[7px] border border-[var(--border)] px-2.5 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
          >
            <Camera className="h-3.5 w-3.5" strokeWidth={1.6} />
            <span>Screen</span>
          </button>
        </div>

        {/* Session lifecycle actions */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={async () => {
              const ack = await sendCommand({
                type: live.status === 'paused' ? 'session:resume' : 'session:pause',
              });
              if (!ack.ok) onNotify(ack.error || 'Could not update the session.', 'err');
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-[7px] border border-[var(--border)] px-2.5 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
          >
            {live.status === 'paused' ? (
              <>
                <Play className="h-3.5 w-3.5" strokeWidth={1.6} />
                <span>Resume</span>
              </>
            ) : (
              <>
                <Pause className="h-3.5 w-3.5" strokeWidth={1.6} />
                <span>Pause</span>
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => void handleSave()}
            className="inline-flex h-8 items-center gap-1.5 rounded-[7px] border border-[var(--border)] px-2.5 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
          >
            <Save className="h-3.5 w-3.5" strokeWidth={1.6} />
            <span>Save</span>
          </button>
          <button
            type="button"
            onClick={() => void handleExit()}
            className="inline-flex h-8 items-center gap-1.5 rounded-[7px] border border-[var(--border)] px-2.5 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
          >
            <LogOut className="h-3.5 w-3.5" strokeWidth={1.6} />
            <span>Exit</span>
          </button>
          <button
            type="button"
            onClick={() => setConfirmEndOpen(true)}
            className="inline-flex h-8 items-center gap-1.5 rounded-[7px] border border-[var(--err-border)] px-2.5 text-[12px] font-medium text-[var(--err)] transition-colors hover:bg-[var(--err-soft)]"
          >
            <Power className="h-3.5 w-3.5" strokeWidth={1.6} />
            <span>End</span>
          </button>
        </div>
      </div>

      {/* Offline or runtime error notice */}
      {!live.networkOnline && (
        <div className="border-b border-[var(--warn-border)] bg-[var(--warn-soft)] px-4 py-1.5 text-[12px] text-[var(--warn)]">
          Network connection lost. Live AI requests will resume when back online.
        </div>
      )}

      {/* Main split pane */}
      <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[280px_1fr] lg:grid-cols-[360px_1fr]">
        {/* Left: Live Transcript */}
        <section className="flex min-h-0 flex-col border-b border-[var(--border)] md:border-r md:border-b-0">
          <div className="flex h-10 shrink-0 items-center justify-between border-b border-[var(--border)] px-4">
            <div className="flex items-center gap-2">
              <h2 className="text-[12px] font-semibold text-[var(--ink)]">Transcript</h2>
              <span className="font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                {live.transcript.length}
              </span>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() =>
                  void sendCommand({
                    type: 'overlay:set',
                    patch: { autoScrollTranscript: !overlay.autoScrollTranscript },
                  })
                }
                aria-pressed={overlay.autoScrollTranscript}
                className={`rounded-[5px] px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  overlay.autoScrollTranscript
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]'
                }`}
              >
                Auto-scroll
              </button>
              <button
                type="button"
                disabled={!hasTranscript}
                onClick={() => setConfirmClearTranscriptOpen(true)}
                aria-label="Clear transcript"
                title="Clear transcript"
                className="rounded-[5px] p-1 text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)] disabled:cursor-not-allowed disabled:opacity-35"
              >
                <Trash2 className="h-3.5 w-3.5" strokeWidth={1.6} />
              </button>
            </div>
          </div>

          <div
            ref={transcriptContainerRef}
            onScroll={handleTranscriptScroll}
            className="flex-1 overflow-y-auto px-4 py-3 space-y-2.5"
          >
            {live.transcript.length === 0 && !live.interimSystem && !live.interimMic ? (
              <p className="text-[12px] leading-5 text-[var(--ink-muted)]">
                Toggle System audio to hear the interviewer or Mic to capture your own voice.
                {live.status === 'active' && !isMicOn && !isSystemOn &&
                  (live.config?.defaultMic || live.config?.defaultSystemAudio) && (
                  <button className="mt-2 block font-medium text-[var(--accent)]" onClick={() => {
                    if (live.config?.defaultSystemAudio) void sendCommand({ type: 'live:request', action: 'toggleSystemAudio' });
                    if (live.config?.defaultMic) void sendCommand({ type: 'live:request', action: 'toggleMic' });
                  }}>
                    Start listening with {[live.config.defaultSystemAudio && 'System audio', live.config.defaultMic && 'Mic'].filter(Boolean).join(' + ')}
                  </button>
                )}
              </p>
            ) : (
              <>
                {live.transcript.map((seg) => (
                  <div key={seg.id} className="space-y-0.5">
                    <div className="flex items-center gap-2 font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                      <span
                        className={
                          seg.source === 'system'
                            ? 'font-medium text-[var(--accent)]'
                            : 'font-medium text-[var(--ink-secondary)]'
                        }
                      >
                        {seg.source === 'system' ? 'System' : seg.source === 'mic' ? 'Mic' : 'Manual'}
                      </span>
                      <span>
                        {new Date(seg.timestamp).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })}
                      </span>
                      {seg.isQuestion && (
                        <span className="text-[var(--accent)]">Question</span>
                      )}
                    </div>
                    <p
                      className={`text-[13px] leading-[1.5] ${
                        seg.isQuestion ? 'font-medium text-[var(--ink)]' : 'text-[var(--ink-secondary)]'
                      }`}
                    >
                      {seg.text}
                    </p>
                  </div>
                ))}

                {live.interimSystem?.text && (
                  <div className="space-y-0.5 opacity-75">
                    <div className="font-mono text-[11px] text-[var(--accent)]">System (live)</div>
                    <p className="text-[13px] leading-[1.5] text-[var(--ink-secondary)]">
                      {live.interimSystem.text}
                    </p>
                  </div>
                )}

                {live.interimMic?.text && (
                  <div className="space-y-0.5 opacity-75">
                    <div className="font-mono text-[11px] text-[var(--ink-muted)]">Mic (live)</div>
                    <p className="text-[13px] leading-[1.5] text-[var(--ink-secondary)]">
                      {live.interimMic.text}
                    </p>
                  </div>
                )}
              </>
            )}
          </div>
        </section>

        {/* Right: Answers & Chat Composer */}
        <section className="flex min-h-0 flex-col bg-[var(--bg)]">
          <div className="flex h-10 shrink-0 items-center justify-between border-b border-[var(--border)] px-4">
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={totalSlots === 0 || currentSlot <= 0}
                onClick={handlePrevAnswer}
                aria-label="Previous answer"
                className="inline-flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)] disabled:opacity-35"
              >
                <ChevronLeft className="h-3.5 w-3.5" strokeWidth={1.7} />
              </button>
              <span className="font-mono text-[11px] font-medium text-[var(--ink-secondary)] tabular-nums">
                {showingStream && isStreaming
                  ? `Streaming ${totalAnswers + 1}`
                  : totalAnswers > 0
                    ? isStreaming
                      ? `Answer ${safeAnswerIdx + 1} of ${totalAnswers + 1} (live)`
                      : `Answer ${safeAnswerIdx + 1} of ${totalAnswers}`
                    : 'Answers'}
              </span>
              <button
                type="button"
                disabled={totalSlots === 0 || currentSlot >= totalSlots - 1}
                onClick={handleNextAnswer}
                aria-label="Next answer"
                className="inline-flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)] disabled:opacity-35"
              >
                <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.7} />
              </button>
              <span className="ml-2 hidden text-[11px] text-[var(--ink-muted)] sm:inline">
                {activeModel}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <select
                value={activeMode}
                onChange={(e) => {
                  const nextMode = e.target.value as AnswerMode;
                  if (live.sessionId && live.config) {
                    void sendCommand({
                      type: 'session:updateMeta',
                      sessionId: live.sessionId,
                      patch: { config: { ...live.config, answerMode: nextMode } },
                    });
                  }
                  void sendCommand({ type: 'settings:update', patch: { answerMode: nextMode } });
                }}
                aria-label="Answer mode"
                className="h-7 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[11px] text-[var(--ink)]"
              >
                {MODE_OPTIONS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={!hasAnswers}
                onClick={() => setConfirmClearAnswersOpen(true)}
                aria-label="Clear answers"
                title="Clear answers"
                className="rounded-[5px] p-1 text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)] disabled:cursor-not-allowed disabled:opacity-35"
              >
                <Trash2 className="h-3.5 w-3.5" strokeWidth={1.6} />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto px-6 py-5">
            {live.queuedQuestions.length > 0 && (
              <p role="status" className="mb-2 truncate text-[12px] text-[var(--ink-secondary)]">
                Queued ({live.queuedQuestions.length}) · {live.queuedQuestions[0].text}
              </p>
            )}
            {live.lastError && !isStreaming && !viewedQA?.error && (
              <div className="mb-4 flex items-center justify-between gap-3 rounded-[8px] border border-[var(--err-border)] bg-[var(--err-soft)] px-3.5 py-2.5 text-[13px] text-[var(--err)]">
                <span>{live.lastError}</span>
                <button
                  type="button"
                  disabled={inactive}
                  onClick={() => void sendCommand({ type: 'live:request', action: 'retryLast' })}
                  className="shrink-0 rounded-[6px] border border-[var(--err-border)] px-2.5 py-1 text-[12px] font-medium hover:bg-[var(--err)] hover:text-[var(--err-ink)]"
                >
                  Retry
                </button>
              </div>
            )}

            {showingStream && live.streaming ? (
              <article className="mx-auto max-w-[760px]">
                <h3 className="mb-3 break-words text-[15px] font-semibold leading-6 text-[var(--ink)]">
                  {live.streaming.question}
                </h3>
                {live.streaming.answer ? (
                  <MarkdownView content={live.streaming.answer} streaming />
                ) : (
                  <div className="flex items-center gap-2 text-[13px] text-[var(--ink-muted)]">
                    <span className="live-dot h-2 w-2 rounded-full bg-[var(--accent)]" aria-hidden="true" />
                    <span>{live.streaming.statusText || 'Generating answer...'}</span>
                  </div>
                )}
              </article>
            ) : viewedQA ? (
              <article className="mx-auto max-w-[760px]">
                <div className="mb-3 flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <h3 className="break-words text-[15px] font-semibold leading-6 text-[var(--ink)]">
                      {viewedQA.question}
                    </h3>
                    <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                      <span>{viewedQA.source}</span>
                      <span>·</span>
                      <span>{viewedQA.mode}</span>
                      {(viewedQA.firstTokenMs !== undefined || viewedQA.durationMs !== undefined) && (
                        <>
                          <span>·</span>
                          <span>{formatTiming(viewedQA.firstTokenMs, viewedQA.durationMs)}</span>
                        </>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopy(viewedQA.id, viewedQA.answer)}
                    className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[6px] border border-[var(--border)] px-2 text-[11px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
                  >
                    {copiedId === viewedQA.id ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-[var(--ok)]" strokeWidth={1.7} />
                        <span className="text-[var(--ok)]">Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" strokeWidth={1.6} />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                </div>

                {viewedQA.error ? (
                  <div className="flex items-center justify-between gap-3 rounded-[8px] border border-[var(--err-border)] bg-[var(--err-soft)] px-3.5 py-2.5 text-[13px] text-[var(--err)]">
                    <span>{viewedQA.error}</span>
                    <button
                      type="button"
                      disabled={inactive}
                      onClick={() => void sendCommand({ type: 'live:request', action: 'retryLast', payload: {text: viewedQA.id} })}
                      className="shrink-0 rounded-[6px] border border-[var(--err-border)] px-2.5 py-1 text-[12px] font-medium hover:bg-[var(--err)] hover:text-[var(--err-ink)]"
                    >
                      Retry
                    </button>
                  </div>
                ) : (
                  <MarkdownView content={viewedQA.answer} />
                )}
              </article>
            ) : (
              <div className="mx-auto flex h-full max-w-[460px] flex-col items-center justify-center text-center">
                <p className="text-[14px] font-medium text-[var(--ink)]">Ready for questions</p>
                <p className="mt-1.5 text-[12px] leading-5 text-[var(--ink-muted)]">
                  Answers stream here automatically when questions are detected, or press AI Answer, analyze your screen, or ask below.
                </p>
              </div>
            )}
          </div>

          {/* Synchronized chat composer */}
          <div className="shrink-0 border-t border-[var(--border)] bg-[var(--surface)] px-4 py-3">
            <div className="mx-auto flex max-w-[760px] items-end gap-2">
              <textarea
                rows={2}
                value={chatDraft}
                onChange={(e) => setChatDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleChatSubmit();
                  }
                }}
                placeholder="Ask a question or paste a coding prompt (Enter to send)"
                aria-label="Ask a follow-up question"
                className="max-h-32 min-h-[44px] flex-1 resize-none rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg)] px-3 py-2 text-[13px] leading-[1.45] text-[var(--ink)] placeholder:text-[var(--ink-muted)]"
              />
              <button
                type="button"
                onClick={handleChatSubmit}
                disabled={inactive || !chatDraft.trim()}
                aria-label="Send prompt"
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-[8px] bg-[var(--accent)] text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-40"
              >
                <Send className="h-4 w-4" strokeWidth={1.7} />
              </button>
            </div>
          </div>
        </section>
      </div>

      <ConfirmDialog
        open={confirmEndOpen}
        title="End session"
        description="End this session and mark it completed? Your transcript and answers will be saved according to your privacy settings."
        confirmLabel="End session"
        tone="danger"
        onConfirm={() => void handleEnd()}
        onCancel={() => setConfirmEndOpen(false)}
      />

      <ConfirmDialog
        open={confirmClearTranscriptOpen}
        title="Clear transcript"
        description="Remove all captured transcript segments from this live session? This cannot be undone."
        confirmLabel="Clear transcript"
        tone="danger"
        onConfirm={() => {
          setConfirmClearTranscriptOpen(false);
          void sendCommand({ type: 'transcript:clear' });
        }}
        onCancel={() => setConfirmClearTranscriptOpen(false)}
      />

      <ConfirmDialog
        open={confirmClearAnswersOpen}
        title="Clear answers"
        description="Remove all generated answers from this live session? This cannot be undone."
        confirmLabel="Clear answers"
        tone="danger"
        onConfirm={() => {
          setConfirmClearAnswersOpen(false);
          setFollowStream(true);
          void sendCommand({ type: 'answers:clear' });
        }}
        onCancel={() => setConfirmClearAnswersOpen(false)}
      />
    </div>
  );
}
