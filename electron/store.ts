import { app, safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {
  CURRENT_SCHEMA_VERSION,
  DEFAULT_SETTINGS,
  DEFAULT_SHORTCUTS,
  type AppSettings,
  type AppStateSnapshot,
  type OverlayBounds,
  type QAEntry,
  type SavedSession,
  type SessionLifecycleState,
  type ShortcutBinding,
  type TranscriptSegment,
  type UploadedDocument,
} from './contracts';

const STATE_FILE_NAME = 'lark-copilot-state.json';

export interface SaveResult {
  ok: boolean;
  error?: string;
}

export interface LoadStateResult {
  state: AppStateSnapshot;
  recoveredFromCorruption: boolean;
  backupPath?: string;
  migrated: boolean;
  error?: string;
}

type DiskSettings = AppSettings & {
  encryptedGeminiApiKey?: string;
};

type DiskSnapshot = {
  schemaVersion: number;
  settings: DiskSettings;
  documents: UploadedDocument[];
  sessions: SavedSession[];
};

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function cloneDefaultShortcuts(): ShortcutBinding[] {
  return DEFAULT_SHORTCUTS.map((s) => ({ ...s }));
}

export function createDefaultStateSnapshot(): AppStateSnapshot {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    settings: {
      ...DEFAULT_SETTINGS,
      overlayBoundsByDisplay: {},
      shortcuts: cloneDefaultShortcuts(),
    },
    documents: [],
    sessions: [],
  };
}

export function mergeShortcuts(raw: unknown): ShortcutBinding[] {
  if (!Array.isArray(raw)) return cloneDefaultShortcuts();
  const byId = new Map<string, Partial<ShortcutBinding>>();
  for (const item of raw) {
    if (item && typeof item === 'object' && typeof (item as ShortcutBinding).id === 'string') {
      byId.set((item as ShortcutBinding).id, item as Partial<ShortcutBinding>);
    }
  }
  return DEFAULT_SHORTCUTS.map((def) => {
    const saved = byId.get(def.id);
    if (!saved) return { ...def };
    return {
      ...def,
      accelerator:
        typeof saved.accelerator === 'string' && saved.accelerator.trim()
          ? saved.accelerator.trim()
          : def.accelerator,
      enabled: typeof saved.enabled === 'boolean' ? saved.enabled : def.enabled,
    };
  });
}

function sanitizeOverlayBoundsByDisplay(raw: unknown): Record<string, OverlayBounds> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, OverlayBounds> = {};
  for (const [displayId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!displayId || !value || typeof value !== 'object' || Array.isArray(value)) continue;
    const b = value as Record<string, unknown>;
    if (
      typeof b.x === 'number' &&
      Number.isFinite(b.x) &&
      typeof b.y === 'number' &&
      Number.isFinite(b.y) &&
      typeof b.width === 'number' &&
      Number.isFinite(b.width) &&
      typeof b.height === 'number' &&
      Number.isFinite(b.height)
    ) {
      result[displayId] = {
        x: Math.round(b.x),
        y: Math.round(b.y),
        width: Math.max(300, Math.round(b.width)),
        height: Math.max(48, Math.round(b.height)),
      };
    }
  }
  return result;
}

function isValidLifecycleStatus(value: unknown): value is SessionLifecycleState {
  return (
    value === 'draft' ||
    value === 'created' ||
    value === 'activating' ||
    value === 'active' ||
    value === 'paused' ||
    value === 'exited' ||
    value === 'completed' ||
    value === 'error'
  );
}

function isValidModelId(value: unknown): value is AppSettings['selectedModel'] {
  return (
    value === 'gemini-4-hydrogen' ||
    value === 'gemini-4-neon' ||
    value === 'gemini-4-carbon' ||
    value === 'gemini-3.5-flash-lite' ||
    value === 'gemini-3.1-flash-lite'
  );
}

function isValidAnswerMode(value: unknown): value is AppSettings['answerMode'] {
  return value === 'short' || value === 'detailed' || value === 'bullets' || value === 'coding';
}

