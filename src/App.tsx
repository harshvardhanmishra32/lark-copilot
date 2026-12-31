import {choice} from '../electron/providers';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileText,
  History,
  Home,
  Info,
  MessageSquareText,
  Mic,
  Plus,
  Settings,
  X,
} from 'lucide-react';
import { TitleBar } from './components/TitleBar';
import { useSession } from './hooks/useSession';
import { useShortcuts } from './hooks/useShortcuts';
import { AudioEngine } from './services/audioEngine';
import { streamDesktopAnswer } from './services/desktopAnswer';
import { detectQuestionWithDecision, streamAnswer, type StreamAnswerParams } from './services/geminiService';
import {
  buildQuestionPrompt,
  buildScreenshotPrompt,
  buildSessionDocumentAttachments,
  buildSystemInstruction,
} from './shared/promptBuilder';
import {
  QuestionStitcher,
  classifyUtterance,
  extractLikelyQuestionSentence,
  isDuplicateAcrossStates,
  type StitchedFragment,
} from './shared/questionDetector';
import { createId } from './shared/storage';
import type {
  AnswerMode,
  AppRoute,
  LiveActionEvent,
  QAEntry,
  QueuedQuestion,
  SessionCommand,
  ShortcutId,
  TranscriptSegment,
} from './shared/types';
import { ContextUploadsView } from './views/ContextUploadsView';
import { CreateSessionView } from './views/CreateSessionView';
import { HistoryReportsView } from './views/HistoryReportsView';
import { HomeView } from './views/HomeView';
import { LiveSessionView } from './views/LiveSessionView';
import { MockInterviewView } from './views/MockInterviewView';
import { SettingsView } from './views/SettingsView';

interface ToastMessage {
  id: string;
  message: string;
  tone: 'ok' | 'warn' | 'err';
}

interface PendingGenerationRequest {
  question: string;
  source: QAEntry['source'];
  mode?: AnswerMode;
  attachments?: Array<{ mimeType: string; data: string }>;
  imagePreview?: string;
}

