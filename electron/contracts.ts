import type {Choice} from './providers';
// Self-contained Electron Main process contracts mirroring src/shared/types.ts & src/shared/ipc.ts
// so tsconfig.electron.json (rootDir: "electron", module: CommonJS) compiles cleanly to dist-electron/main.js.

export type ThemeMode = 'system' | 'dark' | 'light';
export type AnswerMode = 'short' | 'detailed' | 'bullets' | 'coding';
export type SpeechEngineMode = 'gemini-live' | 'hybrid' | 'web-speech' | 'gemini-chunked';
export type AudioSourceKind = 'system' | 'mic';
export type AudioSourceStatus =
  | 'off'
  | 'starting'
  | 'active'
  | 'silence'
  | 'permission-required'
  | 'unavailable'
  | 'disconnected'
  | 'error';
export type SessionLifecycleState =
  | 'draft'
  | 'created'
  | 'activating'
  | 'active'
  | 'paused'
  | 'exited'
  | 'completed'
  | 'error';
export type ApiKeyStatus = 'unverified' | 'checking' | 'verified' | 'invalid';
export type GeminiModelId =
  | 'gemini-4-hydrogen'
  | 'gemini-4-neon'
  | 'gemini-4-carbon'
  | 'gemini-3.5-flash-lite'
  | 'gemini-3.1-flash-lite';

export type ShortcutId =
  | 'aiAnswer'
  | 'analyzeScreen'
  | 'toggleOverlay'
  | 'moveOverlayUp'
  | 'moveOverlayDown'
  | 'moveOverlayLeft'
  | 'moveOverlayRight'
  | 'prevAnswer'
  | 'nextAnswer'
  | 'clearAnswers'
  | 'clearTranscript'
  | 'toggleMic'
  | 'toggleSystemAudio'
  | 'toggleAutoAnswer'
  | 'toggleTranscript'
  | 'openChat'
  | 'toggleClickThrough'
  | 'cancelGeneration'
  | 'togglePrivateMode'
  | 'saveSession'
  | 'openSettings';

export interface ShortcutBinding {
  id: ShortcutId;
  label: string;
  description: string;
  accelerator: string;
  scope: 'global' | 'session' | 'app';
  enabled: boolean;
}

export interface ShortcutRegistrationReport {
  registered: Record<string, string>;
  failed: Record<string, string>;
  conflicts: Array<{ accelerator: string; ids: ShortcutId[] }>;
}

export interface OverlayBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DisplayDescriptor {
  id: string;
  label: string;
  bounds: OverlayBounds;
  workArea: OverlayBounds;
  scaleFactor: number;
  isPrimary: boolean;
}

export interface UploadedDocument {
  id: string;
  kind: 'resume' | 'job_description' | 'reference';
  name: string;
  mimeType: string;
  sizeBytes: number;
  textContent: string;
  base64Data?: string;
  parsedStatus?: 'ok' | 'fallback' | 'empty' | 'error';
  parseError?: string;
  uploadedAt: number;
  updatedAt?: number;
}

export interface AppSettings {
  theme: ThemeMode;
  geminiApiKey: string;
  apiKeyStatus: ApiKeyStatus;
  apiKeyLastVerifiedAt?: number;
  apiKeyLastError?: string;
  selectedModel: GeminiModelId;
  defaultExternalAnswer?: Choice | null;
  defaultNvidiaModel?: string;
  useDecisionModel: boolean;
  speechEngine: SpeechEngineMode;
  defaultSystemAudio: boolean;
  defaultMic: boolean;
  selectedMicDeviceId: string;
  selectedDisplayId: string;
  interviewLanguage: string;
  answerLanguage: string;
  simpleLanguage: boolean;
  answerMode: AnswerMode;
  codingLanguage: string;
  autoAnswer: boolean;
  autoDetectQuestions: boolean;
  autoAnswerFromMic: boolean;
  saveTranscript: boolean;
  saveAnswerHistory: boolean;
  retainScreenshots: boolean;
  autoSaveSessions: boolean;
  naturalTone: boolean;
  customInstructions: string;
  memoryTurns: number;
  privateMode: boolean;
  screenCaptureExclusion: boolean;
  alwaysOnTop: boolean;
  clickThrough: boolean;
  backgroundOpacity: number;
  windowOpacity: number;
  overlayFontScale: number;
  overlayToolbarScale: number;
  rememberOverlayPosition: boolean;
  rememberOverlaySize: boolean;
  overlayBoundsByDisplay: Record<string, OverlayBounds>;
  hideFromDockOrTaskbar: boolean;
  startMinimized: boolean;
  shortcuts: ShortcutBinding[];
}