function migrateSettings(raw: Record<string, unknown>): AppSettings {
  const legacyLanguage =
    typeof raw.language === 'string' && raw.language.trim()
      ? raw.language.trim()
      : DEFAULT_SETTINGS.interviewLanguage;
  const legacyOpacity = typeof raw.overlayOpacity === 'number' ? raw.overlayOpacity : undefined;

  return {
    ...DEFAULT_SETTINGS,
    theme:
      raw.theme === 'light' || raw.theme === 'dark' || raw.theme === 'system'
        ? raw.theme
        : DEFAULT_SETTINGS.theme,
    geminiApiKey: typeof raw.geminiApiKey === 'string' ? raw.geminiApiKey : '',
    apiKeyStatus:
      raw.apiKeyStatus === 'verified' ||
      raw.apiKeyStatus === 'invalid' ||
      raw.apiKeyStatus === 'checking' ||
      raw.apiKeyStatus === 'unverified'
        ? raw.apiKeyStatus
        : 'unverified',
    apiKeyLastVerifiedAt:
      typeof raw.apiKeyLastVerifiedAt === 'number' && Number.isFinite(raw.apiKeyLastVerifiedAt)
        ? raw.apiKeyLastVerifiedAt
        : undefined,
    apiKeyLastError: typeof raw.apiKeyLastError === 'string' ? raw.apiKeyLastError : undefined,
    defaultExternalAnswer: raw.defaultExternalAnswer as AppSettings["defaultExternalAnswer"],
    defaultNvidiaModel: typeof raw.defaultNvidiaModel === 'string' ? raw.defaultNvidiaModel : undefined,
    selectedModel: isValidModelId(raw.selectedModel)
      ? raw.selectedModel
      : DEFAULT_SETTINGS.selectedModel,
    useDecisionModel:
      typeof raw.useDecisionModel === 'boolean'
        ? raw.useDecisionModel
        : DEFAULT_SETTINGS.useDecisionModel,
    speechEngine:
      raw.speechEngine === 'gemini-live' ||
      raw.speechEngine === 'hybrid' ||
      raw.speechEngine === 'web-speech' ||
      raw.speechEngine === 'gemini-chunked'
        ? raw.speechEngine
        : DEFAULT_SETTINGS.speechEngine,
    defaultSystemAudio:
      typeof raw.defaultSystemAudio === 'boolean'
        ? raw.defaultSystemAudio
        : DEFAULT_SETTINGS.defaultSystemAudio,
    defaultMic:
      typeof raw.defaultMic === 'boolean' ? raw.defaultMic : DEFAULT_SETTINGS.defaultMic,
    selectedMicDeviceId:
      typeof raw.selectedMicDeviceId === 'string' ? raw.selectedMicDeviceId : '',
    selectedDisplayId: typeof raw.selectedDisplayId === 'string' ? raw.selectedDisplayId : '',
    interviewLanguage:
      typeof raw.interviewLanguage === 'string' && raw.interviewLanguage.trim()
        ? raw.interviewLanguage
        : legacyLanguage,
    answerLanguage:
      typeof raw.answerLanguage === 'string' && raw.answerLanguage.trim()
        ? raw.answerLanguage
        : legacyLanguage,
    simpleLanguage:
      typeof raw.simpleLanguage === 'boolean'
        ? raw.simpleLanguage
        : DEFAULT_SETTINGS.simpleLanguage,
    answerMode: isValidAnswerMode(raw.answerMode) ? raw.answerMode : DEFAULT_SETTINGS.answerMode,
    codingLanguage:
      typeof raw.codingLanguage === 'string' && raw.codingLanguage.trim()
        ? raw.codingLanguage
        : DEFAULT_SETTINGS.codingLanguage,
    autoAnswer:
      typeof raw.autoAnswer === 'boolean' ? raw.autoAnswer : DEFAULT_SETTINGS.autoAnswer,
    autoDetectQuestions:
      typeof raw.autoDetectQuestions === 'boolean'
        ? raw.autoDetectQuestions
        : DEFAULT_SETTINGS.autoDetectQuestions,
    autoAnswerFromMic:
      typeof raw.autoAnswerFromMic === 'boolean'
        ? raw.autoAnswerFromMic
        : DEFAULT_SETTINGS.autoAnswerFromMic,
    saveTranscript:
      typeof raw.saveTranscript === 'boolean'
        ? raw.saveTranscript
        : DEFAULT_SETTINGS.saveTranscript,
    saveAnswerHistory:
      typeof raw.saveAnswerHistory === 'boolean'
        ? raw.saveAnswerHistory
        : DEFAULT_SETTINGS.saveAnswerHistory,
    retainScreenshots:
      typeof raw.retainScreenshots === 'boolean'
        ? raw.retainScreenshots
        : DEFAULT_SETTINGS.retainScreenshots,
    autoSaveSessions:
      typeof raw.autoSaveSessions === 'boolean'
        ? raw.autoSaveSessions
        : DEFAULT_SETTINGS.autoSaveSessions,
    naturalTone:
      typeof raw.naturalTone === 'boolean' ? raw.naturalTone : DEFAULT_SETTINGS.naturalTone,
    customInstructions:
      typeof raw.customInstructions === 'string'
        ? raw.customInstructions
        : DEFAULT_SETTINGS.customInstructions,
    memoryTurns: Math.round(clampNumber(raw.memoryTurns, 1, 20, DEFAULT_SETTINGS.memoryTurns)),
    privateMode:
      typeof raw.privateMode === 'boolean' ? raw.privateMode : DEFAULT_SETTINGS.privateMode,
    screenCaptureExclusion:
      typeof raw.screenCaptureExclusion === 'boolean'
        ? raw.screenCaptureExclusion
        : DEFAULT_SETTINGS.screenCaptureExclusion,
    alwaysOnTop:
      typeof raw.alwaysOnTop === 'boolean' ? raw.alwaysOnTop : DEFAULT_SETTINGS.alwaysOnTop,
    clickThrough: false,
    backgroundOpacity: clampNumber(
      raw.backgroundOpacity ?? legacyOpacity,
      0.25,
      1,
      DEFAULT_SETTINGS.backgroundOpacity
    ),
    windowOpacity: clampNumber(raw.windowOpacity, 0.5, 1, DEFAULT_SETTINGS.windowOpacity),
    overlayFontScale: clampNumber(
      raw.overlayFontScale,
      0.85,
      1.35,
      DEFAULT_SETTINGS.overlayFontScale
    ),
    overlayToolbarScale: clampNumber(
      raw.overlayToolbarScale,
      0.9,
      1.2,
      DEFAULT_SETTINGS.overlayToolbarScale
    ),
    rememberOverlayPosition:
      typeof raw.rememberOverlayPosition === 'boolean'
        ? raw.rememberOverlayPosition
        : DEFAULT_SETTINGS.rememberOverlayPosition,
    rememberOverlaySize:
      typeof raw.rememberOverlaySize === 'boolean'
        ? raw.rememberOverlaySize
        : DEFAULT_SETTINGS.rememberOverlaySize,
    overlayBoundsByDisplay: sanitizeOverlayBoundsByDisplay(raw.overlayBoundsByDisplay),
    hideFromDockOrTaskbar:
      typeof raw.hideFromDockOrTaskbar === 'boolean'
        ? raw.hideFromDockOrTaskbar
        : DEFAULT_SETTINGS.hideFromDockOrTaskbar,
    startMinimized:
      typeof raw.startMinimized === 'boolean'
        ? raw.startMinimized
        : DEFAULT_SETTINGS.startMinimized,
    shortcuts: mergeShortcuts(raw.shortcuts),
  };
}

