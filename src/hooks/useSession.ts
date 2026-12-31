import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_SETTINGS,
  DEFAULT_SHORTCUTS,
  CURRENT_SCHEMA_VERSION,
  createEmptyLiveState,
  type AudioRuntimeState,
  type AuthoritativeRuntimeSnapshot,
  type CommandAck,
  type LiveActionEvent,
  type QAEntry,
  type SessionCommand,
  type SessionConfig,
  type TranscriptSegment,
} from '../shared/types';
import { createId, loadBrowserState, persistBrowserState } from '../shared/storage';

function sanitizeQAForStorage(entry: QAEntry, retainScreenshots: boolean): QAEntry {
  if (retainScreenshots) return { ...entry };
  const { imagePreview: _omitted, ...rest } = entry;
  return rest;
}

function resetAudioRuntime(audio: AudioRuntimeState): AudioRuntimeState {
  return {
    ...audio,
    system: 'off',
    systemMessage: undefined,
    systemLevel: 0,
    mic: 'off',
    micMessage: undefined,
    micLevel: 0,
    activeEngine: 'none',
  };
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

function createInitialBrowserSnapshot(): AuthoritativeRuntimeSnapshot {
  const app = loadBrowserState();
  return {
    revision: 1,
    app,
    live: createEmptyLiveState(),
    overlay: {
      isOpen: false,
      isCollapsed: false,
      showTranscript: true,
      transcriptExpanded: false,
      autoScrollTranscript: true,
      showAnswers: true,
      activeAnswerIndex: -1,
      showChat: false,
      showMenu: false,
      chatDraft: '',
      answerPanelHeight: 300,
      overlayWidth: 740,
      activeDisplayId: 'browser',
      bounds: null,
      alwaysOnTop: false,
      clickThrough: false,
      nativeContentProtection: false,
      isMainVisible: true,
      platform: 'web',
    },
    audio: {
      system: 'off',
      systemLevel: 0,
      mic: 'off',
      micLevel: 0,
      activeEngine: 'none',
      devices: [],
    },
    shortcuts: { registered: {}, failed: {}, conflicts: [] },
    displays: [],
    safeStorageAvailable: false,
    dataFilePath: 'Browser localStorage',
  };
}

function applyBrowserCommand(
  prev: AuthoritativeRuntimeSnapshot,
  cmd: SessionCommand
): { next: AuthoritativeRuntimeSnapshot; ack: CommandAck } {
  const revision = prev.revision + 1;
  let app = prev.app;
  let live = prev.live;
  let overlay = prev.overlay;
  let audio = prev.audio;
  let shouldPersist = false;

  switch (cmd.type) {
    case 'settings:update':
      app = { ...app, settings: { ...app.settings, ...cmd.patch } };
      if (cmd.patch.clickThrough === true) {
        overlay = { ...overlay, clickThrough: true, showMenu: false };
      } else if (cmd.patch.clickThrough === false) {
        overlay = { ...overlay, clickThrough: false };
      }
      shouldPersist = true;
      break;
    case 'settings:reset':
      app = {
        ...app,
        settings: { ...DEFAULT_SETTINGS, shortcuts: DEFAULT_SHORTCUTS.map((s) => ({ ...s })) },
      };
      live = { ...live, interactionId: undefined };
      overlay = {
        ...overlay,
        alwaysOnTop: DEFAULT_SETTINGS.alwaysOnTop,
        clickThrough: DEFAULT_SETTINGS.clickThrough,
      };
      shouldPersist = true;
      break;
    case 'data:wipeAll':
      app = {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        settings: { ...DEFAULT_SETTINGS, shortcuts: DEFAULT_SHORTCUTS.map((s) => ({ ...s })) },
        documents: [],
        sessions: [],
      };
      live = createEmptyLiveState();
      overlay = { ...overlay, activeAnswerIndex: -1, chatDraft: '', clickThrough: false };
      audio = resetAudioRuntime(audio);
      shouldPersist = true;
      break;
    case 'document:upsert': {
      const idx = app.documents.findIndex((d) => d.id === cmd.document.id);
      const docs =
        idx >= 0
          ? app.documents.map((d) => (d.id === cmd.document.id ? cmd.document : d))
          : [cmd.document, ...app.documents];
      app = { ...app, documents: docs };
      if (live.sessionId) {
        live = { ...live, interactionId: undefined };
      }
      shouldPersist = true;
      break;
    }
    case 'document:delete':
      app = { ...app, documents: app.documents.filter((d) => d.id !== cmd.id) };
      if (live.sessionId) {
        live = { ...live, interactionId: undefined };
      }
      shouldPersist = true;
      break;
    case 'session:create': {
      const now = Date.now();
      const id = createId('sess');
      const title =
        cmd.title?.trim() ||
        [cmd.config.position, cmd.config.company].filter(Boolean).join(' · ') ||
        'Interview session';
      const newSess = {
        id,
        kind: 'live' as const,
        status: cmd.activateNow ? ('active' as const) : ('created' as const),
        title,
        createdAt: now,
        updatedAt: now,
        elapsedSeconds: 0,
        model: cmd.config.model,
        answerMode: cmd.config.answerMode,
        config: cmd.config,
        transcript: [],
        qaList: [],
        savedExplicitly: true,
      };
      app = { ...app, sessions: [newSess, ...app.sessions] };
      if (cmd.activateNow) {
        live = {
          ...createEmptyLiveState(),
          sessionId: id,
          status: 'active',
          title,
          config: cmd.config,
          createdAt: now,
          timerRunning: true,
          timerStartedAt: now,
          lastSavedAt: now,
        };
        overlay = { ...overlay, activeAnswerIndex: -1, chatDraft: '' };
        audio = resetAudioRuntime(audio);
      }
      shouldPersist = true;
      break;
    }
    case 'session:activate': {
      const found = app.sessions.find((s) => s.id === cmd.sessionId);
      if (!found) {
        return { next: prev, ack: { ok: false, revision: prev.revision, error: 'Session not found.' } };
      }
      const now = Date.now();
      live = {
        ...createEmptyLiveState(),
        sessionId: found.id,
        status: 'active',
        title: found.title,
        config: found.config ?? null,
        createdAt: found.createdAt,
        elapsedSeconds: found.elapsedSeconds ?? 0,
        timerRunning: true,
        timerStartedAt: now,
        transcript: found.transcript,
        qaList: found.qaList,
        lastSavedAt: found.updatedAt,
      };
      overlay = {
        ...overlay,
        activeAnswerIndex: found.qaList.length - 1,
        chatDraft: '',
      };
      audio = resetAudioRuntime(audio);
      break;
    }
    case 'session:pause': {
      const elapsed =
        live.timerRunning && live.timerStartedAt
          ? live.elapsedSeconds + Math.floor((Date.now() - live.timerStartedAt) / 1000)
          : live.elapsedSeconds;
      live = {
        ...live,
        status: 'paused',
        elapsedSeconds: elapsed,
        timerRunning: false,
        timerStartedAt: null,
        interimSystem: null,
        interimMic: null,
      };
      audio = resetAudioRuntime(audio);
      break;
    }
    case 'session:resume':
      if (live.sessionId) {
        live = { ...live, status: 'active', timerRunning: true, timerStartedAt: Date.now() };
      }
      break;
    case 'session:exit':
    case 'session:end': {
      const now = Date.now();
      const elapsed =
        live.timerRunning && live.timerStartedAt
          ? live.elapsedSeconds + Math.floor((now - live.timerStartedAt) / 1000)
          : live.elapsedSeconds;
      const nextStatus = cmd.type === 'session:end' ? 'completed' : 'exited';
      if (live.sessionId) {
        const allowTranscript =
          app.settings.saveTranscript && (live.config?.saveTranscript ?? true);
        const allowAnswers = app.settings.saveAnswerHistory;
        const retainScreenshots = app.settings.retainScreenshots;
        const saved = {
          id: live.sessionId,
          kind: 'live' as const,
          status: nextStatus as 'completed' | 'exited',
          title: live.title || 'Interview session',
          createdAt: live.createdAt ?? now,
          updatedAt: now,
          elapsedSeconds: elapsed,
          model: live.config?.model ?? app.settings.selectedModel,
          answerMode: live.config?.answerMode ?? app.settings.answerMode,
          config: live.config ?? undefined,
          transcript: allowTranscript ? live.transcript : [],
          qaList: allowAnswers
            ? live.qaList.map((entry) => sanitizeQAForStorage(entry, retainScreenshots))
            : [],
          savedExplicitly: true,
        };
        const exists = app.sessions.some((s) => s.id === saved.id);
        app = {
          ...app,
          sessions: exists
            ? app.sessions.map((s) => (s.id === saved.id ? saved : s))
            : [saved, ...app.sessions],
        };
        shouldPersist = true;
      }
      live = {
        ...live,
        status: nextStatus,
        elapsedSeconds: elapsed,
        timerRunning: false,
        timerStartedAt: null,
        interimSystem: null,
        interimMic: null,
        streaming: null,
        queuedQuestions: [],
        hasUnsavedChanges: false,
        lastSavedAt: now,
      };
      audio = resetAudioRuntime(audio);
      break;
    }
    case 'session:save': {
      if (!live.sessionId) {
        return { next: prev, ack: { ok: false, revision: prev.revision, error: 'No active session to save.' } };
      }
      const now = Date.now();
      const elapsed =
        live.timerRunning && live.timerStartedAt
          ? live.elapsedSeconds + Math.floor((now - live.timerStartedAt) / 1000)
          : live.elapsedSeconds;
      const allowTranscript =
        app.settings.saveTranscript && (live.config?.saveTranscript ?? true);
      const allowAnswers = app.settings.saveAnswerHistory;
      const retainScreenshots = app.settings.retainScreenshots;
      const saved = {
        id: live.sessionId,
        kind: 'live' as const,
        status: live.status,
        title: live.title || 'Interview session',
        createdAt: live.createdAt ?? now,
        updatedAt: now,
        elapsedSeconds: elapsed,
        model: live.config?.model ?? app.settings.selectedModel,
        answerMode: live.config?.answerMode ?? app.settings.answerMode,
        config: live.config ?? undefined,
        transcript: allowTranscript ? live.transcript : [],
        qaList: allowAnswers
          ? live.qaList.map((entry) => sanitizeQAForStorage(entry, retainScreenshots))
          : [],
        savedExplicitly: Boolean(cmd.explicit ?? true),
      };
      const exists = app.sessions.some((s) => s.id === saved.id);
      app = {
        ...app,
        sessions: exists
          ? app.sessions.map((s) => (s.id === saved.id ? saved : s))
          : [saved, ...app.sessions],
      };
      live = { ...live, hasUnsavedChanges: false, lastSavedAt: now };
      shouldPersist = true;
      break;
    }
    case 'session:delete':
      app = { ...app, sessions: app.sessions.filter((s) => s.id !== cmd.sessionId) };
      if (live.sessionId === cmd.sessionId) {
        live = createEmptyLiveState();
        overlay = { ...overlay, activeAnswerIndex: -1, chatDraft: '' };
        audio = resetAudioRuntime(audio);
      }
      shouldPersist = true;
      break;
    case 'session:duplicate': {
      const orig = app.sessions.find((s) => s.id === cmd.sessionId);
      if (!orig) return { next: prev, ack: { ok: false, revision: prev.revision, error: 'Session not found.' } };
      const now = Date.now();
      const allowTranscript =
        app.settings.saveTranscript && (orig.config?.saveTranscript ?? true);
      const allowAnswers = app.settings.saveAnswerHistory;
      const retainScreenshots = app.settings.retainScreenshots;
      app = {
        ...app,
        sessions: [
          {
            ...orig,
            id: createId('sess'),
            title: `${orig.title} (Copy)`,
            status: 'created',
            createdAt: now,
            updatedAt: now,
            elapsedSeconds: 0,
            transcript: allowTranscript ? orig.transcript.map((seg) => ({ ...seg })) : [],
            qaList: allowAnswers
              ? orig.qaList.map((entry) => sanitizeQAForStorage(entry, retainScreenshots))
              : [],
          },
          ...app.sessions,
        ],
      };
      shouldPersist = true;
      break;
    }
    case 'session:updateMeta': {
      const orig = app.sessions.find((s) => s.id === cmd.sessionId);
      app = {
        ...app,
        sessions: app.sessions.map((s) =>
          s.id === cmd.sessionId ? { ...s, ...cmd.patch, updatedAt: Date.now() } : s
        ),
      };
      if (live.sessionId === cmd.sessionId) {
        const configChanged = Boolean(
          cmd.patch.config && didPromptConfigChange(orig?.config, cmd.patch.config)
        );
        live = {
          ...live,
          ...(cmd.patch.title ? { title: cmd.patch.title } : {}),
          ...(cmd.patch.config ? { config: { ...cmd.patch.config } } : {}),
          ...(configChanged ? { interactionId: undefined } : {}),
        };
      }
      shouldPersist = true;
      break;
    }
    case 'session:saveMock': {
      const allowTranscript =
        app.settings.saveTranscript && (cmd.session.config?.saveTranscript ?? true);
      const allowAnswers = app.settings.saveAnswerHistory;
      const retainScreenshots = app.settings.retainScreenshots;
      const sanitizedMock = {
        ...cmd.session,
        kind: 'mock' as const,
        updatedAt: Date.now(),
        transcript: allowTranscript ? cmd.session.transcript : [],
        qaList: allowAnswers
          ? cmd.session.qaList.map((entry) => sanitizeQAForStorage(entry, retainScreenshots))
          : [],
        savedExplicitly: true,
      };
      const exists = app.sessions.some((s) => s.id === sanitizedMock.id);
      app = {
        ...app,
        sessions: exists
          ? app.sessions.map((s) => (s.id === sanitizedMock.id ? sanitizedMock : s))
          : [sanitizedMock, ...app.sessions],
      };
      shouldPersist = true;
      break;
    }
    case 'sessions:import': {
      const allowGlobalTranscript = app.settings.saveTranscript;
      const allowAnswers = app.settings.saveAnswerHistory;
      const retainScreenshots = app.settings.retainScreenshots;
      const map = new Map(app.sessions.map((s) => [s.id, s]));
      for (const s of cmd.sessions) {
        const allowTx = allowGlobalTranscript && (s.config?.saveTranscript ?? true);
        map.set(s.id, {
          ...s,
          transcript: allowTx && Array.isArray(s.transcript) ? s.transcript : [],
          qaList: allowAnswers && Array.isArray(s.qaList)
            ? s.qaList.map((entry) => sanitizeQAForStorage(entry, retainScreenshots))
            : [],
        });
      }
      app = { ...app, sessions: Array.from(map.values()).sort((a, b) => b.updatedAt - a.updatedAt) };
      shouldPersist = true;
      break;
    }
    case 'transcript:clear':
      live = {
        ...live,
        transcript: [],
        interimSystem: null,
        interimMic: null,
        contextCutoffTimestamp: Date.now(),
        interactionId: undefined,
        queuedQuestions: [],
        hasUnsavedChanges: true,
      };
      break;
    case 'transcript:add':
      if (
        live.status === 'active' &&
        (!live.sessionId || cmd.segment.sessionId === live.sessionId)
      ) {
        live = { ...live, transcript: [...live.transcript, cmd.segment], hasUnsavedChanges: true };
      }
      break;
    case 'transcript:update': {
      const idx = live.transcript.findIndex((s) => s.id === cmd.id);
      if (idx >= 0) {
        const current = live.transcript[idx];
        const nextSeg: TranscriptSegment = {
          ...current,
          ...(typeof cmd.patch.isQuestion === 'boolean' ? { isQuestion: cmd.patch.isQuestion } : {}),
          ...(typeof cmd.patch.questionConfidence === 'number' &&
          Number.isFinite(cmd.patch.questionConfidence)
            ? { questionConfidence: cmd.patch.questionConfidence }
            : {}),
        };
        const nextTranscript = live.transcript.slice();
        nextTranscript[idx] = nextSeg;
        live = { ...live, transcript: nextTranscript, hasUnsavedChanges: true };
      }
      break;
    }
    case 'transcript:setInterim':
      live =
        cmd.source === 'system'
          ? { ...live, interimSystem: cmd.segment }
          : { ...live, interimMic: cmd.segment };
      break;
    case 'answers:clear':
      live = { ...live, qaList: [], streaming: null, interactionId: undefined, hasUnsavedChanges: true };
      overlay = { ...overlay, activeAnswerIndex: -1 };
      break;
    case 'answers:add': {
      const nextList = [...live.qaList, cmd.entry];
      live = {
        ...live, qaList: nextList, hasUnsavedChanges: true,
        streaming: live.streaming?.qaId === cmd.entry.id ? null : live.streaming,
        lastError: cmd.entry.error ?? live.lastError,
      };
      overlay = { ...overlay, activeAnswerIndex: nextList.length - 1, showAnswers: true };
      break;
    }
    case 'answers:setStreaming': {
      const isNewStream =
        Boolean(cmd.streaming) &&
        (!live.streaming || live.streaming.requestId !== cmd.streaming!.requestId);
      live = { ...live, streaming: cmd.streaming };
      if (isNewStream) {
        overlay = { ...overlay, showAnswers: true };
      }
      break;
    }
    case 'answers:navigate': {
      const maxIdx = live.qaList.length - 1;
      const idx = maxIdx < 0 ? -1 : Math.max(0, Math.min(maxIdx, cmd.index));
      overlay = { ...overlay, activeAnswerIndex: idx, showAnswers: true };
      break;
    }
    case 'context:clear':
      live = {
        ...live,
        interactionId: undefined,
        contextCutoffTimestamp: Date.now(),
        queuedQuestions: [],
      };
      break;
    case 'interaction:set':
      if (live.sessionId === cmd.sessionId) {
        live = { ...live, interactionId: cmd.interactionId };
      }
      break;
    case 'queue:push':
      live = { ...live, queuedQuestions: [...live.queuedQuestions, cmd.question] };
      break;
    case 'queue:shift':
      live = { ...live, queuedQuestions: live.queuedQuestions.filter((q) => q.id !== cmd.questionId) };
      break;
    case 'queue:clear':
      live = { ...live, queuedQuestions: [] };
      break;
    case 'audio:state':
      audio = { ...audio, ...cmd.patch };
      break;
    case 'overlay:set':
      overlay = { ...overlay, ...cmd.patch };
      break;
    case 'overlay:toggleOpen':
      overlay = { ...overlay, isOpen: !overlay.isOpen };
      break;
    case 'overlay:toggleCollapse':
      overlay = { ...overlay, isCollapsed: !overlay.isCollapsed };
      break;
    case 'privacy:togglePrivate': {
      const nextP = !(app.settings.privateMode || app.settings.screenCaptureExclusion);
      app = {
        ...app,
        settings: { ...app.settings, privateMode: nextP, screenCaptureExclusion: nextP },
      };
      shouldPersist = true;
      break;
    }
    case 'privacy:toggleClickThrough': {
      const nextCT = !app.settings.clickThrough;
      app = { ...app, settings: { ...app.settings, clickThrough: nextCT } };
      overlay = {
        ...overlay,
        clickThrough: nextCT,
        ...(nextCT ? { showMenu: false } : {}),
      };
      shouldPersist = true;
      break;
    }
    case 'network:status':
      live = { ...live, networkOnline: cmd.online };
      break;
    case 'error:set':
      live = { ...live, lastError: cmd.message };
      break;
    case 'error:clear':
      live = { ...live, lastError: null };
      break;
    default:
      break;
  }

  if (shouldPersist) {
    const persisted = persistBrowserState(app);
    if (!persisted.ok) {
      return {
        next: prev,
        ack: { ok: false, revision: prev.revision, error: persisted.error || 'Save failed.' },
      };
    }
  }

  return {
    next: { ...prev, revision, app, live, overlay, audio },
    ack: { ok: true, revision, sessionId: live.sessionId },
  };
}

export function useSession(options?: {
  isOverlay?: boolean;
  onLiveAction?: (event: LiveActionEvent) => void;
}) {
  const isDesktop = typeof window !== 'undefined' && Boolean(window.larkDesktop?.isDesktop);
  const [snapshot, setSnapshot] = useState<AuthoritativeRuntimeSnapshot | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const snapshotRef = useRef<AuthoritativeRuntimeSnapshot | null>(null);
  const onLiveActionRef = useRef(options?.onLiveAction);
  onLiveActionRef.current = options?.onLiveAction;

  useEffect(() => {
    let active = true;
    if (isDesktop && window.larkDesktop) {
      let pendingLevels: import('../shared/ipc').AudioLevels | undefined;
      const acceptSnapshot = (incoming: AuthoritativeRuntimeSnapshot) => {
        if (!active || (snapshotRef.current && incoming.revision < snapshotRef.current.revision)) return;
        if (pendingLevels && pendingLevels.revision > incoming.revision) {
          const { revision, systemLevel, micLevel } = pendingLevels;
          incoming = { ...incoming, revision, audio: { ...incoming.audio, systemLevel, micLevel } };
        }
        pendingLevels = undefined;
        snapshotRef.current = incoming;
        setSnapshot(incoming);
        setHydrated(true);
      };
      const unsubSnap = window.larkDesktop.onSnapshot(acceptSnapshot);
      const unsubLevels = window.larkDesktop.onAudioLevels(levels => {
        const current = snapshotRef.current;
        if (!active || levels.revision <= (current?.revision ?? pendingLevels?.revision ?? 0)) return;
        pendingLevels = levels;
        if (current) acceptSnapshot(current);
      });
      const unsubAction = window.larkDesktop.onLiveAction((event) => {
        onLiveActionRef.current?.(event);
      });
      void window.larkDesktop
        .getSnapshot()
        .then((initial) => {
          if (!active) return;
          acceptSnapshot(initial);
          if (options?.isOverlay) {
            window.larkDesktop?.notifyOverlayReady();
          }
        })
        .catch(() => {
          if (active) setHydrated(true);
        });
      return () => {
        active = false;
        unsubSnap();
        unsubLevels();
        unsubAction();
      };
    } else {
      const initial = createInitialBrowserSnapshot();
      snapshotRef.current = initial;
      setSnapshot(initial);
      setHydrated(true);
    }
  }, [isDesktop, options?.isOverlay]);

  const sendCommand = useCallback(async (cmd: SessionCommand): Promise<CommandAck> => {
    if (isDesktop && window.larkDesktop) {
      return window.larkDesktop.sendCommand(cmd);
    }
    const current = snapshotRef.current;
    if (!current) {
      return { ok: false, revision: 0, error: 'Application state not loaded yet.' };
    }
    if (cmd.type === 'live:request') {
      if (cmd.action === 'chatSubmit' && current.live.streaming) {
        return { ok: false, revision: current.revision, error: 'Wait for the current answer to finish or stop it before sending.' };
      }
      onLiveActionRef.current?.({
        action: cmd.action,
        sessionId: current.live.sessionId,
        payload: cmd.payload,
      });
      return { ok: true, revision: current.revision, sessionId: current.live.sessionId };
    }
    const { next, ack } = applyBrowserCommand(current, cmd);
    if (ack.ok) {
      snapshotRef.current = next;
      setSnapshot(next);
      if (cmd.type === 'answers:clear' && current.live.streaming) {
        onLiveActionRef.current?.({
          action: 'cancelGeneration',
          sessionId: current.live.sessionId,
        });
      }
      if (
        cmd.type === 'data:wipeAll' ||
        cmd.type === 'session:exit' ||
        cmd.type === 'session:end' ||
        cmd.type === 'session:pause' ||
        (cmd.type === 'session:create' && cmd.activateNow) ||
        (cmd.type === 'session:activate' && cmd.sessionId !== current.live.sessionId) ||
        (cmd.type === 'session:delete' && cmd.sessionId === current.live.sessionId)
      ) {
        if (current.live.streaming && cmd.type !== 'session:pause') {
          onLiveActionRef.current?.({
            action: 'cancelGeneration',
            sessionId: current.live.sessionId,
          });
        }
        onLiveActionRef.current?.({
          action: 'stopAudio',
          sessionId: current.live.sessionId,
        });
      }
    }
    return ack;
  }, [isDesktop]);

  return {
    snapshot,
    snapshotRef,
    hydrated,
    isDesktop,
    sendCommand,
  };
}
