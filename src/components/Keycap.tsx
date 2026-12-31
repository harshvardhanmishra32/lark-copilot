interface KeycapProps {
  children: string;
  className?: string;
}

/**
 * Flat graphite/paper keyboard shortcut cap.
 * Signature visual detail for Lark Copilot.
 */
export function Keycap({ children, className = '' }: KeycapProps) {
  if (!children) return null;
  return (
    <kbd
      className={`inline-flex items-center justify-center rounded-[4px] border border-[var(--keycap-border)] bg-[var(--keycap-bg)] px-1.5 py-[1px] font-mono text-[11px] font-medium leading-[15px] text-[var(--keycap-ink)] tabular-nums select-none ${className}`}
    >
      {children}
    </kbd>
  );
}