function migrateSession(raw: Record<string, unknown>): SavedSession | null {
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null;
  const sessionId = raw.id;
  const createdAt =
    typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt)
      ? raw.createdAt
      : Date.now();
  const updatedAt =
    typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
      ? raw.updatedAt
      : createdAt;

  const transcript: TranscriptSegment[] = Array.isArray(raw.transcript)
    ? raw.transcript
        .filter(
          (item): item is Record<string, unknown> =>
            Boolean(item && typeof item === 'object' && !Array.isArray(item))
        )
        .map((t) => ({
          id: typeof t.id === 'string' && t.id ? t.id : `seg_${Math.random().toString(36).slice(2, 8)}`,
          sessionId: typeof t.sessionId === 'string' && t.sessionId ? t.sessionId : sessionId,
          source:
            t.source === 'system' || t.source === 'mic' || t.source === 'manual'
              ? t.source
              : 'manual',
          speaker:
            t.speaker === 'interviewer' ||
            t.speaker === 'candidate' ||
            t.speaker === 'system' ||
            t.speaker === 'unknown'
              ? t.speaker
              : 'unknown',
          text: typeof t.text === 'string' ? t.text : '',
          timestamp:
            typeof t.timestamp === 'number' && Number.isFinite(t.timestamp)
              ? t.timestamp
              : createdAt,
          isFinal: typeof t.isFinal === 'boolean' ? t.isFinal : true,
          isQuestion: typeof t.isQuestion === 'boolean' ? t.isQuestion : false,
          questionConfidence:
            typeof t.questionConfidence === 'number' && Number.isFinite(t.questionConfidence)
              ? t.questionConfidence
              : undefined,
        }))
    : [];

  const qaList: QAEntry[] = Array.isArray(raw.qaList)
    ? raw.qaList
        .filter(
          (item): item is Record<string, unknown> =>
            Boolean(item && typeof item === 'object' && !Array.isArray(item))
        )
        .map((q) => ({
          id: typeof q.id === 'string' && q.id ? q.id : `qa_${Math.random().toString(36).slice(2, 8)}`,
          sessionId: typeof q.sessionId === 'string' && q.sessionId ? q.sessionId : sessionId,
          question: typeof q.question === 'string' ? q.question : '',
          answer: typeof q.answer === 'string' ? q.answer : '',
          mode: isValidAnswerMode(q.mode) ? q.mode : 'short',
          externalAnswer: q.externalAnswer as import("./providers").Choice | undefined,
          nvidiaModel: typeof q.nvidiaModel === 'string' ? q.nvidiaModel : undefined,
          model: isValidModelId(q.model) ? q.model : DEFAULT_SETTINGS.selectedModel,
          source:
            q.source === 'auto-speech' ||
            q.source === 'manual' ||
            q.source === 'screenshot' ||
            q.source === 'chat' ||
            q.source === 'document'
              ? q.source
              : 'manual',
          imagePreview: typeof q.imagePreview === 'string' ? q.imagePreview : undefined,
          createdAt:
            typeof q.createdAt === 'number' && Number.isFinite(q.createdAt)
              ? q.createdAt
              : createdAt,
          durationMs:
            typeof q.durationMs === 'number' && Number.isFinite(q.durationMs)
              ? q.durationMs
              : undefined,
          firstTokenMs:
            typeof q.firstTokenMs === 'number' && Number.isFinite(q.firstTokenMs)
              ? q.firstTokenMs
              : undefined,
          interactionId: typeof q.interactionId === 'string' ? q.interactionId : undefined,
          error: typeof q.error === 'string' ? q.error : undefined,
        }))
    : [];

  const status: SessionLifecycleState = isValidLifecycleStatus(raw.status)
    ? raw.status
    : 'completed';

  return {
    id: sessionId,
    kind: raw.kind === 'mock' ? 'mock' : 'live',
    status,
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title : 'Untitled session',
    createdAt,
    updatedAt,
    elapsedSeconds:
      typeof raw.elapsedSeconds === 'number' && Number.isFinite(raw.elapsedSeconds)
        ? Math.max(0, Math.round(raw.elapsedSeconds))
        : Math.max(0, Math.round((updatedAt - createdAt) / 1000)),
    model: isValidModelId(raw.model) ? raw.model : DEFAULT_SETTINGS.selectedModel,
    answerMode: isValidAnswerMode(raw.answerMode) ? raw.answerMode : DEFAULT_SETTINGS.answerMode,
    config:
      raw.config && typeof raw.config === 'object' && !Array.isArray(raw.config)
        ? (raw.config as SavedSession['config'])
        : undefined,
    transcript,
    qaList,
    mockConfig:
      raw.mockConfig && typeof raw.mockConfig === 'object' && !Array.isArray(raw.mockConfig)
        ? (raw.mockConfig as SavedSession['mockConfig'])
        : undefined,
    mockTurns: Array.isArray(raw.mockTurns) ? (raw.mockTurns as SavedSession['mockTurns']) : undefined,
    overallScore:
      raw.overallScore && typeof raw.overallScore === 'object' && !Array.isArray(raw.overallScore)
        ? (raw.overallScore as SavedSession['overallScore'])
        : undefined,
    notes: typeof raw.notes === 'string' ? raw.notes : undefined,
    savedExplicitly: typeof raw.savedExplicitly === 'boolean' ? raw.savedExplicitly : true,
  };
}