export interface SessionConfig {
  allowGeminiSpeech?: boolean;
  externalAnswer?: Choice;
  nvidiaModel?: string;
  company: string;
  position: string;
  jobDescription: string;
  interviewLanguage: string;
  answerLanguage: string;
  simpleLanguage: boolean;
  customInstructions: string;
  resumeId?: string;
  documentIds: string[];
  additionalNotes: string;
  model: GeminiModelId;
  answerMode: AnswerMode;
  autoAnswer: boolean;
  saveTranscript: boolean;
  defaultSystemAudio: boolean;
  defaultMic: boolean;
  countdownMinutes?: number;
}

export interface TranscriptSegment {
  id: string;
  sessionId: string;
  source: AudioSourceKind | 'manual';
  speaker: 'interviewer' | 'candidate' | 'system' | 'unknown';
  text: string;
  timestamp: number;
  isFinal: boolean;
  isQuestion: boolean;
  questionConfidence?: number;
}

export interface QAEntry {
  externalAnswer?: Choice;
  nvidiaModel?: string;
  id: string;
  sessionId: string;
  question: string;
  answer: string;
  mode: AnswerMode;
  model: GeminiModelId;
  source: 'auto-speech' | 'manual' | 'screenshot' | 'chat' | 'document';
  imagePreview?: string;
  createdAt: number;
  durationMs?: number;
  firstTokenMs?: number;
  interactionId?: string;
  error?: string;
}

export interface SavedSession {
  id: string;
  kind: 'live' | 'mock';
  status: SessionLifecycleState;
  title: string;
  createdAt: number;
  updatedAt: number;
  elapsedSeconds: number;
  model: GeminiModelId;
  answerMode: AnswerMode;
  config?: SessionConfig;
  transcript: TranscriptSegment[];
  qaList: QAEntry[];
  mockConfig?: Record<string, unknown>;
  mockTurns?: Array<Record<string, unknown>>;
  overallScore?: Record<string, unknown>;
  notes?: string;
  savedExplicitly: boolean;
}

export interface StreamingAnswerState {
  statusText?: string;
  externalAnswer?: Choice;
  nvidiaModel?: string;
  requestId: string;
  sessionId: string;
  qaId: string;
  question: string;
  answer: string;
  mode: AnswerMode;
  model: GeminiModelId;
  source: QAEntry['source'];
  imagePreview?: string;
  startedAt: number;
  firstTokenMs?: number;
}

export interface AudioRuntimeState {
  system: AudioSourceStatus;
  systemMessage?: string;
  systemLevel: number;
  mic: AudioSourceStatus;
  micMessage?: string;
  micLevel: number;
  activeEngine: 'gemini-live' | 'web-speech' | 'gemini-chunked' | 'none';
  devices: Array<{ deviceId: string; label: string }>;
}

export interface OverlayRuntimeState {
  isOpen: boolean;
  isCollapsed: boolean;
  showTranscript: boolean;
  transcriptExpanded: boolean;
  autoScrollTranscript: boolean;
  showAnswers: boolean;
  activeAnswerIndex: number;
  showChat: boolean;
  showMenu: boolean;
  chatDraft: string;
  answerPanelHeight: number;
  overlayWidth: number;
  activeDisplayId: string;
  bounds: OverlayBounds | null;
  alwaysOnTop: boolean;
  clickThrough: boolean;
  nativeContentProtection: boolean;
  isMainVisible: boolean;
  platform: string;
}

export interface QueuedQuestion {
  sessionId: string;
  id: string;
  text: string;
  source: AudioSourceKind;
  detectedAt: number;
  confidence: number;
}

export interface LiveSessionState {
  sessionId: string | null;
  status: SessionLifecycleState;
  title: string;
  config: SessionConfig | null;
  createdAt: number | null;
  elapsedSeconds: number;
  timerRunning: boolean;
  timerStartedAt: number | null;
  contextCutoffTimestamp: number;
  interactionId?: string;
  transcript: TranscriptSegment[];
  interimSystem: TranscriptSegment | null;
  interimMic: TranscriptSegment | null;
  qaList: QAEntry[];
  streaming: StreamingAnswerState | null;
  queuedQuestions: QueuedQuestion[];
  hasUnsavedChanges: boolean;
  lastSavedAt: number | null;
  lastError: string | null;
  networkOnline: boolean;
}

