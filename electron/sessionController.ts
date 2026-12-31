import {validChoice,choice} from './providers';
import {
  CURRENT_SCHEMA_VERSION,
  DEFAULT_SETTINGS,
  DEFAULT_SHORTCUTS,
  createEmptyLiveState,
  type AnswerMode,
  type AppSettings,
  type AppStateSnapshot,
  type AudioLevels,
  type AudioRuntimeState,
  type AudioSourceKind,
  type AuthoritativeRuntimeSnapshot,
  type CommandAck,
  type DisplayDescriptor,
  type LiveActionEvent,
  type LiveSessionState,
  type OverlayBounds,
  type OverlayRuntimeState,
  type QAEntry,
  type QueuedQuestion,
  type SavedSession,
  type SessionConfig,
  type ShortcutBinding,
  type ShortcutId,
  type ShortcutRegistrationReport,
  type StreamingAnswerState,
  type TranscriptSegment,
  type UploadedDocument,
} from './contracts';
import {
  mergeShortcuts,
  type SaveResult,
  type StateStore,
} from './store';

export type SessionCommand =
  | { type: 'settings:update'; patch: Partial<AppSettings> }
  | { type: 'settings:reset' }
  | { type: 'data:wipeAll' }
  | { type: 'document:upsert'; document: UploadedDocument }
  | { type: 'document:delete'; id: string }
  | { type: 'session:create'; config: SessionConfig; title?: string; activateNow?: boolean }
  | { type: 'session:activate'; sessionId: string }
  | { type: 'session:pause' }
  | { type: 'session:resume' }
  | { type: 'session:exit' }
  | { type: 'session:end' }
  | { type: 'session:save'; explicit?: boolean }
  | { type: 'session:delete'; sessionId: string }
  | { type: 'session:duplicate'; sessionId: string }
  | {
      type: 'session:updateMeta';
      sessionId: string;
      patch: Partial<Pick<SavedSession, 'title' | 'notes' | 'config'>>;
    }
  | { type: 'session:saveMock'; session: SavedSession }
  | { type: 'sessions:import'; sessions: SavedSession[] }
  | { type: 'transcript:clear' }
  | { type: 'transcript:add'; segment: TranscriptSegment }
  | {
      type: 'transcript:update';
      id: string;
      patch: { isQuestion?: boolean; questionConfidence?: number };
    }
  | { type: 'transcript:setInterim'; source: AudioSourceKind; segment: TranscriptSegment | null }
  | { type: 'answers:clear' }
  | { type: 'answers:add'; entry: QAEntry }
  | { type: 'answers:setStreaming'; streaming: StreamingAnswerState | null }
  | { type: 'answers:navigate'; index: number }
  | { type: 'context:clear' }
  | { type: 'interaction:set'; sessionId: string; interactionId: string | undefined }
  | { type: 'queue:push'; question: QueuedQuestion }
  | { type: 'queue:shift'; questionId: string }
  | { type: 'queue:clear' }
  | { type: 'audio:state'; patch: Partial<AudioRuntimeState> }
  | {
      type: 'overlay:set';
      patch: Partial<
        Pick<
          OverlayRuntimeState,
          | 'isOpen'
          | 'isCollapsed'
          | 'showTranscript'
          | 'transcriptExpanded'
          | 'autoScrollTranscript'
          | 'showAnswers'
          | 'activeAnswerIndex'
          | 'showChat'
          | 'showMenu'
          | 'chatDraft'
          | 'answerPanelHeight'
          | 'overlayWidth'
        >
      >;
    }
  | { type: 'overlay:toggleOpen' }
  | { type: 'overlay:toggleCollapse' }
  | { type: 'overlay:move'; dx: number; dy: number }
  | { type: 'overlay:resize'; width: number; height: number }
  | { type: 'overlay:nextDisplay' }
  | { type: 'overlay:selectDisplay'; displayId: string }
  | { type: 'overlay:resetPosition' }
  | { type: 'privacy:togglePrivate' }
  | { type: 'privacy:toggleClickThrough' }
  | { type: 'window:focusMain' }
  | { type: 'window:hideMain' }
  | { type: 'network:status'; online: boolean }
  | { type: 'error:set'; message: string | null }
  | { type: 'error:clear' }
  | {
      type: 'live:request';
      action:
        | 'aiAnswer'
        | 'analyzeScreen'
        | 'cancelGeneration'
        | 'toggleMic'
        | 'toggleSystemAudio'
        | 'toggleAutoAnswer'
        | 'chatSubmit'
        | 'retryLast';
      payload?: { text?: string; mode?: AnswerMode };
    };

export type OverlayBoundsCommand =
  | { type: 'setOpen'; isOpen: boolean }
  | { type: 'move'; dx: number; dy: number }
  | { type: 'resize'; width: number; height: number }
  | { type: 'nextDisplay' }
  | { type: 'selectDisplay'; displayId: string }
  | { type: 'resetPosition' };

export interface PrivacySyncSettings {
  privateMode: boolean;
  screenCaptureExclusion: boolean;
  nativeContentProtection: boolean;
  alwaysOnTop: boolean;
  clickThrough: boolean;
  windowOpacity: number;
  backgroundOpacity: number;
  hideFromDockOrTaskbar: boolean;
}

export interface SessionControllerCallbacks {
  onAudioLevels?: (levels: AudioLevels) => void;
  onSnapshot: (snapshot: AuthoritativeRuntimeSnapshot) => void;
  onLiveAction: (event: LiveActionEvent) => void;
  onPrivacySync: (settings: PrivacySyncSettings) => void;
  onShortcutsSync: (shortcuts: ShortcutBinding[]) => ShortcutRegistrationReport | void;
  overlayReopenDelay?: () => number;
  onOverlayBoundsCmd: (cmd: OverlayBoundsCommand) => OverlayBounds | null | void;
  onFocusMain: () => void;
  onHideMain: () => void;
}

const MAX_QUEUED_QUESTIONS = 20;
const OVERLAY_NUDGE_PX = 24;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isModelId(value: unknown): value is AppSettings['selectedModel'] {
  return (
    value === 'gemini-4-hydrogen' ||
    value === 'gemini-4-neon' ||
    value === 'gemini-4-carbon' ||
    value === 'gemini-3.5-flash-lite' ||
    value === 'gemini-3.1-flash-lite'
  );
}

function isAnswerMode(value: unknown): value is AnswerMode {
  return value === 'short' || value === 'detailed' || value === 'bullets' || value === 'coding';
}

function isSpeechEngine(value: unknown): value is AppSettings['speechEngine'] {
  return (
    value === 'gemini-live' ||
    value === 'hybrid' ||
    value === 'web-speech' ||
    value === 'gemini-chunked'
  );
}

function isThemeMode(value: unknown): value is AppSettings['theme'] {
  return value === 'system' || value === 'dark' || value === 'light';
}

function isApiKeyStatus(value: unknown): value is AppSettings['apiKeyStatus'] {
  return (
    value === 'unverified' ||
    value === 'checking' ||
    value === 'verified' ||
    value === 'invalid'
  );
}

function isLiveAction(
  value: unknown
): value is Extract<SessionCommand, { type: 'live:request' }>['action'] {
  return (
    value === 'aiAnswer' ||
    value === 'analyzeScreen' ||
    value === 'cancelGeneration' ||
    value === 'toggleMic' ||
    value === 'toggleSystemAudio' ||
    value === 'toggleAutoAnswer' ||
    value === 'chatSubmit' ||
    value === 'retryLast'
  );
}

function stripImagePreview(entry: QAEntry): QAEntry {
  const { imagePreview: _omitted, ...rest } = entry;
  return rest;
}

function sanitizeQAForStorage(entry: QAEntry, retainScreenshots: boolean): QAEntry {
  return retainScreenshots ? { ...entry } : stripImagePreview(entry);
}

function didPromptConfigChange(
  prev: SessionConfig | undefined,
  next: SessionConfig | undefined
): boolean {
  if (!prev && !next) return false;
  if (!prev || !next) return true;
  if (prev.model !== next.model) return true;
  if (prev.customInstructions !== next.customInstructions) return true;
  if (prev.interviewLanguage !== next.interviewLanguage) return true;
  if (prev.answerLanguage !== next.answerLanguage) return true;
  if (prev.simpleLanguage !== next.simpleLanguage) return true;
  if (prev.resumeId !== next.resumeId) return true;
  if (prev.jobDescription !== next.jobDescription) return true;
  if (prev.additionalNotes !== next.additionalNotes) return true;
  const prevDocs = prev.documentIds ?? [];
  const nextDocs = next.documentIds ?? [];
  if (prevDocs.length !== nextDocs.length) return true;
  for (let i = 0; i < prevDocs.length; i++) {
    if (prevDocs[i] !== nextDocs[i]) return true;
  }
  return false;
}

function sanitizeBoundsMap(raw: unknown): Record<string, OverlayBounds> {
  if (!isRecord(raw)) return {};
  const next: Record<string, OverlayBounds> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (!key || !isRecord(val)) continue;
    if (
      typeof val.x === 'number' &&
      Number.isFinite(val.x) &&
      typeof val.y === 'number' &&
      Number.isFinite(val.y) &&
      typeof val.width === 'number' &&
      Number.isFinite(val.width) &&
      typeof val.height === 'number' &&
      Number.isFinite(val.height)
    ) {
      next[key] = {
        x: Math.round(val.x),
        y: Math.round(val.y),
        width: Math.max(300, Math.round(val.width)),
        height: Math.max(48, Math.round(val.height)),
      };
    }
  }
  return next;
}

function deriveSessionTitle(config: SessionConfig, explicitTitle?: string): string {
  if (typeof explicitTitle === 'string' && explicitTitle.trim()) {
    return explicitTitle.trim();
  }
  const company = config.company?.trim() ?? '';
  const position = config.position?.trim() ?? '';
  if (company && position) return `${company} — ${position}`;
  if (position) return position;
  if (company) return company;
  return 'Live Interview';
}