function migrateDocuments(raw: unknown): UploadedDocument[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (d): d is UploadedDocument =>
      Boolean(
        d &&
          typeof d === 'object' &&
          !Array.isArray(d) &&
          typeof (d as UploadedDocument).id === 'string' &&
          (d as UploadedDocument).id.trim().length > 0
      )
  );
}

export function migrateStateSnapshot(raw?: unknown): {
  state: AppStateSnapshot;
  migrated: boolean;
} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { state: createDefaultStateSnapshot(), migrated: false };
  }

  const obj = raw as Record<string, unknown>;
  const settingsObj =
    obj.settings && typeof obj.settings === 'object' && !Array.isArray(obj.settings)
      ? (obj.settings as Record<string, unknown>)
      : {};
  const sourceVersion =
    typeof obj.schemaVersion === 'number' && Number.isFinite(obj.schemaVersion)
      ? obj.schemaVersion
      : 1;

  const sessions: SavedSession[] = Array.isArray(obj.sessions)
    ? obj.sessions
        .filter(
          (s): s is Record<string, unknown> =>
            Boolean(s && typeof s === 'object' && !Array.isArray(s))
        )
        .map(migrateSession)
        .filter((s): s is SavedSession => s !== null)
    : [];

  return {
    state: {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      settings: migrateSettings(settingsObj),
      documents: migrateDocuments(obj.documents),
      sessions,
    },
    migrated: sourceVersion < CURRENT_SCHEMA_VERSION,
  };
}

