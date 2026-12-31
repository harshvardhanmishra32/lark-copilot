import {label as providerLabel} from '../../electron/providers';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Copy,
  Download,
  Loader2,
  Pencil,
  Play,
  Save,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { MarkdownView } from '../components/MarkdownView';
import { downloadOrSavePdf } from '../services/pdfReport';
import { getModelInfo } from '../shared/models';
import type {
  AuthoritativeRuntimeSnapshot,
  CommandAck,
  SavedSession,
  SessionCommand,
  SessionLifecycleState,
} from '../shared/types';

export interface HistoryReportsViewProps {
  snapshot: AuthoritativeRuntimeSnapshot;
  sendCommand: (cmd: SessionCommand) => Promise<CommandAck>;
  onActivateSession: (id: string) => void;
  initialSelectedSessionId?: string | null;
  onNotify: (msg: string, tone?: 'ok' | 'warn' | 'err') => void;
}

type FilterOption = 'all' | 'live' | 'mock' | 'created' | 'exited' | 'completed';
type SortOption = 'newest' | 'oldest' | 'title';

const FILTERS: Array<{ value: FilterOption; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'live', label: 'Live' },
  { value: 'mock', label: 'Mock' },
  { value: 'created', label: 'Created' },
  { value: 'exited', label: 'Exited' },
  { value: 'completed', label: 'Completed' },
];

function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

function statusLabel(status: SessionLifecycleState): string {
  switch (status) {
    case 'active':
      return 'Active';
    case 'paused':
      return 'Paused';
    case 'created':
      return 'Created';
    case 'exited':
      return 'Exited';
    case 'completed':
      return 'Completed';
    case 'activating':
      return 'Activating';
    case 'error':
      return 'Error';
    default:
      return 'Draft';
  }
}

function statusTone(status: SessionLifecycleState): string {
  if (status === 'active' || status === 'completed') return 'text-[var(--ok)]';
  if (status === 'paused' || status === 'exited') return 'text-[var(--warn)]';
  if (status === 'error') return 'text-[var(--err)]';
  return 'text-[var(--ink-muted)]';
}

function scoreColorClass(score: number): string {
  if (score >= 80) return 'text-[var(--ok)]';
  if (score >= 60) return 'text-[var(--warn)]';
  return 'text-[var(--err)]';
}

function parseImportedSessions(raw: string): SavedSession[] {
  const parsed: unknown = JSON.parse(raw);
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { sessions?: unknown }).sessions)
      ? (parsed as { sessions: unknown[] }).sessions
      : null;
  if (!list) {
    throw new Error('Expected a JSON array of sessions or a backup object containing a sessions array.');
  }
  return list.filter(
    (item): item is SavedSession =>
      Boolean(item) &&
      typeof item === 'object' &&
      typeof (item as SavedSession).id === 'string' &&
      ((item as SavedSession).kind === 'live' || (item as SavedSession).kind === 'mock')
  );
}