export function App() {
  const [route, setRoute] = useState<AppRoute>('home');
  const [reviewSessionId, setReviewSessionId] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const audioEngineRef = useRef<AudioEngine | null>(null);
  const lastGeminiWarmup = useRef(0);
  const stitcherRef = useRef<QuestionStitcher | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const activeRequestRef = useRef<{ requestId: string; sessionId: string } | null>(null);
  const lastRequestRef = useRef<{ sessionId: string; req: PendingGenerationRequest } | null>(null);
  const screenCaptureInFlightRef = useRef(false);
  const lastSegmentIdBySourceRef = useRef<Map<string, string>>(new Map());
  const processingQueueRef = useRef(false);
  const toastTimerRef = useRef<number | null>(null);
  const liveActionHandlerRef = useRef<(event: LiveActionEvent) => void>(() => undefined);
  const handleStitchedRef = useRef<(stitched: StitchedFragment) => void>(() => undefined);
  const prevSessionIdRef = useRef<string | null>(null);
  const prevSessionStatusRef = useRef<string | null>(null);
  const prevCutoffRef = useRef<number>(0);
  const prevMicDeviceIdRef = useRef<string | null>(null);

  const notify = useCallback((message: string, tone: 'ok' | 'warn' | 'err' = 'ok') => {
    setToast({ id: createId('toast'), message, tone });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3400);
  }, []);

  const handleLiveActionBridge = useCallback((event: LiveActionEvent) => {
    liveActionHandlerRef.current(event);
  }, []);

  const { snapshot, snapshotRef, hydrated, isDesktop, sendCommand } = useSession({
    onLiveAction: handleLiveActionBridge,
  });

  // Cancel any in-flight AI stream cleanly
  const cancelActiveStream = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    activeRequestRef.current = null;
    void sendCommand({ type: 'answers:setStreaming', streaming: null });
  }, [sendCommand]);

  // Wrapped command sender so session lifecycle / clearContext / clearAnswers always abort stale streams
  const dispatchCommand = useCallback(
    async (cmd: SessionCommand) => {
      const currentSessionId = snapshotRef.current?.live.sessionId ?? null;
      const deletingActiveSession =
        cmd.type === 'session:delete' && Boolean(currentSessionId) && cmd.sessionId === currentSessionId;
      if (
        cmd.type === 'context:clear' ||
        cmd.type === 'answers:clear' ||
        cmd.type === 'session:exit' ||
        cmd.type === 'session:end' ||
        cmd.type === 'session:pause' ||
        cmd.type === 'session:activate' ||
        deletingActiveSession
      ) {
        cancelActiveStream();
        if (cmd.type !== 'answers:clear') {
          stitcherRef.current?.clear();
        }
        if (
          cmd.type === 'context:clear' ||
          cmd.type === 'session:exit' ||
          cmd.type === 'session:end' ||
          cmd.type === 'session:activate' ||
          deletingActiveSession
        ) {
          lastRequestRef.current = null;
        }
        if (
          cmd.type === 'session:exit' ||
          cmd.type === 'session:end' ||
          cmd.type === 'session:pause' ||
          cmd.type === 'session:activate' ||
          deletingActiveSession
        ) {
          audioEngineRef.current?.stopAll();
        }
      }
      if (cmd.type === 'transcript:clear') {
        stitcherRef.current?.clear();
        lastSegmentIdBySourceRef.current.clear();
      }
      return sendCommand(cmd);
    },
    [cancelActiveStream, sendCommand, snapshotRef]
  );

  // Core single-owner streaming answer pipeline
  const drainQuestionQueueRef = useRef<() => Promise<void>>(async () => undefined);

  const runStreamAnswer = useCallback(
    async (
      req: PendingGenerationRequest,
      explicitSessionId?: string
    ): Promise<'ok' | 'cancelled' | 'error'> => {
      const current = snapshotRef.current;
      if (!current) return 'error';
      const targetSessionId = explicitSessionId ?? current.live.sessionId;
      if (!targetSessionId) {
        notify('Create or activate a session first.', 'warn');
        return 'error';
      }

      if (targetSessionId !== current.live.sessionId || current.live.status !== 'active') return 'cancelled';
      const { settings, documents } = current.app;
      const sessionCfg = current.live.config;
      const apiKey = settings.geminiApiKey.trim();
      const hosted = choice(sessionCfg);
      const routing = {nvidiaModel:sessionCfg?.nvidiaModel, externalAnswer:sessionCfg?.externalAnswer};
      if (!apiKey && !hosted) {
        notify('Add your Gemini API key in Settings first.', 'warn');
        void sendCommand({
          type: 'error:set',
          message: 'Missing Gemini API key. Open Settings to configure it.',
        });
        return 'error';
      }

      if (!current.live.networkOnline) {
        notify('You appear to be offline.', 'warn');
        void sendCommand({
          type: 'error:set',
          message: 'Network offline — reconnect and retry.',
        });
        return 'error';
      }

      // Cancel any previous in-flight generation
      if (abortRef.current) {
        abortRef.current.abort();
      }
      const controller = new AbortController();
      abortRef.current = controller;

      const requestId = createId('req');
      const qaId = createId('qa');
      const mode: AnswerMode = req.mode ?? sessionCfg?.answerMode ?? settings.answerMode;
      const model = sessionCfg?.model ?? settings.selectedModel;
      const startedAt = Date.now();
      activeRequestRef.current = { requestId, sessionId: targetSessionId };
      lastRequestRef.current = { sessionId: targetSessionId, req };

      await sendCommand({ type: 'error:clear' });
      if (controller.signal.aborted || snapshotRef.current?.live.sessionId !== targetSessionId) return 'cancelled';

      // Respect contextCutoffTimestamp strictly
      const cutoff = current.live.contextCutoffTimestamp || 0;
      const activeTranscript = current.live.transcript.filter(
        (seg) => seg.sessionId === targetSessionId && (cutoff <= 0 || seg.timestamp > cutoff)
      );
      const activeHistory = current.live.qaList.filter(
        (entry) => entry.sessionId === targetSessionId && (cutoff <= 0 || entry.createdAt > cutoff)
      );

      // Delegate session overrides, role, JD, notes, and language to shared prompt builder
      // With no file selection the legacy Gemini prompt includes the library.
      // It must never be forwarded to a text-only provider.
      const answerDocuments = hosted ? [] : documents;
      const systemInstruction = buildSystemInstruction(
        settings,
        answerDocuments,
        mode,
        sessionCfg ?? undefined
      );
      const prompt = buildQuestionPrompt(
        req.question,
        activeHistory,
        activeTranscript,
        settings.memoryTurns,
        undefined,
        cutoff
      );

      // Include base64Data document attachments + optional screenshot attachment
      const docAttachments = buildSessionDocumentAttachments(answerDocuments, sessionCfg ?? undefined);
      const combinedAttachments = [...docAttachments, ...(req.attachments ?? [])];

      let accumulated = '';
      let firstTokenMs: number | undefined;
      let latestInteractionId = current.live.interactionId;
      let statusText: string | undefined;
      let lastPushAt = 0;

      const pushStreaming = (force = false) => {
        if (activeRequestRef.current?.requestId !== requestId) return;
        const now = Date.now();
        if (!force && now - lastPushAt < 50) return;
        lastPushAt = now;
        void sendCommand({
          type: 'answers:setStreaming',
          streaming: {
            requestId,
            sessionId: targetSessionId,
            qaId,
            question: req.question,
            answer: accumulated,
            statusText, ...routing,
            mode,
            model,
            source: req.source,
            imagePreview: req.imagePreview,
            startedAt,
            firstTokenMs,
          },
        });
      };

      pushStreaming(true);

      try {
        const options: StreamAnswerParams = {
          apiKey: hosted ? '' : apiKey,
          model,
          mode,
          systemInstruction,
          prompt,
          previousInteractionId: current.live.interactionId,
          attachments: combinedAttachments.length > 0 ? combinedAttachments : undefined,
          signal: controller.signal,
          onRetry: () => {
            statusText = 'Gemini unavailable. Retrying once…';
            pushStreaming(true);
          },
          onFirstToken: (ms) => {
            firstTokenMs = ms;
          },
          onInteractionId: (id) => {
            latestInteractionId = id;
          },
          onChunk: (chunk) => {
            const first = !accumulated;
            accumulated += chunk;
            pushStreaming(first);
          },
        };
        const result = hosted
          ? await streamDesktopAnswer(options, hosted, requestId, targetSessionId)
          : await streamAnswer(options);

        // Guard against stale async completion after session switch/cancel
        if (
          controller.signal.aborted ||
          activeRequestRef.current?.requestId !== requestId ||
          snapshotRef.current?.live.sessionId !== targetSessionId
        ) {
          return 'cancelled';
        }

        const entry: QAEntry = {
          id: qaId,
          sessionId: targetSessionId,
          question: req.question,
          answer: result.text || accumulated,
          mode,
          model, ...routing,
          source: req.source,
          imagePreview: settings.retainScreenshots ? req.imagePreview : undefined,
          createdAt: Date.now(),
          durationMs: result.durationMs,
          firstTokenMs: result.firstTokenMs ?? firstTokenMs,
          interactionId: result.interactionId ?? latestInteractionId,
        };

        activeRequestRef.current = null;
        abortRef.current = null;
        await sendCommand({ type: 'answers:add', entry });
        void drainQuestionQueueRef.current();
        return 'ok';
      } catch (err) {
        if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
          return 'cancelled';
        }
        if (
          activeRequestRef.current?.requestId !== requestId ||
          snapshotRef.current?.live.sessionId !== targetSessionId
        ) {
          return 'cancelled';
        }
        const message = err instanceof Error ? err.message : 'Unable to generate answer.';
        activeRequestRef.current = null;
        abortRef.current = null;
        await sendCommand({
          type: 'answers:add',
          entry: {
            id: qaId,
            sessionId: targetSessionId,
            question: req.question,
            answer: accumulated,
            mode,
            model, ...routing,
            source: req.source,
            createdAt: Date.now(),
            durationMs: Date.now() - startedAt,
            firstTokenMs,
            error: message,
          },
        });
        void drainQuestionQueueRef.current();
        return 'error';
      }
    },
    [notify, sendCommand, snapshotRef]
  );

  // Drain FIFO auto-answer queue sequentially
  const drainQuestionQueue = useCallback(async () => {
    if (processingQueueRef.current) return;
    processingQueueRef.current = true;
    try {
      while (true) {
        const snap = snapshotRef.current;
        if (
          !snap?.live.sessionId ||
          snap.live.status !== 'active' ||
          snap.live.streaming
        ) {
          break;
        }
        const autoAnswerEnabled = snap.live.config?.autoAnswer ?? snap.app.settings.autoAnswer;
        if (!autoAnswerEnabled) break;
        const nextQ = snap.live.queuedQuestions[0];
        if (!nextQ) break;
        if (!snap.live.networkOnline || (!choice(snap.live.config) && !snap.app.settings.geminiApiKey.trim())) {
          void sendCommand({ type: 'error:set', message: !snap.live.networkOnline
            ? 'Offline. Question queued until reconnection.'
            : 'Question queued. Add a Gemini API key in Settings to continue.' });
          break;
        }
        const sessionId = snap.live.sessionId;
        const shifted = await sendCommand({ type: 'queue:shift', questionId: nextQ.id });
        if (!shifted.ok) break;
        const afterShift = snapshotRef.current;
        if (!afterShift || afterShift.live.sessionId !== sessionId || afterShift.live.status !== 'active') {
          break;
        }
        const outcome = await runStreamAnswer(
          { question: nextQ.text, source: 'auto-speech' },
          sessionId
        );
        if (outcome === 'cancelled') {
          break;
        }
      }
    } finally {
      processingQueueRef.current = false;
    }
  }, [runStreamAnswer, sendCommand, snapshotRef]);

  useEffect(() => {
    drainQuestionQueueRef.current = drainQuestionQueue;
  }, [drainQuestionQueue]);

  // The IPC acknowledgement may precede the snapshot that contains the question.
  const queuedHead = snapshot?.live.queuedQuestions[0]?.id;
  const autoReady = snapshot?.live.status === 'active' && !snapshot.live.streaming &&
    (snapshot.live.config?.autoAnswer ?? snapshot.app.settings.autoAnswer);
  useEffect(() => {
    if (queuedHead && autoReady) void drainQuestionQueue();
  }, [queuedHead, autoReady, snapshot?.live.networkOnline, Boolean(snapshot?.app.settings.geminiApiKey), drainQuestionQueue]);

  // Trigger manual AI answer from latest question/transcript (prefers system audio)
  const triggerManualAiAnswer = useCallback(
    async (modeOverride?: AnswerMode) => {
      const snap = snapshotRef.current;
      if (!snap?.live.sessionId || snap.live.status !== 'active') {
        notify('Create or activate a session first.', 'warn');
        return;
      }
      const cutoff = snap.live.contextCutoffTimestamp || 0;
      const recent = snap.live.transcript.filter(
        (t) => t.isFinal && (cutoff <= 0 || t.timestamp > cutoff)
      );
      const sysRecent = recent.filter((t) => t.source === 'system');
      const pool = sysRecent.length > 0 ? sysRecent : recent;
      const lastQuestion = [...pool].reverse().find((t) => t.isQuestion);
      const lastText =
        lastQuestion?.text ||
        pool.slice(-3).map((t) => t.text).join(' ').trim() ||
        snap.live.interimSystem?.text ||
        '';
      const cleaned = extractLikelyQuestionSentence(lastText).trim();
      if (!cleaned) {
        notify('No recent speech detected. Type a prompt in Chat or speak into audio.', 'warn');
        return;
      }
      if (!lastQuestion && pool.length > 0) {
        const detection = classifyUtterance(cleaned);
        if (detection.isQuestion) {
          void sendCommand({
            type: 'transcript:update',
            id: pool[pool.length - 1].id,
            patch: { isQuestion: true, questionConfidence: detection.confidence },
          });
        }
      }
      await runStreamAnswer(
        { question: cleaned, source: 'manual', mode: modeOverride },
        snap.live.sessionId
      );
    },
    [notify, runStreamAnswer, sendCommand, snapshotRef]
  );

  // Trigger screen capture + multimodal analysis (with in-flight mutex)
  const triggerAnalyzeScreen = useCallback(async () => {
    const snap = snapshotRef.current;
    if (!snap?.live.sessionId || snap.live.status !== 'active') {
      notify('Create or activate a session first.', 'warn');
      return;
    }
    if (choice(snap.live.config)) {
      notify('This session supports text only. Screen capture is disabled.', 'warn');
      return;
    }
    if (!isDesktop || !window.larkDesktop?.captureScreenshot) {
      notify('Screen capture analysis is available in the desktop app.', 'warn');
      return;
    }
    if (screenCaptureInFlightRef.current) return;
    screenCaptureInFlightRef.current = true;
    try {
      const shot = await window.larkDesktop.captureScreenshot(
        snap.overlay.activeDisplayId || snap.app.settings.selectedDisplayId || undefined
      );
      const latest = snapshotRef.current?.live;
      if (latest?.sessionId !== snap.live.sessionId || latest.status !== 'active' ||
          latest.contextCutoffTimestamp !== snap.live.contextCutoffTimestamp) return;
      const prompt = buildScreenshotPrompt('', snap.app.settings.codingLanguage);
      await runStreamAnswer(
        {
          question: prompt,
          source: 'screenshot',
          attachments: [{ mimeType: shot.mimeType, data: shot.base64 }],
          imagePreview: snap.app.settings.retainScreenshots ? shot.dataUrl : undefined,
        },
        snap.live.sessionId
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Screen capture failed.';
      notify(msg, 'err');
      void sendCommand({ type: 'error:set', message: msg });
    } finally {
      screenCaptureInFlightRef.current = false;
    }
  }, [isDesktop, notify, runStreamAnswer, sendCommand, snapshotRef]);

  // Toggle System / Mic audio independently via AudioEngine
  const toggleSystemAudio = useCallback(async () => {
    const snap = snapshotRef.current;
    const engine = audioEngineRef.current;
    if (!snap || !engine) return;

    if (engine.isSourceActive('system') || snap.audio.system === 'starting') {
      engine.stopSource('system');
      return;
    }
    if (!snap.live.sessionId || snap.live.status !== 'active') {
      notify('Activate or resume a session before starting audio.', 'warn');
      return;
    }
    if (choice(snap.live.config) && (!snap.live.config?.allowGeminiSpeech || !snap.app.settings.geminiApiKey.trim())) {
      notify('Audio requires a Gemini key and consent to Gemini transcription at session creation.', 'warn');
      return;
    }
    try {
      await engine.startSource('system', {
        sessionId: snap.live.sessionId,
        apiKey: snap.app.settings.geminiApiKey,
        language: snap.live.config?.interviewLanguage ?? snap.app.settings.interviewLanguage,
        engine: choice(snap.live.config) ? 'gemini-live' : snap.app.settings.speechEngine,
      });
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to start system audio.', 'err');
    }
  }, [notify, snapshotRef]);

  const toggleMicAudio = useCallback(async () => {
    const snap = snapshotRef.current;
    const engine = audioEngineRef.current;
    if (!snap || !engine) return;

    if (engine.isSourceActive('mic') || snap.audio.mic === 'starting') {
      engine.stopSource('mic');
      return;
    }
    if (!snap.live.sessionId || snap.live.status !== 'active') {
      notify('Activate or resume a session before starting audio.', 'warn');
      return;
    }
    if (choice(snap.live.config) && (!snap.live.config?.allowGeminiSpeech || !snap.app.settings.geminiApiKey.trim())) {
      notify('Audio requires a Gemini key and consent to Gemini transcription at session creation.', 'warn');
      return;
    }
    try {
      await engine.startSource('mic', {
        sessionId: snap.live.sessionId,
        apiKey: snap.app.settings.geminiApiKey,
        language: snap.live.config?.interviewLanguage ?? snap.app.settings.interviewLanguage,
        engine: choice(snap.live.config) ? 'gemini-live' : snap.app.settings.speechEngine,
        deviceId: snap.app.settings.selectedMicDeviceId || undefined,
      });
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to start microphone.', 'err');
    }
  }, [notify, snapshotRef]);

  // Wire live actions arriving from Main / Overlay
  useEffect(() => {
    liveActionHandlerRef.current = (event: LiveActionEvent) => {
      const snap = snapshotRef.current;
      switch (event.action) {
        case 'aiAnswer':
          void triggerManualAiAnswer(event.payload?.mode);
          break;
        case 'analyzeScreen':
          void triggerAnalyzeScreen();
          break;
        case 'cancelGeneration':
          cancelActiveStream();
          break;
        case 'stopAudio':
          audioEngineRef.current?.stopAll();
          cancelActiveStream();
          stitcherRef.current?.clear();
          break;
        case 'toggleMic':
          void toggleMicAudio();
          break;
        case 'toggleSystemAudio':
          void toggleSystemAudio();
          break;
        case 'toggleAutoAnswer': {
          if (!snap) break;
          const nextAuto = !(snap.live.config?.autoAnswer ?? snap.app.settings.autoAnswer);
          void sendCommand({ type: 'settings:update', patch: { autoAnswer: nextAuto } });
          if (snap.live.sessionId && snap.live.config) {
            void sendCommand({
              type: 'session:updateMeta',
              sessionId: snap.live.sessionId,
              patch: { config: { ...snap.live.config, autoAnswer: nextAuto } },
            });
          }
          notify(`Auto-answer ${nextAuto ? 'enabled' : 'paused'}`, 'ok');
          break;
        }
        case 'chatSubmit': {
          const text = event.payload?.text?.trim();
          if (text) {
            void runStreamAnswer({ question: text, source: 'chat', mode: event.payload?.mode });
          }
          break;
        }
        case 'retryLast': {
          if (event.sessionId !== snap?.live.sessionId || snap?.live.streaming) return;
          const requested = event.payload?.text;
          if (requested) {
            const entry = snap?.live.qaList.find(q => q.id === requested && q.error);
            if (!entry) return;
            if (entry.source === 'screenshot') { void triggerAnalyzeScreen(); return; }
            void runStreamAnswer({question:entry.question,source:entry.source,mode:entry.mode}, entry.sessionId);
            return;
          }
          const last = lastRequestRef.current;
          if (last && snap?.live.sessionId && last.sessionId === snap.live.sessionId) {
            void runStreamAnswer(last.req, last.sessionId);
          } else {
            void triggerManualAiAnswer();
          }
          break;
        }
        case 'openSettings':
          setRoute('settings');
          break;
      }
    };
  }, [
    cancelActiveStream,
    notify,
    runStreamAnswer,
    sendCommand,
    snapshotRef,
    toggleMicAudio,
    toggleSystemAudio,
    triggerAnalyzeScreen,
    triggerManualAiAnswer,
  ]);

  const pendingDecisions = useRef(Promise.resolve());
  const detectionOwner = useRef(new AbortController());
  useEffect(() => {
    const owner = new AbortController();
    detectionOwner.current = owner;
    pendingDecisions.current = Promise.resolve();
    return () => owner.abort();
  }, [snapshot?.live.sessionId, snapshot?.live.status, snapshot?.live.contextCutoffTimestamp]);
  // Handle stitched utterances emitted by QuestionStitcher pause timer
  useEffect(() => {
    handleStitchedRef.current = (stitched: StitchedFragment) => {
      const snap = snapshotRef.current;
      const targetSessionId = snap?.live.sessionId;
      if (!snap || !targetSessionId || snap.live.status !== 'active') return;

      const cutoff = snap.live.contextCutoffTimestamp || 0;
      if (cutoff > 0 && stitched.timestamp <= cutoff) return;

      const autoAnswerEnabled = snap.live.config?.autoAnswer ?? snap.app.settings.autoAnswer;
      const allowSource =
        stitched.source === 'system' ||
        (stitched.source === 'mic' && snap.app.settings.autoAnswerFromMic);

      if (!autoAnswerEnabled || !allowSource || !snap.app.settings.autoDetectQuestions) {
        return;
      }

      const apiKey = snap.app.settings.geminiApiKey.trim();
      const useDecision = snap.app.settings.useDecisionModel;
      const matchedSegId = lastSegmentIdBySourceRef.current.get(stitched.source);

      const local = classifyUtterance(stitched.text);
      // Only bypass the remote classifier for explicit, high-confidence prompts.
      const obvious = local.isQuestion && local.confidence >= 0.9 && /[?？؟]$/.test(stitched.text);
      const owner = detectionOwner.current;
      const decision = detectQuestionWithDecision({
        apiKey,
        text: stitched.text,
        useDecisionModel: useDecision && !obvious && !choice(snap.live.config),
        signal: owner.signal,
        timeoutMs: 900,
      });
      // Start detection immediately, commit in speech order even on out-of-order responses.
      pendingDecisions.current = pendingDecisions.current.then(async () => {
        const detection = await decision;
        if (owner.signal.aborted) return;
        const latest = snapshotRef.current;
        if (!latest || latest.live.sessionId !== targetSessionId) return;
        if (latest.live.status !== 'active') return;
        const latestAutoAnswer = latest.live.config?.autoAnswer ?? latest.app.settings.autoAnswer;
        if (!latestAutoAnswer) return;
        const latestCutoff = latest.live.contextCutoffTimestamp || 0;
        if (latestCutoff > 0 && stitched.timestamp <= latestCutoff) return;
        if (!detection.isQuestion) return;

        if (matchedSegId) {
          void sendCommand({
            type: 'transcript:update',
            id: matchedSegId,
            patch: { isQuestion: true, questionConfidence: detection.confidence },
          });
        }

        const isDup = isDuplicateAcrossStates(detection.cleanedQuestion, {
          completed: latest.live.qaList.filter(q => !q.error).map((q) => q.question),
          queued: latest.live.queuedQuestions.map((q) => q.text),
          streaming: latest.live.streaming?.question ?? null,
        });
        if (isDup) return;

        const queued: QueuedQuestion = {
          sessionId: targetSessionId,
          id: createId('q'),
          text: detection.cleanedQuestion,
          source: stitched.source === 'mic' ? 'mic' : 'system',
          detectedAt: stitched.timestamp,
          confidence: detection.confidence,
        };
        const ack = await sendCommand({ type: 'queue:push', question: queued });
        if (ack.ok) void drainQuestionQueue();
        else notify(ack.error || 'Unable to queue question', 'err');
      }).catch(() => notify('Question detection failed. Try AI Answer.', 'err'));
    };
  }, [drainQuestionQueue, sendCommand, snapshotRef]);

  // Mount AudioEngine + QuestionStitcher once in Studio root
  useEffect(() => {
    const stitcher = new QuestionStitcher({
      pauseMs: 1200,
      completedPauseMs: 0, // Already finalized and question-mark terminated. Still defer one task for transcript IPC.
      onEmit: (stitched) => handleStitchedRef.current(stitched),
    });
    stitcherRef.current = stitcher;

    const engine = new AudioEngine({
      onInterim: (source, segment) => {
        if (segment !== null) {
          const snap = snapshotRef.current;
          if (
            !snap?.live.sessionId ||
            snap.live.status !== 'active' ||
            segment.sessionId !== snap.live.sessionId
          ) {
            return;
          }
          // Open only the transport. No interim prompt, credential or inference request.
          const config = snap.live.config;
          const settings = snap.app.settings;
          const now = Date.now();
          if (source === 'system' && !choice(config) && snap.live.networkOnline &&
              (config?.autoAnswer ?? settings.autoAnswer) && settings.autoDetectQuestions &&
              (config?.model ?? settings.selectedModel) === 'gemini-3.5-flash-lite' &&
              settings.geminiApiKey && now - lastGeminiWarmup.current > 30000) {
            lastGeminiWarmup.current = now;
            const hint = document.createElement('link');
            hint.rel = 'preconnect';
            hint.crossOrigin = 'anonymous';
            hint.href = 'https://generativelanguage.googleapis.com';
            document.head.append(hint);
            window.setTimeout(() => hint.remove(), 10000);
          }
        }
        void sendCommand({ type: 'transcript:setInterim', source, segment });
      },
      onLevel: (source, level) => {
        void sendCommand({
          type: 'audio:state',
          patch: source === 'system' ? { systemLevel: level } : { micLevel: level },
        });
      },
      onStatus: (source, status, message) => {
        void sendCommand({
          type: 'audio:state',
          patch:
            source === 'system'
              ? { system: status, systemMessage: message }
              : { mic: status, micMessage: message },
        });
      },
      onEngineChange: (activeEngine) => {
        void sendCommand({ type: 'audio:state', patch: { activeEngine } });
      },
      onDevicesChange: (devices) => {
        void sendCommand({ type: 'audio:state', patch: { devices } });
      },
      onError: (_source, message) => {
        notify(message, 'err');
      },
      onSegment: (segment: TranscriptSegment) => {
        const snap = snapshotRef.current;
        const activeSessionId = snap?.live.sessionId;
        if (
          !activeSessionId ||
          snap.live.status !== 'active' ||
          segment.sessionId !== activeSessionId
        ) {
          return;
        }


        void sendCommand({ type: 'transcript:add', segment });

        const autoAnswerEnabled = snap.live.config?.autoAnswer ?? snap.app.settings.autoAnswer;
        const allowSource =
          segment.source === 'system' ||
          (segment.source === 'mic' && snap.app.settings.autoAnswerFromMic);

        if (!autoAnswerEnabled || !allowSource || !snap.app.settings.autoDetectQuestions) {
          return;
        }

        // QuestionStitcher emits via onEmit after pauseMs; do not double-handle return value.
        stitcher.push(segment.source, segment.text, segment.timestamp);
        lastSegmentIdBySourceRef.current.set(segment.source, segment.id);
      },
    });

    audioEngineRef.current = engine;

    // Populate audio input device list best-effort
    void engine
      .listAudioDevices()
      .then((devices) => {
        void sendCommand({ type: 'audio:state', patch: { devices } });
      })
      .catch(() => undefined);

    return () => {
      stitcher.dispose();
      engine.stopAll();
      if (abortRef.current) abortRef.current.abort();
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, [notify, sendCommand, snapshotRef]);

  // Stop audio, cancel active stream, and clear stitcher when sessionId, status, or cutoff changes externally
  const liveSessionId = snapshot?.live.sessionId ?? null;
  const liveStatus = snapshot?.live.status ?? 'draft';
  const liveCutoff = snapshot?.live.contextCutoffTimestamp ?? 0;
  useEffect(() => {
    if (prevSessionIdRef.current !== liveSessionId) {
      if (prevSessionIdRef.current !== null) {
        audioEngineRef.current?.stopAll();
        cancelActiveStream();
        stitcherRef.current?.clear();
        lastRequestRef.current = null;
        lastSegmentIdBySourceRef.current.clear();
      }
      prevSessionIdRef.current = liveSessionId;
    }
    if (prevSessionStatusRef.current !== liveStatus) {
      if (prevSessionStatusRef.current === 'active' && liveStatus !== 'active') {
        audioEngineRef.current?.stopAll();
        cancelActiveStream();
        stitcherRef.current?.clear();
      }
      prevSessionStatusRef.current = liveStatus;
    }
    if (prevCutoffRef.current !== liveCutoff) {
      if (liveCutoff !== 0) {
        cancelActiveStream();
        stitcherRef.current?.clear();
        lastRequestRef.current = null;
      }
      prevCutoffRef.current = liveCutoff;
    }
  }, [liveSessionId, liveStatus, liveCutoff, cancelActiveStream]);

  useEffect(() => {
    if (route !== 'live') return;
    if (liveStatus === 'exited') setRoute('home');
    if (liveStatus === 'completed') setRoute('history');
  }, [liveStatus, route]);

  // Apply theme attribute (light / dark / system)
  const themeMode = snapshot?.app.settings.theme ?? 'system';
  useEffect(() => {
    const apply = () => {
      const resolved =
        themeMode === 'system'
          ? window.matchMedia('(prefers-color-scheme: dark)').matches
            ? 'dark'
            : 'light'
          : themeMode;
      document.documentElement.setAttribute('data-theme', resolved);
    };
    apply();
    if (themeMode === 'system' && typeof window.matchMedia === 'function') {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      mq.addEventListener('change', apply);
      return () => mq.removeEventListener('change', apply);
    }
  }, [themeMode]);

  // Track online / offline status
  useEffect(() => {
    const handleOnline = () => void sendCommand({ type: 'network:status', online: true });
    const handleOffline = () => void sendCommand({ type: 'network:status', online: false });
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    void sendCommand({ type: 'network:status', online: navigator.onLine });
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [sendCommand]);

  // Switch active mic device when changed in Settings (including '' for system default)
  const micDeviceId = snapshot?.app.settings.selectedMicDeviceId ?? '';
  useEffect(() => {
    if (!hydrated || !audioEngineRef.current) return;
    if (prevMicDeviceIdRef.current === null) {
      prevMicDeviceIdRef.current = micDeviceId;
      return;
    }
    if (prevMicDeviceIdRef.current === micDeviceId) return;
    prevMicDeviceIdRef.current = micDeviceId;
    if (
      snapshotRef.current?.audio.mic === 'active' ||
      snapshotRef.current?.audio.mic === 'silence'
    ) {
      void audioEngineRef.current.switchMicDevice(micDeviceId);
    }
  }, [hydrated, micDeviceId, snapshotRef]);

  // Studio keyboard shortcuts
  const shortcutHandlers = useMemo<Partial<Record<ShortcutId, () => void>>>(() => {
    if (!snapshot) return {};
    return {
      aiAnswer: () => {
        if (snapshot.live.streaming) cancelActiveStream();
        else void triggerManualAiAnswer();
      },
      analyzeScreen: () => void triggerAnalyzeScreen(),
      cancelGeneration: () => cancelActiveStream(),
      toggleOverlay: () => void sendCommand({ type: 'overlay:toggleOpen' }),
      prevAnswer: () =>
        void sendCommand({
          type: 'answers:navigate',
          index: Math.max(0, snapshot.overlay.activeAnswerIndex - 1),
        }),
      nextAnswer: () =>
        void sendCommand({
          type: 'answers:navigate',
          index: Math.min(snapshot.live.qaList.length - 1, snapshot.overlay.activeAnswerIndex + 1),
        }),
      clearAnswers: () => void dispatchCommand({ type: 'answers:clear' }),
      clearTranscript: () => void dispatchCommand({ type: 'transcript:clear' }),
      toggleMic: () => void toggleMicAudio(),
      toggleSystemAudio: () => void toggleSystemAudio(),
      toggleAutoAnswer: () =>
        liveActionHandlerRef.current({ action: 'toggleAutoAnswer', sessionId: snapshot.live.sessionId }),
      toggleClickThrough: () => void sendCommand({ type: 'privacy:toggleClickThrough' }),
      togglePrivateMode: () => void sendCommand({ type: 'privacy:togglePrivate' }),
      saveSession: () => {
        if (snapshot.live.sessionId) {
          void sendCommand({ type: 'session:save', explicit: true }).then((ack) => {
            if (ack.ok) notify('Session saved locally', 'ok');
          });
        }
      },
      openSettings: () => setRoute('settings'),
    };
  }, [
    cancelActiveStream,
    dispatchCommand,
    notify,
    sendCommand,
    snapshot,
    toggleMicAudio,
    toggleSystemAudio,
    triggerAnalyzeScreen,
    triggerManualAiAnswer,
  ]);

  useShortcuts(snapshot?.app.settings.shortcuts ?? [], shortcutHandlers, {
    isSessionActive: Boolean(snapshot?.live.sessionId),
  });

  const handleActivateSession = useCallback(
    async (sessionId: string) => {
      const ack = await dispatchCommand({ type: 'session:activate', sessionId });
      if (ack.ok) {
        setRoute('live');
      } else {
        notify(ack.error || 'Could not activate session', 'err');
      }
    },
    [dispatchCommand, notify]
  );

  // Loading skeleton until authoritative snapshot hydrates (zero flash of missing-key banner)
  if (!hydrated || !snapshot) {
    return (
      <div className="flex h-screen flex-col bg-[var(--bg)] text-[var(--ink)]">
        <div className="h-10 shrink-0 border-b border-[var(--border)] bg-[var(--surface)]" />
        <div className="flex flex-1 min-h-0">
          <div className="w-[200px] shrink-0 border-r border-[var(--border)] bg-[var(--surface)] p-4 space-y-2">
            <div className="h-7 rounded-[6px] bg-[var(--surface-raised)]" />
            <div className="h-7 rounded-[6px] bg-[var(--surface-raised)]" />
            <div className="h-7 rounded-[6px] bg-[var(--surface-raised)]" />
          </div>
          <div className="flex-1 p-6 space-y-4">
            <div className="h-7 w-40 rounded-[6px] bg-[var(--surface)]" />
            <div className="h-24 w-full max-w-[960px] rounded-[12px] bg-[var(--surface)]" />
            <div className="h-40 w-full max-w-[960px] rounded-[12px] bg-[var(--surface)]" />
          </div>
        </div>
      </div>
    );
  }

  const hasActiveSession = snapshot.live.status === 'active' || snapshot.live.status === 'paused';
  const navItems: Array<{ id: AppRoute; label: string; icon: typeof Home; show?: boolean }> = [
    { id: 'home', label: 'Home', icon: Home, show: true },
    { id: 'create', label: 'Create', icon: Plus, show: true },
    { id: 'live', label: 'Live', icon: Mic, show: hasActiveSession },
    { id: 'mock', label: 'Mock', icon: MessageSquareText, show: true },
    { id: 'documents', label: 'Documents', icon: FileText, show: true },
    { id: 'history', label: 'History', icon: History, show: true },
    { id: 'settings', label: 'Settings', icon: Settings, show: true },
  ];

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[var(--bg)] text-[var(--ink)]">
      <TitleBar
        isDesktop={isDesktop}
        platform={snapshot.overlay.platform}
        theme={snapshot.app.settings.theme}
        onChangeTheme={(theme) =>
          void sendCommand({ type: 'settings:update', patch: { theme } })
        }
        nativeContentProtection={snapshot.overlay.nativeContentProtection}
        onTogglePrivacy={() => void sendCommand({ type: 'privacy:togglePrivate' })}
        overlayOpen={snapshot.overlay.isOpen}
        onToggleOverlay={() => void sendCommand({ type: 'overlay:toggleOpen' })}
        activeSessionTitle={hasActiveSession ? snapshot.live.title : undefined}
      />

      <div className="flex min-h-0 flex-1">
        {/* Minimal sidebar navigation */}
        <aside className="flex w-[192px] shrink-0 flex-col border-r border-[var(--border)] bg-[var(--surface)] p-3">
          <nav aria-label="Primary navigation" className="flex flex-1 flex-col gap-1">
            {navItems
              .filter((item) => item.show)
              .map((item) => {
                const Icon = item.icon;
                const active = route === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      if (item.id !== 'history') setReviewSessionId(null);
                      setRoute(item.id);
                    }}
                    aria-current={active ? 'page' : undefined}
                    className={`flex h-8 items-center gap-2.5 rounded-[7px] px-2.5 text-[13px] font-medium transition-colors ${
                      active
                        ? 'bg-[var(--surface-raised)] text-[var(--ink)] border border-[var(--border)]'
                        : 'border border-transparent text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]'
                    }`}
                  >
                    <Icon
                      className={`h-4 w-4 shrink-0 ${active ? 'text-[var(--accent)]' : 'text-[var(--ink-muted)]'}`}
                      strokeWidth={1.6}
                    />
                    <span>{item.label}</span>
                    {item.id === 'live' && snapshot.live.status === 'active' && (
                      <span
                        className="live-dot ml-auto h-1.5 w-1.5 rounded-full bg-[var(--ok)]"
                        aria-hidden="true"
                      />
                    )}
                  </button>
                );
              })}
          </nav>

          {/* Calm storage note */}
          <div className="mt-3 border-t border-[var(--border)] pt-3 text-[11px] text-[var(--ink-muted)]">
            Sessions stored locally
          </div>
        </aside>

        {/* Main view content */}
        <main className="min-h-0 flex-1 overflow-y-auto bg-[var(--bg)]">
          {route === 'home' && (
            <HomeView
              snapshot={snapshot}
              sendCommand={dispatchCommand}
              onNavigate={setRoute}
              onActivateSession={(id) => void handleActivateSession(id)}
              onReviewSession={(id) => {
                setReviewSessionId(id);
                setRoute('history');
              }}
              onNotify={notify}
            />
          )}
          {route === 'create' && (
            <CreateSessionView
              snapshot={snapshot}
              sendCommand={dispatchCommand}
              onCreated={(_id, activated) => setRoute(activated ? 'live' : 'home')}
              onCancel={() => setRoute('home')}
              onNotify={notify}
            />
          )}
          {route === 'live' && (
            <LiveSessionView
              snapshot={snapshot}
              sendCommand={dispatchCommand}
              onNavigate={setRoute}
              onNotify={notify}
            />
          )}
          {route === 'mock' && (
            <MockInterviewView
              snapshot={snapshot}
              sendCommand={dispatchCommand}
              onNotify={notify}
            />
          )}
          {route === 'documents' && (
            <ContextUploadsView
              snapshot={snapshot}
              sendCommand={dispatchCommand}
              onNotify={notify}
            />
          )}
          {route === 'history' && (
            <HistoryReportsView
              snapshot={snapshot}
              sendCommand={dispatchCommand}
              onActivateSession={(id) => void handleActivateSession(id)}
              initialSelectedSessionId={reviewSessionId}
              onNotify={notify}
            />
          )}
          {route === 'settings' && (
            <SettingsView
              snapshot={snapshot}
              sendCommand={dispatchCommand}
              isDesktop={isDesktop}
              onNotify={notify}
            />
          )}
        </main>
      </div>

      {/* Transient toast notification */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`toast-enter fixed right-5 ${route === 'live' ? 'bottom-24' : 'bottom-5'} z-50 flex max-w-[380px] items-center gap-2.5 rounded-[9px] border border-[var(--border-strong)] bg-[var(--surface-raised)] px-3.5 py-2.5 text-[12px] text-[var(--ink)] shadow-lg`}
        >
          {toast.tone === 'ok' ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--ok)]" strokeWidth={1.7} />
          ) : toast.tone === 'warn' ? (
            <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--warn)]" strokeWidth={1.7} />
          ) : (
            <Info className="h-4 w-4 shrink-0 text-[var(--err)]" strokeWidth={1.7} />
          )}
          <span className="leading-4">{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss notification"
            className="ml-1 rounded-[4px] p-0.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
          >
            <X className="h-3.5 w-3.5" strokeWidth={1.6} />
          </button>
        </div>
      )}
    </div>
  );
}
