import { useChatDraft } from '../hooks/useChatDraft';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Check,
  GripVertical,
  Loader2,
  Maximize2,
  Minimize2,
  MessageSquare,
  Mic,
  MicOff,
  Minus,
  Monitor,
  MoreVertical,
  MousePointerClick,
  Pin,
  Plus,
  RotateCcw,
  Send,
  Shield,
  ShieldOff,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  X,
  ExternalLink,
  LogOut,
  Power,
} from 'lucide-react';
import { AudioVisualizer } from '../components/AudioVisualizer';
import { Keycap } from '../components/Keycap';
import { MarkdownView } from '../components/MarkdownView';
import { useSession } from '../hooks/useSession';
import { formatAcceleratorForDisplay, useShortcuts } from '../hooks/useShortcuts';
import {
  SUPPORTED_LANGUAGES,
  type AnswerMode,
  type AudioSourceStatus,
  type ShortcutId,
} from '../shared/types';

const ANSWER_MODES: Array<{ value: AnswerMode; label: string }> = [
  { value: 'short', label: 'Short' },
  { value: 'bullets', label: 'Bullets' },
  { value: 'detailed', label: 'Detailed' },
  { value: 'coding', label: 'Coding' },
];

const MIN_TOOLBAR_WIDTH = 640;
const MAX_TOOLBAR_WIDTH = 1120;
const DEFAULT_TOOLBAR_WIDTH = 740;
const COMPACT_LABELS_THRESHOLD = 740;
const TRANSCRIPT_CAP = 40;

