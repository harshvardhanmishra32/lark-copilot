import {
  AudioTranscriptionConfigMode,
  GoogleGenAI,
  Modality,
  type LiveServerMessage,
  type Session,
} from '@google/genai';
import { GEMINI_LIVE_TRANSCRIBE_MODEL } from '../shared/models';

export const LIVE_PCM_SAMPLE_RATE = 16000;

export interface ResamplePhaseState {
  phase: number;
}

export interface LiveTranscribeCallbacks {
  onInterim: (text: string) => void;
  onFinal: (text: string) => void;
  onStatus?: (status: 'connecting' | 'open' | 'closed' | 'error', detail?: string) => void;
  onError?: (message: string) => void;
  onClose?: (code: number, reason: string) => void;
  onGoAway?: (timeLeft?: string) => void;
}

export interface LiveTranscribeOptions {
  apiKey: string;
  model?: string;
  language?: string;
  customVocabulary?: string[];
  callbacks: LiveTranscribeCallbacks;
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  if (typeof btoa === 'function') {
    return btoa(binary);
  }
  // Node.js fallback for tests/non-DOM environments
  return Buffer.from(bytes).toString('base64');
}

/**
 * Resamples mono Float32 PCM audio from `inputSampleRate` to 16 kHz signed 16-bit LE PCM
 * and returns the base64-encoded payload expected by Gemini Live STT.
 * Pass an optional `phaseState` to maintain sub-sample phase continuity across chunks.
 */
export function resampleToPcm16(
  float32: Float32Array,
  inputSampleRate: number,
  phaseState?: ResamplePhaseState
): string {
  if (!float32 || float32.length === 0) return '';
  const srcRate =
    Number.isFinite(inputSampleRate) && inputSampleRate > 0
      ? inputSampleRate
      : LIVE_PCM_SAMPLE_RATE;

  if (srcRate === LIVE_PCM_SAMPLE_RATE) {
    const out = new ArrayBuffer(float32.length * 2);
    const view = new DataView(out);
    for (let i = 0; i < float32.length; i++) {
      const raw = Number.isFinite(float32[i]) ? float32[i] : 0;
      const clamped = Math.max(-1, Math.min(1, raw));
      const int16 = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
      view.setInt16(i * 2, int16, true);
    }
    if (phaseState) phaseState.phase = 0;
    return bytesToBase64(new Uint8Array(out));
  }

  const step = srcRate / LIVE_PCM_SAMPLE_RATE;
  let pos = phaseState && Number.isFinite(phaseState.phase) ? Math.max(0, phaseState.phase) : 0;
  const samples: number[] = [];

  while (pos < float32.length) {
    const idx0 = Math.floor(pos);
    const idx1 = Math.min(float32.length - 1, idx0 + 1);
    const frac = pos - idx0;
    const s0 = Number.isFinite(float32[idx0]) ? float32[idx0] : 0;
    const s1 = Number.isFinite(float32[idx1]) ? float32[idx1] : 0;
    const sample = s0 * (1 - frac) + s1 * frac;
    const clamped = Math.max(-1, Math.min(1, sample));
    const int16 = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    samples.push(int16);
    pos += step;
  }

  if (phaseState) {
    phaseState.phase = pos - float32.length;
  }
  if (samples.length === 0) return '';

  const out = new ArrayBuffer(samples.length * 2);
  const view = new DataView(out);
  for (let i = 0; i < samples.length; i++) {
    view.setInt16(i * 2, samples[i], true);
  }
  return bytesToBase64(new Uint8Array(out));
}

function describeCloseCode(code: number, rawReason: string): string {
  const reason = rawReason.trim();
  if (code === 1008) {
    return reason || 'Live STT closed (code 1008: policy or inactivity).';
  }
  if (code === 1000) {
    return reason || 'Live STT session closed normally.';
  }
  if (code === 1001 || code === 1011) {
    return reason || 'Live STT session reached its time limit (~10 min) or restarted.';
  }
  return reason || `Live STT WebSocket closed (code ${code}).`;
}

export class LiveTranscribeClient {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly language?: string;
  private readonly customVocabulary?: string[];
  private readonly callbacks: LiveTranscribeCallbacks;

  private session: Session | null = null;
  private gen = 0;
  private open = false;
  private cumulativeInputText = '';
  private interimText = '';
  private readonly resampleState: ResamplePhaseState = { phase: 0 };

  constructor(options: LiveTranscribeOptions) {
    this.apiKey = options.apiKey.trim();
    this.model = options.model ?? GEMINI_LIVE_TRANSCRIBE_MODEL;
    this.language = options.language?.trim() || undefined;
    this.customVocabulary = options.customVocabulary?.filter((w) => w.trim()).slice(0, 200);
    this.callbacks = options.callbacks;
  }

  public isOpen(): boolean {
    return this.open && this.session !== null;
  }

