import {label as providerLabel} from '../../electron/providers';
import { useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Copy,
  FileDown,
  FileText,
  MessageSquareText,
  Play,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { downloadOrSavePdf } from '../services/pdfReport';
import { getModelInfo } from '../shared/models';
import type {
  AppRoute,
  AuthoritativeRuntimeSnapshot,
  CommandAck,
  SavedSession,
  SessionCommand,
  SessionLifecycleState,
} from '../shared/types';

interface HomeViewProps {
  snapshot: AuthoritativeRuntimeSnapshot;
  sendCommand: (cmd: SessionCommand) => Promise<CommandAck>;
  onNavigate: (route: AppRoute) => void;
  onActivateSession: (sessionId: string) => void;
  onReviewSession?: (sessionId: string) => void;
  onNotify: (msg: string, tone?: 'ok' | 'warn' | 'err') => void;
}

const STATUS_META: Record<
  SessionLifecycleState,
  { label: string; color: string; bg: string }
> = {
  draft: { label: 'Draft', color: 'var(--ink-muted)', bg: 'var(--surface-raised)' },
  created: { label: 'Ready', color: 'var(--ink-secondary)', bg: 'var(--surface-raised)' },
  activating: { label: 'Starting', color: 'var(--warn)', bg: 'var(--warn-soft)' },
  active: { label: 'Active', color: 'var(--ok)', bg: 'var(--ok-soft)' },
  paused: { label: 'Paused', color: 'var(--warn)', bg: 'var(--warn-soft)' },
  exited: { label: 'Exited', color: 'var(--ink-secondary)', bg: 'var(--surface-raised)' },
  completed: { label: 'Completed', color: 'var(--ok)', bg: 'var(--ok-soft)' },
  error: { label: 'Error', color: 'var(--err)', bg: 'var(--err-soft)' },
};

function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    return `${hrs}h ${mins % 60}m`;
  }
  return mins > 0 ? `${mins}m ${String(rem).padStart(2, '0')}s` : `${rem}s`;
}

