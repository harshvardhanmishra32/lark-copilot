import { createId } from '../shared/storage';
import type {
  AudioRuntimeState,
  AudioSourceKind,
  AudioSourceStatus,
  SpeechEngineMode,
  TranscriptSegment,
} from '../shared/types';
import { transcribeAudioChunk } from './geminiService';
import { LiveTranscribeClient } from './liveTranscribe';

export interface AudioEngineStartOptions {
  engine: SpeechEngineMode;
  apiKey: string;
  language: string;
  sessionId?: string;
  deviceId?: string;
  customVocabulary?: string[];
}

export interface AudioEngineCallbacks {
  onSegment: (segment: TranscriptSegment) => void;
  onInterim: (source: AudioSourceKind, segment: TranscriptSegment | null) => void;
  onLevel: (source: AudioSourceKind, level: number) => void;
  onStatus: (source: AudioSourceKind, status: AudioSourceStatus, message?: string) => void;
  onEngineChange?: (engine: AudioRuntimeState['activeEngine']) => void;
  onDevicesChange?: (devices: Array<{ deviceId: string; label: string }>) => void;
  onError?: (source: AudioSourceKind, message: string) => void;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike {
  error: string;
  message?: string;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

const CHUNK_INTERVAL_MS = 2500;
const MAX_PENDING_CHUNKS = 3;
const VAD_RMS_THRESHOLD = 0.012;
const VAD_HANGOVER_MS = 1800;
const MIN_CHUNK_BYTES = 1200;
const DEDUPE_WINDOW_MS = 2500;
const MAX_LIVE_RECONNECTS = 2;
const LEVEL_THROTTLE_MS = 66; // ~15Hz
const LEVEL_MIN_DELTA = 0.01;
const SILENCE_TIMEOUT_MS = 8000;
const LIVE_STABLE_RESET_MS = 30000;
const MAX_WEBSPEECH_NETWORK_ERRORS = 3;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read audio chunk.'));
    reader.readAsDataURL(blob);
  });
}

function pickSupportedAudioMime(): string {
  if (typeof MediaRecorder === 'undefined') return 'audio/webm';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4',
  ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return '';
}

function normalizeForDedupe(text: string): string {
  return text.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();
}

function speakerForSource(source: AudioSourceKind): TranscriptSegment['speaker'] {
  return source === 'system' ? 'interviewer' : 'candidate';
}

interface SourcePipeline {
  source: AudioSourceKind;
  gen: number;
  active: boolean;
  status: AudioSourceStatus;
  activeEngine: AudioRuntimeState['activeEngine'];
  options: AudioEngineStartOptions | null;
  stream: MediaStream | null;
  audioContext: AudioContext | null;
  sourceNode: MediaStreamAudioSourceNode | null;
  analyser: AnalyserNode | null;
  processor: ScriptProcessorNode | null;
  silentGain: GainNode | null;
  levelRafId: number | null;
  rmsLevel: number;
  lastLevelEmitAt: number;
  lastEmittedLevel: number;
  lastSpeechAt: number;
  activeSinceAt: number;
  lastActiveMessage: string;
  trackMuted: boolean;
  chunkHadSpeech: boolean;
  activeChunkState: { sawSpeech: boolean } | null;
  liveClient: LiveTranscribeClient | null;
  liveReconnects: number;
  liveOpenedAt: number;
  liveReconnectTimer: number | null;
  liveStableTimer: number | null;
  mediaRecorder: MediaRecorder | null;
  chunkTimer: number | null;
  pendingChunks: Blob[];
  isUploading: boolean;
  recognition: SpeechRecognitionLike | null;
  restartTimer: number | null;
  webSpeechNetworkErrors: number;
  interimId: string;
  lastFinalNorm: string;
  lastFinalAt: number;
  uploadAbort: AbortController | null;
}

function createPipeline(source: AudioSourceKind): SourcePipeline {
  return {
    source,
    gen: 0,
    active: false,
    status: 'off',
    activeEngine: 'none',
    options: null,
    stream: null,
    audioContext: null,
    sourceNode: null,
    analyser: null,
    processor: null,
    silentGain: null,
    levelRafId: null,
    rmsLevel: 0,
    lastLevelEmitAt: 0,
    lastEmittedLevel: 0,
    lastSpeechAt: 0,
    activeSinceAt: 0,
    lastActiveMessage: '',
    trackMuted: false,
    chunkHadSpeech: false,
    activeChunkState: null,
    liveClient: null,
    liveReconnects: 0,
    liveOpenedAt: 0,
    liveReconnectTimer: null,
    liveStableTimer: null,
    mediaRecorder: null,
    chunkTimer: null,
    pendingChunks: [],
    isUploading: false,
    recognition: null,
    restartTimer: null,
    webSpeechNetworkErrors: 0,
    interimId: createId(`interim_${source}`),
    lastFinalNorm: '',
    lastFinalAt: 0,
    uploadAbort: null,
  };
}

