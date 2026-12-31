import {
  CURRENT_SCHEMA_VERSION,
  createDefaultSessionConfig,
  DEFAULT_SETTINGS,
  DEFAULT_SHORTCUTS,
  type AppSettings,
  type AppStateSnapshot,
  type QAEntry,
  type SavedSession,
  type ShortcutBinding,
  type TranscriptSegment,
  type UploadedDocument,
} from './types';

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function mergeShortcuts(raw: unknown): ShortcutBinding[] {
  if (!Array.isArray(raw)) return DEFAULT_SHORTCUTS.map((s) => ({ ...s }));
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function migrateSettings(raw: Record<string, unknown>): AppSettings {
  const language = typeof raw.language === 'string' ? raw.language : DEFAULT_SETTINGS.interviewLanguage;
  const legacyOpacity = finiteNumber(raw.overlayOpacity);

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
    apiKeyLastVerifiedAt: finiteNumber(raw.apiKeyLastVerifiedAt),
    apiKeyLastError: typeof raw.apiKeyLastError === 'string' ? raw.apiKeyLastError : undefined,
    selectedModel:
      raw.selectedModel === 'gemini-4-hydrogen' ||
      raw.selectedModel === 'gemini-4-neon' ||
      raw.selectedModel === 'gemini-4-carbon' ||
      raw.selectedModel === 'gemini-3.5-flash-lite' ||
      raw.selectedModel === 'gemini-3.1-flash-lite'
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
      typeof raw.interviewLanguage === 'string' ? raw.interviewLanguage : language,
    answerLanguage: typeof raw.answerLanguage === 'string' ? raw.answerLanguage : language,
    simpleLanguage:
      typeof raw.simpleLanguage === 'boolean'
        ? raw.simpleLanguage
        : DEFAULT_SETTINGS.simpleLanguage,
    answerMode:
      raw.answerMode === 'short' ||
      raw.answerMode === 'detailed' ||
      raw.answerMode === 'bullets' ||
      raw.answerMode === 'coding'
        ? raw.answerMode
        : DEFAULT_SETTINGS.answerMode,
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
    // Always reset click-through on load/migrate to prevent lockout.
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
    overlayBoundsByDisplay: isPlainObject(raw.overlayBoundsByDisplay)
      ? (raw.overlayBoundsByDisplay as AppSettings['overlayBoundsByDisplay'])
      : {},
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

function migrateConfig(value: unknown) {
  if (!isPlainObject(value)) return undefined;
  const settings = migrateSettings({ ...value, selectedModel: value.model });
  const text = (v: unknown) => typeof v === 'string' ? v : '';
  return {
    ...createDefaultSessionConfig(settings),
    company: text(value.company),
    position: text(value.position),
    jobDescription: text(value.jobDescription),
    additionalNotes: text(value.additionalNotes),
    resumeId: text(value.resumeId) || undefined,
    documentIds: Array.isArray(value.documentIds)
      ? value.documentIds.filter((id): id is string => typeof id === 'string') : [],
    countdownMinutes: finiteNumber(value.countdownMinutes),
  };
}

function isMockConfig(v: unknown): v is NonNullable<SavedSession['mockConfig']> {
  return isPlainObject(v) && typeof v.role === 'string' && typeof v.company === 'string'
    && ['behavioral','technical','system-design','coding','mixed'].includes(String(v.interviewType))
    && ['junior','mid','senior','staff'].includes(String(v.difficulty))
    && finiteNumber(v.questionCount) !== undefined;
}

function isScore(v: unknown): v is NonNullable<SavedSession['overallScore']> {
  return isPlainObject(v) && ['overall','technicalDepth','clarity','structure','relevance','conciseness']
    .every(k => finiteNumber(v[k]) !== undefined)
    && [v.strengths,v.improvements].every(a => Array.isArray(a) && a.every(t => typeof t === 'string'))
    && typeof v.scoredWith === 'string';
}

function migrateSession(raw: Record<string, unknown>): SavedSession | null {
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null;
  const sessionId = raw.id;
  const createdAt = finiteNumber(raw.createdAt) ?? Date.now();
  const updatedAt = finiteNumber(raw.updatedAt) ?? createdAt;

  const transcript: TranscriptSegment[] = Array.isArray(raw.transcript)
    ? raw.transcript
        .filter((item): item is Record<string, unknown> => isPlainObject(item))
        .map((t) => ({
          id: typeof t.id === 'string' ? t.id : `seg_${Math.random().toString(36).slice(2, 8)}`,
          sessionId: typeof t.sessionId === 'string' ? t.sessionId : sessionId,
          source: t.source === 'system' || t.source === 'mic' || t.source === 'manual' ? t.source : 'manual',
          speaker:
            t.speaker === 'interviewer' ||
            t.speaker === 'candidate' ||
            t.speaker === 'system' ||
            t.speaker === 'unknown'
              ? t.speaker
              : 'unknown',
          text: typeof t.text === 'string' ? t.text : '',
          timestamp: finiteNumber(t.timestamp) ?? createdAt,
          isFinal: typeof t.isFinal === 'boolean' ? t.isFinal : true,
          isQuestion: typeof t.isQuestion === 'boolean' ? t.isQuestion : false,
          questionConfidence: finiteNumber(t.questionConfidence),
        }))
    : [];

  const qaList: QAEntry[] = Array.isArray(raw.qaList)
    ? raw.qaList
        .filter((item): item is Record<string, unknown> => isPlainObject(item))
        .map((q) => ({
          id: typeof q.id === 'string' ? q.id : `qa_${Math.random().toString(36).slice(2, 8)}`,
          sessionId: typeof q.sessionId === 'string' ? q.sessionId : sessionId,
          question: typeof q.question === 'string' ? q.question : '',
          answer: typeof q.answer === 'string' ? q.answer : '',
          mode:
            q.mode === 'short' ||
            q.mode === 'detailed' ||
            q.mode === 'bullets' ||
            q.mode === 'coding'
              ? q.mode
              : 'short',
          model:
            q.model === 'gemini-4-hydrogen' ||
            q.model === 'gemini-4-neon' ||
            q.model === 'gemini-4-carbon' ||
            q.model === 'gemini-3.5-flash-lite' ||
            q.model === 'gemini-3.1-flash-lite'
              ? q.model
              : DEFAULT_SETTINGS.selectedModel,
          source:
            q.source === 'auto-speech' ||
            q.source === 'manual' ||
            q.source === 'screenshot' ||
            q.source === 'chat' ||
            q.source === 'document'
              ? q.source
              : 'manual',
          imagePreview: typeof q.imagePreview === 'string' ? q.imagePreview : undefined,
          createdAt: finiteNumber(q.createdAt) ?? createdAt,
          durationMs: finiteNumber(q.durationMs),
          firstTokenMs: finiteNumber(q.firstTokenMs),
          interactionId: typeof q.interactionId === 'string' ? q.interactionId : undefined,
          error: typeof q.error === 'string' ? q.error : undefined,
        }))
    : [];

  const config = migrateConfig(raw.config);
  const status =
    raw.status === 'draft' ||
    raw.status === 'created' ||
    raw.status === 'activating' ||
    raw.status === 'active' ||
    raw.status === 'paused' ||
    raw.status === 'exited' ||
    raw.status === 'completed' ||
    raw.status === 'error'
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
    model:
      raw.model === 'gemini-4-hydrogen' ||
      raw.model === 'gemini-4-neon' ||
      raw.model === 'gemini-4-carbon' ||
      raw.model === 'gemini-3.5-flash-lite' ||
      raw.model === 'gemini-3.1-flash-lite'
        ? raw.model
        : DEFAULT_SETTINGS.selectedModel,
    answerMode:
      raw.answerMode === 'short' ||
      raw.answerMode === 'detailed' ||
      raw.answerMode === 'bullets' ||
      raw.answerMode === 'coding'
        ? raw.answerMode
        : DEFAULT_SETTINGS.answerMode,
    config,
    transcript: config?.saveTranscript === false ? [] : transcript,
    qaList,
    mockConfig: isMockConfig(raw.mockConfig) ? raw.mockConfig : undefined,
    mockTurns: Array.isArray(raw.mockTurns) ? (raw.mockTurns as SavedSession['mockTurns']) : undefined,
    overallScore: isScore(raw.overallScore) ? raw.overallScore
      : undefined,
    notes: typeof raw.notes === 'string' ? raw.notes : undefined,
    savedExplicitly: typeof raw.savedExplicitly === 'boolean' ? raw.savedExplicitly : true,
  };
}

export function migrateStateSnapshot(raw?: unknown): AppStateSnapshot {
  if (!isPlainObject(raw)) {
    return {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      settings: { ...DEFAULT_SETTINGS, shortcuts: DEFAULT_SHORTCUTS.map((s) => ({ ...s })) },
      documents: [],
      sessions: [],
    };
  }
  const obj = raw;
  const settingsObj = isPlainObject(obj.settings) ? obj.settings : {};

  const documents: UploadedDocument[] = Array.isArray(obj.documents)
    ? obj.documents.filter(
        (d): d is UploadedDocument =>
          isPlainObject(d) && typeof d.id === 'string' && typeof d.name === 'string'
          && typeof d.mimeType === 'string' && typeof d.textContent === 'string'
          && finiteNumber(d.sizeBytes) !== undefined && finiteNumber(d.uploadedAt) !== undefined
          && (d.kind === 'resume' || d.kind === 'reference' || d.kind === 'job_description')
      )
    : [];

  const sessions: SavedSession[] = Array.isArray(obj.sessions)
    ? obj.sessions
        .filter((s): s is Record<string, unknown> => isPlainObject(s))
        .map(migrateSession)
        .filter((s): s is SavedSession => s !== null)
    : [];

  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    settings: migrateSettings(settingsObj),
    documents,
    sessions,
  };
}