function generateId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function createEmptyAudioState(): AudioRuntimeState {
  return {
    system: 'off',
    systemLevel: 0,
    mic: 'off',
    micLevel: 0,
    activeEngine: 'none',
    devices: [],
  };
}

function createEmptyShortcutsReport(): ShortcutRegistrationReport {
  return {
    registered: {},
    failed: {},
    conflicts: [],
  };
}

let activeController: SessionController | null = null;

export async function dispatchShortcutAction(
  id: ShortcutId,
  controller?: SessionController
): Promise<void> {
  const target = controller ?? activeController;
  if (!target) return;
  await target.dispatchShortcutAction(id);
}

export class SessionController {
  private readonly store: StateStore;
  private readonly callbacks: SessionControllerCallbacks;
  private revision = 1;
  private appState: AppStateSnapshot;
  private live: LiveSessionState;
  private overlay: OverlayRuntimeState;
  private audio: AudioRuntimeState;
  private shortcuts: ShortcutRegistrationReport;
  private displays: DisplayDescriptor[];

  constructor(
    store: StateStore,
    initialState: AppStateSnapshot,
    callbacks: SessionControllerCallbacks,
    initialDisplays: DisplayDescriptor[] = []
  ) {
    this.store = store;
    this.callbacks = callbacks;
    this.appState = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      settings: {
        ...DEFAULT_SETTINGS,
        ...initialState.settings,
        overlayBoundsByDisplay: { ...initialState.settings.overlayBoundsByDisplay },
        shortcuts: initialState.settings.shortcuts.map((s) => ({ ...s })),
      },
      documents: initialState.documents.map((d) => ({ ...d })),
      sessions: initialState.sessions.map((s) => ({ ...s })),
    };
    this.live = createEmptyLiveState();
    this.audio = createEmptyAudioState();
    this.shortcuts = createEmptyShortcutsReport();
    this.displays = initialDisplays.slice();

    const primaryDisplay =
      this.displays.find((d) => d.id === this.appState.settings.selectedDisplayId) ??
      this.displays.find((d) => d.isPrimary) ??
      this.displays[0];

    const nativeContentProtection = Boolean(
      this.appState.settings.privateMode || this.appState.settings.screenCaptureExclusion
    );

    const savedWidth = primaryDisplay && this.appState.settings.rememberOverlaySize
      ? this.appState.settings.overlayBoundsByDisplay[primaryDisplay.id]?.width
      : undefined;
    this.overlay = {
      isOpen: false,
      isCollapsed: false,
      showTranscript: false,
      transcriptExpanded: false,
      autoScrollTranscript: true,
      showAnswers: true,
      activeAnswerIndex: -1,
      showChat: false,
      showMenu: false,
      chatDraft: '',
      answerPanelHeight: 360,
      overlayWidth: savedWidth ? this.logicalOverlayWidth(savedWidth) : 740,
      activeDisplayId: primaryDisplay?.id ?? this.appState.settings.selectedDisplayId ?? '',
      bounds: null,
      alwaysOnTop: this.appState.settings.alwaysOnTop,
      clickThrough: this.appState.settings.clickThrough,
      nativeContentProtection,
      isMainVisible: !this.appState.settings.startMinimized,
      platform: process.platform,
    };