  public async connect(): Promise<void> {
    if (!this.apiKey) {
      throw new Error('Missing Gemini API key for Live STT.');
    }

    // Invalidate any prior session/callbacks before opening a new one.
    this.close();
    const token = ++this.gen;
    let closedByServer = false;
    this.cumulativeInputText = '';
    this.interimText = '';
    this.resampleState.phase = 0;
    this.callbacks.onStatus?.('connecting');

    const ai = new GoogleGenAI({
      apiKey: this.apiKey,
      httpOptions: { apiVersion: 'v1beta' },
    });

    const inputAudioTranscription: {
      mode: AudioTranscriptionConfigMode;
      languageCodes?: string[];
      customVocabulary?: string[];
    } = {
      mode: AudioTranscriptionConfigMode.SMART,
    };

    if (this.language) {
      inputAudioTranscription.languageCodes = [this.language];
    }
    if (this.customVocabulary && this.customVocabulary.length > 0) {
      inputAudioTranscription.customVocabulary = this.customVocabulary;
    }

    let connectedSession: Session | null = null;
    try {
      connectedSession = await ai.live.connect({
        model: this.model,
        config: {
          responseModalities: [Modality.TEXT],
          inputAudioTranscription,
        },
        callbacks: {
          onopen: () => {
            if (closedByServer || token !== this.gen) return;
            this.open = true;
            this.callbacks.onStatus?.('open');
          },
          onmessage: (msg: LiveServerMessage) => {
            if (closedByServer || token !== this.gen) return;
            this.handleServerMessage(msg);
          },
          onerror: () => {
            if (closedByServer || token !== this.gen) return;
            const message = 'Live STT connection failed. Check your network and Gemini access.';
            this.callbacks.onStatus?.('error', message);
            this.callbacks.onError?.(message);
          },
          onclose: (ev: CloseEvent) => {
            if (token !== this.gen) return;
            closedByServer = true;
            this.gen += 1;
            this.open = false;
            this.session = null;
            this.flushPendingCumulative();
            const code = typeof ev?.code === 'number' ? ev.code : 1000;
            const reason = describeCloseCode(code, '');
            this.callbacks.onStatus?.('closed', reason);
            this.callbacks.onClose?.(code, reason);
          },
        },
      });
    } catch (err) {
      if (!closedByServer && token === this.gen) {
        this.open = false;
        this.session = null;
        const message = 'Unable to connect to Gemini Live STT.';
        this.callbacks.onStatus?.('error', message);
      }
      throw new Error('Unable to connect to Gemini Live STT. Check your key and connection.');
    }

    // If closed by client or server while awaiting connect(), never resurrect the dead socket.
    if (closedByServer || token !== this.gen) {
      try {
        connectedSession.close();
      } catch {
        // ignore close errors on aborted connect
      }
      return;
    }

    this.session = connectedSession;
    this.open = true;
  }

  public sendPcmBase64(base64: string): void {
    if (!this.open || !this.session || !base64) return;
    try {
      this.session.sendRealtimeInput({
        audio: {
          data: base64,
          mimeType: 'audio/pcm;rate=16000',
        },
      });
    } catch (err) {
      const message = 'Failed sending audio frame to Live STT.';
      this.callbacks.onError?.(message);
    }
  }

  public sendFloat32(float32: Float32Array, inputSampleRate: number): void {
    if (!this.open || !this.session || float32.length === 0) return;
    const base64 = resampleToPcm16(float32, inputSampleRate, this.resampleState);
    if (base64) {
      this.sendPcmBase64(base64);
    }
  }

  public flush(): void {
    if (!this.open || !this.session) return;
    try {
      this.session.sendRealtimeInput({ audioStreamEnd: true });
    } catch {
      // ignore if socket already closing
    }
  }

  public close(): void {
    this.gen += 1;
    this.open = false;
    this.cumulativeInputText = '';
    this.interimText = '';
    this.resampleState.phase = 0;
    const activeSession = this.session;
    this.session = null;
    if (activeSession) {
      try {
        activeSession.close();
      } catch {
        // ignore close errors
      }
    }
  }

  private handleServerMessage(msg: LiveServerMessage): void {
    if (msg.goAway) {
      this.callbacks.onGoAway?.(msg.goAway.timeLeft);
    }

    const content = msg.serverContent;
    if (!content) return;

    // Cumulative input transcription REPLACES previous buffer (never blindly appends).
    if (content.inputTranscription && typeof content.inputTranscription.text === 'string') {
      const nextText = content.inputTranscription.text;
      this.cumulativeInputText = nextText;

      if (content.inputTranscription.finished) {
        const finalized = this.cumulativeInputText.trim();
        this.cumulativeInputText = '';
        this.interimText = '';
        this.callbacks.onInterim('');
        if (finalized) {
          this.callbacks.onFinal(finalized);
        }
      } else {
        // Prefer newer cumulative text over any stale interim buffer.
        this.interimText = '';
        this.callbacks.onInterim(nextText);
      }
    }

    // Keep interimInputTranscription strictly separate from cumulative inputTranscription.
    if (
      content.interimInputTranscription &&
      typeof content.interimInputTranscription.text === 'string'
    ) {
      this.interimText = content.interimInputTranscription.text;
      this.callbacks.onInterim(this.interimText);
    }

    if (content.turnComplete || content.generationComplete) {
      this.flushPendingCumulative();
    }
  }

  private flushPendingCumulative(): void {
    const finalized = this.cumulativeInputText.trim() || this.interimText.trim();
    this.cumulativeInputText = '';
    this.interimText = '';
    this.callbacks.onInterim('');
    if (finalized) {
      this.callbacks.onFinal(finalized);
    }
  }
}
