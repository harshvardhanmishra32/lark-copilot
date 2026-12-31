import type {Choice} from '../../electron/providers';
export type AppRoute = 'home' | 'create' | 'live' | 'mock' | 'documents' | 'history' | 'settings';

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
  accelerator: string; // Electron accelerator e.g. CommandOrControl+Shift+Enter
  scope: 'global' | 'session' | 'app';
  enabled: boolean;
}

export interface ShortcutRegistrationReport {
  registered: Record<string, string>; // id -> accelerator
  failed: Record<string, string>; // id -> reason
  conflicts: Array<{ accelerator: string; ids: ShortcutId[] }>;
}

export interface UploadedDocument {
  id: string;
  kind: 'resume' | 'job_description' | 'reference';
  name: string;
  mimeType: string;
  sizeBytes: number;
  textContent: string;
  base64Data?: string; // preserved for PDF/image visual analysis
  parsedStatus?: 'ok' | 'fallback' | 'empty' | 'error';
  parseError?: string;
  uploadedAt: number;
  updatedAt?: number;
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
  interviewLanguage: string; // BCP-47 e.g. en-US
  answerLanguage: string; // BCP-47 e.g. en-US
  simpleLanguage: boolean;
  answerMode: AnswerMode;
  codingLanguage: string;
  autoAnswer: boolean;
  autoDetectQuestions: boolean;
  autoAnswerFromMic: boolean; // false by default so user speech doesn't trigger answers
  saveTranscript: boolean; // respect opt-out everywhere
  saveAnswerHistory: boolean;
  retainScreenshots: boolean;
  autoSaveSessions: boolean;
  naturalTone: boolean;
  customInstructions: string;
  memoryTurns: number; // 1..20
  privateMode: boolean; // user-controlled privacy master toggle
  screenCaptureExclusion: boolean; // maps to setContentProtection
  alwaysOnTop: boolean;
  clickThrough: boolean;
  backgroundOpacity: number; // 0.25..1.0 (CSS glass alpha; keeps text crisp)
  windowOpacity: number; // 0.5..1.0 (optional full window dim; default 1.0)
  overlayFontScale: number; // 0.85..1.35
  overlayToolbarScale: number; // 0.9..1.2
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
  imagePreview?: string; // only retained when retainScreenshots === true
  createdAt: number;
  durationMs?: number;
  firstTokenMs?: number;
  interactionId?: string;
  error?: string;
}

export interface RubricScore {
  overall: number;
  technicalDepth: number;
  clarity: number;
  structure: number;
  relevance: number;
  conciseness: number;
  strengths: string[];
  improvements: string[];
  sampleUpgrade?: string;
  scoredWith: string;
}

export interface MockTurn {
  id: string;
  role: 'interviewer' | 'candidate';
  content: string;
  timestamp: number;
  score?: RubricScore;
}