export interface AppStateSnapshot {
  schemaVersion: number;
  settings: AppSettings;
  documents: UploadedDocument[];
  sessions: SavedSession[];
}

export interface AuthoritativeRuntimeSnapshot {
  revision: number;
  app: AppStateSnapshot;
  live: LiveSessionState;
  overlay: OverlayRuntimeState;
  audio: AudioRuntimeState;
  shortcuts: ShortcutRegistrationReport;
  displays: DisplayDescriptor[];
  safeStorageAvailable: boolean;
  dataFilePath: string;
}

export interface ScreenshotResult {
  dataUrl: string;
  base64: string;
  mimeType: string;
  width: number;
  height: number;
  displayId: string;
  sourceName: string;
}

export interface ShieldTestResult {
  protectionRequested: boolean;
  overlayWasVisible: boolean;
  overlayDetectedInCapture: 'excluded' | 'possibly-visible' | 'inconclusive';
  displayName: string;
  note: string;
  testedAt: number;
}

export interface CommandAck {
  ok: boolean;
  revision: number;
  sessionId?: string | null;
  error?: string;
}

export interface LiveActionEvent {
  action:
    | 'aiAnswer'
    | 'analyzeScreen'
    | 'cancelGeneration'
    | 'toggleMic'
    | 'toggleSystemAudio'
    | 'toggleAutoAnswer'
    | 'chatSubmit'
    | 'retryLast'
    | 'openSettings'
    | 'stopAudio';
  sessionId: string | null;
  payload?: { text?: string; mode?: AnswerMode };
}

export interface AudioLevels {
  revision: number;
  systemLevel: number;
  micLevel: number;
}

export const IPC_CHANNELS = {
  getSnapshot: 'runtime:get-snapshot',
  command: 'runtime:command',
  snapshotEvent: 'runtime:snapshot',
  audioLevels: 'runtime:audio-levels',
  liveActionEvent: 'runtime:live-action',
  captureScreenshot: 'desktop:capture-screenshot',
  testCaptureShield: 'desktop:test-capture-shield',
  listDisplays: 'desktop:list-displays',
  savePdf: 'dialog:save-pdf',
  saveJson: 'dialog:save-json',
  openJson: 'dialog:open-json',
  openExternal: 'shell:open-external',
  getSystemPermissions: 'desktop:get-permissions',
  openPermissionSettings: 'desktop:open-permission-settings',
  windowMinimize: 'window:minimize',
  windowMaximize: 'window:maximize',
  windowClose: 'window:close',
  zoomSet: 'window:set-zoom',
  setOverlayContentSize: 'overlay:set-content-size',
  overlayReady: 'overlay:ready',
} as const;

export const CURRENT_SCHEMA_VERSION = 2;

