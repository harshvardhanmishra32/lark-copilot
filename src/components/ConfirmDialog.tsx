import { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'default' | 'danger';
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone,
  danger,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const effectiveTone = tone ?? (danger ? 'danger' : 'default');
  const titleId = useId();
  const descId = useId();
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const confirmBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    // Focus cancel by default for destructive actions, confirm otherwise
    const target = effectiveTone === 'danger' ? cancelBtnRef.current : confirmBtnRef.current;
    target?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCancelRef.current();
      } else if (e.key === 'Tab') {
        const focusables = [closeBtnRef.current, cancelBtnRef.current, confirmBtnRef.current].filter(
          (el): el is HTMLButtonElement => Boolean(el)
        );
        if (focusables.length < 2) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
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
      window.removeEventListener('keydown', onKeyDown, true);
      previousFocusRef.current?.focus();
    };
  }, [open, effectiveTone]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        className="panel-enter w-full max-w-[420px] rounded-[12px] border border-[var(--border-strong)] bg-[var(--surface)] p-5 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <h2
            id={titleId}
            className="text-[15px] font-semibold leading-5 text-[var(--ink)]"
          >
            {title}
          </h2>
          <button
            type="button"
            onClick={onCancel}
            ref={closeBtnRef}
            aria-label="Close dialog"
            className="rounded-[6px] p-1 text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
          >
            <X className="h-4 w-4" strokeWidth={1.6} />
          </button>
        </div>

        <p
          id={descId}
          className="mt-2 text-[13px] leading-5 text-[var(--ink-secondary)]"
        >
          {description}
        </p>

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            ref={cancelBtnRef}
            type="button"
            onClick={onCancel}
            className="rounded-[8px] border border-[var(--border-strong)] bg-transparent px-3 py-1.5 text-[13px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
          >
            {cancelLabel}
          </button>
          <button
            ref={confirmBtnRef}
            type="button"
            onClick={onConfirm}
            className={
              effectiveTone === 'danger'
                ? 'rounded-[8px] bg-[var(--err)] px-3 py-1.5 text-[13px] font-medium text-[var(--err-ink)] transition-opacity hover:opacity-90'
                : 'rounded-[8px] bg-[var(--accent)] px-3 py-1.5 text-[13px] font-medium text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)]'
            }
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
