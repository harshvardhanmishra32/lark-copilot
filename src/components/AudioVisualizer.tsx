import type { AudioSourceStatus } from '../shared/types';

interface AudioVisualizerProps {
  /** Normalized RMS audio level in [0, 1]. */
  level: number;
  /** Real capture status from the audio pipeline. */
  status: AudioSourceStatus;
  /** Number of bars (default 5 for compact toolbar). */
  bars?: number;
  /** Visual height in px (default 14). */
  height?: number;
  /** Preset size alias (`sm` = 12px, `md` = 14px). */
  size?: 'sm' | 'md';
  className?: string;
}

const BAR_WEIGHTS_5 = [0.55, 0.9, 1.0, 0.8, 0.5];

/**
 * Real RMS audio level visualizer.
 * Renders calm flat bars when silent, off, or unavailable — never fakes motion.
 */
export function AudioVisualizer({
  level,
  status,
  bars = 5,
  height,
  size,
  className = '',
}: AudioVisualizerProps) {
  const resolvedHeight = height ?? (size === 'sm' ? 12 : 14);
  const clamped = Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0;
  const isError =
    status === 'error' ||
    status === 'permission-required' ||
    status === 'unavailable' ||
    status === 'disconnected';
  const isLiveSignal = status === 'active' && clamped > 0.015;

  const barColor = isError
    ? 'var(--err)'
    : isLiveSignal
      ? 'var(--accent)'
      : status === 'starting'
        ? 'var(--warn)'
        : 'var(--ink-muted)';

  return (
    <span
      className={`inline-flex items-center gap-[2px] ${className}`}
      style={{ height: resolvedHeight }}
      aria-hidden="true"
    >
      {Array.from({ length: bars }, (_, idx) => {
        const weight =
          bars === 5
            ? BAR_WEIGHTS_5[idx]
            : 0.45 + 0.55 * Math.sin(((idx + 0.5) / bars) * Math.PI);
        const minBar = 2;
        const barH = isLiveSignal
          ? Math.max(minBar, Math.round(minBar + (resolvedHeight - minBar) * Math.min(1, clamped * 1.45 * weight)))
          : status === 'silence' || status === 'active'
            ? 3
            : minBar;
        return (
          <span
            key={idx}
            className="w-[2px] rounded-[1px] transition-[height,background-color] duration-75"
            style={{
              height: `${barH}px`,
              backgroundColor: barColor,
              opacity: isLiveSignal ? 1 : status === 'off' ? 0.45 : 0.72,
            }}
          />
        );
      })}
    </span>
  );
}