export function isSafeStorageAvailable(): boolean {
  try {
    return (
      typeof safeStorage !== 'undefined' &&
      typeof safeStorage.isEncryptionAvailable === 'function' &&
      safeStorage.isEncryptionAvailable()
    );
  } catch {
    return false;
  }
}

export class StateStore {
  private readonly explicitPath?: string;
  private tempSeq = 0;
  private writeEpoch = 0;
  private writeChain: Promise<SaveResult> = Promise.resolve({ ok: true });
  private preservedEncryptedApiKey: string | null = null;

  constructor(filePath?: string) {
    this.explicitPath = filePath;
  }

  getFilePath(): string {
    return this.explicitPath ?? path.join(app.getPath('userData'), STATE_FILE_NAME);
  }

  isSafeStorageAvailable(): boolean {
    return isSafeStorageAvailable();
  }

  private hydrateApiKey(
    migrated: AppStateSnapshot,
    rawSettings: Record<string, unknown>,
    rawRoot: Record<string, unknown>
  ): void {
    this.preservedEncryptedApiKey = null;

    const encryptedField =
      typeof rawSettings.encryptedGeminiApiKey === 'string' &&
      rawSettings.encryptedGeminiApiKey.length > 0
        ? rawSettings.encryptedGeminiApiKey
        : typeof rawRoot.encryptedGeminiApiKey === 'string' &&
            rawRoot.encryptedGeminiApiKey.length > 0
          ? rawRoot.encryptedGeminiApiKey
          : null;

    if (!encryptedField) {
      return;
    }

    if (!this.isSafeStorageAvailable()) {
      this.preservedEncryptedApiKey = encryptedField;
      migrated.settings.apiKeyStatus = 'unverified';
      return;
    }

    try {
      const decrypted = safeStorage.decryptString(Buffer.from(encryptedField, 'base64'));
      migrated.settings.geminiApiKey = decrypted;
      this.preservedEncryptedApiKey = null;
    } catch {
      // Preserve encrypted key in memory so unrelated saves do not wipe it.
      this.preservedEncryptedApiKey = encryptedField;
      migrated.settings.apiKeyStatus = 'unverified';
      if (!migrated.settings.geminiApiKey) {
        migrated.settings.geminiApiKey = '';
      }
    }
  }

  public clearPreservedEncryptedApiKey(): void {
    this.preservedEncryptedApiKey = null;
  }

  private serializeForDisk(state: AppStateSnapshot, forgetLockedKey = false, requireEncryption = false): string {
    const diskSettings: DiskSettings = {
      ...state.settings,
      overlayBoundsByDisplay: { ...state.settings.overlayBoundsByDisplay },
      shortcuts: state.settings.shortcuts.map((s) => ({ ...s })),
    };

    const plainKey = diskSettings.geminiApiKey;
    if (plainKey && this.isSafeStorageAvailable()) {
      try {
        diskSettings.encryptedGeminiApiKey = safeStorage
          .encryptString(plainKey)
          .toString('base64');
        diskSettings.geminiApiKey = '';
        this.preservedEncryptedApiKey = null;
      } catch {
        throw new Error('Could not encrypt the API key. Unlock your operating system keychain and retry.');
      }
    } else {
      if (requireEncryption) throw Error("Encrypted storage required");
      // If the keychain is unavailable, keep new credentials only in memory.
      diskSettings.geminiApiKey = '';
      if (this.preservedEncryptedApiKey && !forgetLockedKey) {
        diskSettings.encryptedGeminiApiKey = this.preservedEncryptedApiKey;
      } else {
        delete diskSettings.encryptedGeminiApiKey;
      }
    }

    const diskPayload: DiskSnapshot = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      settings: diskSettings,
      documents: state.documents,
      sessions: state.sessions,
    };

