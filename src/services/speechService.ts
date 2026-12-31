import type { AudioSourceKind, SpeechEngineMode, TranscriptSegment } from '../shared/types';
import { AudioEngine } from './audioEngine';

export interface SpeechControllerCallbacks {
  onSegment: (segment: TranscriptSegment) => void;
  onInterimClear?: (source: AudioSourceKind) => void;
  onLevel: (level: number) => void;
  onStatus: (status: string) => void;
  onError: (message: string) => void;
}

export interface SpeechStartOptions {
  engine: SpeechEngineMode;
  audioSource: 'mic' | 'system' | 'both';
  language: string;
  apiKey: string;
  sessionId?: string;
  deviceId?: string;
}

/**
 * Lightweight dictation adapter wrapping AudioEngine so MockInterviewView and
 * legacy single-callback callers keep working cleanly.
 */
export class SpeechController {
  private readonly callbacks: SpeechControllerCallbacks;
  private readonly engine: AudioEngine;
  private running = false;
  private startGen = 0;

  constructor(callbacks: SpeechControllerCallbacks) {
    this.callbacks = callbacks;
    this.engine = new AudioEngine({
      onSegment: (seg) => {
        if (this.running) this.callbacks.onSegment(seg);
      },
      onInterim: (source, seg) => {
        if (!this.running) return;
        if (seg) {
          this.callbacks.onSegment(seg);
        } else {
          this.callbacks.onInterimClear?.(source);
        }
      },
      onLevel: (_source, level) => {
        if (this.running) this.callbacks.onLevel(level);
      },
      onStatus: (_source, status, message) => {
        if (!this.running) return;
        this.callbacks.onStatus(message || status);
      },
      onError: (_source, message) => {
        if (this.running) this.callbacks.onError(message);
      },
    });
  }

  public isRunning(): boolean {
    return this.running;
  }

  public getActiveEngine(): string {
    return this.engine.getActiveEngine();
  }

  public async start(options: SpeechStartOptions): Promise<void> {
    this.stop();
    const gen = ++this.startGen;
    this.running = true;

    const sources: AudioSourceKind[] =
      options.audioSource === 'both'
        ? ['system', 'mic']
        : [options.audioSource];

    for (const source of sources) {
      if (gen !== this.startGen || !this.running) return;
      await this.engine.startSource(source, {
        engine: options.engine,
        apiKey: options.apiKey,
        language: options.language,
        sessionId: options.sessionId,
        deviceId: options.deviceId,
      });
      if (gen !== this.startGen || !this.running) return;
    }

    if (gen !== this.startGen || !this.running) return;
    const anyActive = sources.some((s) => this.engine.isSourceActive(s));
    if (!anyActive) {
      this.running = false;
      throw new Error('Unable to start audio capture.');
    }
  }

  public stop(): void {
    this.startGen += 1;
    this.running = false;
    this.engine.stopAll();
    this.callbacks.onLevel(0);
  }
}