    activeController = this;
  }

  destroy(): void {
    if (activeController === this) {
      activeController = null;
    }
  }

  getSnapshot(): AuthoritativeRuntimeSnapshot {
    const now = Date.now();
    const liveElapsed = this.getLiveElapsedSeconds(now);
    return {
      revision: this.revision,
      app: {
        schemaVersion: this.appState.schemaVersion,
        settings: {
          ...this.appState.settings,
          overlayBoundsByDisplay: { ...this.appState.settings.overlayBoundsByDisplay },
          shortcuts: this.appState.settings.shortcuts.map((s) => ({ ...s })),
        },
        documents: this.appState.documents.slice(),
        sessions: this.appState.sessions.slice(),
      },
      live: {
        ...this.live,
        elapsedSeconds: liveElapsed,
        // Re-anchor to snapshot timestamp so renderers do not double-add elapsed delta.
        timerStartedAt: this.live.timerRunning ? now : null,
        transcript: this.live.transcript.slice(),
        qaList: this.live.qaList.slice(),
        queuedQuestions: this.live.queuedQuestions.slice(),
        streaming: this.live.streaming ? { ...this.live.streaming } : null,
      },
      overlay: {
        ...this.overlay,
        bounds: this.overlay.bounds ? { ...this.overlay.bounds } : null,
      },
      audio: {
        ...this.audio,
        devices: this.audio.devices.slice(),
      },
      shortcuts: {
        registered: { ...this.shortcuts.registered },
        failed: { ...this.shortcuts.failed },
        conflicts: this.shortcuts.conflicts.map((c) => ({
          accelerator: c.accelerator,
          ids: c.ids.slice(),
        })),
      },
      displays: this.displays.map((d) => ({
        ...d,
        bounds: { ...d.bounds },
        workArea: { ...d.workArea },
      })),
      safeStorageAvailable: this.store.isSafeStorageAvailable(),
      dataFilePath: this.store.getFilePath(),
    };
  }

  getPrivacySyncSettings(): PrivacySyncSettings {
    const s = this.appState.settings;
    return {
      privateMode: Boolean(s.privateMode),
      screenCaptureExclusion: Boolean(s.screenCaptureExclusion),
      nativeContentProtection: Boolean(s.privateMode || s.screenCaptureExclusion),
      alwaysOnTop: Boolean(s.alwaysOnTop),
      clickThrough: Boolean(s.clickThrough),
      windowOpacity: clamp(s.windowOpacity, 0.5, 1),
      backgroundOpacity: clamp(s.backgroundOpacity, 0.25, 1),
      hideFromDockOrTaskbar: Boolean(s.hideFromDockOrTaskbar),
    };
  }

  getLiveElapsedSeconds(now = Date.now()): number {
    if (this.live.timerRunning && this.live.timerStartedAt !== null) {
      const deltaSec = Math.max(0, Math.floor((now - this.live.timerStartedAt) / 1000));
      return this.live.elapsedSeconds + deltaSec;
    }
    return this.live.elapsedSeconds;
  }

  setDisplays(displays: DisplayDescriptor[]): void {
    this.displays = displays.slice();
    if (!this.overlay.activeDisplayId && displays.length > 0) {
      const primary = displays.find((d) => d.isPrimary) ?? displays[0];
      this.overlay.activeDisplayId = primary.id;
    }
    this.bumpAndEmit();
  }

  setShortcutsReport(report: ShortcutRegistrationReport): void {
    this.shortcuts = {
      registered: { ...report.registered },
      failed: { ...report.failed },
      conflicts: report.conflicts.map((c) => ({ accelerator: c.accelerator, ids: c.ids.slice() })),
    };
    this.bumpAndEmit();
  }

  setMainVisible(visible: boolean): void {
    if (this.overlay.isMainVisible === visible) return;
    this.overlay.isMainVisible = visible;
    this.bumpAndEmit();
  }

  setOverlayOpenFromWindow(isOpen: boolean): void {
    if (this.overlay.isOpen === isOpen) return;
    this.overlay.isOpen = isOpen;
    this.bumpAndEmit();
  }

  private logicalOverlayWidth(width: number): number {
    // Native widths include CSS zoom and were rounded up by the renderer.
    const scale = clamp(this.appState.settings.overlayToolbarScale || 1, 0.9, 1.2);
    return clamp(Math.floor(width / scale + 1e-6), 640, 1120);
  }

  setOverlayBounds(bounds: OverlayBounds | null, displayId?: string, persist = false): void {
    this.overlay.bounds = bounds ? { ...bounds } : null;
    if (displayId) {
      this.overlay.activeDisplayId = displayId;
    }
    if (bounds) {
      // A late native pill resize may arrive after the expand command.
      const compact = this.overlay.isCollapsed || bounds.width < 400;
      if (persist && !compact) {
        this.overlay.overlayWidth = this.logicalOverlayWidth(bounds.width);
      }
      if (
        persist &&
        this.overlay.activeDisplayId &&
        (this.appState.settings.rememberOverlayPosition ||
          this.appState.settings.rememberOverlaySize)
      ) {
        const existing =
          this.appState.settings.overlayBoundsByDisplay[this.overlay.activeDisplayId];
        this.appState.settings.overlayBoundsByDisplay = {
          ...this.appState.settings.overlayBoundsByDisplay,
          [this.overlay.activeDisplayId]: {
            x: this.appState.settings.rememberOverlayPosition
              ? Math.round(bounds.x)
              : existing?.x ?? Math.round(bounds.x),
            y: this.appState.settings.rememberOverlayPosition
              ? Math.round(bounds.y)
              : existing?.y ?? Math.round(bounds.y),
            width: compact
              ? existing?.width ?? Math.ceil(this.overlay.overlayWidth * this.appState.settings.overlayToolbarScale)
              : this.appState.settings.rememberOverlaySize
              ? Math.round(bounds.width)
              : existing?.width ?? Math.round(bounds.width),
            height: this.appState.settings.rememberOverlaySize
              ? Math.round(bounds.height)
              : existing?.height ?? Math.round(bounds.height),
          },
        };
        void this.store.save(this.appState);
      }
    }
    this.bumpAndEmit();
  }

  async save(): Promise<SaveResult> {
    return this.store.save(this.appState);
  }

  saveSync(): SaveResult {
    return this.store.saveSync(this.appState);
  }

  flushLiveSessionSync(): SaveResult {
    if (
      this.live.sessionId &&
      (this.live.hasUnsavedChanges || this.live.timerRunning) &&
      this.appState.settings.autoSaveSessions &&
      this.live.status !== 'completed'
    ) {
      const persistedStatus = this.live.status === 'active' ? 'paused' : this.live.status;
      this.accumulateElapsed(Date.now(), false);
      this.upsertCurrentLiveSession(persistedStatus, false);
    }
    return this.store.saveSync(this.appState);
  }

  emitStopAudioAndCancel(): void {
    const hadStreaming = Boolean(this.live.streaming);
    const sessionId = this.live.sessionId;
    this.live.streaming = null;
    this.live.interimSystem = null;
    this.live.interimMic = null;
    this.resetAudioRuntime();
    if (hadStreaming) {
      this.callbacks.onLiveAction({
        action: 'cancelGeneration',
        sessionId,
      });
    }
    this.emitStopAudio(sessionId);
    this.bumpAndEmit();
  }

  private emitStopAudio(sessionId: string | null): void {
    // Cast until electron/contracts.ts union is synced with 'stopAudio'.
    this.callbacks.onLiveAction({
      action: 'stopAudio',
      sessionId,
    } as unknown as LiveActionEvent);
  }

  private captureRollbackState() {
    return {
      appState: {
        schemaVersion: this.appState.schemaVersion,
        settings: {
          ...this.appState.settings,
          overlayBoundsByDisplay: { ...this.appState.settings.overlayBoundsByDisplay },
          shortcuts: this.appState.settings.shortcuts.map((s) => ({ ...s })),
        },
        documents: this.appState.documents.slice(),
        sessions: this.appState.sessions.slice(),
      },
      live: {
        ...this.live,
        config: this.live.config ? { ...this.live.config } : null,
        transcript: this.live.transcript.slice(),
        qaList: this.live.qaList.slice(),
        queuedQuestions: this.live.queuedQuestions.slice(),
        streaming: this.live.streaming ? { ...this.live.streaming } : null,
        interimSystem: this.live.interimSystem ? { ...this.live.interimSystem } : null,
        interimMic: this.live.interimMic ? { ...this.live.interimMic } : null,
      },
      overlay: {
        ...this.overlay,
        bounds: this.overlay.bounds ? { ...this.overlay.bounds } : null,
      },
      audio: {
        ...this.audio,
        devices: this.audio.devices.slice(),
      },
      shortcuts: {
        registered: { ...this.shortcuts.registered },
        failed: { ...this.shortcuts.failed },
        conflicts: this.shortcuts.conflicts.map((c) => ({
          accelerator: c.accelerator,
          ids: c.ids.slice(),
        })),
      },
    };
  }

  private restoreRollbackState(
    snap: ReturnType<SessionController['captureRollbackState']>
  ): void {
    this.appState = snap.appState;
    this.live = snap.live;
    this.overlay = snap.overlay;
    this.audio = snap.audio;
    this.shortcuts = snap.shortcuts;
  }

  // Preserve unsaved work on disk errors, without restarting recording or generation.
  private pauseAfterWriteFailure(rollback: ReturnType<SessionController['captureRollbackState']>): void {
    this.restoreRollbackState(rollback);
    this.accumulateElapsed(Date.now(), false);
    this.live.status = 'paused';
    this.live.hasUnsavedChanges = true;
    this.emitStopAudioAndCancel();
  }

  private bumpAndEmit(): void {
    this.revision += 1;
    this.callbacks.onSnapshot(this.getSnapshot());
  }

  private ackOk(sessionId?: string | null): CommandAck {
    return {
      ok: true,
      revision: this.revision,
      sessionId: sessionId !== undefined ? sessionId : this.live.sessionId,
    };
  }

  private ackErr(error: string): CommandAck {
    return {
      ok: false,
      revision: this.revision,
      sessionId: this.live.sessionId,
      error,
    };
  }

  private syncPrivacy(): void {
    const privacy = this.getPrivacySyncSettings();
    this.overlay.alwaysOnTop = privacy.alwaysOnTop;
    this.overlay.clickThrough = privacy.clickThrough;
    if (privacy.clickThrough) {
      this.overlay.showMenu = false;
    }
    this.overlay.nativeContentProtection = privacy.nativeContentProtection;
    this.callbacks.onPrivacySync(privacy);
  }

  private accumulateElapsed(now: number, keepRunning: boolean): void {
    if (this.live.timerRunning && this.live.timerStartedAt !== null) {
      const deltaSec = Math.max(0, Math.floor((now - this.live.timerStartedAt) / 1000));
      this.live.elapsedSeconds += deltaSec;
      this.live.timerStartedAt = keepRunning ? this.live.timerStartedAt + deltaSec * 1000 : null;
    }
    if (!keepRunning) {
      this.live.timerRunning = false;
      this.live.timerStartedAt = null;
    }
  }

  private resetAudioRuntime(): void {
    this.audio = {
      ...this.audio,
      system: 'off',
      systemMessage: undefined,
      systemLevel: 0,
      mic: 'off',
      micMessage: undefined,
      micLevel: 0,
      activeEngine: 'none',
    };
  }

  private buildSavedSessionFromLive(
    status: SavedSession['status'],
    savedExplicitly: boolean,
    now = Date.now()
  ): SavedSession | null {
    if (!this.live.sessionId) return null;

    const shouldSaveTranscript = Boolean(
      this.appState.settings.saveTranscript && (this.live.config?.saveTranscript ?? true)
    );
    const shouldSaveAnswerHistory = Boolean(this.appState.settings.saveAnswerHistory);
    const shouldRetainScreenshots = Boolean(this.appState.settings.retainScreenshots);

    const existing = this.appState.sessions.find((s) => s.id === this.live.sessionId);

    return {
      id: this.live.sessionId,
      kind: 'live',
      status,
      title: this.live.title || existing?.title || 'Live Interview',
      createdAt: this.live.createdAt ?? existing?.createdAt ?? now,
      updatedAt: now,
      elapsedSeconds: this.getLiveElapsedSeconds(now),
      model: this.live.config?.model ?? existing?.model ?? this.appState.settings.selectedModel,
      answerMode:
        this.live.config?.answerMode ?? existing?.answerMode ?? this.appState.settings.answerMode,
      config: this.live.config ? { ...this.live.config } : existing?.config,
      transcript: shouldSaveTranscript ? this.live.transcript.map((seg) => ({ ...seg })) : [],
      qaList: shouldSaveAnswerHistory
        ? this.live.qaList.map((entry) => sanitizeQAForStorage(entry, shouldRetainScreenshots))
        : [],
      notes: existing?.notes,
      savedExplicitly: savedExplicitly || Boolean(existing?.savedExplicitly),
    };
  }

  private upsertSessionRecord(record: SavedSession): void {
    const idx = this.appState.sessions.findIndex((s) => s.id === record.id);
    if (idx === -1) {
      this.appState.sessions = [record, ...this.appState.sessions];
    } else {
      const next = this.appState.sessions.slice();
      next[idx] = record;
      this.appState.sessions = next;
    }
  }

  private upsertCurrentLiveSession(
    status: SavedSession['status'],
    savedExplicitly: boolean,
    now = Date.now()
  ): SavedSession | null {
    const record = this.buildSavedSessionFromLive(status, savedExplicitly, now);
    if (!record) return null;
    this.upsertSessionRecord(record);
    return record;
  }

  private applySettingsPatch(patch: Partial<AppSettings>): {
    privacyChanged: boolean;
    shortcutsChanged: boolean;
    displayChanged: boolean;
    contextInvalidated: boolean;
  } {
    const prev = this.appState.settings;
    const next: AppSettings = {
      ...prev,
      overlayBoundsByDisplay: { ...prev.overlayBoundsByDisplay },
      shortcuts: prev.shortcuts.map((s) => ({ ...s })),
    };

    let privacyChanged = false;
    let shortcutsChanged = false;
    let displayChanged = false;
    let contextInvalidated = false;

    if (isThemeMode(patch.theme)) next.theme = patch.theme;

    if (typeof patch.geminiApiKey === 'string') {
      if (patch.geminiApiKey !== prev.geminiApiKey) {
        next.geminiApiKey = patch.geminiApiKey;
        if (!isApiKeyStatus(patch.apiKeyStatus)) {
          next.apiKeyStatus = 'unverified';
          next.apiKeyLastVerifiedAt = undefined;
          next.apiKeyLastError = undefined;
        }
      }
    }
    if (isApiKeyStatus(patch.apiKeyStatus)) next.apiKeyStatus = patch.apiKeyStatus;
    if ('apiKeyLastVerifiedAt' in patch) {
      next.apiKeyLastVerifiedAt =
        typeof patch.apiKeyLastVerifiedAt === 'number' && Number.isFinite(patch.apiKeyLastVerifiedAt)
          ? patch.apiKeyLastVerifiedAt
          : undefined;
    }
    if ('apiKeyLastError' in patch) {
      next.apiKeyLastError =
        typeof patch.apiKeyLastError === 'string' ? patch.apiKeyLastError : undefined;
    }

    if (typeof patch.defaultNvidiaModel === 'string') {
      next.defaultNvidiaModel = patch.defaultNvidiaModel || undefined;
      next.defaultExternalAnswer = undefined;
    }
    if (validChoice(patch.defaultExternalAnswer)) {
      next.defaultExternalAnswer = patch.defaultExternalAnswer;
      next.defaultNvidiaModel = undefined;
    }
    if (isModelId(patch.selectedModel) && patch.selectedModel !== prev.selectedModel) {
      next.selectedModel = patch.selectedModel;
      contextInvalidated = true;
    }
    if (typeof patch.useDecisionModel === 'boolean') next.useDecisionModel = patch.useDecisionModel;
    if (isSpeechEngine(patch.speechEngine)) next.speechEngine = patch.speechEngine;
    if (typeof patch.defaultSystemAudio === 'boolean') next.defaultSystemAudio = patch.defaultSystemAudio;
    if (typeof patch.defaultMic === 'boolean') next.defaultMic = patch.defaultMic;
    if (typeof patch.selectedMicDeviceId === 'string') next.selectedMicDeviceId = patch.selectedMicDeviceId;

    if (typeof patch.selectedDisplayId === 'string' && patch.selectedDisplayId !== prev.selectedDisplayId) {
      next.selectedDisplayId = patch.selectedDisplayId;
      displayChanged = true;
    }

    if (typeof patch.interviewLanguage === 'string' && patch.interviewLanguage.trim()) {
      next.interviewLanguage = patch.interviewLanguage;
    }
    if (typeof patch.answerLanguage === 'string' && patch.answerLanguage.trim()) {
      next.answerLanguage = patch.answerLanguage;
    }
    if (typeof patch.simpleLanguage === 'boolean') next.simpleLanguage = patch.simpleLanguage;
    if (isAnswerMode(patch.answerMode)) next.answerMode = patch.answerMode;
    if (typeof patch.codingLanguage === 'string' && patch.codingLanguage.trim()) {
      next.codingLanguage = patch.codingLanguage;
    }
    if (typeof patch.autoAnswer === 'boolean') next.autoAnswer = patch.autoAnswer;
    if (typeof patch.autoDetectQuestions === 'boolean') next.autoDetectQuestions = patch.autoDetectQuestions;
    if (typeof patch.autoAnswerFromMic === 'boolean') next.autoAnswerFromMic = patch.autoAnswerFromMic;
    if (typeof patch.saveTranscript === 'boolean') next.saveTranscript = patch.saveTranscript;
    if (typeof patch.saveAnswerHistory === 'boolean') next.saveAnswerHistory = patch.saveAnswerHistory;
    if (typeof patch.retainScreenshots === 'boolean') next.retainScreenshots = patch.retainScreenshots;
    if (typeof patch.autoSaveSessions === 'boolean') next.autoSaveSessions = patch.autoSaveSessions;
    if (typeof patch.naturalTone === 'boolean') next.naturalTone = patch.naturalTone;

    if (typeof patch.customInstructions === 'string' && patch.customInstructions !== prev.customInstructions) {
      next.customInstructions = patch.customInstructions;
      contextInvalidated = true;
    }
    if (typeof patch.memoryTurns === 'number' && Number.isFinite(patch.memoryTurns)) {
      next.memoryTurns = Math.round(clamp(patch.memoryTurns, 1, 20));
    }

    if (typeof patch.privateMode === 'boolean' && patch.privateMode !== prev.privateMode) {
      next.privateMode = patch.privateMode;
      privacyChanged = true;
    }
    if (
      typeof patch.screenCaptureExclusion === 'boolean' &&
      patch.screenCaptureExclusion !== prev.screenCaptureExclusion
    ) {
      next.screenCaptureExclusion = patch.screenCaptureExclusion;
      privacyChanged = true;
    }
    if (typeof patch.alwaysOnTop === 'boolean' && patch.alwaysOnTop !== prev.alwaysOnTop) {
      next.alwaysOnTop = patch.alwaysOnTop;
      privacyChanged = true;
    }
    if (typeof patch.clickThrough === 'boolean' && patch.clickThrough !== prev.clickThrough) {
      next.clickThrough = patch.clickThrough;
      privacyChanged = true;
    }
    if (typeof patch.backgroundOpacity === 'number' && Number.isFinite(patch.backgroundOpacity)) {
      const clamped = clamp(patch.backgroundOpacity, 0.25, 1);
      if (clamped !== prev.backgroundOpacity) {
        next.backgroundOpacity = clamped;
      }
    }
    if (typeof patch.windowOpacity === 'number' && Number.isFinite(patch.windowOpacity)) {
      const clamped = clamp(patch.windowOpacity, 0.5, 1);
      if (clamped !== prev.windowOpacity) {
        next.windowOpacity = clamped;
        privacyChanged = true;
      }
    }
    if (typeof patch.overlayFontScale === 'number' && Number.isFinite(patch.overlayFontScale)) {
      next.overlayFontScale = clamp(patch.overlayFontScale, 0.85, 1.35);
    }
    if (typeof patch.overlayToolbarScale === 'number' && Number.isFinite(patch.overlayToolbarScale)) {
      next.overlayToolbarScale = clamp(patch.overlayToolbarScale, 0.9, 1.2);
    }
    if (typeof patch.rememberOverlayPosition === 'boolean') {
      next.rememberOverlayPosition = patch.rememberOverlayPosition;
    }
    if (typeof patch.rememberOverlaySize === 'boolean') {
      next.rememberOverlaySize = patch.rememberOverlaySize;
    }
    if (patch.overlayBoundsByDisplay !== undefined) {
      next.overlayBoundsByDisplay = sanitizeBoundsMap(patch.overlayBoundsByDisplay);
    }
    if (
      typeof patch.hideFromDockOrTaskbar === 'boolean' &&
      patch.hideFromDockOrTaskbar !== prev.hideFromDockOrTaskbar
    ) {
      next.hideFromDockOrTaskbar = patch.hideFromDockOrTaskbar;
      privacyChanged = true;
    }
    if (typeof patch.startMinimized === 'boolean') {
      next.startMinimized = patch.startMinimized;
    }
    if (Array.isArray(patch.shortcuts)) {
      next.shortcuts = mergeShortcuts(patch.shortcuts);
      shortcutsChanged = true;
    }

    this.appState.settings = next;
    return { privacyChanged, shortcutsChanged, displayChanged, contextInvalidated };
  }

  private clampAnswerIndex(index: number): number {
    if (this.live.qaList.length === 0) return -1;
    if (!Number.isFinite(index)) return this.live.qaList.length - 1;
    return Math.max(0, Math.min(this.live.qaList.length - 1, Math.round(index)));
  }

  // Rollback snapshots must never undo a later command that committed successfully.
  private commandTail: Promise<void> = Promise.resolve();
  private readonly cancelledAnswers = new Set<string>();

  handleCommand(rawCmd: unknown): Promise<CommandAck> {
    const result = this.commandTail.then(() => this.applyCommand(rawCmd));
    this.commandTail = result.then(() => undefined, () => undefined);
    return result;
  }

  private cancelPendingAnswer(notifyStudio = true): void {
    const stream = this.live.streaming;
    if (!stream) return;
    this.cancelledAnswers.add(stream.qaId);
    if (this.cancelledAnswers.size > 64) {
      this.cancelledAnswers.delete(this.cancelledAnswers.values().next().value!);
    }
    this.live.streaming = null;
    if (notifyStudio) this.callbacks.onLiveAction({ action: 'cancelGeneration', sessionId: this.live.sessionId });
  }

  private async applyCommand(rawCmd: unknown): Promise<CommandAck> {
    if (!isRecord(rawCmd) || typeof rawCmd.type !== 'string') {
      return this.ackErr('Invalid command payload.');
    }

    const cmd = rawCmd as SessionCommand;
    // Keep the acknowledgement and snapshot behind the actual window change.
    if (!this.overlay.isOpen && (cmd.type === 'overlay:toggleOpen' ||
        (cmd.type === 'overlay:set' && cmd.patch?.isOpen === true))) {
      const delay = this.callbacks.overlayReopenDelay?.() ?? 0;
      if (delay > 0) await new Promise<void>((resolve) => setTimeout(resolve, delay));
    }

    switch (cmd.type) {
      case 'settings:update': {
        if (!isRecord(cmd.patch)) {
          return this.ackErr('settings:update requires a patch object.');
        }
        const rollback = this.captureRollbackState();
        const effects = this.applySettingsPatch(cmd.patch);
        const result = await this.store.save(this.appState, cmd.patch.geminiApiKey === '');
        if (!result.ok) {
          this.restoreRollbackState(rollback);
          return this.ackErr(result.error ?? 'Failed to persist settings.');
        }
        if (effects.contextInvalidated) {
          this.live.interactionId = undefined;
        }
        if (effects.privacyChanged) {
          this.syncPrivacy();
        }
        if (effects.displayChanged) {
          this.overlay.activeDisplayId = this.appState.settings.selectedDisplayId;
          const nextBounds = this.callbacks.onOverlayBoundsCmd({
            type: 'selectDisplay',
            displayId: this.appState.settings.selectedDisplayId,
          });
          if (nextBounds) {
            this.overlay.bounds = { ...nextBounds };
          }
        }
        if (effects.shortcutsChanged) {
          const report = this.callbacks.onShortcutsSync(this.appState.settings.shortcuts);
          if (report) {
            this.shortcuts = report;
          }
        }
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'settings:reset': {
        const rollback = this.captureRollbackState();
        this.appState.settings = {
          ...DEFAULT_SETTINGS,
          overlayBoundsByDisplay: {},
          shortcuts: DEFAULT_SHORTCUTS.map((s) => ({ ...s })),
        };
        const result = await this.store.save(this.appState, true);
        if (!result.ok) {
          this.restoreRollbackState(rollback);
          return this.ackErr(result.error ?? 'Failed to persist reset settings.');
        }
        this.live.interactionId = undefined;
        this.syncPrivacy();
        const report = this.callbacks.onShortcutsSync(this.appState.settings.shortcuts);
        if (report) {
          this.shortcuts = report;
        }
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'data:wipeAll': {
        const rollback = this.captureRollbackState();
        const prevSessionId = this.live.sessionId;
        const hadStreaming = Boolean(this.live.streaming);
        const online = this.live.networkOnline;
        this.appState = {
          schemaVersion: CURRENT_SCHEMA_VERSION,
          settings: {
            ...DEFAULT_SETTINGS,
            overlayBoundsByDisplay: {},
            shortcuts: DEFAULT_SHORTCUTS.map((s) => ({ ...s })),
          },
          documents: [],
          sessions: [],
        };
        const result = await this.store.save(this.appState, true);
        if (!result.ok) {
          this.restoreRollbackState(rollback);
          return this.ackErr(result.error ?? 'Failed to wipe local data.');
        }
        this.live = createEmptyLiveState();
        this.live.networkOnline = online;
        this.overlay.activeAnswerIndex = -1;
        this.overlay.chatDraft = '';
        this.resetAudioRuntime();
        if (hadStreaming) {
          this.callbacks.onLiveAction({ action: 'cancelGeneration', sessionId: prevSessionId });
        }
        this.emitStopAudio(prevSessionId);
        this.syncPrivacy();
        const report = this.callbacks.onShortcutsSync(this.appState.settings.shortcuts);
        if (report) {
          this.shortcuts = report;
        }
        this.bumpAndEmit();
        return this.ackOk(null);
      }

      case 'document:upsert': {
        if (!isRecord(cmd.document) || typeof cmd.document.id !== 'string' || !cmd.document.id.trim()) {
          return this.ackErr('document:upsert requires a valid document with id.');
        }
        const rollback = this.captureRollbackState();
        const now = Date.now();
        const doc: UploadedDocument = {
          ...cmd.document,
          updatedAt: now,
          uploadedAt:
            typeof cmd.document.uploadedAt === 'number' && Number.isFinite(cmd.document.uploadedAt)
              ? cmd.document.uploadedAt
              : now,
        };
        const idx = this.appState.documents.findIndex((d) => d.id === doc.id);
        if (idx === -1) {
          this.appState.documents = [doc, ...this.appState.documents];
        } else {
          const next = this.appState.documents.slice();
          next[idx] = doc;
          this.appState.documents = next;
        }
        const result = await this.save();
        if (!result.ok) {
          this.restoreRollbackState(rollback);
          return this.ackErr(result.error ?? 'Failed to persist document.');
        }
        this.live.interactionId = undefined;
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'document:delete': {
        if (typeof cmd.id !== 'string' || !cmd.id.trim()) {
          return this.ackErr('document:delete requires a valid document id.');
        }
        const rollback = this.captureRollbackState();
        this.appState.documents = this.appState.documents.filter((d) => d.id !== cmd.id);
        const result = await this.save();
        if (!result.ok) {
          this.restoreRollbackState(rollback);
          return this.ackErr(result.error ?? 'Failed to persist document deletion.');
        }
        if (this.live.config) {
          this.live.config = {
            ...this.live.config,
            resumeId: this.live.config.resumeId === cmd.id ? undefined : this.live.config.resumeId,
            documentIds: this.live.config.documentIds.filter((docId) => docId !== cmd.id),
          };
        }
        this.live.interactionId = undefined;
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'session:create': {
        if (!isRecord(cmd.config)) {
          return this.ackErr('session:create requires a valid session config.');
        }
        const rollback = this.captureRollbackState();
        const prevSessionId = this.live.sessionId;
        const hadStreaming = Boolean(this.live.streaming);
        const now = Date.now();
        // Gracefully snapshot previous unsaved active/paused session if permitted
        if (
          this.live.sessionId &&
          this.appState.settings.autoSaveSessions &&
          (this.live.status === 'active' || this.live.status === 'paused')
        ) {
          this.accumulateElapsed(now, false);
          this.upsertCurrentLiveSession('exited', false, now);
        }

        const activateNow = Boolean(cmd.activateNow);
        const sessionId = generateId('sess');
        const config: SessionConfig = {
          ...cmd.config,
          documentIds: Array.isArray(cmd.config.documentIds)
            ? cmd.config.documentIds.filter((id): id is string => typeof id === 'string')
            : [],
        };
        const title = deriveSessionTitle(config, cmd.title);

        this.live = {
          ...createEmptyLiveState(),
          sessionId,
          status: activateNow ? 'active' : 'created',
          title,
          config,
          createdAt: now,
          elapsedSeconds: 0,
          timerRunning: activateNow,
          timerStartedAt: activateNow ? now : null,
          hasUnsavedChanges: false,
          lastSavedAt: now,
          networkOnline: this.live.networkOnline,
        };
        this.overlay.activeAnswerIndex = -1;
        this.overlay.chatDraft = '';
        this.resetAudioRuntime();

        this.upsertCurrentLiveSession(this.live.status, true, now);
        const result = await this.save();
        if (!result.ok) {
          this.restoreRollbackState(rollback);
          return this.ackErr(result.error ?? 'Failed to save new session.');
        }
        if (hadStreaming) {
          this.callbacks.onLiveAction({
            action: 'cancelGeneration',
            sessionId: prevSessionId,
          });
        }
        if (prevSessionId || activateNow) {
          this.emitStopAudio(prevSessionId);
        }
        this.bumpAndEmit();
        return this.ackOk(sessionId);
      }

      case 'session:activate': {
        if (typeof cmd.sessionId !== 'string' || !cmd.sessionId.trim()) {
          return this.ackErr('session:activate requires a valid sessionId.');
        }
        const now = Date.now();
        if (this.live.sessionId === cmd.sessionId) {
          const rollback = this.captureRollbackState();
          this.live.status = 'active';
          if (!this.live.timerRunning) {
            this.live.timerRunning = true;
            this.live.timerStartedAt = now;
          }
          this.live.lastError = null;
          if (this.appState.settings.autoSaveSessions) {
            this.upsertCurrentLiveSession('active', false, now);
            const result = await this.save();
            if (!result.ok) {
              this.restoreRollbackState(rollback);
              return this.ackErr(result.error ?? 'Failed to persist session activation.');
            }
          }
          this.bumpAndEmit();
          return this.ackOk(this.live.sessionId);
        }

        const saved = this.appState.sessions.find((s) => s.id === cmd.sessionId);
        if (!saved) {
          return this.ackErr('Session not found.');
        }

        const rollback = this.captureRollbackState();
        const prevSessionId = this.live.sessionId;
        const hadStreaming = Boolean(this.live.streaming);
        if (
          this.live.sessionId &&
          this.appState.settings.autoSaveSessions &&
          (this.live.status === 'active' || this.live.status === 'paused')
        ) {
          this.accumulateElapsed(now, false);
          this.upsertCurrentLiveSession('exited', false, now);
        }

        this.live = {
          sessionId: saved.id,
          status: 'active',
          title: saved.title,
          config: saved.config ? { ...saved.config } : null,
          createdAt: saved.createdAt,
          elapsedSeconds: Math.max(0, Math.round(saved.elapsedSeconds)),
          timerRunning: true,
          timerStartedAt: now,
          contextCutoffTimestamp: 0,
          interactionId: undefined,
          transcript: saved.transcript.map((seg) => ({ ...seg })),
          interimSystem: null,
          interimMic: null,
          qaList: saved.qaList.map((entry) => ({ ...entry })),
          streaming: null,
          queuedQuestions: [],
          hasUnsavedChanges: false,
          lastSavedAt: saved.updatedAt,
          lastError: null,
          networkOnline: this.live.networkOnline,
        };
        this.overlay.activeAnswerIndex = this.live.qaList.length > 0 ? this.live.qaList.length - 1 : -1;
        this.overlay.chatDraft = '';
        this.resetAudioRuntime();

        if (this.appState.settings.autoSaveSessions) {
          this.upsertCurrentLiveSession('active', false, now);
          const result = await this.save();
          if (!result.ok) {
            this.restoreRollbackState(rollback);
            return this.ackErr(result.error ?? 'Failed to persist session activation.');
          }
        }
        if (hadStreaming) {
          this.callbacks.onLiveAction({
            action: 'cancelGeneration',
            sessionId: prevSessionId,
          });
        }
        this.emitStopAudio(prevSessionId);
        this.bumpAndEmit();
        return this.ackOk(saved.id);
      }

      case 'session:pause': {
        if (this.live.status !== 'active') return this.ackErr('No active session to pause.');
        this.cancelPendingAnswer();
        const rollback = this.captureRollbackState();
        const prevSessionId = this.live.sessionId;
        const now = Date.now();
        this.accumulateElapsed(now, false);
        this.live.interimSystem = null;
        this.live.interimMic = null;
        this.resetAudioRuntime();
        if (this.live.sessionId) {
          this.live.status = 'paused';
          this.live.hasUnsavedChanges = true;
          if (this.appState.settings.autoSaveSessions) {
            this.upsertCurrentLiveSession('paused', false, now);
            const result = await this.save();
            if (!result.ok) {
              this.pauseAfterWriteFailure(rollback);
              return this.ackErr(result.error ?? 'Failed to persist paused session.');
            }
            this.live.hasUnsavedChanges = false;
            this.live.lastSavedAt = now;
          }
        }
        this.emitStopAudio(prevSessionId);
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'session:resume': {
        if (!this.live.sessionId) {
          return this.ackErr('No session available to resume.');
        }
        const rollback = this.captureRollbackState();
        const now = Date.now();
        this.live.status = 'active';
        if (!this.live.timerRunning) {
          this.live.timerRunning = true;
          this.live.timerStartedAt = now;
        }
        this.live.lastError = null;
        if (this.appState.settings.autoSaveSessions) {
          this.upsertCurrentLiveSession('active', false, now);
          const result = await this.save();
          if (!result.ok) {
            this.restoreRollbackState(rollback);
            return this.ackErr(result.error ?? 'Failed to persist resumed session.');
          }
        }
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'session:exit': {
        const rollback = this.captureRollbackState();
        const now = Date.now();
        const prevSessionId = this.live.sessionId;
        const hadStreaming = Boolean(this.live.streaming);
        this.accumulateElapsed(now, false);
        this.live.streaming = null;
        this.live.interimSystem = null;
        this.live.interimMic = null;
        this.live.queuedQuestions = [];
        this.resetAudioRuntime();

        if (this.live.sessionId) {
          this.live.status = 'exited';
          const existsInHistory = this.appState.sessions.some((s) => s.id === this.live.sessionId);
          if (this.appState.settings.autoSaveSessions || existsInHistory) {
            this.upsertCurrentLiveSession('exited', false, now);
            const result = await this.save();
            if (!result.ok) {
              this.pauseAfterWriteFailure(rollback);
              return this.ackErr(result.error ?? 'Failed to save exited session.');
            }
            this.live.hasUnsavedChanges = false;
            this.live.lastSavedAt = now;
          }
        }
        if (hadStreaming) {
          this.callbacks.onLiveAction({
            action: 'cancelGeneration',
            sessionId: prevSessionId,
          });
        }
        this.emitStopAudio(prevSessionId);
        this.live = { ...createEmptyLiveState(), status: this.live.status, networkOnline: this.live.networkOnline };
        Object.assign(this.overlay, {chatDraft: '', showChat: false, showMenu: false, activeAnswerIndex: -1});
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'session:end': {
        const rollback = this.captureRollbackState();
        const now = Date.now();
        const prevSessionId = this.live.sessionId;
        const hadStreaming = Boolean(this.live.streaming);
        this.accumulateElapsed(now, false);
        this.live.streaming = null;
        this.live.interimSystem = null;
        this.live.interimMic = null;
        this.live.queuedQuestions = [];
        this.live.interactionId = undefined;
        this.resetAudioRuntime();

        if (this.live.sessionId) {
          this.live.status = 'completed';
          const existsInHistory = this.appState.sessions.some((s) => s.id === this.live.sessionId);
          if (this.appState.settings.autoSaveSessions || existsInHistory || this.live.hasUnsavedChanges) {
            this.upsertCurrentLiveSession('completed', false, now);
            const result = await this.save();
            if (!result.ok) {
              this.pauseAfterWriteFailure(rollback);
              return this.ackErr(result.error ?? 'Failed to save completed session.');
            }
            this.live.hasUnsavedChanges = false;
            this.live.lastSavedAt = now;
          }
        } else {
          this.live.status = 'completed';
        }
        if (hadStreaming) {
          this.callbacks.onLiveAction({
            action: 'cancelGeneration',
            sessionId: prevSessionId,
          });
        }
        this.emitStopAudio(prevSessionId);
        this.live = { ...createEmptyLiveState(), status: this.live.status, networkOnline: this.live.networkOnline };
        Object.assign(this.overlay, {chatDraft: '', showChat: false, showMenu: false, activeAnswerIndex: -1});
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'session:save': {
        if (!this.live.sessionId) {
          return this.ackErr('No active session to save.');
        }
        const rollback = this.captureRollbackState();
        const now = Date.now();
        this.accumulateElapsed(now, this.live.timerRunning);
        const explicit = cmd.explicit !== false;
        this.upsertCurrentLiveSession(this.live.status, explicit, now);
        const result = await this.save();
        if (!result.ok) {
          this.restoreRollbackState(rollback);
          return this.ackErr(result.error ?? 'Failed to persist session.');
        }
        this.live.hasUnsavedChanges = false;
        this.live.lastSavedAt = now;
        this.bumpAndEmit();
        return this.ackOk(this.live.sessionId);
      }

      case 'session:delete': {
        if (typeof cmd.sessionId !== 'string' || !cmd.sessionId.trim()) {
          return this.ackErr('session:delete requires a valid sessionId.');
        }
        const rollback = this.captureRollbackState();
        const isDeletingActive = this.live.sessionId === cmd.sessionId;
        const hadStreaming = isDeletingActive && Boolean(this.live.streaming);
        this.appState.sessions = this.appState.sessions.filter((s) => s.id !== cmd.sessionId);
        if (isDeletingActive) {
          const online = this.live.networkOnline;
          this.live = createEmptyLiveState();
          this.live.networkOnline = online;
          this.overlay.activeAnswerIndex = -1;
          this.overlay.chatDraft = '';
          this.resetAudioRuntime();
        }
        const result = await this.save();
        if (!result.ok) {
          this.restoreRollbackState(rollback);
          return this.ackErr(result.error ?? 'Failed to persist session deletion.');
        }
        if (isDeletingActive) {
          if (hadStreaming) {
            this.callbacks.onLiveAction({
              action: 'cancelGeneration',
              sessionId: cmd.sessionId,
            });
          }
          this.emitStopAudio(cmd.sessionId);
        }
        this.bumpAndEmit();
        return this.ackOk(null);
      }

      case 'session:duplicate': {
        if (typeof cmd.sessionId !== 'string' || !cmd.sessionId.trim()) {
          return this.ackErr('session:duplicate requires a valid sessionId.');
        }
        const source = this.appState.sessions.find((s) => s.id === cmd.sessionId);
        if (!source) {
          return this.ackErr('Session not found.');
        }
        const rollback = this.captureRollbackState();
        const now = Date.now();
        const shouldSaveTranscript = Boolean(
          this.appState.settings.saveTranscript && (source.config?.saveTranscript ?? true)
        );
        const shouldSaveAnswerHistory = Boolean(this.appState.settings.saveAnswerHistory);
        const retainScreenshots = Boolean(this.appState.settings.retainScreenshots);
        const copyId = generateId('sess');
        const copy: SavedSession = {
          ...source,
          id: copyId,
          title: `${source.title} (Copy)`,
          status: 'created',
          createdAt: now,
          updatedAt: now,
          config: source.config ? { ...source.config } : undefined,
          transcript: shouldSaveTranscript ? source.transcript.map((seg) => ({ ...seg, sessionId: copyId })) : [],
          qaList: shouldSaveAnswerHistory
            ? source.qaList.map((entry) => ({ ...sanitizeQAForStorage(entry, retainScreenshots), sessionId: copyId }))
            : [],
          savedExplicitly: true,
        };
        this.appState.sessions = [copy, ...this.appState.sessions];
        const result = await this.save();
        if (!result.ok) {
          this.restoreRollbackState(rollback);
          return this.ackErr(result.error ?? 'Failed to persist duplicated session.');
        }
        this.bumpAndEmit();
        return this.ackOk(copy.id);
      }

      case 'session:updateMeta': {
        if (typeof cmd.sessionId !== 'string' || !cmd.sessionId.trim() || !isRecord(cmd.patch)) {
          return this.ackErr('session:updateMeta requires sessionId and patch.');
        }
        const idx = this.appState.sessions.findIndex((s) => s.id === cmd.sessionId);
        if (idx === -1) {
          return this.ackErr('Session not found.');
        }
        const rollback = this.captureRollbackState();
        const current = this.appState.sessions[idx];
        const nextConfig = isRecord(cmd.patch.config)
          ? (cmd.patch.config as SessionConfig)
          : current.config;
        if (JSON.stringify(nextConfig?.externalAnswer) !== JSON.stringify(current.config?.externalAnswer) || nextConfig?.nvidiaModel !== current.config?.nvidiaModel ||
            !!nextConfig?.allowGeminiSpeech !== !!current.config?.allowGeminiSpeech) {
          return this.ackErr('Start a new session to change providers.');
        }
        const promptConfigChanged =
          isRecord(cmd.patch.config) && didPromptConfigChange(current.config, nextConfig);
        const updated: SavedSession = {
          ...current,
          updatedAt: Date.now(),
          title:
            typeof cmd.patch.title === 'string' && cmd.patch.title.trim()
              ? cmd.patch.title.trim()
              : current.title,
          notes: typeof cmd.patch.notes === 'string' ? cmd.patch.notes : current.notes,
          config: nextConfig, transcript: nextConfig?.saveTranscript === false ? [] : current.transcript,
        };
        const nextSessions = this.appState.sessions.slice();
        nextSessions[idx] = updated;
        this.appState.sessions = nextSessions;

        if (this.live.sessionId === cmd.sessionId) {
          this.live.title = updated.title;
          if (updated.config) {
            this.live.config = { ...updated.config };
          }
          if (promptConfigChanged) {
            this.live.interactionId = undefined;
          }
        }
        const result = await this.save();
        if (!result.ok) {
          this.restoreRollbackState(rollback);
          return this.ackErr(result.error ?? 'Failed to persist session metadata.');
        }
        this.bumpAndEmit();
        return this.ackOk(cmd.sessionId);
      }

      case 'session:saveMock': {
        if (!isRecord(cmd.session) || typeof cmd.session.id !== 'string' || !cmd.session.id.trim()) {
          return this.ackErr('session:saveMock requires a valid session with id.');
        }
        const rollback = this.captureRollbackState();
        const retainScreenshots = Boolean(this.appState.settings.retainScreenshots);
        const shouldSaveTranscript = Boolean(
          this.appState.settings.saveTranscript && (cmd.session.config?.saveTranscript ?? true)
        );
        const shouldSaveAnswerHistory = Boolean(this.appState.settings.saveAnswerHistory);
        const mockSession: SavedSession = {
          ...cmd.session,
          kind: 'mock',
          updatedAt: Date.now(),
          transcript: shouldSaveTranscript
            ? Array.isArray(cmd.session.transcript)
              ? cmd.session.transcript
              : []
            : [],
          qaList: shouldSaveAnswerHistory
            ? Array.isArray(cmd.session.qaList)
              ? cmd.session.qaList.map((entry) => sanitizeQAForStorage(entry, retainScreenshots))
              : []
            : [],
          savedExplicitly: true,
        };
        this.upsertSessionRecord(mockSession);
        const result = await this.save();
        if (!result.ok) {
          this.restoreRollbackState(rollback);
          return this.ackErr(result.error ?? 'Failed to persist mock session.');
        }
        this.bumpAndEmit();
        return this.ackOk(mockSession.id);
      }

      case 'sessions:import': {
        if (!Array.isArray(cmd.sessions)) {
          return this.ackErr('sessions:import requires a sessions array.');
        }
        const rollback = this.captureRollbackState();
        const retainScreenshots = Boolean(this.appState.settings.retainScreenshots);
        const globalSaveTranscript = Boolean(this.appState.settings.saveTranscript);
        const shouldSaveAnswerHistory = Boolean(this.appState.settings.saveAnswerHistory);
        const byId = new Map<string, SavedSession>();
        for (const existing of this.appState.sessions) {
          byId.set(existing.id, existing);
        }
        for (const item of cmd.sessions) {
          if (!isRecord(item) || typeof item.id !== 'string' || !item.id.trim()) continue;
          const allowTx = globalSaveTranscript && (item.config?.saveTranscript ?? true);
          const sanitized: SavedSession = {
            ...item,
            qaList: shouldSaveAnswerHistory
              ? Array.isArray(item.qaList)
                ? item.qaList.map((entry) => sanitizeQAForStorage(entry, retainScreenshots))
                : []
              : [],
            transcript: allowTx && Array.isArray(item.transcript) ? item.transcript : [],
          };
          byId.set(sanitized.id, sanitized);
        }
        this.appState.sessions = Array.from(byId.values()).sort(
          (a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt)
        );
        const result = await this.save();
        if (!result.ok) {
          this.restoreRollbackState(rollback);
          return this.ackErr(result.error ?? 'Failed to persist imported sessions.');
        }
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'transcript:clear': {
        this.cancelPendingAnswer();
        this.live.transcript = [];
        this.live.interimSystem = null;
        this.live.interimMic = null;
        this.live.contextCutoffTimestamp = Date.now();
        this.live.interactionId = undefined;
        this.live.queuedQuestions = [];
        this.live.hasUnsavedChanges = Boolean(this.live.sessionId);
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'transcript:add': {
        if (!isRecord(cmd.segment) || typeof cmd.segment.id !== 'string') {
          return this.ackErr('transcript:add requires a valid segment.');
        }
        const seg = cmd.segment;
        if (this.live.status !== 'active' || seg.sessionId !== this.live.sessionId ||
            seg.timestamp < this.live.contextCutoffTimestamp) return this.ackOk();
        const existingIdx = this.live.transcript.findIndex((s) => s.id === seg.id);
        if (existingIdx === -1) {
          this.live.transcript = [...this.live.transcript, { ...seg }];
        } else {
          const next = this.live.transcript.slice();
          next[existingIdx] = { ...seg };
          this.live.transcript = next;
        }
        if (seg.isFinal) {
          if (seg.source === 'system') this.live.interimSystem = null;
          if (seg.source === 'mic') this.live.interimMic = null;
        }
        this.live.hasUnsavedChanges = Boolean(this.live.sessionId);
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'transcript:update': {
        if (typeof cmd.id !== 'string' || !cmd.id.trim() || !isRecord(cmd.patch)) {
          return this.ackErr('transcript:update requires id and patch.');
        }
        const existingIdx = this.live.transcript.findIndex((s) => s.id === cmd.id);
        if (existingIdx === -1) {
          return this.ackOk();
        }
        const current = this.live.transcript[existingIdx];
        const nextSeg: TranscriptSegment = {
          ...current,
          ...(typeof cmd.patch.isQuestion === 'boolean' ? { isQuestion: cmd.patch.isQuestion } : {}),
          ...(typeof cmd.patch.questionConfidence === 'number' &&
          Number.isFinite(cmd.patch.questionConfidence)
            ? { questionConfidence: cmd.patch.questionConfidence }
            : {}),
        };
        const next = this.live.transcript.slice();
        next[existingIdx] = nextSeg;
        this.live.transcript = next;
        this.live.hasUnsavedChanges = Boolean(this.live.sessionId);
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'transcript:setInterim': {
        if (cmd.segment && (this.live.status !== 'active' || cmd.segment.sessionId !== this.live.sessionId ||
            cmd.segment.timestamp < this.live.contextCutoffTimestamp)) return this.ackOk();
        if (cmd.source === 'system') {
          this.live.interimSystem = cmd.segment ? { ...cmd.segment } : null;
        } else if (cmd.source === 'mic') {
          this.live.interimMic = cmd.segment ? { ...cmd.segment } : null;
        } else {
          return this.ackErr('transcript:setInterim requires source "system" or "mic".');
        }
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'answers:clear': {
        this.cancelPendingAnswer();
        this.live.qaList = [];
        this.live.interactionId = undefined;
        this.overlay.activeAnswerIndex = -1;
        this.live.hasUnsavedChanges = Boolean(this.live.sessionId);
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'answers:add': {
        if (!isRecord(cmd.entry) || typeof cmd.entry.id !== 'string') {
          return this.ackErr('answers:add requires a valid QAEntry.');
        }
        if (this.live.status !== 'active' || cmd.entry.sessionId !== this.live.sessionId ||
            this.cancelledAnswers.has(cmd.entry.id)) return this.ackOk();
        const entry: QAEntry = { ...cmd.entry };
        if (entry.error) this.live.lastError = entry.error;
        const existingIdx = this.live.qaList.findIndex((q) => q.id === entry.id);
        if (existingIdx === -1) {
          this.live.qaList = [...this.live.qaList, entry];
        } else {
          const next = this.live.qaList.slice();
          next[existingIdx] = entry;
          this.live.qaList = next;
        }
        if (this.live.streaming?.qaId === entry.id) {
          this.live.streaming = null;
        }
        if (typeof entry.interactionId === 'string' && entry.interactionId) {
          this.live.interactionId = entry.interactionId;
        }
        this.overlay.activeAnswerIndex = this.live.qaList.length - 1;
        this.overlay.showAnswers = true;
        this.live.hasUnsavedChanges = Boolean(this.live.sessionId);
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'answers:setStreaming': {
        // Final answers replace the stream in answers:add. A bare reset is a cancellation.
        if (!cmd.streaming) this.cancelPendingAnswer(false);
        if (cmd.streaming && (this.live.status !== 'active' || cmd.streaming.sessionId !== this.live.sessionId ||
            this.cancelledAnswers.has(cmd.streaming.qaId) ||
            cmd.streaming.startedAt < this.live.contextCutoffTimestamp)) return this.ackOk();
        const isNewStream =
          Boolean(cmd.streaming) &&
          (!this.live.streaming || this.live.streaming.requestId !== cmd.streaming!.requestId);
        this.live.streaming = cmd.streaming ? { ...cmd.streaming } : null;
        if (isNewStream) {
          this.overlay.showAnswers = true;
        }
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'answers:navigate': {
        this.overlay.activeAnswerIndex = this.clampAnswerIndex(cmd.index);
        if (this.overlay.activeAnswerIndex >= 0) {
          this.overlay.showAnswers = true;
        }
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'context:clear': {
        this.cancelPendingAnswer();
        this.live.contextCutoffTimestamp = Date.now();
        this.live.interactionId = undefined;
        this.live.queuedQuestions = [];
        this.live.hasUnsavedChanges = Boolean(this.live.sessionId);
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'interaction:set': {
        if (cmd.sessionId !== this.live.sessionId) {
          return this.ackOk();
        }
        this.live.interactionId =
          typeof cmd.interactionId === 'string' && cmd.interactionId ? cmd.interactionId : undefined;
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'queue:push': {
        if (!isRecord(cmd.question) || typeof cmd.question.id !== 'string') {
          return this.ackErr('queue:push requires a valid QueuedQuestion.');
        }
        if (this.live.status !== 'active' || cmd.question.sessionId !== this.live.sessionId ||
            !Number.isFinite(cmd.question.detectedAt) || cmd.question.detectedAt <= this.live.contextCutoffTimestamp) {
          return this.ackErr('This question belongs to an inactive or cleared session.');
        }
        if (!this.live.queuedQuestions.some((q) => q.id === cmd.question.id)) {
          if (this.live.queuedQuestions.length >= MAX_QUEUED_QUESTIONS) {
            return this.ackErr('Auto-answer queue full. Please resubmit the latest question in Chat.');
          }
          this.live.queuedQuestions = [...this.live.queuedQuestions, { ...cmd.question }];
        }
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'queue:shift': {
        if (typeof cmd.questionId !== 'string') {
          return this.ackErr('queue:shift requires questionId.');
        }
        if (this.live.queuedQuestions[0]?.id !== cmd.questionId) {
          return this.ackErr('Question is no longer at the front of the queue.');
        }
        this.live.queuedQuestions = this.live.queuedQuestions.filter(
          (q) => q.id !== cmd.questionId
        );
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'queue:clear': {
        this.live.queuedQuestions = [];
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'audio:state': {
        if (!isRecord(cmd.patch)) {
          return this.ackErr('audio:state requires a patch object.');
        }
        const p = cmd.patch;
        this.audio = {
          ...this.audio,
          ...p,
          systemLevel:
            typeof p.systemLevel === 'number' && Number.isFinite(p.systemLevel)
              ? clamp(p.systemLevel, 0, 1)
              : this.audio.systemLevel,
          micLevel:
            typeof p.micLevel === 'number' && Number.isFinite(p.micLevel)
              ? clamp(p.micLevel, 0, 1)
              : this.audio.micLevel,
          devices: Array.isArray(p.devices) ? p.devices : this.audio.devices,
        };
        // Meter changes arrive up to 15 times per second per source. Avoid copying
        // all documents and session histories for every animation sample.
        if (this.callbacks.onAudioLevels &&
            Object.keys(p).every(k => k === 'systemLevel' || k === 'micLevel')) {
          this.callbacks.onAudioLevels({
            revision: ++this.revision,
            systemLevel: this.audio.systemLevel,
            micLevel: this.audio.micLevel,
          });
        } else {
          this.bumpAndEmit();
        }
        return this.ackOk();
      }

      case 'overlay:set': {
        if (!isRecord(cmd.patch)) {
          return this.ackErr('overlay:set requires a patch object.');
        }
        const p = cmd.patch;
        const prevOpen = this.overlay.isOpen;

        if (typeof p.isOpen === 'boolean') this.overlay.isOpen = p.isOpen;
        if (typeof p.isCollapsed === 'boolean') this.overlay.isCollapsed = p.isCollapsed;
        if (typeof p.showTranscript === 'boolean') this.overlay.showTranscript = p.showTranscript;
        if (typeof p.transcriptExpanded === 'boolean') {
          this.overlay.transcriptExpanded = p.transcriptExpanded;
        }
        if (typeof p.autoScrollTranscript === 'boolean') {
          this.overlay.autoScrollTranscript = p.autoScrollTranscript;
        }
        if (typeof p.showAnswers === 'boolean') this.overlay.showAnswers = p.showAnswers;
        if (typeof p.activeAnswerIndex === 'number') {
          this.overlay.activeAnswerIndex = this.clampAnswerIndex(p.activeAnswerIndex);
        }
        if (typeof p.showChat === 'boolean') this.overlay.showChat = p.showChat;
        if (typeof p.showMenu === 'boolean') this.overlay.showMenu = p.showMenu;
        if (typeof p.chatDraft === 'string') this.overlay.chatDraft = p.chatDraft;
        if (typeof p.answerPanelHeight === 'number' && Number.isFinite(p.answerPanelHeight)) {
          this.overlay.answerPanelHeight = clamp(Math.round(p.answerPanelHeight), 120, 900);
        }
        if (typeof p.overlayWidth === 'number' && Number.isFinite(p.overlayWidth)) {
          this.overlay.overlayWidth = clamp(Math.round(p.overlayWidth), 300, 1200);
        }

        if (this.overlay.isOpen !== prevOpen) {
          const nextBounds = this.callbacks.onOverlayBoundsCmd({
            type: 'setOpen',
            isOpen: this.overlay.isOpen,
          });
          if (nextBounds) {
            this.overlay.bounds = { ...nextBounds };
          }
        }
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'overlay:toggleOpen': {
        this.overlay.isOpen = !this.overlay.isOpen;
        const nextBounds = this.callbacks.onOverlayBoundsCmd({
          type: 'setOpen',
          isOpen: this.overlay.isOpen,
        });
        if (nextBounds) {
          this.overlay.bounds = { ...nextBounds };
        }
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'overlay:toggleCollapse': {
        this.overlay.isCollapsed = !this.overlay.isCollapsed;
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'overlay:move': {
        if (
          typeof cmd.dx !== 'number' ||
          !Number.isFinite(cmd.dx) ||
          typeof cmd.dy !== 'number' ||
          !Number.isFinite(cmd.dy)
        ) {
          return this.ackErr('overlay:move requires finite dx and dy.');
        }
        const dx = clamp(Math.round(cmd.dx), -1000, 1000);
        const dy = clamp(Math.round(cmd.dy), -1000, 1000);
        const nextBounds = this.callbacks.onOverlayBoundsCmd({ type: 'move', dx, dy });
        if (nextBounds) {
          this.overlay.bounds = { ...nextBounds };
        }
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'overlay:resize': {
        if (
          typeof cmd.width !== 'number' ||
          !Number.isFinite(cmd.width) ||
          typeof cmd.height !== 'number' ||
          !Number.isFinite(cmd.height)
        ) {
          return this.ackErr('overlay:resize requires finite width and height.');
        }
        const width = clamp(Math.round(cmd.width), 300, 1200);
        const height = clamp(Math.round(cmd.height), 48, 1000);
        this.overlay.overlayWidth = width;
        const nextBounds = this.callbacks.onOverlayBoundsCmd({ type: 'resize', width, height });
        if (nextBounds) {
          this.overlay.bounds = { ...nextBounds };
        }
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'overlay:nextDisplay': {
        const nextBounds = this.callbacks.onOverlayBoundsCmd({ type: 'nextDisplay' });
        if (nextBounds) {
          this.overlay.bounds = { ...nextBounds };
        }
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'overlay:selectDisplay': {
        if (typeof cmd.displayId !== 'string' || !cmd.displayId.trim()) {
          return this.ackErr('overlay:selectDisplay requires a displayId.');
        }
        const rollback = this.captureRollbackState();
        this.appState.settings.selectedDisplayId = cmd.displayId;
        const result = await this.save();
        if (!result.ok) {
          this.restoreRollbackState(rollback);
          return this.ackErr(result.error ?? 'Failed to persist display selection.');
        }
        this.overlay.activeDisplayId = cmd.displayId;
        const nextBounds = this.callbacks.onOverlayBoundsCmd({
          type: 'selectDisplay',
          displayId: cmd.displayId,
        });
        if (nextBounds) {
          this.overlay.bounds = { ...nextBounds };
        }
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'overlay:resetPosition': {
        const rollback = this.captureRollbackState();
        if (
          this.overlay.activeDisplayId &&
          this.overlay.activeDisplayId in this.appState.settings.overlayBoundsByDisplay
        ) {
          const nextMap = { ...this.appState.settings.overlayBoundsByDisplay };
          delete nextMap[this.overlay.activeDisplayId];
          this.appState.settings.overlayBoundsByDisplay = nextMap;
        }
        const result = await this.save();
        if (!result.ok) {
          this.restoreRollbackState(rollback);
          return this.ackErr(result.error ?? 'Failed to persist overlay position reset.');
        }
        const nextBounds = this.callbacks.onOverlayBoundsCmd({ type: 'resetPosition' });
        if (nextBounds) {
          this.overlay.bounds = { ...nextBounds };
        }
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'privacy:togglePrivate': {
        const rollback = this.captureRollbackState();
        const nextPrivate = !(
          this.appState.settings.privateMode || this.appState.settings.screenCaptureExclusion
        );
        this.appState.settings = {
          ...this.appState.settings,
          privateMode: nextPrivate,
          screenCaptureExclusion: nextPrivate,
        };
        const result = await this.save();
        if (!result.ok) {
          this.restoreRollbackState(rollback);
          return this.ackErr(result.error ?? 'Failed to persist privacy setting.');
        }
        this.syncPrivacy();
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'privacy:toggleClickThrough': {
        const rollback = this.captureRollbackState();
        const nextClickThrough = !this.appState.settings.clickThrough;
        this.appState.settings = {
          ...this.appState.settings,
          clickThrough: nextClickThrough,
        };
        const result = await this.save();
        if (!result.ok) {
          this.restoreRollbackState(rollback);
          return this.ackErr(result.error ?? 'Failed to persist click-through setting.');
        }
        this.syncPrivacy();
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'window:focusMain': {
        this.callbacks.onFocusMain();
        this.overlay.isMainVisible = true;
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'window:hideMain': {
        this.callbacks.onHideMain();
        this.overlay.isMainVisible = false;
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'network:status': {
        this.live.networkOnline = Boolean(cmd.online);
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'error:set': {
        this.live.lastError = typeof cmd.message === 'string' && cmd.message ? cmd.message : null;
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'error:clear': {
        this.live.lastError = null;
        this.bumpAndEmit();
        return this.ackOk();
      }

      case 'live:request': {
        if (!isLiveAction(cmd.action)) {
          return this.ackErr('Invalid live:request action.');
        }
        if (cmd.action !== 'cancelGeneration' && this.live.status !== 'active') {
          return this.ackErr('Activate or resume a session first.');
        }
        if (cmd.action === 'chatSubmit' && (typeof cmd.payload?.text !== 'string' || !cmd.payload.text.trim())) {
          return this.ackErr('Enter a chat question.');
        }
        if (cmd.action === 'chatSubmit') {
          if (this.live.streaming) return this.ackErr('Wait for the current answer to finish or stop it before sending.');
          if (!choice(this.live.config) && !this.appState.settings.geminiApiKey.trim()) return this.ackErr('Add a Gemini API key in Settings first.');
          if (!this.live.networkOnline) return this.ackErr('Network offline. Reconnect and retry.');
          this.overlay.chatDraft = '';
          this.overlay.showAnswers = true;
          this.bumpAndEmit();
        }
        const event: LiveActionEvent = {
          action: cmd.action,
          sessionId: this.live.sessionId,
          payload:
            isRecord(cmd.payload)
              ? {
                  text: typeof cmd.payload.text === 'string' ? cmd.payload.text : undefined,
                  mode: isAnswerMode(cmd.payload.mode) ? cmd.payload.mode : undefined,
                }
              : undefined,
        };
        this.callbacks.onLiveAction(event);
        return this.ackOk();
      }

      default: {
        return this.ackErr(`Unknown command type: ${(rawCmd as { type: string }).type}`);
      }
    }
  }

  async dispatchShortcutAction(id: ShortcutId): Promise<void> {
    switch (id) {
      case 'aiAnswer':
        await this.handleCommand({ type: 'live:request', action: 'aiAnswer' });
        return;
      case 'analyzeScreen':
        await this.handleCommand({ type: 'live:request', action: 'analyzeScreen' });
        return;
      case 'toggleOverlay':
        await this.handleCommand({ type: 'overlay:toggleOpen' });
        return;
      case 'moveOverlayUp':
        await this.handleCommand({ type: 'overlay:move', dx: 0, dy: -OVERLAY_NUDGE_PX });
        return;
      case 'moveOverlayDown':
        await this.handleCommand({ type: 'overlay:move', dx: 0, dy: OVERLAY_NUDGE_PX });
        return;
      case 'moveOverlayLeft':
        await this.handleCommand({ type: 'overlay:move', dx: -OVERLAY_NUDGE_PX, dy: 0 });
        return;
      case 'moveOverlayRight':
        await this.handleCommand({ type: 'overlay:move', dx: OVERLAY_NUDGE_PX, dy: 0 });
        return;
      case 'prevAnswer':
        await this.handleCommand({
          type: 'answers:navigate',
          index: this.overlay.activeAnswerIndex - 1,
        });
        return;
      case 'nextAnswer':
        await this.handleCommand({
          type: 'answers:navigate',
          index: this.overlay.activeAnswerIndex + 1,
        });
        return;
      case 'clearAnswers':
        await this.handleCommand({ type: 'answers:clear' });
        return;
      case 'clearTranscript':
        await this.handleCommand({ type: 'transcript:clear' });
        return;
      case 'toggleMic':
        await this.handleCommand({ type: 'live:request', action: 'toggleMic' });
        return;
      case 'toggleSystemAudio':
        await this.handleCommand({ type: 'live:request', action: 'toggleSystemAudio' });
        return;
      case 'toggleAutoAnswer':
        await this.handleCommand({ type: 'live:request', action: 'toggleAutoAnswer' });
        return;
      case 'toggleTranscript':
        await this.handleCommand({
          type: 'overlay:set',
          patch: { showTranscript: !this.overlay.showTranscript },
        });
        return;
      case 'openChat':
        await this.handleCommand({
          type: 'overlay:set',
          patch: { isOpen: true, isCollapsed: false, showChat: true },
        });
        return;
      case 'toggleClickThrough':
        await this.handleCommand({ type: 'privacy:toggleClickThrough' });
        return;
      case 'cancelGeneration':
        await this.handleCommand({ type: 'live:request', action: 'cancelGeneration' });
        return;
      case 'togglePrivateMode':
        await this.handleCommand({ type: 'privacy:togglePrivate' });
        return;
      case 'saveSession':
        await this.handleCommand({ type: 'session:save', explicit: true });
        return;
      case 'openSettings':
        this.callbacks.onFocusMain();
        this.overlay.isMainVisible = true;
        this.callbacks.onLiveAction({
          action: 'openSettings',
          sessionId: this.live.sessionId,
        });
        this.bumpAndEmit();
        return;
    }
  }
}
