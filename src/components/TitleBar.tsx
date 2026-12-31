import {
  Minus,
  Monitor,
  Moon,
  PanelTop,
  Shield,
  ShieldOff,
  Square,
  Sun,
  X,
} from 'lucide-react';
import type { ThemeMode } from '../shared/types';

interface TitleBarProps {
  isDesktop: boolean;
  platform: string;
  theme: ThemeMode;
  onChangeTheme: (next: ThemeMode) => void;
  nativeContentProtection: boolean;
  onTogglePrivacy: () => void;
  overlayOpen: boolean;
  onToggleOverlay: () => void;
  activeSessionTitle?: string;
}

const NEXT_THEME: Record<ThemeMode, ThemeMode> = {
  system: 'dark',
  dark: 'light',
  light: 'system',
};

const THEME_LABEL: Record<ThemeMode, string> = {
  system: 'System',
  dark: 'Dark',
  light: 'Light',
};

export function TitleBar({
  isDesktop,
  platform,
  theme,
  onChangeTheme,
  nativeContentProtection,
  onTogglePrivacy,
  overlayOpen,
  onToggleOverlay,
  activeSessionTitle,
}: TitleBarProps) {
  const isMac = platform.toLowerCase().includes('darwin') || platform.toLowerCase().includes('mac');

  const shieldLabel = !isDesktop
    ? 'Web Mode'
    : nativeContentProtection
      ? 'Protected (Requested)'
      : 'Standard';

  const shieldTitle = !isDesktop
    ? 'Browser preview does not support OS screen-capture exclusion.'
    : nativeContentProtection
      ? 'OS screen-capture exclusion requested via setContentProtection(true). Behavior varies by OS/capture API. Click to switch to Standard.'
      : 'Screen-capture exclusion is off. Click to request protection.';

  const ThemeIcon = theme === 'dark' ? Moon : theme === 'light' ? Sun : Monitor;

  return (
    <header
      className={`drag-region flex h-10 shrink-0 items-center justify-between border-b border-[var(--border)] bg-[var(--surface)] ${
        isDesktop && isMac ? 'pl-[76px] pr-3' : 'px-3'
      }`}
    >
      {/* Left: Flat wordmark + active session context */}
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex shrink-0 items-center gap-2">
          <span
            className="h-2 w-2 rounded-[2px] bg-[var(--accent)]"
            aria-hidden="true"
          />
          <span className="text-[13px] font-semibold text-[var(--ink)]">Lark</span>
        </div>
        {activeSessionTitle && (
          <>
            <span className="text-[var(--border-strong)]" aria-hidden="true">
              /
            </span>
            <span className="truncate text-[12px] text-[var(--ink-secondary)]">
              {activeSessionTitle}
            </span>
          </>
        )}
      </div>

      {/* Right: Honest privacy indicator, Theme, Overlay, Windows controls */}
      <div className="no-drag flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={onTogglePrivacy}
          disabled={!isDesktop}
          title={shieldTitle}
          aria-label={`Privacy mode: ${shieldLabel}`}
          className={`inline-flex h-7 items-center gap-1.5 rounded-[6px] border px-2 text-[11px] font-medium transition-colors ${
            !isDesktop
              ? 'cursor-default border-[var(--border)] text-[var(--ink-muted)]'
              : nativeContentProtection
                ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-90'
                : 'border-[var(--border)] bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]'
          }`}
        >
          {nativeContentProtection && isDesktop ? (
            <Shield className="h-3.5 w-3.5" strokeWidth={1.6} />
          ) : (
            <ShieldOff className="h-3.5 w-3.5" strokeWidth={1.6} />
          )}
          <span>{shieldLabel}</span>
        </button>

        <button
          type="button"
          onClick={() => onChangeTheme(NEXT_THEME[theme])}
          title={`Theme: ${THEME_LABEL[theme]} (click to switch to ${THEME_LABEL[NEXT_THEME[theme]]})`}
          aria-label={`Switch theme (current: ${THEME_LABEL[theme]})`}
          className="inline-flex h-7 items-center gap-1.5 rounded-[6px] border border-[var(--border)] px-2 text-[11px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
        >
          <ThemeIcon className="h-3.5 w-3.5" strokeWidth={1.6} />
          <span>{THEME_LABEL[theme]}</span>
        </button>

        {isDesktop && (
          <button
            type="button"
            onClick={onToggleOverlay}
            aria-pressed={overlayOpen}
            title={overlayOpen ? 'Hide floating overlay' : 'Show floating overlay'}
            className={`inline-flex h-7 items-center gap-1.5 rounded-[6px] border px-2 text-[11px] font-medium transition-colors ${
              overlayOpen
                ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-[var(--border)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]'
            }`}
          >
            <PanelTop className="h-3.5 w-3.5" strokeWidth={1.6} />
            <span>Overlay</span>
          </button>
        )}

        {isDesktop && !isMac && (
          <div className="ml-1 flex items-center border-l border-[var(--border)] pl-1">
            <button
              type="button"
              onClick={() => void window.larkDesktop?.minimizeWindow()}
              aria-label="Minimize window"
              className="inline-flex h-7 w-7 items-center justify-center rounded-[5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
            >
              <Minus className="h-3.5 w-3.5" strokeWidth={1.6} />
            </button>
            <button
              type="button"
              onClick={() => void window.larkDesktop?.maximizeWindow()}
              aria-label="Maximize window"
              className="inline-flex h-7 w-7 items-center justify-center rounded-[5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
            >
              <Square className="h-3 w-3" strokeWidth={1.6} />
            </button>
            <button
              type="button"
              onClick={() => void window.larkDesktop?.closeWindow()}
              aria-label="Close window"
              className="inline-flex h-7 w-7 items-center justify-center rounded-[5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--err)] hover:text-[var(--err-ink)]"
            >
              <X className="h-3.5 w-3.5" strokeWidth={1.6} />
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