    return JSON.stringify(diskPayload, null, 2);
  }

  load(): LoadStateResult {
    this.preservedEncryptedApiKey = null;
    const filePath = this.getFilePath();
    if (!fs.existsSync(filePath)) {
      return {
        state: createDefaultStateSnapshot(),
        recoveredFromCorruption: false,
        migrated: false,
      };
    }

    let rawText: string;
    try {
      rawText = fs.readFileSync(filePath, 'utf-8');
    } catch (err) {
      return {
        state: createDefaultStateSnapshot(),
        recoveredFromCorruption: false,
        migrated: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Root state value is not a JSON object.');
      }
    } catch (err) {
      const backupPath = path.join(
        path.dirname(filePath),
        `lark-copilot-state.corrupt.${Date.now()}.json`
      );
      let finalBackupPath: string | undefined;
      try {
        fs.renameSync(filePath, backupPath);
        finalBackupPath = backupPath;
      } catch {
        finalBackupPath = undefined;
      }
      return {
        state: createDefaultStateSnapshot(),
        recoveredFromCorruption: true,
        backupPath: finalBackupPath,
        migrated: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    const rawRoot = parsed as Record<string, unknown>;
    const rawSettings =
      rawRoot.settings && typeof rawRoot.settings === 'object' && !Array.isArray(rawRoot.settings)
        ? (rawRoot.settings as Record<string, unknown>)
        : {};

    const { state, migrated } = migrateStateSnapshot(rawRoot);
    this.hydrateApiKey(state, rawSettings, rawRoot);

    return {
      state,
      recoveredFromCorruption: false,
      migrated,
    };
  }

  private async writeAtomic(
    filePath: string,
    serialized: string,
    epoch: number
  ): Promise<SaveResult> {
    if (epoch !== this.writeEpoch) {
      return { ok: false, error: 'Superseded by synchronous save.' };
    }

    const dir = path.dirname(filePath);
    const tempPath = `${filePath}.${process.pid}.${Date.now()}.${++this.tempSeq}.tmp`;

    try {
      await fs.promises.mkdir(dir, { recursive: true });
      if (epoch !== this.writeEpoch) {
        return { ok: false, error: 'Superseded by synchronous save.' };
      }
      await fs.promises.writeFile(tempPath, serialized, { encoding: 'utf-8', mode: 0o600 });
      try {
        await fs.promises.chmod(tempPath, 0o600);
      } catch {
        // Best effort on filesystems without POSIX modes
      }
      if (epoch !== this.writeEpoch) {
        try {
          await fs.promises.unlink(tempPath);
        } catch {
          // Ignore cleanup failure
        }
        return { ok: false, error: 'Superseded by synchronous save.' };
      }
      // Commit in the same turn as the epoch check, before a shutdown flush can run.
      fs.renameSync(tempPath, filePath);
      return { ok: true };
    } catch (err) {
      try {
        await fs.promises.unlink(tempPath);
      } catch {
        // Ignore cleanup failure
      }
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  save(state: AppStateSnapshot, forgetLockedKey = false): Promise<SaveResult> {
    const filePath = this.getFilePath();
    const epoch = this.writeEpoch;
    let serialized: string;
    try {
      serialized = this.serializeForDisk(state, forgetLockedKey);
    } catch (err) {
      return Promise.resolve({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    const nextWrite = this.writeChain
      .catch(() => ({ ok: true as const }))
      .then(() => this.writeAtomic(filePath, serialized, epoch));
    this.writeChain = nextWrite;
    if (!forgetLockedKey) return nextWrite;
    return nextWrite.then((result) => {
      if (result.ok) this.clearPreservedEncryptedApiKey();
      return result;
    });
  }

  saveSync(state: AppStateSnapshot, requireEncryption = false): SaveResult {
    ++this.writeEpoch;
    const filePath = this.getFilePath();
    const dir = path.dirname(filePath);
    const tempPath = `${filePath}.${process.pid}.${Date.now()}.${++this.tempSeq}.tmp`;

    try {
      const serialized = this.serializeForDisk(state, false, requireEncryption);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(tempPath, serialized, { encoding: 'utf-8', mode: 0o600 });
      try {
        fs.chmodSync(tempPath, 0o600);
      } catch {
        // Best effort on filesystems without POSIX modes
      }
      fs.renameSync(tempPath, filePath);
      return { ok: true };
    } catch (err) {
      try {
        fs.unlinkSync(tempPath);
      } catch {
        // Ignore cleanup failure
      }
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

export function createStateStore(filePath?: string): StateStore {
  return new StateStore(filePath);
}