export class AudioEngine {
  private readonly callbacks: AudioEngineCallbacks;
  private readonly pipelines: Record<AudioSourceKind, SourcePipeline> = {
    system: createPipeline('system'),
    mic: createPipeline('mic'),
  };

  constructor(callbacks: AudioEngineCallbacks) {
    this.callbacks = callbacks;
  }

  public isSourceActive(source: AudioSourceKind): boolean {
    return this.pipelines[source].active;
  }

  public getActiveEngine(): AudioRuntimeState['activeEngine'] {
    if (this.pipelines.system.active && this.pipelines.system.activeEngine !== 'none') {
      return this.pipelines.system.activeEngine;
    }
    if (this.pipelines.mic.active && this.pipelines.mic.activeEngine !== 'none') {
      return this.pipelines.mic.activeEngine;
    }
    return 'none';
  }

  public async listAudioDevices(): Promise<Array<{ deviceId: string; label: string }>> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
      return [];
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices
        .filter((d) => d.kind === 'audioinput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label || `Microphone ${idx + 1}`,
        }));
      this.callbacks.onDevicesChange?.(inputs);
      return inputs;
    } catch {
      return [];
    }
  }

  public async switchMicDevice(
    deviceId: string,
    overrideOptions?: Partial<AudioEngineStartOptions>
  ): Promise<void> {
    const mic = this.pipelines.mic;
    const prevOptions = mic.options;
    if (!mic.active && !overrideOptions) return;

    const merged: AudioEngineStartOptions = {
      engine: overrideOptions?.engine ?? prevOptions?.engine ?? 'gemini-live',
      apiKey: overrideOptions?.apiKey ?? prevOptions?.apiKey ?? '',
      language: overrideOptions?.language ?? prevOptions?.language ?? 'en-US',
      sessionId: overrideOptions?.sessionId ?? prevOptions?.sessionId,
      customVocabulary: overrideOptions?.customVocabulary ?? prevOptions?.customVocabulary,
      deviceId,
    };

    this.stopSource('mic');
    await this.startSource('mic', merged);
  }

  public async startSource(
    source: AudioSourceKind,
    options: AudioEngineStartOptions
  ): Promise<void> {
    const p = this.pipelines[source];
    // Cleanly tear down any previous pipeline on this source without affecting the other source.
    this.teardownPipeline(p, 'off');

    const gen = ++p.gen;
    p.active = true;
    p.options = options;
    p.liveReconnects = 0;
    p.interimId = createId(`interim_${source}`);
    this.setStatus(p, 'starting', source === 'system' ? 'Requesting system audio…' : 'Requesting microphone…');

    let stream: MediaStream;
    try {
      stream = await this.acquireStream(source, options.deviceId);
    } catch (err) {
      if (gen !== p.gen || !p.active) return;
      const classification = this.classifyCaptureError(source, err);
      p.active = false;
      p.options = null;
      this.setStatus(p, classification.status, classification.message);
      this.callbacks.onError?.(source, classification.message);
      return;
    }

    // Stopped while awaiting permission prompt — release tracks immediately.
    if (gen !== p.gen || !p.active) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      return;
    }

    const audioTracks = stream.getAudioTracks();
    if (!audioTracks.some((t) => t.readyState === 'live')) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      const message =
        source === 'system'
          ? 'System audio track is not live.'
          : 'Microphone audio track is not live.';
      p.active = false;
      p.options = null;
      this.setStatus(p, 'error', message);
      this.callbacks.onError?.(source, message);
      return;
    }

    p.stream = stream;
    p.trackMuted = audioTracks.every((t) => t.muted);
    this.attachTrackEndedListener(p, gen, stream);
    this.startRmsMonitor(p, gen, stream);

    if (source === 'mic') {
      void this.listAudioDevices();
    }

    await this.startEngineForPipeline(p, gen, options);
  }

  public stopSource(source: AudioSourceKind): void {
    const p = this.pipelines[source];
    this.teardownPipeline(p, 'off');
    this.emitAggregateEngine();
  }

  public stopAll(): void {
    this.teardownPipeline(this.pipelines.system, 'off');
    this.teardownPipeline(this.pipelines.mic, 'off');
    this.emitAggregateEngine();
  }

  private async acquireStream(source: AudioSourceKind, deviceId?: string): Promise<MediaStream> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices) {
      throw new Error('Media devices API is unavailable in this environment.');
    }

    if (source === 'mic') {
      const audioConstraints: MediaTrackConstraints = deviceId
        ? {
            deviceId: { exact: deviceId },
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          }
        : {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          };
      return navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
        video: false,
      });
    }

    // System audio capture — NEVER falls back to microphone!
    const displayStream = await navigator.mediaDevices.getDisplayMedia({
      audio: true,
      video: true,
    });
    // Drop video tracks immediately to save GPU/CPU and privacy.
    for (const vTrack of displayStream.getVideoTracks()) {
      vTrack.stop();
      displayStream.removeTrack(vTrack);
    }
    const audioTracks = displayStream.getAudioTracks();
    if (audioTracks.length === 0) {
      const err = new Error(
        'No system audio track was shared. Enable audio sharing when choosing a screen or tab.'
      );
      err.name = 'NoSystemAudioError';
      throw err;
    }
    return new MediaStream(audioTracks);
  }

  private classifyCaptureError(
    source: AudioSourceKind,
    err: unknown
  ): { status: AudioSourceStatus; message: string } {
    const name = err instanceof Error ? err.name : '';
    const msg = err instanceof Error ? err.message : String(err);

    if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'AbortError') {
      return {
        status: 'permission-required',
        message:
          source === 'system'
            ? 'System audio permission was cancelled or denied. Grant screen/audio sharing to capture interviewer audio.'
            : 'Microphone permission was denied. Enable microphone access in system settings.',
      };
    }

    if (name === 'NoSystemAudioError' || name === 'NotFoundError' || name === 'NotSupportedError') {
      return {
        status: 'unavailable',
        message:
          source === 'system'
            ? msg || 'System audio is unavailable on this display or platform.'
            : 'No microphone input device was found.',
      };
    }

    return {
      status: 'error',
      message: msg || `Failed to capture ${source} audio.`,
    };
  }

  private attachTrackEndedListener(p: SourcePipeline, gen: number, stream: MediaStream): void {
    const syncMuteState = () => {
      if (gen !== p.gen || !p.active) return;
      const tracks = stream.getAudioTracks();
      const allMuted = tracks.length > 0 && tracks.every((t) => t.muted);
      p.trackMuted = allMuted;
      if (allMuted && p.status === 'active') {
        this.setStatus(
          p,
          'silence',
          p.source === 'system' ? 'System audio muted' : 'Microphone muted'
        );
      } else if (!allMuted && p.status === 'silence') {
        this.setStatus(p, 'active', p.lastActiveMessage || undefined);
      }
    };

    for (const track of stream.getTracks()) {
      track.onended = () => {
        if (gen !== p.gen || !p.active) return;
        const label = p.source === 'system' ? 'System audio sharing ended.' : 'Microphone disconnected.';
        this.teardownPipeline(p, 'disconnected', label);
        this.emitAggregateEngine();
      };
      track.onmute = syncMuteState;
      track.onunmute = syncMuteState;
    }
  }

  private startRmsMonitor(p: SourcePipeline, gen: number, stream: MediaStream): void {
    try {
      const ctx = new AudioContext();
      p.audioContext = ctx;
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => undefined);
      }
      const sourceNode = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.25;
      sourceNode.connect(analyser);

      p.sourceNode = sourceNode;
      p.analyser = analyser;

      const timeData = new Float32Array(analyser.fftSize);
      const tick = () => {
        if (gen !== p.gen || !p.active) return;
        analyser.getFloatTimeDomainData(timeData);
        let sumSq = 0;
        for (let i = 0; i < timeData.length; i++) {
          sumSq += timeData[i] * timeData[i];
        }
        const rms = Math.sqrt(sumSq / timeData.length);
        const normalized = Math.min(1, Number((rms * 4.2).toFixed(3)));
        p.rmsLevel = normalized;

        const now = Date.now();
        if (rms >= VAD_RMS_THRESHOLD) {
          p.lastSpeechAt = now;
          p.chunkHadSpeech = true;
          if (p.activeChunkState) {
            p.activeChunkState.sawSpeech = true;
          }
          if (p.status === 'silence' && !p.trackMuted) {
            this.setStatus(p, 'active', p.lastActiveMessage || undefined);
          }
        } else if (p.status === 'active') {
          const refTs = Math.max(p.lastSpeechAt, p.activeSinceAt);
          if (refTs > 0 && now - refTs >= SILENCE_TIMEOUT_MS) {
            this.setStatus(
              p,
              'silence',
              p.source === 'system' ? 'No system audio detected' : 'Silence detected'
            );
          }
        }

        const zeroTransition = normalized === 0 && p.lastEmittedLevel !== 0;
        const deltaSignificant = Math.abs(normalized - p.lastEmittedLevel) >= LEVEL_MIN_DELTA;
        if (zeroTransition || (deltaSignificant && now - p.lastLevelEmitAt >= LEVEL_THROTTLE_MS)) {
          p.lastLevelEmitAt = now;
          p.lastEmittedLevel = normalized;
          this.callbacks.onLevel(p.source, normalized);
        }

        p.levelRafId = requestAnimationFrame(tick);
      };

      p.levelRafId = requestAnimationFrame(tick);
    } catch {
      // RMS metering is best-effort if AudioContext fails
    }
  }

  private async startEngineForPipeline(
    p: SourcePipeline,
    gen: number,
    options: AudioEngineStartOptions
  ): Promise<void> {
    const hasKey = options.apiKey.trim().length > 0;
    const isMic = p.source === 'mic';
    const webSpeechCtor = isMic ? getSpeechRecognitionCtor() : null;

    if (options.engine === 'web-speech') {
      if (webSpeechCtor) {
        // Web Speech alone is not consent to send audio to Gemini.
        this.startWebSpeech(p, gen, webSpeechCtor, { ...options, apiKey: '' });
        return;
      }
      this.teardownPipeline(
        p,
        'unavailable',
        !isMic
          ? 'Web Speech is mic-only. Select Gemini audio or Hybrid for system audio.'
          : 'Web Speech API is unavailable in this environment.'
      );
      this.emitAggregateEngine();
      return;
    }

    if (options.engine === 'gemini-chunked') {
      if (!hasKey) {
        this.teardownPipeline(p, 'error', 'Add your Gemini API key in Settings for Gemini STT.');
        this.emitAggregateEngine();
        return;
      }
      this.startChunkedTranscribe(p, gen, options);
      return;
    }

    // Default: 'gemini-live' (or 'hybrid' which tries Live first, then Web Speech on mic or chunked)
    if (hasKey) {
      try {
        await this.startLiveTranscribe(p, gen, options);
        return;
      } catch (err) {
        if (gen !== p.gen || !p.active) return;
        const reason = err instanceof Error ? err.message : 'Live STT unavailable.';
        this.fallbackAfterLiveFailure(p, gen, options, reason);
        return;
      }
    }

    // Only Hybrid authorizes switching speech services.
    if (options.engine === 'hybrid' && isMic && webSpeechCtor) {
      this.startWebSpeech(p, gen, webSpeechCtor, options);
      return;
    }

    this.teardownPipeline(p, 'error', 'Add your Gemini API key in Settings to transcribe audio.');
    this.emitAggregateEngine();
  }

  private async startLiveTranscribe(
    p: SourcePipeline,
    gen: number,
    options: AudioEngineStartOptions
  ): Promise<void> {
    if (!p.stream) {
      throw new Error('No audio stream available.');
    }

    let connectSettled = false;
    let goAwayReceived = false;

    const scheduleStabilityReset = (activeClient: LiveTranscribeClient) => {
      if (p.liveStableTimer !== null) {
        window.clearTimeout(p.liveStableTimer);
      }
      p.liveOpenedAt = Date.now();
      p.liveStableTimer = window.setTimeout(() => {
        p.liveStableTimer = null;
        if (gen === p.gen && p.active && p.liveClient === activeClient && activeClient.isOpen()) {
          p.liveReconnects = 0;
        }
      }, LIVE_STABLE_RESET_MS);
    };

    const client = new LiveTranscribeClient({
      apiKey: options.apiKey,
      language: options.language,
      customVocabulary: options.customVocabulary,
      callbacks: {
        onStatus: (status, detail) => {
          if (gen !== p.gen || !p.active) return;
          if (status === 'open') {
            p.activeEngine = 'gemini-live';
            scheduleStabilityReset(client);
            this.emitAggregateEngine();
            this.setStatus(
              p,
              'active',
              `Live STT (${p.source === 'system' ? 'Interviewer' : 'Mic'})`
            );
          } else if (status === 'error' && detail) {
            this.callbacks.onError?.(p.source, detail);
          }
        },
        onInterim: (text) => {
          if (gen !== p.gen || !p.active) return;
          const cleaned = text.trim();
          if (!cleaned) {
            this.callbacks.onInterim(p.source, null);
            return;
          }
          this.callbacks.onInterim(p.source, {
            id: p.interimId,
            sessionId: options.sessionId ?? '',
            source: p.source,
            speaker: speakerForSource(p.source),
            text: cleaned,
            timestamp: Date.now(),
            isFinal: false,
            isQuestion: false,
          });
        },
        onFinal: (text) => {
          if (gen !== p.gen || !p.active) return;
          this.emitFinalSegment(p, text, options.sessionId ?? '');
        },
        onGoAway: () => {
          if (gen !== p.gen || !p.active || p.liveClient !== client) return;
          goAwayReceived = true;
        },
        onClose: (code, reason) => {
          if (gen !== p.gen || !p.active || p.liveClient !== client) return;
          if (p.liveStableTimer !== null) {
            window.clearTimeout(p.liveStableTimer);
            p.liveStableTimer = null;
          }
          if (p.liveOpenedAt > 0 && Date.now() - p.liveOpenedAt > LIVE_STABLE_RESET_MS) {
            p.liveReconnects = 0;
          }
          p.liveOpenedAt = 0;
          this.detachPcmPump(p);
          p.liveClient = null;

          // If socket closed before connect() settled, let connect() throw/fallback cleanly.
          if (!connectSettled) return;

          // Only retry inactivity/transient/GoAway closes; never retry auth/policy 1008.
          const isAuthOrPolicy =
            code === 1008 &&
            /api[\s_-]?key|auth|permission|unauthoriz|invalid|policy|forbidden|not found|quota|billing|model|unsupported/i.test(
              reason
            );
          const isInactivity =
            code === 1008 &&
            !isAuthOrPolicy &&
            /inactivity|timeout|idle/i.test(reason);
          const shouldReconnect =
            !isAuthOrPolicy &&
            (goAwayReceived || isInactivity || code === 1001 || code === 1011 || code === 1006) &&
            p.liveReconnects < MAX_LIVE_RECONNECTS;

          if (shouldReconnect) {
            const attempt = p.liveReconnects;
            const delayMs = 500 * Math.pow(2, attempt);
            p.liveReconnects += 1;
            this.setStatus(p, 'starting', `Reconnecting Live STT (${delayMs}ms)…`);
            if (p.liveReconnectTimer !== null) {
              window.clearTimeout(p.liveReconnectTimer);
            }
            p.liveReconnectTimer = window.setTimeout(() => {
              p.liveReconnectTimer = null;
              if (gen !== p.gen || !p.active) return;
              void this.startLiveTranscribe(p, gen, options).catch((err) => {
                if (gen !== p.gen || !p.active) return;
                this.fallbackAfterLiveFailure(
                  p,
                  gen,
                  options,
                  err instanceof Error ? err.message : reason
                );
              });
            }, delayMs);
            return;
          }
          this.fallbackAfterLiveFailure(p, gen, options, reason);
        },
      },
    });

    p.liveClient = client;
    try {
      await client.connect();
    } finally {
      connectSettled = true;
    }

    if (gen !== p.gen || !p.active) {
      client.close();
      return;
    }

    if (!client.isOpen()) {
      if (p.liveClient === client) {
        p.liveClient = null;
      }
      client.close();
      throw new Error('Live STT connection closed before becoming ready.');
    }

    p.activeEngine = 'gemini-live';
    if (p.liveOpenedAt === 0) {
      scheduleStabilityReset(client);
    }
    this.emitAggregateEngine();
    this.attachPcmPump(p, gen, client);
    this.setStatus(
      p,
      'active',
      `Live STT (${p.source === 'system' ? 'Interviewer' : 'Mic'})`
    );
  }

  private attachPcmPump(p: SourcePipeline, gen: number, client: LiveTranscribeClient): void {
    if (!p.stream) return;
    if (!p.audioContext) {
      p.audioContext = new AudioContext();
      p.sourceNode = p.audioContext.createMediaStreamSource(p.stream);
    }
    const ctx = p.audioContext;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }
    const sourceNode = p.sourceNode ?? ctx.createMediaStreamSource(p.stream);
    p.sourceNode = sourceNode;

    // Send about 40 ms of system audio per frame at 44.1/48 kHz.
    // Preserve every sample and keep the mic pipeline unchanged.
    const frames = p.source === 'system' && ctx.sampleRate <= 48000 ? 2048 : 4096;
    const processor = ctx.createScriptProcessor(frames, 1, 1);
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;

    processor.onaudioprocess = (ev: AudioProcessingEvent) => {
      if (gen !== p.gen || !p.active || !client.isOpen()) return;
      const input = ev.inputBuffer.getChannelData(0);
      client.sendFloat32(input, ctx.sampleRate);
    };

    sourceNode.connect(processor);
    processor.connect(silentGain);
    silentGain.connect(ctx.destination);

    p.processor = processor;
    p.silentGain = silentGain;
  }

  private detachPcmPump(p: SourcePipeline): void {
    if (p.processor) {
      try {
        p.processor.onaudioprocess = null;
        p.processor.disconnect();
      } catch {
        // ignore
      }
      p.processor = null;
    }
    if (p.silentGain) {
      try {
        p.silentGain.disconnect();
      } catch {
        // ignore
      }
      p.silentGain = null;
    }
  }

  private fallbackAfterLiveFailure(
    p: SourcePipeline,
    gen: number,
    options: AudioEngineStartOptions,
    reason: string
  ): void {
    if (gen !== p.gen || !p.active) return;

    this.detachPcmPump(p);
    if (p.liveClient) {
      p.liveClient.close();
      p.liveClient = null;
    }

    if (options.engine === 'hybrid' && p.source === 'mic') {
      const ctor = getSpeechRecognitionCtor();
      if (ctor) {
        this.startWebSpeech(p, gen, ctor, options, `Live STT fell back to Web Speech (${reason})`);
        return;
      }
    }

    if (options.apiKey.trim()) {
      this.startChunkedTranscribe(
        p,
        gen,
        options,
        `Live STT unavailable — using Gemini chunked STT.`
      );
      return;
    }

    this.teardownPipeline(p, 'error', reason || 'Speech transcription unavailable.');
    this.emitAggregateEngine();
  }

  private startWebSpeech(
    p: SourcePipeline,
    gen: number,
    SpeechCtor: SpeechRecognitionCtor,
    options: AudioEngineStartOptions,
    statusNote?: string
  ): void {
    let recognition: SpeechRecognitionLike;
    try {
      recognition = new SpeechCtor();
    } catch (err) {
      if (options.apiKey.trim()) {
        this.startChunkedTranscribe(p, gen, options, 'Web Speech unavailable — using Gemini chunked STT.');
        return;
      }
      this.teardownPipeline(p, 'error', err instanceof Error ? err.message : 'Speech recognition unavailable.');
      this.emitAggregateEngine();
      return;
    }
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = options.language || 'en-US';
    p.webSpeechNetworkErrors = 0;
    let fatalStop = false;

    recognition.onstart = () => {
      if (gen !== p.gen || !p.active || p.recognition !== recognition) return;
      p.activeEngine = 'web-speech';
      this.emitAggregateEngine();
      this.setStatus(p, 'active', statusNote ?? 'Listening (Web Speech)');
    };

    recognition.onresult = (event: SpeechRecognitionEventLike) => {
      if (gen !== p.gen || !p.active || p.recognition !== recognition) return;
      p.webSpeechNetworkErrors = 0;
      let interimText = '';

      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const transcript = result[0]?.transcript?.trim() ?? '';
        if (!transcript) continue;

        if (result.isFinal) {
          this.emitFinalSegment(p, transcript, options.sessionId ?? '');
        } else {
          interimText = interimText ? `${interimText} ${transcript}` : transcript;
        }
      }

      if (interimText) {
        this.callbacks.onInterim(p.source, {
          id: p.interimId,
          sessionId: options.sessionId ?? '',
          source: p.source,
          speaker: speakerForSource(p.source),
          text: interimText,
          timestamp: Date.now(),
          isFinal: false,
          isQuestion: false,
        });
      }
    };

    recognition.onerror = (event: SpeechRecognitionErrorEventLike) => {
      if (gen !== p.gen || !p.active || p.recognition !== recognition) return;
      if (event.error === 'no-speech' || event.error === 'aborted') return;

      const hasKey = options.apiKey.trim().length > 0;
      const canFallback =
        hasKey &&
        (event.error === 'network' ||
          event.error === 'service-not-allowed' ||
          event.error === 'not-allowed');

      if (canFallback) {
        fatalStop = true;
        this.stopRecognitionOnly(p);
        this.startChunkedTranscribe(p, gen, options, 'Web Speech unavailable — using Gemini chunked STT.');
        return;
      }

      if (
        event.error === 'not-allowed' ||
        event.error === 'service-not-allowed' ||
        event.error === 'audio-capture'
      ) {
        fatalStop = true;
        const message =
          event.error === 'audio-capture'
            ? 'Microphone capture failed for Web Speech.'
            : `Speech recognition blocked: ${event.error}.`;
        this.callbacks.onError?.(p.source, message);
        this.teardownPipeline(
          p,
          event.error === 'not-allowed' ? 'permission-required' : 'error',
          message
        );
        this.emitAggregateEngine();
        return;
      }

      if (event.error === 'network') {
        p.webSpeechNetworkErrors += 1;
        if (p.webSpeechNetworkErrors >= MAX_WEBSPEECH_NETWORK_ERRORS) {
          fatalStop = true;
          const message = 'Speech recognition network error (no fallback API key configured).';
          this.callbacks.onError?.(p.source, message);
          this.teardownPipeline(p, 'error', message);
          this.emitAggregateEngine();
          return;
        }
      }

      this.callbacks.onError?.(p.source, `Speech recognition error: ${event.error}`);
    };

    recognition.onend = () => {
      if (
        fatalStop ||
        gen !== p.gen ||
        !p.active ||
        p.recognition !== recognition ||
        p.activeEngine !== 'web-speech'
      ) {
        return;
      }
      p.restartTimer = window.setTimeout(() => {
        if (
          fatalStop ||
          gen !== p.gen ||
          !p.active ||
          p.recognition !== recognition ||
          p.activeEngine !== 'web-speech'
        ) {
          return;
        }
        try {
          recognition.start();
        } catch (err) {
          if (err instanceof Error && err.name === 'InvalidStateError') return;
          this.teardownPipeline(p, 'error', 'Unable to restart speech recognition.');
          this.emitAggregateEngine();
        }
      }, 280);
    };

    p.recognition = recognition;
    try {
      recognition.start();
    } catch (err) {
      this.stopRecognitionOnly(p);
      if (options.apiKey.trim()) {
        this.startChunkedTranscribe(p, gen, options, 'Web Speech failed — using Gemini chunked STT.');
        return;
      }
      this.teardownPipeline(
        p,
        'error',
        err instanceof Error ? err.message : 'Unable to start Web Speech.'
      );
      this.emitAggregateEngine();
    }
  }

  private stopRecognitionOnly(p: SourcePipeline): void {
    if (p.restartTimer !== null) {
      window.clearTimeout(p.restartTimer);
      p.restartTimer = null;
    }
    if (p.recognition) {
      try {
        p.recognition.onstart = null;
        p.recognition.onend = null;
        p.recognition.onerror = null;
        p.recognition.onresult = null;
        p.recognition.abort();
      } catch {
        // ignore
      }
      p.recognition = null;
    }
  }

  private startChunkedTranscribe(
    p: SourcePipeline,
    gen: number,
    options: AudioEngineStartOptions,
    statusNote?: string
  ): void {
    if (!p.stream || typeof MediaRecorder === 'undefined') {
      this.teardownPipeline(p, 'unavailable', 'MediaRecorder is unavailable in this environment.');
      this.emitAggregateEngine();
      return;
    }

    // Every chunk depends on the speech detector. Without it the recorder would
    // run indefinitely while silently discarding all incoming audio.
    if (!p.analyser || p.levelRafId === null) {
      this.teardownPipeline(p, 'error', 'Audio analysis unavailable. Check your audio device and retry.');
      this.emitAggregateEngine();
      return;
    }

    p.activeEngine = 'gemini-chunked';
    p.pendingChunks = [];
    p.isUploading = false;
    p.chunkHadSpeech = false;
    this.emitAggregateEngine();
    this.setStatus(p, 'active', statusNote ?? 'Listening (Gemini 3.5 Transcribe)');

    const preferredMime = pickSupportedAudioMime();
    const startRecorder = (): boolean => {
      if (gen !== p.gen || !p.active || !p.stream) return false;

      const recorderStartAt = Date.now();
      const hangoverAtStart =
        p.lastSpeechAt > 0 && recorderStartAt - p.lastSpeechAt <= VAD_HANGOVER_MS;
      const chunkState = { sawSpeech: hangoverAtStart };
      p.chunkHadSpeech = hangoverAtStart;
      p.activeChunkState = chunkState;

      let recorder: MediaRecorder;
      try {
        recorder = preferredMime
          ? new MediaRecorder(p.stream, { mimeType: preferredMime })
          : new MediaRecorder(p.stream);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : 'Unable to initialize audio recorder.';
        this.callbacks.onError?.(p.source, errMsg);
        this.teardownPipeline(p, 'error', errMsg);
        this.emitAggregateEngine();
        return false;
      }

      const chunks: Blob[] = [];
      recorder.ondataavailable = (ev: BlobEvent) => {
        if (ev.data && ev.data.size > 0) {
          chunks.push(ev.data);
        }
      };

      recorder.onerror = (ev: Event) => {
        if (gen !== p.gen || !p.active) return;
        const errMsg =
          'error' in ev && ev.error instanceof Error
            ? ev.error.message
            : 'Audio recorder encountered an error.';
        this.callbacks.onError?.(p.source, errMsg);
        this.teardownPipeline(p, 'error', errMsg);
        this.emitAggregateEngine();
      };

      recorder.onstop = () => {
        if (gen !== p.gen || !p.active) return;
        const chunkSawSpeech =
          chunkState.sawSpeech ||
          p.lastSpeechAt >= recorderStartAt ||
          (p.lastSpeechAt > 0 && recorderStartAt - p.lastSpeechAt <= VAD_HANGOVER_MS);
        if (!chunkSawSpeech || chunks.length === 0) return;

        const blob = new Blob(chunks, {
          type: recorder.mimeType || preferredMime || 'audio/webm',
        });
        if (blob.size < MIN_CHUNK_BYTES) return;

        // Bounded queue: drop oldest chunk when backpressured.
        while (p.pendingChunks.length >= MAX_PENDING_CHUNKS) {
          p.pendingChunks.shift();
        }
        p.pendingChunks.push(blob);
        void this.flushChunkQueue(p, gen, options);
      };

      p.mediaRecorder = recorder;
      try {
        recorder.start();
        return true;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : 'Unable to start audio recorder.';
        this.callbacks.onError?.(p.source, errMsg);
        this.teardownPipeline(p, 'error', errMsg);
        this.emitAggregateEngine();
        return false;
      }
    };

    if (!startRecorder()) return;

    p.chunkTimer = window.setInterval(() => {
      if (gen !== p.gen || !p.active) return;
      if (p.mediaRecorder && p.mediaRecorder.state === 'recording') {
        try {
          p.mediaRecorder.stop();
        } catch {
          // ignore
        }
      }
      startRecorder();
    }, CHUNK_INTERVAL_MS);
  }

  private async flushChunkQueue(
    p: SourcePipeline,
    gen: number,
    options: AudioEngineStartOptions
  ): Promise<void> {
    if (p.isUploading || p.pendingChunks.length === 0) return;
    if (!p.active || p.gen !== gen || !options.apiKey.trim()) return;

    p.isUploading = true;
    const nextBlob = p.pendingChunks.shift()!;
    const abortCtrl = new AbortController();
    p.uploadAbort = abortCtrl;

    try {
      const base64 = await blobToBase64(nextBlob);
      // FIXED: use || (not &&) so post-stop or empty uploads never fire.
      if (!p.active || p.gen !== gen || !base64) return;

      const text = await transcribeAudioChunk({
        apiKey: options.apiKey,
        base64,
        mimeType: nextBlob.type || 'audio/webm',
        language: options.language,
        signal: abortCtrl.signal,
      });

      if (text && p.active && p.gen === gen) {
        this.emitFinalSegment(p, text, options.sessionId ?? '');
      }
    } catch (err) {
      if (p.active && p.gen === gen) {
        const message =
          err instanceof Error ? err.message : 'Gemini audio transcription failed.';
        this.callbacks.onError?.(p.source, message);
      }
    } finally {
      if (p.uploadAbort === abortCtrl) {
        p.uploadAbort = null;
        p.isUploading = false;
        if (p.pendingChunks.length > 0 && p.active && p.gen === gen) {
          void this.flushChunkQueue(p, gen, options);
        }
      }
    }
  }

  private emitFinalSegment(p: SourcePipeline, rawText: string, sessionId: string): void {
    const cleaned = rawText.trim();
    if (!cleaned) return;

    const norm = normalizeForDedupe(cleaned);
    const now = Date.now();
    if (norm && norm === p.lastFinalNorm && now - p.lastFinalAt <= DEDUPE_WINDOW_MS) {
      this.callbacks.onInterim(p.source, null);
      return;
    }

    p.lastFinalNorm = norm;
    p.lastFinalAt = now;
    p.interimId = createId(`interim_${p.source}`);

    this.callbacks.onInterim(p.source, null);
    this.callbacks.onSegment({
      id: createId('seg'),
      sessionId,
      source: p.source,
      speaker: speakerForSource(p.source),
      text: cleaned,
      timestamp: now,
      isFinal: true,
      isQuestion: false,
    });
  }

  private setStatus(p: SourcePipeline, status: AudioSourceStatus, message?: string): void {
    if (status === 'active') {
      p.activeSinceAt = Date.now();
      if (message) p.lastActiveMessage = message;
      if (p.trackMuted) {
        status = 'silence';
        message = p.source === 'system' ? 'System audio muted' : 'Microphone muted';
      }
    }
    p.status = status;
    this.callbacks.onStatus(p.source, status, message);
  }

  private emitAggregateEngine(): void {
    this.callbacks.onEngineChange?.(this.getActiveEngine());
  }

  private teardownPipeline(
    p: SourcePipeline,
    finalStatus: AudioSourceStatus,
    message?: string
  ): void {
    p.gen += 1;
    p.active = false;
    p.options = null;
    p.activeEngine = 'none';
    p.pendingChunks = [];
    p.isUploading = false;
    p.rmsLevel = 0;
    p.lastLevelEmitAt = 0;
    p.lastEmittedLevel = 0;
    p.lastSpeechAt = 0;
    p.activeSinceAt = 0;
    p.lastActiveMessage = '';
    p.trackMuted = false;
    p.chunkHadSpeech = false;
    p.activeChunkState = null;
    p.liveOpenedAt = 0;
    p.webSpeechNetworkErrors = 0;
    p.lastFinalNorm = '';
    p.lastFinalAt = 0;

    if (p.liveReconnectTimer !== null) {
      window.clearTimeout(p.liveReconnectTimer);
      p.liveReconnectTimer = null;
    }
    if (p.liveStableTimer !== null) {
      window.clearTimeout(p.liveStableTimer);
      p.liveStableTimer = null;
    }

    if (p.uploadAbort) {
      try {
        p.uploadAbort.abort();
      } catch {
        // ignore
      }
      p.uploadAbort = null;
    }

    if (p.chunkTimer !== null) {
      window.clearInterval(p.chunkTimer);
      p.chunkTimer = null;
    }

    this.stopRecognitionOnly(p);

    if (p.mediaRecorder) {
      try {
        p.mediaRecorder.ondataavailable = null;
        p.mediaRecorder.onstop = null;
        p.mediaRecorder.onerror = null;
        if (p.mediaRecorder.state !== 'inactive') {
          p.mediaRecorder.stop();
        }
      } catch {
        // ignore
      }
      p.mediaRecorder = null;
    }

    this.detachPcmPump(p);

    if (p.liveClient) {
      p.liveClient.close();
      p.liveClient = null;
    }

    if (p.levelRafId !== null) {
      cancelAnimationFrame(p.levelRafId);
      p.levelRafId = null;
    }

    if (p.sourceNode) {
      try {
        p.sourceNode.disconnect();
      } catch {
        // ignore
      }
      p.sourceNode = null;
    }
    p.analyser = null;

    if (p.audioContext) {
      void p.audioContext.close().catch(() => undefined);
      p.audioContext = null;
    }

    if (p.stream) {
      for (const track of p.stream.getTracks()) {
        track.onended = null;
        track.onmute = null;
        track.onunmute = null;
        track.stop();
      }
      p.stream = null;
    }

    this.callbacks.onInterim(p.source, null);
    this.callbacks.onLevel(p.source, 0);
    this.setStatus(p, finalStatus, message);
  }
}