export interface MockSessionConfig {
  externalAnswer?: Choice;
  role: string;
  company: string;
  interviewType: 'behavioral' | 'technical' | 'system-design' | 'coding' | 'mixed';
  difficulty: 'junior' | 'mid' | 'senior' | 'staff';
  questionCount: number;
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
  mockConfig?: MockSessionConfig;
  mockTurns?: MockTurn[];
  overallScore?: RubricScore;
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
  activeAnswerIndex: number; // -1 when empty
  showChat: boolean;
  showMenu: boolean;
  chatDraft: string;
  answerPanelHeight: number;
  overlayWidth: number;
  activeDisplayId: string;
  bounds: OverlayBounds | null;
  alwaysOnTop: boolean;
  clickThrough: boolean;
  nativeContentProtection: boolean; // exact value applied to BrowserWindow.setContentProtection
  isMainVisible: boolean;
  platform: string;
  overlayNotice?: { message: string; tone: 'ok' | 'warn' | 'err'; at: number } | null;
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
  timerStartedAt: number | null; // monotonic epoch anchor when running
  contextCutoffTimestamp: number; // clearContext excludes older transcript items from prompts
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
  | { type: 'session:updateMeta'; sessionId: string; patch: Partial<Pick<SavedSession, 'title' | 'notes' | 'config'>> }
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
  | { type: 'overlay:set'; patch: Partial<Pick<OverlayRuntimeState, 'isOpen' | 'isCollapsed' | 'showTranscript' | 'transcriptExpanded' | 'autoScrollTranscript' | 'showAnswers' | 'activeAnswerIndex' | 'showChat' | 'showMenu' | 'chatDraft' | 'answerPanelHeight' | 'overlayWidth'>> }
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
  | { type: 'live:request'; action: 'aiAnswer' | 'analyzeScreen' | 'cancelGeneration' | 'toggleMic' | 'toggleSystemAudio' | 'toggleAutoAnswer' | 'chatSubmit' | 'retryLast'; payload?: { text?: string; mode?: AnswerMode } };

export interface CommandAck {
  ok: boolean;
  revision: number;
  sessionId?: string | null;
  error?: string;
}

export interface LiveActionEvent {
  action: 'aiAnswer' | 'analyzeScreen' | 'cancelGeneration' | 'stopAudio' | 'toggleMic' | 'toggleSystemAudio' | 'toggleAutoAnswer' | 'chatSubmit' | 'retryLast' | 'openSettings';
  sessionId: string | null;
  payload?: { text?: string; mode?: AnswerMode };
}

export const CURRENT_SCHEMA_VERSION = 2;

export const DEFAULT_SHORTCUTS: ShortcutBinding[] = [
  {
    id: 'aiAnswer',
    label: 'AI Answer',
    description: 'Generate an answer for the latest question.',
    accelerator: 'CommandOrControl+Enter',
    scope: 'session',
    enabled: true,
  },
  {
    id: 'analyzeScreen',
    label: 'Analyze Screen',
    description: 'Capture the selected display and analyze it.',
    accelerator: 'CommandOrControl+Shift+Enter',
    scope: 'global',
    enabled: true,
  },
  {
    id: 'toggleOverlay',
    label: 'Hide or Show Overlay',
    description: 'Show or hide the floating toolbar.',
    accelerator: 'CommandOrControl+Shift+H',
    scope: 'global',
    enabled: true,
  },
  {
    id: 'moveOverlayUp',
    label: 'Move Overlay Up',
    description: 'Nudge the floating overlay upward.',
    accelerator: 'CommandOrControl+Shift+Up',
    scope: 'global',
    enabled: true,
  },
  {
    id: 'moveOverlayDown',
    label: 'Move Overlay Down',
    description: 'Nudge the floating overlay downward.',
    accelerator: 'CommandOrControl+Shift+Down',
    scope: 'global',
    enabled: true,
  },
  {
    id: 'moveOverlayLeft',
    label: 'Move Overlay Left',
    description: 'Nudge the floating overlay left.',
    accelerator: 'CommandOrControl+Shift+Left',
    scope: 'global',
    enabled: true,
  },
  {
    id: 'moveOverlayRight',
    label: 'Move Overlay Right',
    description: 'Nudge the floating overlay right.',
    accelerator: 'CommandOrControl+Shift+Right',
    scope: 'global',
    enabled: true,
  },
  {
    id: 'prevAnswer',
    label: 'Previous Answer',
    description: 'View the previous answer in this session.',
    accelerator: 'CommandOrControl+Left',
    scope: 'session',
    enabled: true,
  },
  {
    id: 'nextAnswer',
    label: 'Next Answer',
    description: 'View the next answer in this session.',
    accelerator: 'CommandOrControl+Right',
    scope: 'session',
    enabled: true,
  },
  {
    id: 'clearAnswers',
    label: 'Clear Answers',
    description: 'Clear generated answers for the active session.',
    accelerator: 'CommandOrControl+Backspace',
    scope: 'session',
    enabled: true,
  },
  {
    id: 'clearTranscript',
    label: 'Clear Transcript',
    description: 'Clear the live transcript for the active session.',
    accelerator: 'CommandOrControl+Shift+Backspace',
    scope: 'session',
    enabled: true,
  },
  {
    id: 'toggleMic',
    label: 'Toggle Microphone',
    description: 'Turn microphone capture on or off.',
    accelerator: 'CommandOrControl+Alt+M',
    scope: 'global',
    enabled: true,
  },
  {
    id: 'toggleSystemAudio',
    label: 'Toggle System Audio',
    description: 'Turn computer audio capture on or off.',
    accelerator: 'CommandOrControl+Alt+A',
    scope: 'global',
    enabled: true,
  },
  {
    id: 'toggleAutoAnswer',
    label: 'Toggle Auto Answer',
    description: 'Pause or resume automatic question answering.',
    accelerator: 'CommandOrControl+Shift+L',
    scope: 'global',
    enabled: true,
  },
  {
    id: 'toggleTranscript',
    label: 'Toggle Transcript',
    description: 'Show or hide the live transcript panel.',
    accelerator: 'CommandOrControl+Alt+T',
    scope: 'global',
    enabled: true,
  },
  {
    id: 'openChat',
    label: 'Open Chat Input',
    description: 'Expand and focus the manual chat box.',
    accelerator: 'CommandOrControl+Alt+C',
    scope: 'global',
    enabled: true,
  },
  {
    id: 'toggleClickThrough',
    label: 'Toggle Click-Through',
    description: 'Toggle mouse pass-through and recover interaction.',
    accelerator: 'CommandOrControl+Shift+X',
    scope: 'global',
    enabled: true,
  },
  {
    id: 'cancelGeneration',
    label: 'Cancel Generation',
    description: 'Stop the active AI response stream.',
    accelerator: 'Escape',
    scope: 'session',
    enabled: true,
  },
  {
    id: 'togglePrivateMode',
    label: 'Toggle Privacy Protection',
    description: 'Toggle OS screen-capture exclusion request.',
    accelerator: 'CommandOrControl+Alt+P',
    scope: 'global',
    enabled: true,
  },
  {
    id: 'saveSession',
    label: 'Save Session',
    description: 'Persist the current session locally (in-app).',
    accelerator: 'CommandOrControl+S',
    scope: 'app',
    enabled: true,
  },
  {
    id: 'openSettings',
    label: 'Open Settings',
    description: 'Focus Studio and open Settings.',
    accelerator: 'CommandOrControl+,',
    scope: 'app',
    enabled: true,
  },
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
  customInstructions:
    'Sound natural, calm, and direct in first person. Lead with the main point and reference concrete details from my resume when relevant.',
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

export function createDefaultSessionConfig(settings: AppSettings): SessionConfig {
  return {
    company: '',
    position: '',
    jobDescription: '',
    interviewLanguage: settings.interviewLanguage,
    answerLanguage: settings.answerLanguage,
    simpleLanguage: settings.simpleLanguage,
    customInstructions: settings.customInstructions,
    resumeId: undefined,
    documentIds: [],
    additionalNotes: '',
    model: settings.selectedModel,
    externalAnswer: settings.defaultExternalAnswer ?? undefined,
    nvidiaModel: settings.defaultNvidiaModel,
    answerMode: settings.answerMode,
    autoAnswer: settings.autoAnswer,
    saveTranscript: settings.saveTranscript,
    defaultSystemAudio: settings.defaultSystemAudio,
    defaultMic: settings.defaultMic,
  };
}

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

export const SUPPORTED_LANGUAGES: Array<{ code: string; label: string }> = [
  { code: 'en-US', label: 'English (US)' },
  { code: 'en-GB', label: 'English (UK)' },
  { code: 'en-IN', label: 'English (India)' },
  { code: 'hi-IN', label: 'Hindi' },
  { code: 'es-ES', label: 'Spanish' },
  { code: 'fr-FR', label: 'French' },
  { code: 'de-DE', label: 'German' },
  { code: 'pt-BR', label: 'Portuguese (Brazil)' },
  { code: 'ja-JP', label: 'Japanese' },
  { code: 'ko-KR', label: 'Korean' },
  { code: 'zh-CN', label: 'Chinese (Simplified)' },
  { code: 'ar-SA', label: 'Arabic' },
];