export function HistoryReportsView({
  snapshot,
  sendCommand,
  onActivateSession,
  initialSelectedSessionId,
  onNotify,
}: HistoryReportsViewProps) {
  const sessions = snapshot.app.sessions;
  const settings = snapshot.app.settings;

  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<FilterOption>('all');
  const [sort, setSort] = useState<SortOption>('newest');
  const [selectedId, setSelectedId] = useState<string | null>(
    initialSelectedSessionId ?? sessions[0]?.id ?? null
  );

  useEffect(() => {
    if (initialSelectedSessionId) {
      setSelectedId(initialSelectedSessionId);
    }
  }, [initialSelectedSessionId]);

  const [isEditing, setIsEditing] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [savingMeta, setSavingMeta] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<SavedSession | null>(null);
  const [activateTarget, setActivateTarget] = useState<SavedSession | null>(null);
  const [exportWarnOpen, setExportWarnOpen] = useState(false);
  const [busyExport, setBusyExport] = useState(false);

  const importInputRef = useRef<HTMLInputElement | null>(null);

  const filteredSessions = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = sessions.filter((s) => {
      if (filter === 'live' && s.kind !== 'live') return false;
      if (filter === 'mock' && s.kind !== 'mock') return false;
      if (filter === 'created' && s.status !== 'created') return false;
      if (filter === 'exited' && s.status !== 'exited') return false;
      if (filter === 'completed' && s.status !== 'completed') return false;

      if (!q) return true;
      const haystack = [
        s.title,
        s.notes ?? '',
        s.config?.company ?? '',
        s.config?.position ?? '',
        s.mockConfig?.company ?? '',
        s.mockConfig?.role ?? '',
        ...s.qaList.map((qa) => qa.question),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });

    list.sort((a, b) => {
      if (sort === 'title') return (a.title || '').localeCompare(b.title || '');
      if (sort === 'oldest') return a.createdAt - b.createdAt;
      return b.updatedAt - a.updatedAt;
    });
    return list;
  }, [sessions, search, filter, sort]);

  const selected = useMemo(
    () =>
      filteredSessions.find((s) => s.id === selectedId) ??
      sessions.find((s) => s.id === selectedId) ??
      filteredSessions[0] ??
      null,
    [filteredSessions, sessions, selectedId]
  );

  useEffect(() => {
    setIsEditing(false);
    if (selected) {
      setEditTitle(selected.title);
      setEditNotes(selected.notes ?? '');
    }
  }, [selected?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const sanitizedSessionsForExport = useMemo(
    () =>
      sessions.map((s) => ({
        ...s,
        transcript: settings.saveTranscript && s.config?.saveTranscript !== false ? s.transcript : [],
        qaList: settings.saveAnswerHistory
          ? s.qaList.map((qa) =>
              settings.retainScreenshots ? qa : { ...qa, imagePreview: undefined }
            )
          : [],
      })),
    [sessions, settings.saveTranscript, settings.saveAnswerHistory, settings.retainScreenshots]
  );

  const exportOmissions = useMemo(() => {
    const omitted: string[] = [];
    if (!settings.saveTranscript) omitted.push('transcripts');
    if (!settings.saveAnswerHistory) omitted.push('answer history');
    else if (!settings.retainScreenshots) omitted.push('screenshots');
    return omitted;
  }, [settings.saveTranscript, settings.saveAnswerHistory, settings.retainScreenshots]);

  const hasSensitiveBackupData = useMemo(
    () =>
      sanitizedSessionsForExport.some(
        (s) =>
          s.transcript.length > 0 ||
          s.qaList.some((qa) => Boolean(qa.imagePreview))
      ),
    [sanitizedSessionsForExport]
  );

  const performExportJson = async () => {
    setExportWarnOpen(false);
    setBusyExport(true);
    try {
      const payload = JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          version: snapshot.app.schemaVersion,
          omittedByPrivacySettings: exportOmissions,
          sessions: sanitizedSessionsForExport,
        },
        null,
        2
      );
      const fileName = `lark-copilot-sessions-${new Date().toISOString().slice(0, 10)}.json`;
      const successMsg =
        exportOmissions.length > 0
          ? `Backup exported (omitted ${exportOmissions.join(' & ')} per retention settings)`
          : 'Session backup exported';

      if (window.larkDesktop?.saveJsonFile) {
        const res = await window.larkDesktop.saveJsonFile(fileName, payload);
        if (res.saved) {
          onNotify(successMsg, 'ok');
        } else if (res.error) {
          onNotify(res.error, 'err');
        }
      } else {
        const blob = new Blob([payload], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = fileName;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        onNotify(successMsg, 'ok');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to export backup', 'err');
    } finally {
      setBusyExport(false);
    }
  };

  const handleExportJsonClick = () => {
    if (sessions.length === 0) {
      onNotify('No sessions to export', 'warn');
      return;
    }
    if (hasSensitiveBackupData) {
      setExportWarnOpen(true);
      return;
    }
    void performExportJson();
  };

  const handleImportJsonContent = async (raw: string) => {
    try {
      const imported = parseImportedSessions(raw);
      if (imported.length === 0) {
        onNotify('No valid sessions found in the selected file', 'warn');
        return;
      }
      const ack = await sendCommand({ type: 'sessions:import', sessions: imported });
      if (ack.ok) {
        onNotify(`Imported ${imported.length} session${imported.length === 1 ? '' : 's'}`, 'ok');
      } else {
        onNotify(ack.error || 'Failed to import sessions', 'err');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Invalid JSON backup file', 'err');
    }
  };

  const handleImportClick = async () => {
    if (window.larkDesktop?.openJsonFile) {
      const res = await window.larkDesktop.openJsonFile();
      if (res.opened && res.content) {
        await handleImportJsonContent(res.content);
      } else if (res.error) {
        onNotify(res.error, 'err');
      }
      return;
    }
    importInputRef.current?.click();
  };

  const handleRequestActivate = (session: SavedSession) => {
    if (
      snapshot.live.hasUnsavedChanges &&
      snapshot.live.sessionId &&
      snapshot.live.sessionId !== session.id
    ) {
      setActivateTarget(session);
      return;
    }
    onActivateSession(session.id);
  };

  const handleConfirmActivate = () => {
    if (!activateTarget) return;
    const targetId = activateTarget.id;
    setActivateTarget(null);
    onActivateSession(targetId);
  };

  const handleSaveMeta = async () => {
    if (!selected || savingMeta) return;
    setSavingMeta(true);
    try {
      const ack = await sendCommand({
        type: 'session:updateMeta',
        sessionId: selected.id,
        patch: {
          title: editTitle.trim() || selected.title,
          notes: editNotes.trim(),
        },
      });
      if (ack.ok) {
        setIsEditing(false);
        onNotify('Session updated', 'ok');
      } else {
        onNotify(ack.error || 'Failed to update session', 'err');
      }
    } finally {
      setSavingMeta(false);
    }
  };

  const handleDuplicate = async (session: SavedSession) => {
    const ack = await sendCommand({ type: 'session:duplicate', sessionId: session.id });
    if (ack.ok) {
      onNotify('Session duplicated', 'ok');
    } else {
      onNotify(ack.error || 'Failed to duplicate session', 'err');
    }
  };

  const handleExportPdf = async (session: SavedSession) => {
    try {
      const includeTranscript =
        settings.saveTranscript && session.config?.saveTranscript !== false;
      const exportable: SavedSession = includeTranscript
        ? session
        : { ...session, transcript: [] };
      const res = await downloadOrSavePdf(exportable, { includeTranscript });
      if (res.saved) {
        onNotify(
          includeTranscript
            ? 'PDF report exported'
            : 'PDF exported without transcript (opt-out active)',
          'ok'
        );
      } else if (res.error) {
        onNotify(res.error, 'err');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to export PDF', 'err');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    const ack = await sendCommand({ type: 'session:delete', sessionId: target.id });
    if (ack.ok) {
      if (selectedId === target.id) setSelectedId(null);
      onNotify('Session deleted', 'ok');
    } else {
      onNotify(ack.error || 'Failed to delete session', 'err');
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <input
        ref={importInputRef}
        type="file"
        accept=".json,application/json"
        className="sr-only"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) {
            void file
              .text()
              .then(handleImportJsonContent)
              .catch((err) => {
                onNotify(err instanceof Error ? err.message : 'Failed to read selected JSON file', 'err');
              });
          }
          e.target.value = '';
        }}
        tabIndex={-1}
        aria-hidden="true"
      />

      {/* Header */}
      <div className="shrink-0 border-b border-[var(--border)] px-6 py-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-[18px] font-semibold tracking-tight text-[var(--ink)]">
              History & reports
            </h1>
            <p className="mt-0.5 text-[13px] text-[var(--ink-secondary)] tabular-nums">
              {sessions.length} saved session{sessions.length === 1 ? '' : 's'} stored locally
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleImportClick()}
              className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[13px] font-medium text-[var(--ink)] transition-colors hover:bg-[var(--surface-raised)]"
            >
              <Upload className="h-4 w-4" strokeWidth={1.6} />
              <span>Import JSON</span>
            </button>
            <button
              type="button"
              onClick={handleExportJsonClick}
              disabled={busyExport || sessions.length === 0}
              className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[13px] font-medium text-[var(--ink)] transition-colors hover:bg-[var(--surface-raised)] disabled:opacity-40"
            >
              {busyExport ? (
                <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.6} />
              ) : (
                <Download className="h-4 w-4" strokeWidth={1.6} />
              )}
              <span>Export backup</span>
            </button>
          </div>
        </div>

        {/* Search, filter, sort */}
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <div className="relative min-w-[220px] flex-1 max-w-sm">
            <label htmlFor="history-search" className="sr-only">
              Search sessions
            </label>
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-muted)]"
              strokeWidth={1.6}
            />
            <input
              id="history-search"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search sessions"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] py-1.5 pl-9 pr-3 text-[13px] text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1">
            {FILTERS.map((f) => {
              const active = filter === f.value;
              return (
                <button
                  key={f.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setFilter(f.value)}
                  className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
                    active
                      ? 'bg-[var(--surface-raised)] text-[var(--ink)]'
                      : 'text-[var(--ink-secondary)] hover:text-[var(--ink)]'
                  }`}
                >
                  {f.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor="history-sort" className="text-[12px] text-[var(--ink-muted)]">
              Sort
            </label>
            <select
              id="history-sort"
              value={sort}
              onChange={(e) => setSort(e.target.value as SortOption)}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px] text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
            >
              <option value="newest">Newest</option>
              <option value="oldest">Oldest</option>
              <option value="title">Title</option>
            </select>
          </div>
        </div>
      </div>

      {/* Master-detail split */}
      <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-12">
        {/* Session list */}
        <div className="overflow-y-auto border-b border-[var(--border)] md:col-span-4 md:border-b-0 md:border-r">
          {filteredSessions.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <p className="text-[13px] font-medium text-[var(--ink)]">No matching sessions</p>
              <p className="mt-1 text-[12px] text-[var(--ink-muted)]">
                Try adjusting your search or filter, or save a live or mock session.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[var(--border)]">
              {filteredSessions.map((session) => {
                const isSelected = selected?.id === session.id;
                const countText =
                  session.kind === 'mock'
                    ? `${session.mockTurns?.length ?? 0} turns`
                    : `${session.qaList.length} Q&A`;
                return (
                  <button
                    key={session.id}
                    type="button"
                    aria-current={isSelected ? 'true' : undefined}
                    onClick={() => setSelectedId(session.id)}
                    className={`block w-full px-5 py-3.5 text-left transition-colors ${
                      isSelected
                        ? 'bg-[var(--surface-raised)]'
                        : 'hover:bg-[var(--surface)]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="line-clamp-1 text-[13px] font-medium text-[var(--ink)]">
                        {session.title || 'Untitled session'}
                      </span>
                      {session.overallScore && (
                        <span
                          className={`shrink-0 font-mono text-[12px] font-semibold tabular-nums ${scoreColorClass(session.overallScore.overall)}`}
                        >
                          {session.overallScore.overall}
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-[var(--ink-muted)] tabular-nums">
                      <span>{session.kind === 'mock' ? 'Mock' : 'Live'}</span>
                      <span className={statusTone(session.status)}>{statusLabel(session.status)}</span>
                      <span>{countText}</span>
                      <span>{formatDuration(session.elapsedSeconds)}</span>
                      <span>{new Date(session.updatedAt).toLocaleDateString()}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Session detail */}
        <div className="overflow-y-auto px-6 py-5 md:col-span-8">
          {selected ? (
            <div className="mx-auto max-w-3xl">
              <div className="border-b border-[var(--border)] pb-4">
                {isEditing ? (
                  <div className="space-y-3">
                    <div>
                      <label htmlFor="edit-session-title" className="mb-1 block text-[12px] font-medium text-[var(--ink-secondary)]">
                        Session title
                      </label>
                      <input
                        id="edit-session-title"
                        type="text"
                        value={editTitle}
                        onChange={(e) => setEditTitle(e.target.value)}
                        className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[14px] text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label htmlFor="edit-session-notes" className="mb-1 block text-[12px] font-medium text-[var(--ink-secondary)]">
                        Notes
                      </label>
                      <textarea
                        id="edit-session-notes"
                        rows={3}
                        value={editNotes}
                        onChange={(e) => setEditNotes(e.target.value)}
                        placeholder="Add follow-up notes or takeaways"
                        className="w-full resize-none rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[13px] text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleSaveMeta()}
                        disabled={savingMeta}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--ink)] px-3 py-1.5 text-[12px] font-medium text-[var(--bg)] transition-opacity hover:opacity-90 disabled:opacity-50"
                      >
                        {savingMeta ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.6} />
                        ) : (
                          <Save className="h-3.5 w-3.5" strokeWidth={1.6} />
                        )}
                        <span>Save</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setIsEditing(false);
                          setEditTitle(selected.title);
                          setEditNotes(selected.notes ?? '');
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink)]"
                      >
                        <X className="h-3.5 w-3.5" strokeWidth={1.6} />
                        <span>Cancel</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0">
                      <h2 className="break-words text-[18px] font-semibold tracking-tight text-[var(--ink)]">
                        {selected.title || 'Untitled session'}
                      </h2>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[var(--ink-secondary)] tabular-nums">
                        <span>{selected.kind === 'mock' ? 'Mock interview' : 'Live session'}</span>
                        <span className={statusTone(selected.status)}>{statusLabel(selected.status)}</span>
                        <span>{providerLabel(selected.config ?? selected.mockConfig) || getModelInfo(selected.model).label}</span>
                        <span>{formatDuration(selected.elapsedSeconds)}</span>
                        <span>{new Date(selected.createdAt).toLocaleString()}</span>
                      </div>
                      {selected.notes && (
                        <p className="mt-2.5 text-[13px] leading-relaxed text-[var(--ink-secondary)]">
                          {selected.notes}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {selected.kind === 'live' && (
                        <button
                          type="button"
                          onClick={() => handleRequestActivate(selected)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--ink)] px-3 py-1.5 text-[12px] font-medium text-[var(--bg)] transition-opacity hover:opacity-90"
                        >
                          <Play className="h-3.5 w-3.5" strokeWidth={1.6} />
                          <span>
                            {snapshot.live.sessionId === selected.id && snapshot.live.status === 'active'
                              ? 'Open live'
                              : 'Activate'}
                          </span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => setIsEditing(true)}
                        aria-label="Edit title and notes"
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink)]"
                      >
                        <Pencil className="h-3.5 w-3.5" strokeWidth={1.6} />
                        <span>Edit</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleDuplicate(selected)}
                        aria-label="Duplicate session"
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink)]"
                      >
                        <Copy className="h-3.5 w-3.5" strokeWidth={1.6} />
                        <span>Duplicate</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleExportPdf(selected)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink)]"
                      >
                        <Download className="h-3.5 w-3.5" strokeWidth={1.6} />
                        <span>PDF</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setDeleteTarget(selected)}
                        aria-label="Delete session"
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--err)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" strokeWidth={1.6} />
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Overall rubric for mock */}
              {selected.overallScore && (
                <section className="mt-5 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5">
                  <div className="mb-3 flex items-baseline justify-between">
                    <h3 className="text-[13px] font-medium text-[var(--ink)]">Overall rubric score</h3>
                    <span
                      className={`font-mono text-[16px] font-semibold tabular-nums ${scoreColorClass(selected.overallScore.overall)}`}
                    >
                      {selected.overallScore.overall}/100
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {[
                      { label: 'Technical depth', val: selected.overallScore.technicalDepth },
                      { label: 'Clarity', val: selected.overallScore.clarity },
                      { label: 'Structure', val: selected.overallScore.structure },
                      { label: 'Relevance', val: selected.overallScore.relevance },
                      { label: 'Conciseness', val: selected.overallScore.conciseness },
                    ].map((dim) => (
                      <div key={dim.label} className="flex items-center gap-3">
                        <span className="w-28 shrink-0 text-[12px] text-[var(--ink-secondary)]">
                          {dim.label}
                        </span>
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--surface-raised)]">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${Math.max(0, Math.min(100, dim.val))}%`,
                              backgroundColor:
                                dim.val >= 80
                                  ? 'var(--ok)'
                                  : dim.val >= 60
                                    ? 'var(--warn)'
                                    : 'var(--err)',
                            }}
                          />
                        </div>
                        <span className="w-8 shrink-0 text-right font-mono text-[12px] text-[var(--ink)] tabular-nums">
                          {dim.val}
                        </span>
                      </div>
                    ))}
                  </div>
                  {(selected.overallScore.strengths.length > 0 ||
                    selected.overallScore.improvements.length > 0) && (
                    <div className="mt-4 grid grid-cols-1 gap-4 border-t border-[var(--border)] pt-4 md:grid-cols-2">
                      {selected.overallScore.strengths.length > 0 && (
                        <div>
                          <div className="mb-1.5 text-[12px] font-medium text-[var(--ok)]">
                            Strengths
                          </div>
                          <ul className="space-y-1 text-[12px] leading-relaxed text-[var(--ink-secondary)]">
                            {selected.overallScore.strengths.map((item, idx) => (
                              <li key={idx} className="flex gap-2">
                                <span
                                  className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-[var(--ok)]"
                                  aria-hidden="true"
                                />
                                <span>{item}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {selected.overallScore.improvements.length > 0 && (
                        <div>
                          <div className="mb-1.5 text-[12px] font-medium text-[var(--warn)]">
                            Improvements
                          </div>
                          <ul className="space-y-1 text-[12px] leading-relaxed text-[var(--ink-secondary)]">
                            {selected.overallScore.improvements.map((item, idx) => (
                              <li key={idx} className="flex gap-2">
                                <span
                                  className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-[var(--warn)]"
                                  aria-hidden="true"
                                />
                                <span>{item}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}
                  {selected.overallScore.sampleUpgrade && (
                    <div className="mt-3 rounded-lg bg-[var(--surface-raised)] px-3 py-2.5">
                      <div className="mb-1 text-[11px] font-medium text-[var(--ink-muted)]">
                        Stronger phrasing
                      </div>
                      <p className="text-[12px] leading-relaxed text-[var(--ink)]">
                        {selected.overallScore.sampleUpgrade}
                      </p>
                    </div>
                  )}
                </section>
              )}

              {/* Mock dialogue */}
              {selected.kind === 'mock' && selected.mockTurns && selected.mockTurns.length > 0 && (
                <section className="mt-5">
                  <h3 className="mb-3 text-[13px] font-medium text-[var(--ink)]">
                    Interview dialogue
                  </h3>
                  <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--surface)]">
                    {selected.mockTurns.map((turn) => (
                      <div key={turn.id} className="px-5 py-4">
                        <div className="mb-1.5 flex items-center justify-between gap-2">
                          <span
                            className={`text-[12px] font-medium ${
                              turn.role === 'interviewer'
                                ? 'text-[var(--accent)]'
                                : 'text-[var(--ink-secondary)]'
                            }`}
                          >
                            {turn.role === 'interviewer' ? 'Interviewer' : 'You'}
                          </span>
                          {turn.score && (
                            <span
                              className={`font-mono text-[12px] font-medium tabular-nums ${scoreColorClass(turn.score.overall)}`}
                            >
                              {turn.score.overall}/100
                            </span>
                          )}
                        </div>
                        <div className="text-[13px] text-[var(--ink)]">
                          <MarkdownView content={turn.content} compact />
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Live Q&A */}
              {selected.qaList.length > 0 && (
                <section className="mt-5">
                  <h3 className="mb-3 text-[13px] font-medium text-[var(--ink)]">
                    Questions & answers ({selected.qaList.length})
                  </h3>
                  <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--surface)]">
                    {selected.qaList.map((entry, idx) => (
                      <div key={entry.id} className="px-5 py-4">
                        <div className="mb-2 flex items-start justify-between gap-3">
                          <div className="text-[13px] font-medium text-[var(--ink)]">
                            <span className="mr-2 font-mono text-[12px] text-[var(--accent)] tabular-nums">
                              Q{idx + 1}
                            </span>
                            {entry.question}
                          </div>
                          <span className="shrink-0 text-[11px] text-[var(--ink-muted)]">
                            {entry.mode}
                          </span>
                        </div>
                        <div className="text-[13px] text-[var(--ink-secondary)]">
                          <MarkdownView content={entry.answer} compact />
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Transcript */}
              {selected.transcript.length > 0 && settings.saveTranscript && (
                <section className="mt-5">
                  <h3 className="mb-3 text-[13px] font-medium text-[var(--ink)]">
                    Transcript ({selected.transcript.filter((t) => t.isFinal).length} segments)
                  </h3>
                  <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--surface)]">
                    {selected.transcript
                      .filter((seg) => seg.isFinal)
                      .map((seg) => (
                        <div key={seg.id} className="flex gap-3 px-4 py-2.5 text-[12px]">
                          <span className="w-16 shrink-0 font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                            {new Date(seg.timestamp).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                          <span className="w-20 shrink-0 font-medium text-[var(--ink-secondary)]">
                            {seg.speaker === 'interviewer'
                              ? 'Interviewer'
                              : seg.speaker === 'candidate'
                                ? 'You'
                                : 'Audio'}
                          </span>
                          <span className="flex-1 text-[var(--ink)]">{seg.text}</span>
                        </div>
                      ))}
                  </div>
                </section>
              )}
            </div>
          ) : (
            <div className="flex h-full flex-col items-center justify-center text-center">
              <p className="text-[13px] font-medium text-[var(--ink)]">Select a session</p>
              <p className="mt-1 max-w-xs text-[12px] text-[var(--ink-muted)]">
                Choose a saved live or mock session on the left to review details, edit notes, or export a PDF report.
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Delete confirmation */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete session"
        description={
          deleteTarget
            ? `Permanently delete "${deleteTarget.title || 'Untitled session'}" from local storage?`
            : ''
        }
        confirmLabel="Delete"
        danger
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setDeleteTarget(null)}
      />

      {/* Unsaved work protection */}
      <ConfirmDialog
        open={Boolean(activateTarget)}
        title="Unsaved live session changes"
        description="Your currently active live session has unsaved changes. Switching now will leave those unsaved edits behind unless you save first."
        confirmLabel="Switch session"
        danger
        onConfirm={handleConfirmActivate}
        onCancel={() => setActivateTarget(null)}
      />

      {/* Backup privacy warning */}
      <ConfirmDialog
        open={exportWarnOpen}
        title="Export unencrypted backup"
        description={
          exportOmissions.length > 0
            ? `This JSON backup includes retained data in plain text on disk (${exportOmissions.join(' & ')} will be omitted per your retention settings). Store it securely and avoid sharing it publicly.`
            : 'This JSON backup includes saved transcripts and/or retained screenshots in plain text on disk. Store it securely and avoid sharing it publicly.'
        }
        confirmLabel="Export JSON"
        onConfirm={() => void performExportJson()}
        onCancel={() => setExportWarnOpen(false)}
      />
    </div>
  );
}