function formatElapsed(elapsedSeconds: number, timerRunning: boolean, timerStartedAt: number | null): string {
  const extra = timerRunning && timerStartedAt ? Math.max(0, Math.floor((Date.now() - timerStartedAt) / 1000)) : 0;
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

function statusLabel(name: string, status: AudioSourceStatus, detail?: string): string {
  const base: Record<AudioSourceStatus, string> = {
    off: `${name}: Off`,
    starting: `${name}: Starting`,
    active: `${name}: Listening`,
    silence: `${name}: Silence`,
    'permission-required': `${name}: Permission required`,
    unavailable: `${name}: Unavailable`,
    disconnected: `${name}: Disconnected`,
    error: `${name}: Error`,
  };
  return detail ? `${base[status]} — ${detail}` : base[status];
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

export function OverlayWindow() {
  const { snapshot, hydrated, isDesktop, sendCommand } = useSession({ isOverlay: true });
  const rootRef = useRef<HTMLDivElement | null>(null);
  const menuPanelRef = useRef<HTMLDivElement | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const transcriptScrollRef = useRef<HTMLDivElement | null>(null);
  const chatInputRef = useRef<HTMLTextAreaElement | null>(null);
  const prevShowChatRef = useRef(false);
  const draftSessionRef = useRef<string | null | undefined>(undefined);
  const lastStreamIdRef = useRef<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const captureTimerRef = useRef<number | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const lastPushedSizeRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 });
  const resizeRafRef = useRef<number>(0);
  const pendingResizeRef = useRef<{ width: number; height: number } | null>(null);
  const resizeDragRef = useRef<{
    startScreenX: number;
    startScreenY: number;
    startWidth: number;
    startHeight: number;
  } | null>(null);

  const [tick, setTick] = useState(0);
  const [copiedAnswer, setCopiedAnswer] = useState(false);
  const [followStream, setFollowStream] = useState(true);
  const [confirmEndSession, setConfirmEndSession] = useState(false);
  const [isCapturing, setIsCapturing] = useState(false);
  const [localNotice, setLocalNotice] = useState<string | null>(null);
  const [dismissedAudioErrorKey, setDismissedAudioErrorKey] = useState<string | null>(null);

  const showTransientNotice = useCallback((message: string) => {
    setLocalNotice(message);
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setLocalNotice(null), 3200);
  }, []);

  const { chatDraft, setChatDraft } = useChatDraft(snapshot, sendCommand, showTransientNotice);

  // Clean up timers and pending resize rAF on unmount
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (captureTimerRef.current !== null) window.clearTimeout(captureTimerRef.current);
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
      if (resizeRafRef.current) cancelAnimationFrame(resizeRafRef.current);
    };
  }, []);

  // The overlay stays mounted across sessions. Never display a previous draft or
  // leave a pending destructive confirmation armed for a different session.
  useLayoutEffect(() => {
    if (!hydrated || !snapshot || draftSessionRef.current === snapshot.live.sessionId) return;
    draftSessionRef.current = snapshot.live.sessionId;
    setConfirmEndSession(false);
    setLocalNotice(null);
    setDismissedAudioErrorKey(null);
    setCopiedAnswer(false);
    setFollowStream(true);
  }, [hydrated, snapshot]);

  // Reset followStream when a new generation starts
  const activeStreamRequestId = snapshot?.live.streaming?.requestId ?? null;
  useEffect(() => {
    if (activeStreamRequestId && activeStreamRequestId !== lastStreamIdRef.current) {
      setFollowStream(true);
      setIsCapturing(false);
      if (captureTimerRef.current !== null) {
        window.clearTimeout(captureTimerRef.current);
        captureTimerRef.current = null;
      }
    }
    lastStreamIdRef.current = activeStreamRequestId;
  }, [activeStreamRequestId]);

  // Reset destructive confirmation whenever More Menu closes
  const showMenu = Boolean(snapshot?.overlay.showMenu);
  useEffect(() => {
    if (!showMenu) {
      setConfirmEndSession(false);
    }
  }, [showMenu]);

  // Click-outside + unconditional Escape close for More Menu (works even with no active session)
  useEffect(() => {
    if (!showMenu) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (menuPanelRef.current?.contains(target)) return;
      if (menuButtonRef.current?.contains(target)) return;
      void sendCommand({ type: 'overlay:set', patch: { showMenu: false } });
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        void sendCommand({ type: 'overlay:set', patch: { showMenu: false } });
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [showMenu, sendCommand]);

  // Sync theme attribute from authoritative settings
  const themeSetting = snapshot?.app.settings.theme ?? 'system';
  useEffect(() => {
    const apply = () => {
      const resolved =
        themeSetting === 'system'
          ? window.matchMedia('(prefers-color-scheme: dark)').matches
            ? 'dark'
            : 'light'
          : themeSetting;
      document.documentElement.setAttribute('data-theme', resolved);
    };
    apply();
    if (themeSetting === 'system' && typeof window.matchMedia === 'function') {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      mq.addEventListener('change', apply);
      return () => mq.removeEventListener('change', apply);
    }
  }, [themeSetting]);

  // Monotonic timer tick (only while timerRunning)
  const timerRunning = Boolean(snapshot?.live.timerRunning);
  useEffect(() => {
    if (!timerRunning) return;
    const id = window.setInterval(() => setTick((t) => t + 1), 1000);
    return () => window.clearInterval(id);
  }, [timerRunning]);

  // ResizeObserver shrinks/grows native overlay window to fit visible content ONLY
  // (no +2px feedback loop and never feeds back into toolbarWidth)
  useEffect(() => {
    if (!isDesktop || !window.larkDesktop?.setOverlayContentSize) return;
    const el = rootRef.current;
    if (!el) return;
    let rafId = 0;
    const pushSize = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        const rect = el.getBoundingClientRect();
        const w = Math.max(140, Math.ceil(rect.width));
        const h = Math.max(36, Math.ceil(rect.height));
        const prev = lastPushedSizeRef.current;
        if (prev.w === w && prev.h === h) return;
        lastPushedSizeRef.current = { w, h };
        window.larkDesktop?.setOverlayContentSize(w, h);
      });
    };
    pushSize();
    const ro = new ResizeObserver(pushSize);
    ro.observe(el);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [isDesktop, hydrated]);

  // Auto-focus Chat textarea when opened (false -> true) and when window regains focus while open
  const showChat = Boolean(snapshot?.overlay.showChat && !snapshot.overlay.isCollapsed);
  useEffect(() => {
    if (showChat && !prevShowChatRef.current) {
      requestAnimationFrame(() => {
        chatInputRef.current?.focus();
      });
    }
    prevShowChatRef.current = showChat;
  }, [showChat]);

  useEffect(() => {
    if (!showChat) return;
    const handleWindowFocus = () => {
      requestAnimationFrame(() => {
        chatInputRef.current?.focus();
      });
    };
    window.addEventListener('focus', handleWindowFocus);
    return () => window.removeEventListener('focus', handleWindowFocus);
  }, [showChat]);

  // Auto-scroll transcript when enabled or panel reopened/expanded
  const transcriptCount = snapshot?.live.transcript.length ?? 0;
  const interimSysText = snapshot?.live.interimSystem?.text ?? '';
  const interimMicText = snapshot?.live.interimMic?.text ?? '';
  const autoScrollTranscript = snapshot?.overlay.autoScrollTranscript ?? true;
  const showTranscript = Boolean(snapshot?.overlay.showTranscript);
  const isCollapsed = Boolean(snapshot?.overlay.isCollapsed);
  const transcriptExpanded = Boolean(snapshot?.overlay.transcriptExpanded);
  useEffect(() => {
    if (!autoScrollTranscript || !showTranscript || isCollapsed) return;
    const scroller = transcriptScrollRef.current;
    if (!scroller) return;
    scroller.scrollTop = scroller.scrollHeight;
  }, [transcriptCount, interimSysText, interimMicText, autoScrollTranscript, showTranscript, isCollapsed, transcriptExpanded]);

  const handleTranscriptScroll = useCallback(() => {
    const scroller = transcriptScrollRef.current;
    if (!scroller || !snapshot) return;
    const distanceFromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    const nearBottom = distanceFromBottom < 28;
    if (!nearBottom && snapshot.overlay.autoScrollTranscript) {
      void sendCommand({ type: 'overlay:set', patch: { autoScrollTranscript: false } });
    }
  }, [sendCommand, snapshot]);

  // Bottom-right answer panel resize drag (screenX/screenY + rAF throttling)
  const flushResize = useCallback(() => {
    resizeRafRef.current = 0;
    const next = pendingResizeRef.current;
    if (!next) return;
    pendingResizeRef.current = null;
    void sendCommand({
      type: 'overlay:set',
      patch: { overlayWidth: next.width, answerPanelHeight: next.height },
    });
  }, [sendCommand]);

  const handleResizePointerDown = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      if (!snapshot) return;
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      resizeDragRef.current = {
        startScreenX: e.screenX,
        startScreenY: e.screenY,
        startWidth: Math.max(MIN_TOOLBAR_WIDTH, snapshot.overlay.overlayWidth || DEFAULT_TOOLBAR_WIDTH),
        startHeight: snapshot.overlay.answerPanelHeight || 280,
      };
    },
    [snapshot]
  );

  const handleResizePointerMove = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      const drag = resizeDragRef.current;
      if (!drag) return;
      const nextWidth = Math.max(
        MIN_TOOLBAR_WIDTH,
        Math.min(MAX_TOOLBAR_WIDTH, Math.round(drag.startWidth + (e.screenX - drag.startScreenX)))
      );
      const nextHeight = Math.max(
        160,
        Math.min(620, Math.round(drag.startHeight + (e.screenY - drag.startScreenY)))
      );
      pendingResizeRef.current = { width: nextWidth, height: nextHeight };
      if (!resizeRafRef.current) {
        resizeRafRef.current = requestAnimationFrame(flushResize);
      }
    },
    [flushResize]
  );

  const handleResizePointerUp = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      if (resizeDragRef.current) {
        resizeDragRef.current = null;
        if (resizeRafRef.current) {
          cancelAnimationFrame(resizeRafRef.current);
          flushResize();
        }
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      }
    },
    [flushResize]
  );

  // Shortcut map lookup helper
  const shortcutById = useMemo(() => {
    const map = new Map<ShortcutId, string>();
    const platform = snapshot?.overlay.platform;
    for (const s of snapshot?.app.settings.shortcuts ?? []) {
      if (s.enabled && s.accelerator) {
        map.set(s.id, formatAcceleratorForDisplay(s.accelerator, platform));
      }
    }
    return map;
  }, [snapshot?.app.settings.shortcuts, snapshot?.overlay.platform]);

  const navigatePrevAnswer = useCallback(() => {
    if (!snapshot) return;
    const total = snapshot.live.qaList.length;
    if (total === 0) return;
    const safeIdx = Math.max(0, Math.min(total - 1, snapshot.overlay.activeAnswerIndex));
    if (snapshot.live.streaming && followStream) {
      setFollowStream(false);
      void sendCommand({ type: 'answers:navigate', index: total - 1 });
    } else if (safeIdx > 0) {
      setFollowStream(false);
      void sendCommand({ type: 'answers:navigate', index: safeIdx - 1 });
    }
  }, [followStream, sendCommand, snapshot]);

  const navigateNextAnswer = useCallback(() => {
    if (!snapshot) return;
    const total = snapshot.live.qaList.length;
    if (total === 0) return;
    const safeIdx = Math.max(0, Math.min(total - 1, snapshot.overlay.activeAnswerIndex));
    if (snapshot.live.streaming && followStream) return;
    if (safeIdx < total - 1) {
      void sendCommand({ type: 'answers:navigate', index: safeIdx + 1 });
    } else if (snapshot.live.streaming) {
      setFollowStream(true);
    }
  }, [followStream, sendCommand, snapshot]);

  // Mount useShortcuts cleanly inside Overlay
  const shortcutHandlers = useMemo<Partial<Record<ShortcutId, () => void>>>(() => {
    if (!snapshot) return {};
    return {
      aiAnswer: () => {
        if (snapshot.live.streaming) {
          void sendCommand({ type: 'live:request', action: 'cancelGeneration' });
        } else {
          void sendCommand({ type: 'overlay:set', patch: { showAnswers: true } });
          void sendCommand({ type: 'live:request', action: 'aiAnswer' });
        }
      },
      analyzeScreen: () => {
        void sendCommand({ type: 'overlay:set', patch: { showAnswers: true } });
        void sendCommand({ type: 'live:request', action: 'analyzeScreen' });
      },
      cancelGeneration: () => {
        if (snapshot.overlay.showMenu) {
          void sendCommand({ type: 'overlay:set', patch: { showMenu: false } });
        } else if (snapshot.live.streaming) {
          void sendCommand({ type: 'live:request', action: 'cancelGeneration' });
        } else if (snapshot.overlay.showChat) {
          void sendCommand({ type: 'overlay:set', patch: { showChat: false } });
        }
      },
      prevAnswer: navigatePrevAnswer,
      nextAnswer: navigateNextAnswer,
      clearAnswers: () => void sendCommand({ type: 'answers:clear' }),
      clearTranscript: () => void sendCommand({ type: 'transcript:clear' }),
      toggleMic: () => void sendCommand({ type: 'live:request', action: 'toggleMic' }),
      toggleSystemAudio: () => void sendCommand({ type: 'live:request', action: 'toggleSystemAudio' }),
      toggleAutoAnswer: () => void sendCommand({ type: 'live:request', action: 'toggleAutoAnswer' }),
      toggleTranscript: () =>
        void sendCommand({
          type: 'overlay:set',
          patch: { showTranscript: !snapshot.overlay.showTranscript },
        }),
      openChat: () =>
        void sendCommand({
          type: 'overlay:set',
          patch: { showChat: !snapshot.overlay.showChat, isCollapsed: false },
        }),
      toggleClickThrough: () => void sendCommand({ type: 'privacy:toggleClickThrough' }),
      togglePrivateMode: () => void sendCommand({ type: 'privacy:togglePrivate' }),
      moveOverlayUp: () => void sendCommand({ type: 'overlay:move', dx: 0, dy: -28 }),
      moveOverlayDown: () => void sendCommand({ type: 'overlay:move', dx: 0, dy: 28 }),
      moveOverlayLeft: () => void sendCommand({ type: 'overlay:move', dx: -28, dy: 0 }),
      moveOverlayRight: () => void sendCommand({ type: 'overlay:move', dx: 28, dy: 0 }),
    };
  }, [navigateNextAnswer, navigatePrevAnswer, snapshot, sendCommand]);

  useShortcuts(snapshot?.app.settings.shortcuts ?? [], shortcutHandlers, {
    isSessionActive: Boolean(snapshot?.live.sessionId),
  });

  if (!hydrated || !snapshot) {
    return null;
  }

  const { app, live, overlay, audio, displays } = snapshot;
  const { settings } = app;
  const isStreaming = Boolean(live.streaming);
  const qaList = live.qaList;
  const totalAnswers = qaList.length;
  const safeAnswerIdx =
    totalAnswers === 0 ? -1 : Math.max(0, Math.min(totalAnswers - 1, overlay.activeAnswerIndex));
  const viewedQA = safeAnswerIdx >= 0 ? qaList[safeAnswerIdx] : null;
  const showingStream = isStreaming && (followStream || totalAnswers === 0 || !viewedQA);

  const isSystemOn = audio.system === 'active' || audio.system === 'silence' || audio.system === 'starting';
  const isMicOn = audio.mic === 'active' || audio.mic === 'silence' || audio.mic === 'starting';
  const combinedLevel = Math.max(isSystemOn ? audio.systemLevel : 0, isMicOn ? audio.micLevel : 0);
  const isAudioError = (s: AudioSourceStatus) =>
    s === 'error' || s === 'permission-required' || s === 'unavailable' || s === 'disconnected';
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

  void tick;
  const elapsedStr = formatElapsed(live.elapsedSeconds, live.timerRunning, live.timerStartedAt);
  const glassAlpha = Math.max(0.25, Math.min(1, settings.backgroundOpacity));
  const fontScale = Math.max(0.85, Math.min(1.35, settings.overlayFontScale));
  const toolbarScale = Math.max(0.9, Math.min(1.2, settings.overlayToolbarScale || 1));
  const glassStyle = {
    backgroundColor: `rgba(var(--glass-rgb), ${glassAlpha})`,
  };
  const workArea = displays.find((display) => display.id === overlay.activeDisplayId)?.workArea;
  // The native window is limited to the display work area and 1000 logical
  // pixels high. Scroll excess panels here instead of clipping them at that edge.
  const maxHeight = Math.floor(Math.min(1000, workArea?.height ?? 1000) / toolbarScale);
  const maxWidth = Math.floor((workArea?.width ?? 1400) / toolbarScale);
  const toolbarWidth = Math.min(maxWidth, Math.max(
    MIN_TOOLBAR_WIDTH,
    Math.min(MAX_TOOLBAR_WIDTH, overlay.overlayWidth || DEFAULT_TOOLBAR_WIDTH)
  ));
  const compactLabels = toolbarWidth < COMPACT_LABELS_THRESHOLD;
  const currentAnswerLang = live.config?.answerLanguage ?? settings.answerLanguage;
  const currentAnswerMode: AnswerMode = live.config?.answerMode ?? settings.answerMode;
  const recoveryBinding = snapshot.shortcuts.registered.toggleClickThrough;
  const recoveryShortcut = recoveryBinding && formatAcceleratorForDisplay(recoveryBinding, overlay.platform);
  const canEndOrExit = live.status === 'active' || live.status === 'paused';
  const copyText = showingStream ? live.streaming?.answer ?? '' : viewedQA?.answer ?? '';

  const audioErrorDetail = isAudioError(audio.system)
    ? audio.systemMessage || statusLabel('System audio', audio.system)
    : isAudioError(audio.mic)
      ? audio.micMessage || statusLabel('Microphone', audio.mic)
      : null;
  const audioErrorKey = audioErrorDetail ? `${audio.system}:${audio.mic}:${audioErrorDetail}` : null;
  const showAnswerPanel = overlay.showAnswers && (Boolean(viewedQA) || isStreaming || live.queuedQuestions.length > 0 || Boolean(live.lastError));
  const stripErrorText =
    localNotice ??
    (audioErrorDetail && audioErrorKey !== dismissedAudioErrorKey ? audioErrorDetail : null) ??
    (!showAnswerPanel && live.lastError ? live.lastError : null);

  const copyCurrentAnswer = async () => {
    if (!copyText.trim()) return;
    try {
      await navigator.clipboard.writeText(copyText);
      setCopiedAnswer(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedAnswer(false), 1500);
    } catch {
      showTransientNotice('Clipboard unavailable — unable to copy answer.');
    }
  };

  const handleChatSubmit = async () => {
    const trimmed = chatDraft.trim();
    if (!trimmed) return;
    if (!live.sessionId || live.status !== 'active') {
      showTransientNotice('Create or activate a session in Studio before chatting.');
      return;
    }
    const ack = await sendCommand({
      type: 'live:request',
      action: 'chatSubmit',
      payload: { text: trimmed },
    }).catch(() => ({ ok: false, error: 'Could not submit prompt.' }));
    if (draftSessionRef.current !== live.sessionId) return;
    if (!ack.ok) {
      showTransientNotice(ack.error || 'Could not submit prompt.');
      return;
    }
    setFollowStream(true);
  };

  const handleScreenAnalyze = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (isCapturing || isStreaming) return;
    setIsCapturing(true);
    setFollowStream(true);
    void sendCommand({ type: 'overlay:set', patch: { showAnswers: true } });
    void sendCommand({ type: 'live:request', action: 'analyzeScreen' });
    if (captureTimerRef.current !== null) window.clearTimeout(captureTimerRef.current);
    captureTimerRef.current = window.setTimeout(() => setIsCapturing(false), 1200);
  };

  const handleAnswerLanguageChange = (nextLang: string) => {
    void sendCommand({ type: 'settings:update', patch: { answerLanguage: nextLang } });
    if (live.sessionId && live.config) {
      void sendCommand({
        type: 'session:updateMeta',
        sessionId: live.sessionId,
        patch: { config: { ...live.config, answerLanguage: nextLang } },
      });
    }
  };

  const handleAnswerModeChange = (nextMode: AnswerMode) => {
    void sendCommand({ type: 'settings:update', patch: { answerMode: nextMode } });
    if (live.sessionId && live.config) {
      void sendCommand({
        type: 'session:updateMeta',
        sessionId: live.sessionId,
        patch: { config: { ...live.config, answerMode: nextMode } },
      });
    }
  };

  // Collapsed pill state
  if (overlay.isCollapsed) {
    return (
      <div ref={rootRef} style={{ zoom: toolbarScale }} className="inline-flex p-[1px]">
        <div
          style={glassStyle}
          className="overlay-glass flex h-9 items-center gap-2.5 rounded-full border border-[var(--glass-divider)] px-3 text-[var(--ink)]"
        >
          <div className="drag-region flex cursor-grab items-center gap-2 active:cursor-grabbing">
            <GripVertical className="h-3.5 w-3.5 text-[var(--ink-muted)]" strokeWidth={1.6} />
            <span
              className={`h-2 w-2 rounded-full ${
                combinedStatus === 'active' || isStreaming ? 'live-dot' : ''
              }`}
              style={{
                backgroundColor:
                  combinedStatus === 'active' || isStreaming
                    ? 'var(--accent)'
                    : 'var(--ink-muted)',
              }}
              aria-hidden="true"
            />
            <span className="text-[12px] font-semibold">Lark</span>
            <span className="font-mono text-[11px] text-[var(--ink-secondary)] tabular-nums">
              {elapsedStr}
            </span>
          </div>
          <button
            type="button"
            onClick={() => void sendCommand({ type: 'overlay:toggleCollapse' })}
            aria-label="Expand overlay"
            title="Expand overlay"
            className="no-drag inline-flex h-6 w-6 items-center justify-center rounded-full text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
          >
            <ChevronDown className="h-3.5 w-3.5" strokeWidth={1.7} />
          </button>
        </div>
      </div>
    );
  }

  const hasTranscriptItems =
    live.transcript.length > 0 || Boolean(live.interimSystem?.text) || Boolean(live.interimMic?.text);
  const transcriptTruncated = live.transcript.length > TRANSCRIPT_CAP;

  return (
    <div
      ref={rootRef}
      style={{ width: toolbarWidth, maxHeight, zoom: toolbarScale }}
      className="flex flex-col gap-2 overflow-auto p-[1px] text-[var(--ink)] [&>*]:shrink-0"
    >
      {/* Compact Horizontal Floating Toolbar (~44px high) */}
      <div
        style={glassStyle}
        role="toolbar"
        aria-label="Lark Copilot overlay controls"
        className="overlay-glass no-drag sticky top-0 z-10 flex h-11 items-center gap-1 rounded-[12px] border border-[var(--glass-divider)] px-2"
      >
        {/* Wave button -> toggles Transcript panel */}
        <button
          type="button"
          onClick={() =>
            void sendCommand({
              type: 'overlay:set',
              patch: { showTranscript: !overlay.showTranscript },
            })
          }
          aria-pressed={overlay.showTranscript}
          aria-label="Toggle live transcript"
          title={`Transcript ${shortcutById.get('toggleTranscript') ? `(${shortcutById.get('toggleTranscript')})` : ''}`}
          className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[8px] px-2 transition-colors ${
            overlay.showTranscript
              ? 'bg-[var(--surface-raised)] text-[var(--ink)]'
              : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]'
          }`}
        >
          <AudioVisualizer level={combinedLevel} status={combinedStatus} bars={5} height={14} />
        </button>

        <span className="h-5 w-px shrink-0 bg-[var(--glass-divider)]" aria-hidden="true" />

        {/* System Audio toggle */}
        <button
          type="button"
          onClick={() => void sendCommand({ type: 'live:request', action: 'toggleSystemAudio' })}
          aria-pressed={isSystemOn}
          disabled={live.status !== 'active'}
          aria-label={statusLabel('System audio', audio.system, audio.systemMessage)}
          title={`${statusLabel('System audio', audio.system, audio.systemMessage)}${
            shortcutById.get('toggleSystemAudio') ? ` (${shortcutById.get('toggleSystemAudio')})` : ''
          }`}
          className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[8px] px-2 text-[12px] font-medium transition-colors ${
            isSystemOn
              ? 'bg-[var(--surface-raised)] text-[var(--ink)]'
              : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]'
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
          {!compactLabels && <span>System</span>}
        </button>

        {/* Microphone toggle */}
        <button
          type="button"
          onClick={() => void sendCommand({ type: 'live:request', action: 'toggleMic' })}
          aria-pressed={isMicOn}
          disabled={live.status !== 'active'}
          aria-label={statusLabel('Microphone', audio.mic, audio.micMessage)}
          title={`${statusLabel('Microphone', audio.mic, audio.micMessage)}${
            shortcutById.get('toggleMic') ? ` (${shortcutById.get('toggleMic')})` : ''
          }`}
          className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[8px] px-2 text-[12px] font-medium transition-colors ${
            isMicOn
              ? 'bg-[var(--surface-raised)] text-[var(--ink)]'
              : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]'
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
          {!compactLabels && <span>Mic</span>}
        </button>

        <span className="h-5 w-px shrink-0 bg-[var(--glass-divider)]" aria-hidden="true" />

        {/* AI Answer / Stop */}
        {isStreaming ? (
          <button
            type="button"
            onClick={() => void sendCommand({ type: 'live:request', action: 'cancelGeneration' })}
            aria-label="Stop generating answer"
            title={`Stop generation (${shortcutById.get('cancelGeneration') || 'Esc'})`}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[8px] border border-[var(--err-border)] bg-[var(--err-soft)] px-2.5 text-[12px] font-medium text-[var(--err)] transition-colors hover:opacity-90"
          >
            <Square className="h-3 w-3 fill-current" strokeWidth={1.6} />
            <span>Stop</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => {
              setFollowStream(true);
              void sendCommand({ type: 'overlay:set', patch: { showAnswers: true } });
              void sendCommand({ type: 'live:request', action: 'aiAnswer' });
            }}
            disabled={live.status !== 'active'}
          aria-label="Generate AI answer"
            title={`AI Answer${shortcutById.get('aiAnswer') ? ` (${shortcutById.get('aiAnswer')})` : ''}`}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[8px] bg-[var(--accent)] px-2.5 text-[12px] font-medium text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)]"
          >
            <span>AI Answer</span>
          </button>
        )}

        {/* Analyze Screen */}
        <button
          type="button"
          onClick={handleScreenAnalyze}
          disabled={isCapturing || isStreaming || live.status !== 'active'}
          aria-label="Analyze screen"
          title={`Analyze screen${
            shortcutById.get('analyzeScreen') ? ` (${shortcutById.get('analyzeScreen')})` : ''
          }`}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[8px] px-2 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)] disabled:opacity-50"
        >
          {isCapturing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.6} />
          ) : (
            <Camera className="h-3.5 w-3.5" strokeWidth={1.6} />
          )}
          {!compactLabels && <span>Screen</span>}
        </button>

        {/* Chat toggle */}
        <button
          type="button"
          onClick={() =>
            void sendCommand({ type: 'overlay:set', patch: { showChat: !overlay.showChat } })
          }
          aria-pressed={overlay.showChat}
          aria-label="Toggle chat input"
          title={`Chat${shortcutById.get('openChat') ? ` (${shortcutById.get('openChat')})` : ''}`}
          className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[8px] px-2 text-[12px] font-medium transition-colors ${
            overlay.showChat
              ? 'bg-[var(--surface-raised)] text-[var(--ink)]'
              : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]'
          }`}
        >
          <MessageSquare className="h-3.5 w-3.5" strokeWidth={1.6} />
          {!compactLabels && <span>Chat</span>}
        </button>

        {/* Spacer */}
        <div className="min-w-2 flex-1" />

        {/* Monotonic elapsed timer */}
        <span
          title={live.timerRunning ? 'Session elapsed time' : 'Timer paused'}
          className="shrink-0 px-1.5 font-mono text-[12px] font-medium text-[var(--ink-secondary)] tabular-nums"
        >
          {elapsedStr}
        </span>

        {canEndOrExit && (
          <button type="button" aria-label="Stop session" title="End session…"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] text-[var(--err)] hover:bg-[var(--err-soft)]"
            onClick={() => {
              setConfirmEndSession(true);
              void sendCommand({ type: 'overlay:set', patch: { showMenu: true } });
            }}>
            <Square className="h-3 w-3" fill="currentColor" />
          </button>
        )}

        {/* More Menu */}
        <button
          ref={menuButtonRef}
          type="button"
          onClick={() =>
            void sendCommand({ type: 'overlay:set', patch: { showMenu: !overlay.showMenu } })
          }
          aria-expanded={overlay.showMenu}
          aria-label="Overlay options menu"
          title="More options"
          className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] transition-colors ${
            overlay.showMenu
              ? 'bg-[var(--surface-raised)] text-[var(--ink)]'
              : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]'
          }`}
        >
          <MoreVertical className="h-4 w-4" strokeWidth={1.6} />
        </button>

        {/* Dedicated Drag Handle */}
        <div
          title="Drag to move overlay"
          aria-label="Drag handle"
          className="drag-region inline-flex h-8 w-6 shrink-0 cursor-grab items-center justify-center rounded-[6px] text-[var(--ink-muted)] hover:text-[var(--ink)] active:cursor-grabbing"
        >
          <GripVertical className="h-3.5 w-3.5" strokeWidth={1.6} />
        </div>

        {/* Collapse pill button */}
        <button
          type="button"
          onClick={() => void sendCommand({ type: 'overlay:toggleCollapse' })}
          aria-label="Collapse overlay to pill"
          title="Collapse"
          className="inline-flex h-8 w-7 shrink-0 items-center justify-center rounded-[8px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
        >
          <ChevronUp className="h-4 w-4" strokeWidth={1.6} />
        </button>
      </div>

      {!overlay.showAnswers && (viewedQA || isStreaming || live.lastError) && (
        <button
          type="button"
          style={glassStyle}
          aria-label="Show answer panel"
          onClick={() => void sendCommand({ type: 'overlay:set', patch: { showAnswers: true } })}
          className="overlay-glass inline-flex h-8 items-center justify-center gap-1 rounded-lg text-xs text-[var(--ink)]"
        >
          <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Show answer panel</span>
        </button>
      )}

      {/* Click-through hint notice */}
      {overlay.clickThrough && (
        <div
          style={glassStyle}
          className="overlay-glass flex items-center justify-between rounded-[8px] border border-[var(--warn-border)] px-3 py-1.5 text-[11px] text-[var(--warn)]"
        >
          <span>Click-through is active. Recover from the tray menu{recoveryShortcut ? ' or press' : '.'}</span>
          {recoveryShortcut && <Keycap>{recoveryShortcut}</Keycap>}
        </div>
      )}

      {/* Transient inline audio/AI status strip */}
      {stripErrorText && (
        <div
          role="status"
          aria-live="polite"
          style={glassStyle}
          className="overlay-glass flex items-center justify-between gap-2 rounded-[8px] border border-[var(--err-border)] bg-[var(--err-soft)] px-3 py-1.5 text-[11px] text-[var(--err)]"
        >
          <span className="min-w-0 truncate">{stripErrorText}</span>
          <button
            type="button"
            onClick={() => {
              if (localNotice) {
                setLocalNotice(null);
              } else if (audioErrorKey && audioErrorKey !== dismissedAudioErrorKey) {
                setDismissedAudioErrorKey(audioErrorKey);
              } else {
                void sendCommand({ type: 'error:clear' });
              }
            }}
            aria-label="Dismiss notice"
            className="shrink-0 rounded-[4px] p-0.5 text-[var(--err)] opacity-80 transition-opacity hover:opacity-100"
          >
            <X className="h-3 w-3" strokeWidth={1.7} />
          </button>
        </div>
      )}

      {/* More Menu Panel (compact anchored wrapper so empty left area stays click-through) */}
      {overlay.showMenu && (
        <div className="pointer-events-none flex justify-end">
          <div
            ref={menuPanelRef}
            style={glassStyle}
            role="dialog"
            aria-label="Overlay options"
            className="overlay-glass panel-enter pointer-events-auto w-[312px] rounded-[12px] border border-[var(--glass-divider)] p-3 text-[12px]"
          >
            <div className="mb-2 flex items-center justify-between">
              <span className="font-medium text-[var(--ink)]">Overlay controls</span>
              <button
                type="button"
                onClick={() => void sendCommand({ type: 'overlay:set', patch: { showMenu: false } })}
                aria-label="Close options menu"
                className="rounded-[5px] p-1 text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
              >
                <X className="h-3.5 w-3.5" strokeWidth={1.6} />
              </button>
            </div>

            {/* Display selector */}
            {displays.length > 0 && (
              <div className="mb-2.5 flex flex-col gap-1.5">
                <div className="flex items-center justify-between text-[11px] text-[var(--ink-secondary)]">
                  <span className="inline-flex items-center gap-1.5">
                    <Monitor className="h-3.5 w-3.5" strokeWidth={1.6} />
                    Display
                  </span>
                  {displays.length > 1 && (
                    <button
                      type="button"
                      onClick={() => void sendCommand({ type: 'overlay:nextDisplay' })}
                      className="rounded-[4px] px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]"
                    >
                      Next display
                    </button>
                  )}
                </div>
                <select
                  value={overlay.activeDisplayId}
                  onChange={(e) =>
                    void sendCommand({ type: 'overlay:selectDisplay', displayId: e.target.value })
                  }
                  aria-label="Select overlay display"
                  className="h-7 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface-raised)] px-2 text-[12px] text-[var(--ink)]"
                >
                  {displays.map((d) => (
                    <option
                      key={d.id}
                      value={d.id}
                      className="bg-[var(--surface-raised)] text-[var(--ink)]"
                    >
                      {d.label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Font size, Opacity, Answer mode & language */}
            <div className="mb-2.5 space-y-2 border-y border-[var(--glass-divider)] py-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[12px] text-[var(--ink-secondary)]">Text size</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      void sendCommand({
                        type: 'settings:update',
                        patch: { overlayFontScale: Math.max(0.85, Number((fontScale - 0.05).toFixed(2))) },
                      })
                    }
                    aria-label="Decrease overlay font size"
                    className="inline-flex h-6 w-6 items-center justify-center rounded-[5px] border border-[var(--border-strong)] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
                  >
                    <Minus className="h-3 w-3" strokeWidth={1.6} />
                  </button>
                  <span className="w-10 text-center font-mono text-[11px] text-[var(--ink)] tabular-nums">
                    {Math.round(fontScale * 100)}%
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      void sendCommand({
                        type: 'settings:update',
                        patch: { overlayFontScale: Math.min(1.35, Number((fontScale + 0.05).toFixed(2))) },
                      })
                    }
                    aria-label="Increase overlay font size"
                    className="inline-flex h-6 w-6 items-center justify-center rounded-[5px] border border-[var(--border-strong)] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
                  >
                    <Plus className="h-3 w-3" strokeWidth={1.6} />
                  </button>
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] text-[var(--ink-secondary)]">Glass opacity</span>
                  <span className="font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                    {Math.round(glassAlpha * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.45}
                  max={1}
                  step={0.05}
                  value={glassAlpha}
                  onChange={(e) =>
                    void sendCommand({
                      type: 'settings:update',
                      patch: { backgroundOpacity: Number(e.target.value) },
                    })
                  }
                  aria-label="Glass background opacity"
                  className="lark-slider w-full"
                />
              </div>

              <div className="flex items-center justify-between gap-2 text-[12px]">
                <label htmlFor="overlay-answer-mode" className="text-[var(--ink-secondary)]">
                  Answer mode
                </label>
                <select
                  id="overlay-answer-mode"
                  value={currentAnswerMode}
                  onChange={(e) => handleAnswerModeChange(e.target.value as AnswerMode)}
                  className="h-7 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface-raised)] px-2 text-[12px] text-[var(--ink)]"
                >
                  {ANSWER_MODES.map((mode) => (
                    <option
                      key={mode.value}
                      value={mode.value}
                      className="bg-[var(--surface-raised)] text-[var(--ink)]"
                    >
                      {mode.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center justify-between gap-2 text-[12px]">
                <label htmlFor="overlay-answer-lang" className="text-[var(--ink-secondary)]">
                  Answer language
                </label>
                <select
                  id="overlay-answer-lang"
                  value={currentAnswerLang}
                  onChange={(e) => handleAnswerLanguageChange(e.target.value)}
                  className="h-7 max-w-[152px] rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface-raised)] px-2 text-[12px] text-[var(--ink)]"
                >
                  {SUPPORTED_LANGUAGES.map((lang) => (
                    <option
                      key={lang.code}
                      value={lang.code}
                      className="bg-[var(--surface-raised)] text-[var(--ink)]"
                    >
                      {lang.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Toggles */}
            <div className="space-y-1">
              <button
                type="button"
                disabled={live.status !== 'active'}
                onClick={() => void sendCommand({ type: 'live:request', action: 'toggleAutoAnswer' })}
                aria-pressed={live.config?.autoAnswer ?? settings.autoAnswer}
                className="flex h-8 w-full items-center justify-between rounded-[6px] px-2 text-left transition-colors hover:bg-[var(--surface-hover)]"
              >
                <span className="text-[var(--ink)]">Auto-answer</span>
                <span className="font-mono text-[11px] text-[var(--ink-secondary)]">
                  {(live.config?.autoAnswer ?? settings.autoAnswer) ? 'On' : 'Off'}
                </span>
              </button>

              <button
                type="button"
                onClick={() =>
                  void sendCommand({
                    type: 'settings:update',
                    patch: { alwaysOnTop: !settings.alwaysOnTop },
                  })
                }
                aria-pressed={overlay.alwaysOnTop}
                className="flex h-8 w-full items-center justify-between rounded-[6px] px-2 text-left transition-colors hover:bg-[var(--surface-hover)]"
              >
                <span className="inline-flex items-center gap-2 text-[var(--ink)]">
                  <Pin className="h-3.5 w-3.5 text-[var(--ink-muted)]" strokeWidth={1.6} />
                  Always on top
                </span>
                <span className="font-mono text-[11px] text-[var(--ink-secondary)]">
                  {overlay.alwaysOnTop ? 'Pinned' : 'Off'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  void sendCommand({ type: 'privacy:toggleClickThrough' });
                  void sendCommand({ type: 'overlay:set', patch: { showMenu: false } });
                }}
                aria-pressed={overlay.clickThrough}
                title={recoveryShortcut ? `Recover click-through using ${recoveryShortcut} or tray menu` : 'Recover click-through from the tray menu'}
                className="flex h-8 w-full items-center justify-between rounded-[6px] px-2 text-left transition-colors hover:bg-[var(--surface-hover)]"
              >
                <span className="inline-flex items-center gap-2 text-[var(--ink)]">
                  <MousePointerClick className="h-3.5 w-3.5 text-[var(--ink-muted)]" strokeWidth={1.6} />
                  Click-through
                </span>
                <span className="inline-flex items-center gap-1.5">
                  {recoveryShortcut && <Keycap>{recoveryShortcut}</Keycap>}
                  <span className="font-mono text-[11px] text-[var(--ink-secondary)]">
                    {overlay.clickThrough ? 'On' : 'Off'}
                  </span>
                </span>
              </button>

              <button
                type="button"
                onClick={() => void sendCommand({ type: 'privacy:togglePrivate' })}
                disabled={!isDesktop}
                aria-pressed={overlay.nativeContentProtection}
                className="flex h-8 w-full items-center justify-between rounded-[6px] px-2 text-left transition-colors hover:bg-[var(--surface-hover)] disabled:opacity-50"
              >
                <span className="inline-flex items-center gap-2 text-[var(--ink)]">
                  {overlay.nativeContentProtection ? (
                    <Shield className="h-3.5 w-3.5 text-[var(--accent)]" strokeWidth={1.6} />
                  ) : (
                    <ShieldOff className="h-3.5 w-3.5 text-[var(--ink-muted)]" strokeWidth={1.6} />
                  )}
                  Capture protection
                </span>
                <span className="font-mono text-[11px] text-[var(--ink-secondary)]">
                  {!isDesktop ? 'Web' : overlay.nativeContentProtection ? 'Requested' : 'Off'}
                </span>
              </button>
            </div>

            {/* Actions */}
            <div className="mt-2 space-y-1 border-t border-[var(--glass-divider)] pt-2">
              <button
                type="button"
                onClick={() => {
                  void sendCommand({ type: 'overlay:resetPosition' });
                  void sendCommand({ type: 'overlay:set', patch: { showMenu: false } });
                }}
                className="flex h-8 w-full items-center gap-2 rounded-[6px] px-2 text-left text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
              >
                <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.6} />
                <span>Reset position</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  void sendCommand({ type: 'window:focusMain' });
                  void sendCommand({ type: 'overlay:set', patch: { showMenu: false } });
                }}
                className="flex h-8 w-full items-center gap-2 rounded-[6px] px-2 text-left text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
              >
                <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.6} />
                <span>Open Studio</span>
              </button>
              {canEndOrExit && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      void sendCommand({ type: 'session:exit' });
                      void sendCommand({ type: 'overlay:set', patch: { showMenu: false } });
                    }}
                    className="flex h-8 w-full items-center gap-2 rounded-[6px] px-2 text-left text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
                  >
                    <LogOut className="h-3.5 w-3.5" strokeWidth={1.6} />
                    <span>Exit session</span>
                  </button>
                  {confirmEndSession ? (
                    <div className="flex items-center justify-between gap-2 rounded-[6px] border border-[var(--err-border)] bg-[var(--err-soft)] px-2 py-1.5">
                      <span className="text-[11px] font-medium text-[var(--err)]">
                        End session now?
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setConfirmEndSession(false)}
                          className="rounded-[4px] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmEndSession(false);
                            void sendCommand({ type: 'session:end' });
                            void sendCommand({ type: 'overlay:set', patch: { showMenu: false } });
                          }}
                          className="rounded-[4px] bg-[var(--err)] px-2 py-0.5 text-[11px] font-medium text-white hover:opacity-90"
                        >
                          End
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmEndSession(true)}
                      className="flex h-8 w-full items-center gap-2 rounded-[6px] px-2 text-left text-[var(--err)] transition-colors hover:bg-[var(--err-soft)]"
                    >
                      <Power className="h-3.5 w-3.5" strokeWidth={1.6} />
                      <span>End session</span>
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Independent Transcript Panel */}
      {overlay.showTranscript && (
        <section
          style={glassStyle}
          aria-label="Live transcript panel"
          className="overlay-glass panel-enter flex flex-col overflow-hidden rounded-[12px] border border-[var(--glass-divider)]"
        >
          <div className="flex h-8 shrink-0 items-center justify-between border-b border-[var(--glass-divider)] px-3">
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-medium text-[var(--ink-secondary)]">
                Transcript
              </span>
              {live.transcript.length > 0 && (
                <span className="font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                  {live.transcript.length}
                </span>
              )}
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
                className={`rounded-[5px] px-1.5 py-0.5 text-[11px] font-medium transition-colors ${
                  overlay.autoScrollTranscript
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]'
                }`}
              >
                Auto-scroll
              </button>
                <button
                  type="button"
                  onClick={() =>
                    void sendCommand({
                      type: 'overlay:set',
                      patch: { transcriptExpanded: !overlay.transcriptExpanded },
                    })
                  }
                  aria-label={overlay.transcriptExpanded ? 'Shrink transcript' : 'Expand transcript'}
                  title={overlay.transcriptExpanded ? 'Compact height' : 'Expand height'}
                  className="rounded-[5px] p-1 text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
                >
                  {overlay.transcriptExpanded ? (
                    <Minimize2 className="h-3 w-3" strokeWidth={1.6} />
                  ) : (
                    <Maximize2 className="h-3 w-3" strokeWidth={1.6} />
                  )}
                </button>
                <button
                  type="button"
                  disabled={!hasTranscriptItems}
                  onClick={() => void sendCommand({ type: 'transcript:clear' })}
                  aria-label="Clear transcript"
                  title="Clear transcript"
                  className="rounded-[5px] p-1 text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)] disabled:opacity-35"
                >
                  <Trash2 className="h-3 w-3" strokeWidth={1.6} />
                </button>
              <button
                type="button"
                onClick={() =>
                  void sendCommand({ type: 'overlay:set', patch: { showTranscript: false } })
                }
                aria-label="Hide transcript panel"
                title="Hide (keeps transcript)"
                className="rounded-[5px] p-1 text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
              >
                <X className="h-3.5 w-3.5" strokeWidth={1.6} />
              </button>
            </div>
          </div>

          <div
            ref={transcriptScrollRef}
            onScroll={handleTranscriptScroll}
            style={{
              maxHeight: overlay.transcriptExpanded ? 240 : 108,
              fontSize: `${Math.round(12 * fontScale)}px`,
            }}
            className="overflow-y-auto px-3 py-2 space-y-1.5"
          >
            {!hasTranscriptItems ? (
              <p className="text-[1em] text-[var(--ink-muted)]">
                {isSystemOn || isMicOn
                  ? 'Listening for speech...'
                  : 'Turn on System or Mic audio to capture live speech.'}
              </p>
            ) : (
              <>
                {transcriptTruncated && (
                  <p className="text-[0.85em] text-[var(--ink-muted)]">
                    Showing latest {TRANSCRIPT_CAP} of {live.transcript.length} segments.
                  </p>
                )}
                {live.transcript.slice(-TRANSCRIPT_CAP).map((seg) => (
                  <div key={seg.id} className="flex items-baseline gap-2 leading-[1.45]">
                    <span
                      className={`shrink-0 font-mono text-[11px] font-medium ${
                        seg.source === 'system'
                          ? 'text-[var(--accent)]'
                          : 'text-[var(--ink-muted)]'
                      }`}
                    >
                      {seg.source === 'system' ? 'Sys' : seg.source === 'mic' ? 'Mic' : 'Txt'}
                    </span>
                    <span
                      className={
                        seg.isQuestion ? 'font-medium text-[var(--ink)]' : 'text-[var(--ink-secondary)]'
                      }
                    >
                      {seg.text}
                    </span>
                  </div>
                ))}
                {live.interimSystem?.text && (
                  <div className="flex items-baseline gap-2 leading-[1.45] opacity-75">
                    <span className="shrink-0 font-mono text-[11px] text-[var(--accent)]">Sys</span>
                    <span className="text-[var(--ink-secondary)]">{live.interimSystem.text}</span>
                  </div>
                )}
                {live.interimMic?.text && (
                  <div className="flex items-baseline gap-2 leading-[1.45] opacity-75">
                    <span className="shrink-0 font-mono text-[11px] text-[var(--ink-muted)]">Mic</span>
                    <span className="text-[var(--ink-secondary)]">{live.interimMic.text}</span>
                  </div>
                )}
              </>
            )}
          </div>
        </section>
      )}

      {/* Independent Answer Panel */}
      {showAnswerPanel && (
        <section
          style={glassStyle}
          aria-label="AI answer panel"
          className="overlay-glass panel-enter relative flex flex-col overflow-hidden rounded-[12px] border border-[var(--glass-divider)]"
        >
          <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--glass-divider)] px-3">
            {/* Pager */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={totalAnswers === 0 || (!showingStream && safeAnswerIdx <= 0)}
                onClick={navigatePrevAnswer}
                aria-label="Previous answer"
                className="inline-flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)] disabled:opacity-35"
              >
                <ChevronLeft className="h-3.5 w-3.5" strokeWidth={1.7} />
              </button>
              <span className="font-mono text-[11px] font-medium text-[var(--ink-secondary)] tabular-nums">
                {showingStream && isStreaming
                  ? `Streaming ${totalAnswers + 1} of ${totalAnswers + 1}`
                  : totalAnswers > 0
                    ? `Answer ${safeAnswerIdx + 1} of ${isStreaming ? totalAnswers + 1 : totalAnswers}`
                    : 'Answer'}
              </span>
              <button
                type="button"
                disabled={
                  showingStream ||
                  totalAnswers === 0 ||
                  (!isStreaming && safeAnswerIdx >= totalAnswers - 1)
                }
                onClick={navigateNextAnswer}
                aria-label="Next answer"
                className="inline-flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)] disabled:opacity-35"
              >
                <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.7} />
              </button>

              {(showingStream ? live.streaming?.firstTokenMs : viewedQA?.firstTokenMs ?? viewedQA?.durationMs) !==
                undefined && (
                <span className="ml-2 font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                  {showingStream
                    ? formatTiming(live.streaming?.firstTokenMs)
                    : formatTiming(viewedQA?.firstTokenMs, viewedQA?.durationMs)}
                </span>
              )}
            </div>

            {/* Answer actions */}
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={!copyText.trim()}
                onClick={() => void copyCurrentAnswer()}
                aria-label="Copy answer"
                title="Copy answer"
                className="inline-flex h-6 items-center gap-1 rounded-[5px] px-1.5 text-[11px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)] disabled:opacity-35"
              >
                {copiedAnswer ? (
                  <>
                    <Check className="h-3 w-3 text-[var(--ok)]" strokeWidth={1.7} />
                    <span className="text-[var(--ok)]">Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" strokeWidth={1.6} />
                    <span>Copy</span>
                  </>
                )}
              </button>
              <button
                type="button"
                disabled={totalAnswers === 0 && !live.lastError}
                onClick={() => void sendCommand({ type: 'answers:clear' })}
                aria-label="Clear answers"
                title="Clear answers"
                className="inline-flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)] disabled:opacity-35"
              >
                <Trash2 className="h-3 w-3" strokeWidth={1.6} />
              </button>
              <button
                type="button"
                onClick={() =>
                  void sendCommand({ type: 'overlay:set', patch: { showAnswers: false } })
                }
                aria-label="Hide answer panel"
                title="Hide (keeps answers)"
                className="inline-flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
              >
                <X className="h-3.5 w-3.5" strokeWidth={1.6} />
              </button>
            </div>
          </div>

          <div
            style={{
              maxHeight: Math.max(160, overlay.answerPanelHeight || 280),
              fontSize: `${Math.round(13 * fontScale)}px`,
            }}
            className="overflow-y-auto px-3.5 py-2.5"
          >
            {live.queuedQuestions.length > 0 && (
              <p role="status" className="mb-2 truncate text-[12px] text-[var(--ink-secondary)]">
                Queued ({live.queuedQuestions.length}) · {live.queuedQuestions[0].text}
              </p>
            )}
            {live.lastError && !isStreaming && !viewedQA?.error && (
              <div className="mb-2 flex items-center justify-between gap-3 rounded-[8px] border border-[var(--err-border)] bg-[var(--err-soft)] px-3 py-2 text-[0.92em] text-[var(--err)]">
                <span>{live.lastError}</span>
                <button
                  type="button"
                  disabled={live.status !== 'active'}
                  onClick={() => void sendCommand({ type: 'live:request', action: 'retryLast' })}
                  className="shrink-0 rounded-[5px] border border-[var(--err-border)] px-2 py-0.5 text-[0.85em] font-medium hover:bg-[var(--err)] hover:text-white"
                >
                  Retry
                </button>
              </div>
            )}

            {showingStream && live.streaming ? (
              <div>
                <p className="mb-2 text-[0.92em] font-medium text-[var(--ink-secondary)]">
                  {live.streaming.question}
                </p>
                {live.streaming.answer ? (
                  <MarkdownView content={live.streaming.answer} streaming compact />
                ) : (
                  <div className="flex items-center gap-2 text-[0.92em] text-[var(--ink-muted)]">
                    <span className="live-dot h-2 w-2 rounded-full bg-[var(--accent)]" aria-hidden="true" />
                    <span>{live.streaming.statusText || 'Thinking...'}</span>
                  </div>
                )}
              </div>
            ) : viewedQA ? (
              <div>
                <p className="mb-2 text-[0.92em] font-medium text-[var(--ink-secondary)]">
                  {viewedQA.question}
                </p>
                {viewedQA.error ? (
                  <div className="flex items-center justify-between gap-3 rounded-[8px] border border-[var(--err-border)] bg-[var(--err-soft)] px-3 py-2 text-[0.92em] text-[var(--err)]">
                    <span>{viewedQA.error}</span>
                    <button
                      type="button"
                      disabled={live.status !== 'active'}
                      onClick={() => void sendCommand({ type: 'live:request', action: 'retryLast', payload: {text: viewedQA.id} })}
                      className="shrink-0 rounded-[5px] border border-[var(--err-border)] px-2 py-0.5 text-[0.85em] font-medium hover:bg-[var(--err)] hover:text-white"
                    >
                      Retry
                    </button>
                  </div>
                ) : (
                  <MarkdownView content={viewedQA.answer} compact />
                )}
              </div>
            ) : null}
          </div>

          {/* Bottom-right resize handle */}
          <button
            type="button"
            onPointerDown={handleResizePointerDown}
            onPointerMove={handleResizePointerMove}
            onPointerUp={handleResizePointerUp}
            onPointerCancel={handleResizePointerUp}
            aria-label="Resize overlay width and answer height"
            title="Drag or use arrow keys to resize"
            aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"
            onKeyDown={(e) => {
              const dx = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
              const dy = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
              if ((!dx && !dy) || e.metaKey || e.ctrlKey || e.altKey) return;
              e.preventDefault();
              e.stopPropagation();
              void sendCommand({ type: 'overlay:set', patch: {
                overlayWidth: Math.max(MIN_TOOLBAR_WIDTH, Math.min(MAX_TOOLBAR_WIDTH, toolbarWidth + dx * 16)),
                answerPanelHeight: Math.max(160, Math.min(620, overlay.answerPanelHeight + dy * 16)),
              } });
            }}
            className="absolute right-0.5 bottom-0.5 flex h-4 w-4 cursor-nwse-resize items-end justify-end p-0.5 text-[var(--ink-muted)] hover:text-[var(--ink)]"
          >
            <svg width="8" height="8" viewBox="0 0 8 8" fill="none" aria-hidden="true">
              <path d="M7 1L1 7M7 4.5L4.5 7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
            </svg>
          </button>
        </section>
      )}

      {/* Independent Chat Input Panel */}
      {overlay.showChat && (
        <section
          style={glassStyle}
          aria-label="Manual chat input"
          className="overlay-glass panel-enter flex items-end gap-2 rounded-[12px] border border-[var(--glass-divider)] p-2.5"
        >
          <textarea
            ref={chatInputRef}
            rows={2}
            value={chatDraft}
            onChange={(e) => setChatDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleChatSubmit();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                void sendCommand({ type: 'overlay:set', patch: { showChat: false } });
              }
            }}
            placeholder="Ask a follow-up question (Enter to send, Shift+Enter for newline)"
            aria-label="Chat message"
            className="max-h-28 min-h-[40px] flex-1 resize-none rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-raised)] px-2.5 py-2 text-[13px] leading-[1.45] text-[var(--ink)] placeholder:text-[var(--ink-muted)]"
          />
          <button
            type="button"
            onClick={() => void handleChatSubmit()}
            disabled={live.status !== 'active' || !chatDraft.trim()}
            aria-label="Send chat prompt"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] bg-[var(--accent)] text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-40"
          >
            <Send className="h-4 w-4" strokeWidth={1.7} />
          </button>
          <button
            type="button"
            onClick={() =>
              void sendCommand({ type: 'overlay:set', patch: { showChat: false } })
            }
            aria-label="Close chat panel"
            className="inline-flex h-9 w-8 shrink-0 items-center justify-center rounded-[8px] text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
          >
            <X className="h-4 w-4" strokeWidth={1.6} />
          </button>
        </section>
      )}
    </div>
  );
}
