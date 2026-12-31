import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  ClipboardPaste,
  FileText,
  Loader2,
  RefreshCw,
  Save,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { createDocumentFromText, parseUploadedFile } from '../services/documentParser';
import type {
  AuthoritativeRuntimeSnapshot,
  CommandAck,
  SessionCommand,
  UploadedDocument,
} from '../shared/types';

export interface ContextUploadsViewProps {
  snapshot: AuthoritativeRuntimeSnapshot;
  sendCommand: (cmd: SessionCommand) => Promise<CommandAck>;
  onNotify: (msg: string, tone?: 'ok' | 'warn' | 'err') => void;
}

const ACCEPTED_EXTENSIONS = '.pdf,.txt,.md,.json,.png,.jpg,.jpeg,.webp';

const ZONES: Array<{
  kind: UploadedDocument['kind'];
  title: string;
  description: string;
}> = [
  {
    kind: 'resume',
    title: 'Resumes',
    description: 'Used to ground answers in your real projects, roles, and outcomes.',
  },
  {
    kind: 'job_description',
    title: 'Job descriptions',
    description: 'Tailors wording and mock questions to the target role.',
  },
  {
    kind: 'reference',
    title: 'Reference docs',
    description: 'System diagrams, notes, cheat sheets, or coding rubrics.',
  },
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function inferParsedStatus(doc: UploadedDocument): NonNullable<UploadedDocument['parsedStatus']> {
  if (doc.parsedStatus) return doc.parsedStatus;
  if (doc.parseError) return 'error';
  const text = doc.textContent.trim();
  if (!text) return 'empty';
  if (
    text.includes('fell back to native multimodal') ||
    text.includes('Scanned or image-based PDF') ||
    text.startsWith('[Image attached:')
  ) {
    return 'fallback';
  }
  return 'ok';
}

function StatusBadge({ status }: { status: NonNullable<UploadedDocument['parsedStatus']> }) {
  const map: Record<typeof status, { label: string; colorClass: string }> = {
    ok: { label: 'Parsed', colorClass: 'text-[var(--ok)]' },
    fallback: { label: 'Multimodal', colorClass: 'text-[var(--warn)]' },
    empty: { label: 'Empty', colorClass: 'text-[var(--ink-muted)]' },
    error: { label: 'Error', colorClass: 'text-[var(--err)]' },
  };
  const info = map[status];
  return (
    <span className={`inline-flex items-center gap-1.5 text-[11px] font-medium ${info.colorClass}`}>
      <span
        className="h-1.5 w-1.5 rounded-full"
        style={{ backgroundColor: 'currentColor' }}
        aria-hidden="true"
      />
      <span>{info.label}</span>
    </span>
  );
}

export function ContextUploadsView({ snapshot, sendCommand, onNotify }: ContextUploadsViewProps) {
  const documents = snapshot.app.documents;
  const [selectedId, setSelectedId] = useState<string | null>(documents[0]?.id ?? null);
  const [editorText, setEditorText] = useState('');
  const [editorDirty, setEditorDirty] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);

  const [dragKind, setDragKind] = useState<UploadedDocument['kind'] | null>(null);
  const [uploadingKind, setUploadingKind] = useState<UploadedDocument['kind'] | null>(null);
  const [replacingId, setReplacingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<UploadedDocument | null>(null);
  const [pendingSwitchId, setPendingSwitchId] = useState<string | null>(null);

  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteKind, setPasteKind] = useState<UploadedDocument['kind']>('resume');
  const [pasteTitle, setPasteTitle] = useState('');
  const [pasteContent, setPasteContent] = useState('');
  const [pasteSaving, setPasteSaving] = useState(false);

  const uploadInputRefs = useRef<Record<UploadedDocument['kind'], HTMLInputElement | null>>({
    resume: null,
    job_description: null,
    reference: null,
  });
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const replaceDocRef = useRef<UploadedDocument | null>(null);
  const pasteOpenerRef = useRef<HTMLElement | null>(null);
  const pasteModalRef = useRef<HTMLDivElement | null>(null);
  const pasteTitleInputRef = useRef<HTMLInputElement | null>(null);

  const selectedDoc = useMemo(
    () => documents.find((d) => d.id === selectedId) ?? null,
    [documents, selectedId]
  );

  useEffect(() => {
    if (selectedDoc) {
      setEditorText(selectedDoc.textContent);
      setEditorDirty(false);
    } else if (documents.length > 0) {
      setSelectedId(documents[0].id);
    } else {
      setSelectedId(null);
      setEditorText('');
      setEditorDirty(false);
    }
  }, [selectedDoc?.id, selectedDoc?.updatedAt, documents.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // Focus trap + Escape close for Paste Text modal
  useEffect(() => {
    if (!pasteOpen) return;
    const prevFocused = document.activeElement as HTMLElement | null;
    if (!pasteOpenerRef.current) pasteOpenerRef.current = prevFocused;

    const focusTimer = window.setTimeout(() => {
      pasteTitleInputRef.current?.focus();
    }, 0);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setPasteOpen(false);
        return;
      }
      if (e.key === 'Tab' && pasteModalRef.current) {
        const focusable = Array.from(
          pasteModalRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', onKeyDown, true);
      pasteOpenerRef.current?.focus();
      pasteOpenerRef.current = null;
    };
  }, [pasteOpen]);

  const handleFiles = async (files: FileList | null, kind: UploadedDocument['kind']) => {
    if (!files || files.length === 0) return;
    setUploadingKind(kind);
    try {
      for (const file of Array.from(files)) {
        const parsed = await parseUploadedFile(file, kind);
        const doc: UploadedDocument = {
          ...parsed,
          parsedStatus: inferParsedStatus(parsed),
          updatedAt: Date.now(),
        };
        const ack = await sendCommand({ type: 'document:upsert', document: doc });
        if (ack.ok) {
          setSelectedId(doc.id);
          onNotify(`Added ${doc.name}`, 'ok');
        } else {
          onNotify(ack.error || `Failed to save ${file.name}`, 'err');
        }
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to parse uploaded file', 'err');
    } finally {
      setUploadingKind(null);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>, kind: UploadedDocument['kind']) => {
    e.preventDefault();
    e.stopPropagation();
    setDragKind(null);
    void handleFiles(e.dataTransfer.files, kind);
  };

  const triggerReplace = (doc: UploadedDocument) => {
    replaceDocRef.current = doc;
    replaceInputRef.current?.click();
  };

  const handleReplaceFile = async (files: FileList | null) => {
    const target = replaceDocRef.current;
    if (!files || files.length === 0 || !target) return;
    const file = files[0];
    setReplacingId(target.id);
    try {
      const parsed = await parseUploadedFile(file, target.kind);
      const updated: UploadedDocument = {
        ...parsed,
        id: target.id,
        kind: target.kind,
        parsedStatus: inferParsedStatus(parsed),
        uploadedAt: target.uploadedAt,
        updatedAt: Date.now(),
      };
      const ack = await sendCommand({ type: 'document:upsert', document: updated });
      if (ack.ok) {
        setSelectedId(updated.id);
        setEditorText(updated.textContent);
        setEditorDirty(false);
        onNotify(`Replaced with ${updated.name}`, 'ok');
      } else {
        onNotify(ack.error || 'Failed to replace document', 'err');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to parse replacement file', 'err');
    } finally {
      setReplacingId(null);
      replaceDocRef.current = null;
      if (replaceInputRef.current) replaceInputRef.current.value = '';
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    const ack = await sendCommand({ type: 'document:delete', id: target.id });
    if (ack.ok) {
      if (selectedId === target.id) {
        setSelectedId(null);
      }
      onNotify(`Deleted ${target.name}`, 'ok');
    } else {
      onNotify(ack.error || 'Failed to delete document', 'err');
    }
  };

  const handleSaveEditor = async () => {
    if (!selectedDoc || savingEdit) return;
    setSavingEdit(true);
    const trimmed = editorText.trim();
    const updated: UploadedDocument = {
      ...selectedDoc,
      textContent: editorText,
      parsedStatus: trimmed ? 'ok' : 'empty',
      parseError: undefined,
      updatedAt: Date.now(),
    };
    try {
      const ack = await sendCommand({ type: 'document:upsert', document: updated });
      if (ack.ok) {
        setEditorDirty(false);
        onNotify('Document text saved', 'ok');
      } else {
        onNotify(ack.error || 'Failed to save document edits', 'err');
      }
    } finally {
      setSavingEdit(false);
    }
  };

  const openPasteModal = (kind: UploadedDocument['kind']) => {
    setPasteKind(kind);
    setPasteTitle('');
    setPasteContent('');
    setPasteOpen(true);
  };

  const handleSavePaste = async () => {
    if (!pasteContent.trim() || pasteSaving) return;
    setPasteSaving(true);
    try {
      const raw = createDocumentFromText(pasteTitle, pasteContent, pasteKind);
      const doc: UploadedDocument = {
        ...raw,
        parsedStatus: 'ok',
        updatedAt: Date.now(),
      };
      const ack = await sendCommand({ type: 'document:upsert', document: doc });
      if (ack.ok) {
        setSelectedId(doc.id);
        setPasteOpen(false);
        onNotify(`Saved ${doc.name}`, 'ok');
      } else {
        onNotify(ack.error || 'Failed to save pasted text', 'err');
      }
    } finally {
      setPasteSaving(false);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <input
        ref={replaceInputRef}
        type="file"
        accept={ACCEPTED_EXTENSIONS}
        className="sr-only"
        onChange={(e) => void handleReplaceFile(e.target.files)}
        tabIndex={-1}
        aria-hidden="true"
      />

      <div className="shrink-0 border-b border-[var(--border)] px-6 py-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-[18px] font-semibold tracking-tight text-[var(--ink)]">
              Resumes & documents
            </h1>
            <p className="mt-0.5 text-[13px] text-[var(--ink-secondary)]">
              Upload PDFs, images, or text files. Review and edit parsed content before attaching to sessions.
            </p>
          </div>
          <button
            type="button"
            onClick={() => openPasteModal('resume')}
            className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2 text-[13px] font-medium text-[var(--ink)] transition-colors hover:bg-[var(--surface-raised)]"
          >
            <ClipboardPaste className="h-4 w-4" strokeWidth={1.6} />
            <span>Paste text</span>
          </button>
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-12">
        {/* Left: Upload zones + document lists */}
        <div className="overflow-y-auto border-b border-[var(--border)] px-6 py-5 md:col-span-6 md:border-b-0 md:border-r">
          <div className="space-y-6">
            {ZONES.map((zone) => {
              const items = documents.filter((d) => d.kind === zone.kind);
              const isDragging = dragKind === zone.kind;
              const isUploading = uploadingKind === zone.kind;

              return (
                <section key={zone.kind}>
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <div>
                      <h2 className="text-[14px] font-medium text-[var(--ink)]">{zone.title}</h2>
                      <p className="text-[12px] text-[var(--ink-muted)]">{zone.description}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => openPasteModal(zone.kind)}
                      className="shrink-0 rounded-md px-2.5 py-1 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink)]"
                    >
                      Paste
                    </button>
                  </div>

                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragKind(zone.kind);
                    }}
                    onDragLeave={() => setDragKind(null)}
                    onDrop={(e) => handleDrop(e, zone.kind)}
                    className={`rounded-xl border border-dashed px-4 py-4 transition-colors ${
                      isDragging
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border)] bg-[var(--surface)]'
                    }`}
                  >
                    <input
                      ref={(el) => {
                        uploadInputRefs.current[zone.kind] = el;
                      }}
                      type="file"
                      accept={ACCEPTED_EXTENSIONS}
                      multiple
                      tabIndex={-1}
                      aria-hidden="true"
                      className="sr-only"
                      onChange={(e) => {
                        void handleFiles(e.target.files, zone.kind);
                        e.target.value = '';
                      }}
                    />

                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-3">
                        {isUploading ? (
                          <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" strokeWidth={1.6} />
                        ) : (
                          <Upload className="h-4 w-4 text-[var(--ink-muted)]" strokeWidth={1.6} />
                        )}
                        <span className="text-[12px] text-[var(--ink-secondary)]">
                          {isUploading
                            ? 'Parsing file...'
                            : 'Drop .pdf, .txt, .md, .json, .png, .jpg, or .webp'}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => uploadInputRefs.current[zone.kind]?.click()}
                        disabled={isUploading}
                        className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink)] transition-colors hover:bg-[var(--surface-raised)] disabled:opacity-50"
                      >
                        Choose file
                      </button>
                    </div>
                  </div>

                  {items.length > 0 && (
                    <div className="mt-2 divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--surface)]">
                      {items.map((doc) => {
                        const status = inferParsedStatus(doc);
                        const isSelected = selectedDoc?.id === doc.id;
                        const isReplacing = replacingId === doc.id;
                        return (
                          <div
                            key={doc.id}
                            className={`flex items-center gap-3 px-4 py-3 transition-colors ${
                              isSelected ? 'bg-[var(--surface-raised)]' : 'hover:bg-[var(--surface-raised)]/60'
                            }`}
                          >
                            <button
                              type="button"
                              aria-current={isSelected ? 'true' : undefined}
                              onClick={() => {
                                if (doc.id === selectedId) return;
                                if (editorDirty) {
                                  setPendingSwitchId(doc.id);
                                } else {
                                  setSelectedId(doc.id);
                                }
                              }}
                              className="flex min-w-0 flex-1 items-center gap-3 text-left"
                            >
                              <FileText
                                className={`h-4 w-4 shrink-0 ${
                                  isSelected ? 'text-[var(--accent)]' : 'text-[var(--ink-muted)]'
                                }`}
                                strokeWidth={1.6}
                              />
                              <div className="min-w-0 flex-1">
                                <div className="truncate text-[13px] font-medium text-[var(--ink)]">
                                  {doc.name}
                                </div>
                                <div className="mt-0.5 flex flex-wrap items-center gap-3 text-[11px] text-[var(--ink-muted)] tabular-nums">
                                  <span>{formatBytes(doc.sizeBytes)}</span>
                                  <StatusBadge status={status} />
                                  <span>{new Date(doc.updatedAt ?? doc.uploadedAt).toLocaleDateString()}</span>
                                </div>
                              </div>
                            </button>

                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                onClick={() => triggerReplace(doc)}
                                disabled={isReplacing}
                                aria-label={`Replace ${doc.name}`}
                                title="Replace file"
                                className="rounded-md p-1.5 text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg)] hover:text-[var(--ink)] disabled:opacity-40"
                              >
                                {isReplacing ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.6} />
                                ) : (
                                  <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.6} />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => setDeleteTarget(doc)}
                                aria-label={`Delete ${doc.name}`}
                                title="Delete"
                                className="rounded-md p-1.5 text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg)] hover:text-[var(--err)]"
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
              );
            })}
          </div>
        </div>

        {/* Right: Parsed text preview & manual editor */}
        <div className="flex min-h-0 flex-col px-6 py-5 md:col-span-6">
          {selectedDoc ? (
            <>
              <div className="mb-3 flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border)] pb-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2.5">
                    <h2 className="truncate text-[15px] font-semibold text-[var(--ink)]">
                      {selectedDoc.name}
                    </h2>
                    <StatusBadge status={inferParsedStatus(selectedDoc)} />
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-3 text-[12px] text-[var(--ink-muted)] tabular-nums">
                    <span>{selectedDoc.mimeType}</span>
                    <span>{formatBytes(selectedDoc.sizeBytes)}</span>
                    <span>{editorText.length.toLocaleString()} chars</span>
                  </div>
                  {selectedDoc.parseError && (
                    <p className="mt-1.5 text-[12px] text-[var(--err)]">{selectedDoc.parseError}</p>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => triggerReplace(selectedDoc)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink)]"
                  >
                    <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.6} />
                    <span>Replace</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveEditor()}
                    disabled={!editorDirty || savingEdit}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--ink)] px-3 py-1.5 text-[12px] font-medium text-[var(--bg)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {savingEdit ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.6} />
                    ) : (
                      <Save className="h-3.5 w-3.5" strokeWidth={1.6} />
                    )}
                    <span>{savingEdit ? 'Saving...' : 'Save edits'}</span>
                  </button>
                </div>
              </div>

              <label htmlFor="doc-parsed-editor" className="mb-1.5 text-[12px] font-medium text-[var(--ink-secondary)]">
                Parsed text preview and manual editor
              </label>
              <textarea
                id="doc-parsed-editor"
                value={editorText}
                onChange={(e) => {
                  setEditorText(e.target.value);
                  setEditorDirty(true);
                }}
                placeholder="Extracted text appears here. You can edit or add details manually."
                className="min-h-[120px] flex-1 resize-none rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 font-mono text-[12px] leading-relaxed text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border)] px-6 py-12 text-center">
              <FileText className="mb-3 h-6 w-6 text-[var(--ink-muted)]" strokeWidth={1.5} />
              <p className="text-[13px] font-medium text-[var(--ink)]">No document selected</p>
              <p className="mt-1 max-w-xs text-[12px] text-[var(--ink-muted)]">
                Upload a resume, job description, or reference file on the left to inspect and edit its parsed text.
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Paste Text Modal */}
      {pasteOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setPasteOpen(false);
          }}
        >
          <div
            ref={pasteModalRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="paste-doc-title"
            className="w-full max-w-lg rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 shadow-xl"
          >
            <div className="mb-4 flex items-center justify-between">
              <h2 id="paste-doc-title" className="text-[16px] font-semibold text-[var(--ink)]">
                Paste document text
              </h2>
              <button
                type="button"
                onClick={() => setPasteOpen(false)}
                aria-label="Close modal"
                className="rounded-md p-1.5 text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink)]"
              >
                <X className="h-4 w-4" strokeWidth={1.6} />
              </button>
            </div>

            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="paste-kind" className="mb-1.5 block text-[12px] font-medium text-[var(--ink-secondary)]">
                    Category
                  </label>
                  <select
                    id="paste-kind"
                    value={pasteKind}
                    onChange={(e) => setPasteKind(e.target.value as UploadedDocument['kind'])}
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                  >
                    <option value="resume">Resume</option>
                    <option value="job_description">Job description</option>
                    <option value="reference">Reference doc</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="paste-title" className="mb-1.5 block text-[12px] font-medium text-[var(--ink-secondary)]">
                    Title
                  </label>
                  <input
                    ref={pasteTitleInputRef}
                    id="paste-title"
                    type="text"
                    value={pasteTitle}
                    onChange={(e) => setPasteTitle(e.target.value)}
                    placeholder="e.g. Backend Resume 2026"
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="paste-content" className="mb-1.5 block text-[12px] font-medium text-[var(--ink-secondary)]">
                  Content
                </label>
                <textarea
                  id="paste-content"
                  rows={8}
                  value={pasteContent}
                  onChange={(e) => setPasteContent(e.target.value)}
                  placeholder="Paste plain text or Markdown here..."
                  className="w-full resize-none rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3 font-mono text-[12px] leading-relaxed text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
            </div>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPasteOpen(false)}
                className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2 text-[13px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink)]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleSavePaste()}
                disabled={!pasteContent.trim() || pasteSaving}
                className="inline-flex items-center gap-2 rounded-lg bg-[var(--ink)] px-4 py-2 text-[13px] font-medium text-[var(--bg)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {pasteSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.6} />}
                <span>Save document</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete document"
        description={
          deleteTarget
            ? `Remove "${deleteTarget.name}" from local storage? Existing saved sessions will keep their own transcripts.`
            : ''
        }
        confirmLabel="Delete"
        danger
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setDeleteTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(pendingSwitchId)}
        title="Discard unsaved edits?"
        description={`You have unsaved changes to "${selectedDoc?.name ?? 'this document'}". Switching documents will discard those edits.`}
        confirmLabel="Discard edits"
        tone="danger"
        onConfirm={() => {
          if (pendingSwitchId) {
            setEditorDirty(false);
            setSelectedId(pendingSwitchId);
          }
          setPendingSwitchId(null);
        }}
        onCancel={() => setPendingSwitchId(null)}
      />
    </div>
  );
}