function formatDate(ts: number): string {
  return new Date(ts).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function HomeView({
  snapshot,
  sendCommand,
  onNavigate,
  onActivateSession,
  onReviewSession,
  onNotify,
}: HomeViewProps) {
  const [query, setQuery] = useState('');
  const [pendingDelete, setPendingDelete] = useState<SavedSession | null>(null);

  const { app, live } = snapshot;
  const { settings, documents, sessions } = app;
  const resumeCount = documents.filter((d) => d.kind === 'resume').length;
  const mockCount = sessions.filter((s) => s.kind === 'mock').length;
  const keyMissing = !settings.defaultExternalAnswer && !settings.defaultNvidiaModel && (!settings.geminiApiKey.trim() || settings.apiKeyStatus === 'invalid');

  const filteredSessions = useMemo(() => {
    const q = query.trim().toLowerCase();
    const sorted = [...sessions].sort((a, b) => b.updatedAt - a.updatedAt);
    if (!q) return sorted;
    return sorted.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        (s.config?.company ?? '').toLowerCase().includes(q) ||
        (s.config?.position ?? '').toLowerCase().includes(q)
    );
  }, [sessions, query]);

  const handleExportPdf = async (session: SavedSession) => {
    try {
      const includeTranscript =
        snapshot.app.settings.saveTranscript && session.config?.saveTranscript !== false;
      const result = await downloadOrSavePdf(session, { includeTranscript });
      if (result.saved) {
        onNotify('PDF report saved', 'ok');
      } else if (result.error) {
        onNotify(result.error, 'err');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'PDF export failed', 'err');
    }
  };

  const handleDuplicate = async (session: SavedSession) => {
    const ack = await sendCommand({ type: 'session:duplicate', sessionId: session.id });
    if (ack.ok) {
      onNotify(`Duplicated "${session.title}"`, 'ok');
    } else {
      onNotify(ack.error || 'Could not duplicate session', 'err');
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete) return;
    const title = pendingDelete.title;
    const ack = await sendCommand({ type: 'session:delete', sessionId: pendingDelete.id });
    setPendingDelete(null);
    if (ack.ok) {
      onNotify(`Deleted "${title}"`, 'ok');
    } else {
      onNotify(ack.error || 'Could not delete session', 'err');
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-6 p-6">
      {/* Header row */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[22px] font-semibold leading-7 text-[var(--ink)]">Sessions</h1>
          <p className="mt-1 text-[13px] text-[var(--ink-secondary)]">
            Prepare an interview session, resume a paused run, or review saved reports.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {live.sessionId && (live.status === 'active' || live.status === 'paused') && (
            <button
              type="button"
              onClick={() => onNavigate('live')}
              className="inline-flex h-9 items-center gap-2 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 text-[13px] font-medium text-[var(--ink)] transition-colors hover:bg-[var(--surface-hover)]"
            >
              <span
                className={`h-2 w-2 rounded-full ${live.status === 'active' ? 'live-dot' : ''}`}
                style={{
                  backgroundColor: live.status === 'active' ? 'var(--ok)' : 'var(--warn)',
                }}
                aria-hidden="true"
              />
              <span>Open active session</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onNavigate('create')}
            className="inline-flex h-9 items-center gap-2 rounded-[8px] bg-[var(--accent)] px-4 text-[13px] font-medium text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)]"
          >
            <Plus className="h-4 w-4" strokeWidth={1.8} />
            <span>Create session</span>
          </button>
        </div>
      </div>

      {/* First-run API key notice */}
      {keyMissing && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-[var(--warn-border)] bg-[var(--warn-soft)] px-4 py-3">
          <div className="flex items-center gap-2.5 text-[13px] text-[var(--ink)]">
            <AlertCircle className="h-4 w-4 shrink-0 text-[var(--warn)]" strokeWidth={1.7} />
            <span>
              {settings.apiKeyStatus === 'invalid'
                ? 'Your Gemini API key could not be verified. Check Settings to update it.'
                : 'Add your Gemini API key in Settings before running live answers or mock interviews.'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('settings')}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-[12px] font-medium text-[var(--ink)] transition-colors hover:bg-[var(--surface-hover)]"
          >
            <span>Open Settings</span>
            <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.6} />
          </button>
        </div>
      )}

      {/* Quick jump cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <button
          type="button"
          onClick={() => onNavigate('documents')}
          className="group flex items-center justify-between rounded-[12px] border border-[var(--border)] bg-[var(--surface)] p-4 text-left transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-raised)]"
        >
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] border border-[var(--border)] bg-[var(--surface-raised)] text-[var(--ink-secondary)]">
              <FileText className="h-4 w-4" strokeWidth={1.6} />
            </div>
            <div>
              <div className="text-[13px] font-medium text-[var(--ink)]">Resumes &amp; documents</div>
              <div className="mt-0.5 font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                {resumeCount} {resumeCount === 1 ? 'resume' : 'resumes'} · {documents.length} total
              </div>
            </div>
          </div>
          <ArrowRight
            className="h-4 w-4 text-[var(--ink-muted)] transition-transform group-hover:translate-x-0.5 group-hover:text-[var(--ink)]"
            strokeWidth={1.6}
          />
        </button>

        <button
          type="button"
          onClick={() => onNavigate('mock')}
          className="group flex items-center justify-between rounded-[12px] border border-[var(--border)] bg-[var(--surface)] p-4 text-left transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-raised)]"
        >
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] border border-[var(--border)] bg-[var(--surface-raised)] text-[var(--ink-secondary)]">
              <MessageSquareText className="h-4 w-4" strokeWidth={1.6} />
            </div>
            <div>
              <div className="text-[13px] font-medium text-[var(--ink)]">Mock interviews</div>
              <div className="mt-0.5 font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                {mockCount} practice {mockCount === 1 ? 'run' : 'runs'} saved
              </div>
            </div>
          </div>
          <ArrowRight
            className="h-4 w-4 text-[var(--ink-muted)] transition-transform group-hover:translate-x-0.5 group-hover:text-[var(--ink)]"
            strokeWidth={1.6}
          />
        </button>
      </div>

      {/* Past sessions list */}
      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-[15px] font-semibold text-[var(--ink)]">
            Past sessions{' '}
            <span className="ml-1 font-mono text-[12px] font-normal text-[var(--ink-muted)] tabular-nums">
              {sessions.length}
            </span>
          </h2>
          <div className="relative w-full sm:w-64">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]"
              strokeWidth={1.6}
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search sessions"
              aria-label="Search sessions"
              className="h-8 w-full rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface)] pr-3 pl-8 text-[12px] text-[var(--ink)] placeholder:text-[var(--ink-muted)]"
            />
          </div>
        </div>

        {filteredSessions.length === 0 ? (
          <div className="rounded-[12px] border border-dashed border-[var(--border-strong)] bg-[var(--surface)] p-8 text-center">
            <p className="text-[13px] font-medium text-[var(--ink)]">
              {sessions.length === 0 ? 'No sessions yet' : 'No matching sessions'}
            </p>
            <p className="mt-1 text-[12px] text-[var(--ink-muted)]">
              {sessions.length === 0
                ? 'Create a session with your role, resume, and preferences to begin.'
                : 'Try a different company name, role, or title.'}
            </p>
          </div>
        ) : (
          <div className="overflow-hidden rounded-[12px] border border-[var(--border)] bg-[var(--surface)]">
            {filteredSessions.map((session, idx) => {
              const status = STATUS_META[session.status] ?? STATUS_META.created;
              const isCurrent = live.sessionId === session.id;
              const modelLabel = providerLabel(session.config ?? session.mockConfig) || getModelInfo(session.model).label;
              const countLabel =
                session.kind === 'mock'
                  ? `${session.mockTurns?.length ?? 0} turns`
                  : `${session.qaList.length} Q&A`;

              return (
                <div
                  key={session.id}
                  className={`flex flex-wrap items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-[var(--surface-raised)] ${
                    idx > 0 ? 'border-t border-[var(--border)]' : ''
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-[13px] font-medium text-[var(--ink)]">
                        {session.title}
                      </span>
                      <span
                        className="rounded-[5px] px-1.5 py-0.5 text-[11px] font-medium"
                        style={{ color: status.color, backgroundColor: status.bg }}
                      >
                        {status.label}
                      </span>
                      {session.kind === 'mock' && (
                        <span className="text-[11px] text-[var(--ink-muted)]">Mock</span>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                      <span>{formatDate(session.updatedAt)}</span>
                      <span>·</span>
                      <span>{formatDuration(session.elapsedSeconds)}</span>
                      <span>·</span>
                      <span>{countLabel}</span>
                      <span>·</span>
                      <span>{modelLabel}</span>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {session.kind === 'live' && (
                      <button
                        type="button"
                        onClick={() => onActivateSession(session.id)}
                        className="inline-flex h-7 items-center gap-1 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface-raised)] px-2.5 text-[12px] font-medium text-[var(--ink)] transition-colors hover:bg-[var(--surface-hover)]"
                      >
                        <Play className="h-3 w-3" strokeWidth={1.7} />
                        <span>
                          {isCurrent && (live.status === 'active' || live.status === 'paused')
                            ? 'Open'
                            : session.status === 'created'
                              ? 'Activate'
                              : 'Resume'}
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => (onReviewSession ? onReviewSession(session.id) : onNavigate('history'))}
                      className="inline-flex h-7 items-center rounded-[6px] px-2 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
                    >
                      Review
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDuplicate(session)}
                      title="Duplicate session"
                      aria-label={`Duplicate ${session.title}`}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-[6px] text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
                    >
                      <Copy className="h-3.5 w-3.5" strokeWidth={1.6} />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleExportPdf(session)}
                      title="Export PDF report"
                      aria-label={`Export PDF for ${session.title}`}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-[6px] text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
                    >
                      <FileDown className="h-3.5 w-3.5" strokeWidth={1.6} />
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingDelete(session)}
                      title="Delete session"
                      aria-label={`Delete ${session.title}`}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-[6px] text-[var(--ink-muted)] transition-colors hover:bg-[var(--err-soft)] hover:text-[var(--err)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" strokeWidth={1.6} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="Delete session"
        description={`Delete "${pendingDelete?.title ?? ''}" and its saved transcript and answers? This cannot be undone.`}
        confirmLabel="Delete"
        tone="danger"
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