export const DEFAULT_SHORTCUTS: ShortcutBinding[] = [
  { id: 'aiAnswer', label: 'AI Answer', description: 'Generate an answer for the latest question.', accelerator: 'CommandOrControl+Enter', scope: 'session', enabled: true },
  { id: 'analyzeScreen', label: 'Analyze Screen', description: 'Capture the selected display and analyze it.', accelerator: 'CommandOrControl+Shift+Enter', scope: 'global', enabled: true },
  { id: 'toggleOverlay', label: 'Hide or Show Overlay', description: 'Show or hide the floating toolbar.', accelerator: 'CommandOrControl+Shift+H', scope: 'global', enabled: true },
  { id: 'moveOverlayUp', label: 'Move Overlay Up', description: 'Nudge the floating overlay upward.', accelerator: 'CommandOrControl+Shift+Up', scope: 'global', enabled: true },
  { id: 'moveOverlayDown', label: 'Move Overlay Down', description: 'Nudge the floating overlay downward.', accelerator: 'CommandOrControl+Shift+Down', scope: 'global', enabled: true },
  { id: 'moveOverlayLeft', label: 'Move Overlay Left', description: 'Nudge the floating overlay left.', accelerator: 'CommandOrControl+Shift+Left', scope: 'global', enabled: true },
  { id: 'moveOverlayRight', label: 'Move Overlay Right', description: 'Nudge the floating overlay right.', accelerator: 'CommandOrControl+Shift+Right', scope: 'global', enabled: true },
  { id: 'prevAnswer', label: 'Previous Answer', description: 'View the previous answer in this session.', accelerator: 'CommandOrControl+Left', scope: 'session', enabled: true },
  { id: 'nextAnswer', label: 'Next Answer', description: 'View the next answer in this session.', accelerator: 'CommandOrControl+Right', scope: 'session', enabled: true },
  { id: 'clearAnswers', label: 'Clear Answers', description: 'Clear generated answers for the active session.', accelerator: 'CommandOrControl+Backspace', scope: 'session', enabled: true },
  { id: 'clearTranscript', label: 'Clear Transcript', description: 'Clear the live transcript for the active session.', accelerator: 'CommandOrControl+Shift+Backspace', scope: 'session', enabled: true },
  { id: 'toggleMic', label: 'Toggle Microphone', description: 'Turn microphone capture on or off.', accelerator: 'CommandOrControl+Alt+M', scope: 'global', enabled: true },
  { id: 'toggleSystemAudio', label: 'Toggle System Audio', description: 'Turn computer audio capture on or off.', accelerator: 'CommandOrControl+Alt+A', scope: 'global', enabled: true },
  { id: 'toggleAutoAnswer', label: 'Toggle Auto Answer', description: 'Pause or resume automatic question answering.', accelerator: 'CommandOrControl+Shift+L', scope: 'global', enabled: true },
  { id: 'toggleTranscript', label: 'Toggle Transcript', description: 'Show or hide the live transcript panel.', accelerator: 'CommandOrControl+Alt+T', scope: 'global', enabled: true },
  { id: 'openChat', label: 'Open Chat Input', description: 'Expand and focus the manual chat box.', accelerator: 'CommandOrControl+Alt+C', scope: 'global', enabled: true },
  { id: 'toggleClickThrough', label: 'Toggle Click-Through', description: 'Toggle mouse pass-through and recover interaction.', accelerator: 'CommandOrControl+Shift+X', scope: 'global', enabled: true },
  { id: 'cancelGeneration', label: 'Cancel Generation', description: 'Stop the active AI response stream.', accelerator: 'Escape', scope: 'session', enabled: true },
  { id: 'togglePrivateMode', label: 'Toggle Privacy Protection', description: 'Toggle OS screen-capture exclusion request.', accelerator: 'CommandOrControl+Alt+P', scope: 'global', enabled: true },
  { id: 'saveSession', label: 'Save Session', description: 'Persist the current session locally (in-app).', accelerator: 'CommandOrControl+S', scope: 'app', enabled: true },
  { id: 'openSettings', label: 'Open Settings', description: 'Focus Studio and open Settings.', accelerator: 'CommandOrControl+,', scope: 'app', enabled: true },
];

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'system',
  geminiApiKey: '',
  apiKeyStatus: 'unverified',
  selectedModel: 'gemini-4-hydrogen',
  useDecisionModel: true,
  speechEngine: 'gemini-live',
  defaultSystemAudio: true,
  defaultMic: false,
  selectedMicDeviceId: '',
  selectedDisplayId: '',
  interviewLanguage: 'en-US',
  answerLanguage: 'en-US',
  simpleLanguage: false,
  answerMode: 'short',
  codingLanguage: 'TypeScript',
  autoAnswer: true,
  autoDetectQuestions: true,
  autoAnswerFromMic: false,
  saveTranscript: true,
  saveAnswerHistory: true,
  retainScreenshots: false,
  autoSaveSessions: true,
  naturalTone: true,
  customInstructions: 'Sound natural, calm, and direct in first person. Lead with the main point and reference concrete details from my resume when relevant.',
  memoryTurns: 8,
  privateMode: true,
  screenCaptureExclusion: true,
  alwaysOnTop: true,
  clickThrough: false,
  backgroundOpacity: 0.9,
  windowOpacity: 1.0,
  overlayFontScale: 1.0,
  overlayToolbarScale: 1.0,
  rememberOverlayPosition: true,
  rememberOverlaySize: true,
  overlayBoundsByDisplay: {},
  hideFromDockOrTaskbar: false,
  startMinimized: false,
  shortcuts: DEFAULT_SHORTCUTS,
};

export function createEmptyLiveState(): LiveSessionState {
  return {
    sessionId: null,
    status: 'draft',
    title: '',
    config: null,
    createdAt: null,
    elapsedSeconds: 0,
    timerRunning: false,
    timerStartedAt: null,
    contextCutoffTimestamp: 0,
    interactionId: undefined,
    transcript: [],
    interimSystem: null,
    interimMic: null,
    qaList: [],
    streaming: null,
    queuedQuestions: [],
    hasUnsavedChanges: false,
    lastSavedAt: null,
    lastError: null,
    networkOnline: true,
  };
}
