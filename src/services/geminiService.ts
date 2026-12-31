import { GoogleGenAI } from '@google/genai';
import { GEMINI_DECISION_MODEL, GEMINI_TRANSCRIBE_MODEL } from '../shared/models';
import { buildRubricScoringPrompt } from '../shared/promptBuilder';
import {
  classifyUtterance,
  type QuestionDetectionResult,
} from '../shared/questionDetector';
import type { AnswerMode, GeminiModelId, MockSessionConfig, RubricScore } from '../shared/types';

export type ApiErrorKind =
  | 'missing-key'
  | 'invalid-key'
  | 'rate-limit'
  | 'quota'
  | 'unsupported-model'
  | 'network'
  | 'timeout'
  | 'empty-response'
  | 'cancelled'
  | 'unknown';

export class GeminiApiError extends Error {
  public readonly kind: ApiErrorKind;
  public readonly status?: number;
  public readonly retryable: boolean;

  constructor(kind: ApiErrorKind, message: string, status?: number, retryable = false) {
    super(message);
    this.name = kind === 'cancelled' ? 'AbortError' : 'GeminiApiError';
    this.kind = kind;
    this.status = status;
    this.retryable = retryable;
  }
}

export interface MediaAttachment {
  mimeType: string;
  data: string; // raw base64 without data URL prefix
}

export interface StreamAnswerParams {
  apiKey: string;
  model: GeminiModelId;
  mode?: AnswerMode;
  systemInstruction: string;
  prompt: string;
  previousInteractionId?: string;
  attachments?: MediaAttachment[];
  signal?: AbortSignal;
  timeoutMs?: number;
  onRetry?: () => void;
  onChunk?: (chunk: string) => void;
  onFirstToken?: (firstTokenMs: number) => void;
  onInteractionId?: (id: string) => void;
}

export interface StreamAnswerResult {
  text: string;
  interactionId?: string;
  durationMs: number;
  firstTokenMs?: number;
}

export interface DetectQuestionParams {
  apiKey: string;
  text: string;
  useDecisionModel?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface TranscribeAudioParams {
  apiKey: string;
  base64: string;
  mimeType: string;
  language?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface GenerateMockTurnParams {
  apiKey: string;
  model: GeminiModelId;
  systemInstruction: string;
  prompt: string;
  previousInteractionId?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface ScoreMockAnswerParams {
  apiKey: string;
  model: GeminiModelId;
  useDecisionModel?: boolean;
  question: string;
  answer: string;
  config: MockSessionConfig;
  signal?: AbortSignal;
  timeoutMs?: number;
}

type InteractionContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mime_type: string }
  | { type: 'document'; data: string; mime_type: string }
  | { type: 'audio'; data: string; mime_type: string };

interface InteractionStepLike {
  type?: string;
  text?: string;
  content?: Array<{ type?: string; text?: string }>;
}

interface InteractionEventLike {
  event_type?: string;
  status?: string;
  error?: { message?: string; code?: string | number } | string;
  delta?: { type?: string; text?: string };
  interaction?: {
    id?: string;
    status?: string;
    steps?: InteractionStepLike[];
  };
}

function extractTextFromSteps(steps?: InteractionStepLike[]): string {
  if (!Array.isArray(steps) || steps.length === 0) return '';
  const chunks: string[] = [];
  for (const step of steps) {
    if (step?.type && step.type !== 'model_output') continue;
    if (typeof step?.text === 'string' && step.text) {
      chunks.push(step.text);
    }
    if (Array.isArray(step?.content)) {
      for (const item of step.content) {
        if (item?.type === 'text' && typeof item.text === 'string' && item.text) {
          chunks.push(item.text);
        }
      }
    }
  }
  return chunks.join('');
}

const MAX_CLIENT_CACHE = 8;
const clientCache = new Map<string, GoogleGenAI>();

function getClient(apiKey: string, apiVersion?: 'v1beta'): GoogleGenAI {
  const key = `${apiVersion ?? 'v1'}::${apiKey}`;
  const existing = clientCache.get(key);
  if (existing) {
    // Refresh recency for true LRU behavior
    clientCache.delete(key);
    clientCache.set(key, existing);
    return existing;
  }

  while (clientCache.size >= MAX_CLIENT_CACHE) {
    const oldestKey = clientCache.keys().next().value;
    if (oldestKey === undefined) break;
    clientCache.delete(oldestKey);
  }

  const client = apiVersion
    ? new GoogleGenAI({ apiKey, httpOptions: { apiVersion } })
    : new GoogleGenAI({ apiKey });
  clientCache.set(key, client);
  return client;
}

function isFlashLiteModel(model: GeminiModelId): boolean {
  return model === 'gemini-3.5-flash-lite' || model === 'gemini-3.1-flash-lite';
}

export function getFastGenerationConfig(
  model: GeminiModelId,
  mode: AnswerMode = 'short'
): { thinking_level: 'minimal' | 'low' | 'medium'; max_output_tokens: number } {
  // Gemini 4 models default to high/medium thinking and do NOT support "minimal";
  // Flash-Lite models support "minimal" (near-off thinking) for ultra-low latency.
  const thinking_level: 'minimal' | 'low' | 'medium' = isFlashLiteModel(model)
    ? 'minimal'
    : mode === 'coding'
      ? 'medium'
      : 'low';

  const max_output_tokens =
    mode === 'short'
      ? 420
      : mode === 'bullets'
        ? 520
        : mode === 'coding'
          ? 2400
          : 1100;

  return { thinking_level, max_output_tokens };
}

function createAbortError(message = 'The operation was cancelled.'): GeminiApiError {
  return new GeminiApiError('cancelled', message, undefined, false);
}

function extractHttpStatus(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const record = err as Record<string, unknown>;
  for (const field of ['status', 'statusCode', 'code']) {
    const val = record[field];
    if (typeof val === 'number' && val >= 400 && val < 600) {
      return val;
    }
  }
  const msg = err instanceof Error ? err.message : '';
  const match =
    msg.match(/^\s*([45]\d\d)\b/) ??
    msg.match(/\bHTTP\s+(\d{3})\b/i) ??
    msg.match(/\bstatus(?:\s+code)?[:\s]+(\d{3})\b/i);
  if (!match) return undefined;
  const code = Number(match[1]);
  return code >= 400 && code < 600 ? code : undefined;
}

export function normalizeGeminiError(err: unknown): GeminiApiError {
  if (err instanceof GeminiApiError) {
    return err;
  }

  const rawMsg =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : 'Unexpected Gemini API error.';
  const lower = rawMsg.toLowerCase();
  const status = extractHttpStatus(err);

  if (
    (err instanceof Error && err.name === 'AbortError') ||
    lower.includes('the operation was aborted') ||
    lower.includes('request was aborted') ||
    lower.includes('cancelled')
  ) {
    return new GeminiApiError('cancelled', 'Generation cancelled.', status, false);
  }

  if (lower.includes('timed out') || lower.includes('timeout') || status === 408 || status === 504) {
    return new GeminiApiError(
      'timeout',
      'Gemini request timed out. Please retry.',
      status,
      false
    );
  }

  if (lower.includes('missing gemini api key') || lower.includes('enter a gemini api key')) {
    return new GeminiApiError('missing-key', 'Missing Gemini API key. Add it in Settings.', status, false);
  }

  if (
    status === 401 ||
    status === 403 ||
    lower.includes('api key invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('api_key_invalid') ||
    lower.includes('invalid api key') ||
    lower.includes('permission denied') ||
    lower.includes('unauthorized')
  ) {
    return new GeminiApiError(
      'invalid-key',
      'Invalid or unauthorized Gemini API key. Check your key in Settings.',
      status,
      false
    );
  }

  if (
    lower.includes('quota') ||
    lower.includes('billing') ||
    lower.includes('exceeded your current')
  ) {
    return new GeminiApiError(
      'quota',
      'Gemini API quota exceeded. Check billing and usage limits.',
      status,
      false
    );
  }

  if (status === 429 || lower.includes('rate limit') || lower.includes('resource exhausted') || lower.includes('too many requests')) {
    return new GeminiApiError(
      'rate-limit',
      'Gemini rate limit reached (429). Wait before retrying or choose another model.',
      status,
      true
    );
  }

  if (
    status === 404 ||
    lower.includes('model not found') ||
    lower.includes('unsupported model') ||
    lower.includes('is not supported')
  ) {
    return new GeminiApiError(
      'unsupported-model',
      'Selected model is unavailable or unsupported. Choose a different model in Settings.',
      status,
      false
    );
  }

  if (
    status === 502 ||
    status === 503 ||
    status === 500 ||
    lower.includes('service unavailable') ||
    lower.includes('bad gateway') ||
    lower.includes('overloaded')
  ) {
    return new GeminiApiError(
      'network',
      'Gemini service is temporarily unavailable. Please retry.',
      status,
      true
    );
  }

  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network request failed') ||
    lower.includes('enotfound') ||
    lower.includes('econnreset')
  ) {
    return new GeminiApiError(
      'network',
      'Network error reaching Gemini API. Check your internet connection.',
      status,
      true
    );
  }

  if (lower.includes('empty response')) {
    return new GeminiApiError('empty-response', 'Gemini returned an empty response.', status, false);
  }

  // SDK error bodies can contain request URLs, credentials or private input.
  const detail = status ? ` (HTTP ${status})` : '';
  return new GeminiApiError('unknown', `Gemini request failed${detail}. Check model settings and retry.`, status, false);
}

interface ScopedAbort {
  signal: AbortSignal;
  expire: () => void;
  didTimeout: () => boolean;
  cleanup: () => void;
}

function createScopedAbort(parentSignal: AbortSignal | undefined, timeoutMs: number): ScopedAbort {
  const controller = new AbortController();
  let timedOut = false;

  const onParentAbort = () => {
    controller.abort(parentSignal?.reason ?? createAbortError());
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      onParentAbort();
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort(new GeminiApiError('timeout', 'Gemini request timed out.'));
        }, timeoutMs)
      : null;

  return {
    signal: controller.signal,
    expire: () => {
      if (controller.signal.aborted) return;
      timedOut = true;
      controller.abort(new GeminiApiError('timeout', 'Gemini stopped responding.'));
    },
    didTimeout: () => timedOut,
    cleanup: () => {
      if (timer !== null) clearTimeout(timer);
      if (parentSignal) parentSignal.removeEventListener('abort', onParentAbort);
    },
  };
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function withRetry<T>(
  fn: () => Promise<T>,
  options: { onRetry?: () => void; maxRetries?: number; baseDelayMs?: number; signal?: AbortSignal } = {}
): Promise<T> {
  const maxRetries = options.maxRetries ?? 2;
  const baseDelayMs = options.baseDelayMs ?? 450;

  let lastErr: GeminiApiError | null = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (options.signal?.aborted) {
      throw createAbortError();
    }
    try {
      return await fn();
    } catch (err) {
      const normalized = normalizeGeminiError(err);
      lastErr = normalized;

      const canRetry =
        attempt < maxRetries &&
        normalized.retryable &&
        normalized.kind !== 'rate-limit' &&
        normalized.kind !== 'timeout' &&
        normalized.kind !== 'cancelled' &&
        normalized.kind !== 'invalid-key' &&
        normalized.kind !== 'quota' &&
        normalized.kind !== 'unsupported-model' &&
        normalized.kind !== 'missing-key';

      if (!canRetry) {
        throw normalized;
      }

      options.onRetry?.();
      const backoff = baseDelayMs * Math.pow(2, attempt) + Math.floor(Math.random() * 120);
      await delay(backoff, options.signal);
    }
  }

  throw lastErr ?? new GeminiApiError('unknown', 'Gemini request failed.');
}

function clampScore(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.max(0, Math.min(100, Math.round(num)));
}

function cleanStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean);
}

export function parseRubricJson(raw: string): RubricScore | null {
  if (!raw || typeof raw !== 'string') return null;

  let text = raw.trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    text = fenced[1].trim();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start === -1 || end <= start) return null;
    try {
      parsed = JSON.parse(text.slice(start, end + 1));
    } catch {
      return null;
    }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }

  const record = parsed as Record<string, unknown>;
  const hasAnyScore =
    'overall' in record ||
    'technicalDepth' in record ||
    'clarity' in record ||
    'structure' in record ||
    'relevance' in record ||
    'conciseness' in record;

  if (!hasAnyScore) return null;

  const technicalDepth = clampScore(record.technicalDepth);
  const clarity = clampScore(record.clarity);
  const structure = clampScore(record.structure);
  const relevance = clampScore(record.relevance);
  const conciseness = clampScore(record.conciseness);
  const overall =
    'overall' in record
      ? clampScore(record.overall)
      : Math.round((technicalDepth + clarity + structure + relevance + conciseness) / 5);

  const sampleUpgrade =
    typeof record.sampleUpgrade === 'string' && record.sampleUpgrade.trim()
      ? record.sampleUpgrade.trim()
      : undefined;

  return {
    overall,
    technicalDepth,
    clarity,
    structure,
    relevance,
    conciseness,
    strengths: cleanStringArray(record.strengths),
    improvements: cleanStringArray(record.improvements),
    sampleUpgrade,
    scoredWith:
      typeof record.scoredWith === 'string' && record.scoredWith.trim()
        ? record.scoredWith.trim()
        : 'gemini',
  };
}

function buildMultimodalInput(
  prompt: string,
  attachments?: MediaAttachment[]
): string | InteractionContentBlock[] {
  if (!attachments || attachments.length === 0) {
    return prompt;
  }

  const blocks: InteractionContentBlock[] = [];
  for (const att of attachments) {
    if (!att.data) continue;
    const mime = att.mimeType.toLowerCase();
    if (mime.startsWith('image/')) {
      blocks.push({
        type: 'image',
        data: att.data,
        mime_type: att.mimeType,
      });
    } else if (mime === 'application/pdf') {
      blocks.push({
        type: 'document',
        data: att.data,
        mime_type: 'application/pdf',
      });
    } else if (mime.startsWith('audio/')) {
      blocks.push({
        type: 'audio',
        data: att.data,
        mime_type: att.mimeType,
      });
    }
  }

  blocks.push({ type: 'text', text: prompt });
  return blocks;
}

function normalizeAudioMimeType(mimeType: string): string {
  const base = (mimeType || 'audio/webm').split(';')[0].trim().toLowerCase();
  if (base === 'audio/mp4' || base === 'audio/x-m4a') return 'audio/m4a';
  if (base === 'audio/x-wav') return 'audio/wav';
  if (
    base === 'audio/wav' ||
    base === 'audio/mp3' ||
    base === 'audio/mpeg' ||
    base === 'audio/ogg' ||
    base === 'audio/webm' ||
    base === 'audio/flac' ||
    base === 'audio/aac' ||
    base === 'audio/m4a' ||
    base === 'audio/opus' ||
    base === 'audio/aiff'
  ) {
    return base;
  }
  return 'audio/webm';
}

// Race the transport as well as signalling it. An SDK may not settle a stalled read on abort.
async function untilAbort<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) throw createAbortError();
  let rejectAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    rejectAbort = () => reject(createAbortError());
    signal.addEventListener('abort', rejectAbort, { once: true });
  });
  try { return await Promise.race([pending, aborted]); }
  finally { signal.removeEventListener('abort', rejectAbort); }
}

export async function streamAnswer(params: StreamAnswerParams): Promise<StreamAnswerResult> {
  const {
    apiKey,
    model,
    mode = 'short',
    systemInstruction,
    prompt,
    previousInteractionId,
    attachments,
    signal,
    timeoutMs = 45_000,
    onChunk,
    onFirstToken,
    onInteractionId,
  } = params;

  const trimmedKey = apiKey.trim();
  if (!trimmedKey) {
    throw new GeminiApiError('missing-key', 'Missing Gemini API key. Add it in Settings.');
  }
  if (signal?.aborted) {
    throw createAbortError();
  }

  const startedAt = Date.now();
  const ai = getClient(trimmedKey);
  const input = buildMultimodalInput(prompt, attachments);

  const requestPayload: Record<string, unknown> = {
    model,
    system_instruction: systemInstruction,
    input,
    stream: true,
    generation_config: getFastGenerationConfig(model, mode),
  };
  if (previousInteractionId) {
    requestPayload.previous_interaction_id = previousInteractionId;
  }

  const scoped = createScopedAbort(signal, timeoutMs);
  // Separate first-output and idle deadlines from the total budget for long answers.
  let idle = setTimeout(scoped.expire, attachments?.length || mode === 'coding' ? 20000 : 12000);
  let fullText = '';
  let firstTokenMs: number | undefined;
  let interactionId = previousInteractionId;
  let completed = false;

  const emitChunk = (chunk: string) => {
    if (!chunk) return;
    if (firstTokenMs === undefined) {
      firstTokenMs = Date.now() - startedAt;
      onFirstToken?.(firstTokenMs);
    }
    clearTimeout(idle);
    idle = setTimeout(scoped.expire, 12000);
    fullText += chunk;
    onChunk?.(chunk);
  };

  try {
    const stream = await untilAbort(withRetry(
      async () => {
        const res = await ai.interactions.create(
          requestPayload as Parameters<typeof ai.interactions.create>[0],
          { signal: scoped.signal, maxRetries: 0 }
        );
        return res as unknown as AsyncIterable<InteractionEventLike>;
      },
      { maxRetries: 1, baseDelayMs: 350, signal: scoped.signal, onRetry: params.onRetry }
    ), scoped.signal);

    // The SDK streams asynchronously. Test transports can also return an event array.
    const iterator = (async function* () { yield* stream; })();
    while (true) {
      const next = await untilAbort(iterator.next(), scoped.signal);
      if (next.done) break;
      const event = next.value;
      if (scoped.signal.aborted) {
        if (scoped.didTimeout()) {
          throw new GeminiApiError('timeout', 'Gemini response timed out.');
        }
        throw createAbortError();
      }

      if (event.event_type === 'error') {
        const errPayload = event.error;
        const message =
          typeof errPayload === 'string'
            ? errPayload
            : typeof errPayload?.message === 'string' && errPayload.message.trim()
              ? errPayload.message
              : 'Stream error';
        const code =
          errPayload && typeof errPayload === 'object' ? errPayload.code : undefined;
        const streamErr = new Error(message) as Error & { code?: string | number };
        if (code !== undefined) streamErr.code = code;
        throw normalizeGeminiError(streamErr);
      }

      if (
        event.event_type === 'interaction.status_update' &&
        (event.status === 'incomplete' ||
          event.status === 'failed' ||
          event.status === 'cancelled' ||
          event.status === 'budget_exceeded')
      ) {
        if (event.status === 'cancelled') {
          throw createAbortError('Interaction was cancelled.');
        }
        throw normalizeGeminiError(
          new Error(`Interaction ended with status: ${event.status}`)
        );
      }

      if (event.event_type === 'interaction.created' || event.event_type === 'interaction.completed') {
        const nextId = event.interaction?.id;
        if (typeof nextId === 'string' && nextId.trim()) {
          interactionId = nextId;
          // Commit only after a successful nonempty terminal event.
        }
        const status = event.interaction?.status;
        if (status === 'incomplete' || status === 'failed' || status === 'cancelled' || status === 'budget_exceeded') {
          if (status === 'cancelled') {
            throw createAbortError('Interaction was cancelled.');
          }
          throw normalizeGeminiError(
            new Error(`Interaction ended with status: ${status}`)
          );
        }
        completed = event.event_type === 'interaction.completed' && (!status || status === 'completed');
        if (completed && !fullText) {
          const stepsText = extractTextFromSteps(event.interaction?.steps);
          if (stepsText) {
            emitChunk(stepsText);
          }
        }
      } else if (event.event_type === 'step.delta' && event.delta?.type === 'text') {
        emitChunk(event.delta.text ?? '');
      }
    }
    if (scoped.signal.aborted) throw createAbortError();
    if (!completed && fullText.trim()) {
      throw new GeminiApiError('network', 'Gemini stream ended before completion. Please retry.');
    }
  } catch (err) {
    if (scoped.didTimeout()) {
      throw new GeminiApiError('timeout', 'Gemini response timed out. Please retry.');
    }
    throw normalizeGeminiError(err);
  } finally {
    clearTimeout(idle);
    scoped.cleanup();
  }

  if (!fullText.trim()) {
    throw new GeminiApiError(
      'empty-response',
      'Gemini returned an empty response. Please try again.'
    );
  }

  if (interactionId && interactionId !== previousInteractionId) onInteractionId?.(interactionId);
  return {
    text: fullText,
    interactionId,
    durationMs: Date.now() - startedAt,
    firstTokenMs,
  };
}

export async function detectQuestionWithDecision(
  params: DetectQuestionParams
): Promise<QuestionDetectionResult> {
  const { apiKey, text, useDecisionModel = true, signal, timeoutMs = 2500 } = params;
  const fallback = classifyUtterance(text);

  if (!useDecisionModel || !apiKey.trim() || text.trim().length < 8 || signal?.aborted) {
    return fallback;
  }

  const scoped = createScopedAbort(signal, timeoutMs);
  let onAbortRace: (() => void) | null = null;
  try {
    const ai = getClient(apiKey.trim(), 'v1beta');

    const decisionPromise = ai.decisions.create(
      {
        model: GEMINI_DECISION_MODEL,
        input: text.trim(),
        questions: {
          is_interview_question: {
            type: 'noul',
            instructions:
              'Is this spoken transcript utterance an interview question, technical prompt, coding task, follow-up prompt, or request asking the candidate to explain, compare, design, or answer something? Backchannels like "makes sense?" or "right?" are NOT questions.',
          },
        },
      },
      { signal: scoped.signal, maxRetries: 0 }
    );

    const timeoutPromise = new Promise<never>((_, reject) => {
      onAbortRace = () =>
        reject(
          scoped.didTimeout()
            ? new GeminiApiError('timeout', 'Decision model timed out.')
            : createAbortError()
        );
      if (scoped.signal.aborted) {
        onAbortRace();
        return;
      }
      scoped.signal.addEventListener('abort', onAbortRace, { once: true });
    });

    const result = await Promise.race([decisionPromise, timeoutPromise]);

    const answer = result.answers?.is_interview_question;
    if (
      answer?.type === 'noul' &&
      typeof answer.noul === 'number' &&
      Number.isFinite(answer.noul)
    ) {
      const probability = Math.max(0, Math.min(1, answer.noul));
      const isQuestion = probability >= 0.52;
      return {
        isQuestion,
        confidence: Number(probability.toFixed(2)),
        cleanedQuestion: fallback.cleanedQuestion,
        category: isQuestion
          ? fallback.category !== 'none'
            ? fallback.category
            : 'general'
          : 'none',
      };
    }
  } catch (err) {
    const normalized = normalizeGeminiError(err);
    if (normalized.status === 404 || normalized.kind === 'unsupported-model') {
      console.warn(
        `[geminiService] Decision model "${GEMINI_DECISION_MODEL}" unavailable (404/unsupported); falling back to local heuristic classifier.`,
        normalized.message
      );
    }
    // Gracefully fall back to fast local heuristic classifier
  } finally {
    if (onAbortRace) {
      scoped.signal.removeEventListener('abort', onAbortRace);
    }
    scoped.cleanup();
  }

  return fallback;
}

export async function transcribeAudioChunk(params: TranscribeAudioParams): Promise<string> {
  const { apiKey, base64, mimeType, language, signal, timeoutMs = 10_000 } = params;
  const trimmedKey = apiKey.trim();
  if (!trimmedKey || !base64) return '';

  const ai = getClient(trimmedKey, 'v1beta');
  const normalizedMime = normalizeAudioMimeType(mimeType);
  const transcriptionConfig: Record<string, unknown> = {
    mode: 'smart',
  };
  if (language?.trim()) {
    transcriptionConfig.language_codes = [language.trim()];
  }

  const scoped = createScopedAbort(signal, timeoutMs);
  try {
    const interaction = await withRetry(
      async () => {
        return (await ai.interactions.create(
          {
            model: GEMINI_TRANSCRIBE_MODEL,
            input: [
              {
                type: 'audio',
                data: base64,
                mime_type: normalizedMime,
              },
            ],
            generation_config: {
              transcription_config: transcriptionConfig,
            },
          } as Parameters<typeof ai.interactions.create>[0],
          { signal: scoped.signal, maxRetries: 0 }
        )) as { output_text?: string | null };
      },
      { maxRetries: 1, baseDelayMs: 400, signal: scoped.signal }
    );

    return (interaction.output_text ?? '').trim();
  } catch (err) {
    if (scoped.didTimeout()) {
      throw new GeminiApiError('timeout', 'Audio transcription timed out.');
    }
    throw normalizeGeminiError(err);
  } finally {
    scoped.cleanup();
  }
}

export async function generateMockTurn(
  params: GenerateMockTurnParams
): Promise<{ text: string; interactionId?: string }> {
  const {
    apiKey,
    model,
    systemInstruction,
    prompt,
    previousInteractionId,
    signal,
    timeoutMs = 35_000,
  } = params;

  const trimmedKey = apiKey.trim();
  if (!trimmedKey) {
    throw new GeminiApiError('missing-key', 'Missing Gemini API key. Add it in Settings.');
  }

  const ai = getClient(trimmedKey);
  const requestPayload: Record<string, unknown> = {
    model,
    system_instruction: systemInstruction,
    input: prompt,
    generation_config: getFastGenerationConfig(model, 'short'),
  };
  if (previousInteractionId) {
    requestPayload.previous_interaction_id = previousInteractionId;
  }

  const scoped = createScopedAbort(signal, timeoutMs);
  try {
    const interaction = await withRetry(
      async () => {
        return (await ai.interactions.create(
          requestPayload as Parameters<typeof ai.interactions.create>[0],
          { signal: scoped.signal, maxRetries: 0 }
        )) as { id?: string; output_text?: string | null };
      },
      { maxRetries: 2, baseDelayMs: 450, signal: scoped.signal }
    );

    const text = (interaction.output_text ?? '').trim();
    if (!text) {
      throw new GeminiApiError('empty-response', 'Interviewer returned an empty response.');
    }

    return {
      text,
      interactionId: interaction.id ?? previousInteractionId,
    };
  } catch (err) {
    if (scoped.didTimeout()) {
      throw new GeminiApiError('timeout', 'Mock interviewer request timed out.');
    }
    throw normalizeGeminiError(err);
  } finally {
    scoped.cleanup();
  }
}

const RUBRIC_CRITERIA_SCALE = [
  'Missing, inaccurate, or off-topic.',
  'Weak; superficial coverage with notable gaps.',
  'Adequate; covers basics but lacks depth or concrete polish.',
  'Strong; clear, accurate, well-structured with solid specifics.',
  'Exceptional; senior-caliber precision, trade-offs, and measurable impact.',
];

async function scoreWithDecisionModel(
  apiKey: string,
  question: string,
  answer: string,
  config: MockSessionConfig,
  signal?: AbortSignal
): Promise<
  Partial<
    Record<'technicalDepth' | 'clarity' | 'structure' | 'relevance' | 'conciseness', number>
  > | null
> {
  try {
    const ai = getClient(apiKey.trim(), 'v1beta');

    const sharedInput = [
      `Interview Role: ${config.difficulty} ${config.role} (${config.interviewType})`,
      config.company ? `Company: ${config.company}` : '',
      `QUESTION: ${question}`,
      `CANDIDATE ANSWER: ${answer}`,
    ]
      .filter(Boolean)
      .join('\n\n');

    const result = await ai.decisions.create(
      {
        model: GEMINI_DECISION_MODEL,
        input: sharedInput,
        questions: {
          technicalDepth: {
            type: 'score',
            instructions:
              'Rate the technical depth, accuracy, and trade-off awareness of the answer.',
            criteria: RUBRIC_CRITERIA_SCALE,
          },
          clarity: {
            type: 'score',
            instructions: 'Rate how clear, articulate, and easy to follow the answer is.',
            criteria: RUBRIC_CRITERIA_SCALE,
          },
          structure: {
            type: 'score',
            instructions: 'Rate how logically structured and cohesive the answer is.',
            criteria: RUBRIC_CRITERIA_SCALE,
          },
          relevance: {
            type: 'score',
            instructions: 'Rate how directly the answer addresses the question and role level.',
            criteria: RUBRIC_CRITERIA_SCALE,
          },
          conciseness: {
            type: 'score',
            instructions: 'Rate the signal-to-noise ratio and conciseness without rambling.',
            criteria: RUBRIC_CRITERIA_SCALE,
          },
        },
      },
      { signal }
    );

    const answers = result.answers ?? {};
    const toPercent = (key: string): number | undefined => {
      const entry = answers[key];
      if (
        entry?.type !== 'score' ||
        typeof entry.score !== 'number' ||
        !Number.isFinite(entry.score)
      ) {
        return undefined;
      }
      return clampScore((entry.score / (RUBRIC_CRITERIA_SCALE.length - 1)) * 100);
    };

    const mapped = {
      technicalDepth: toPercent('technicalDepth'),
      clarity: toPercent('clarity'),
      structure: toPercent('structure'),
      relevance: toPercent('relevance'),
      conciseness: toPercent('conciseness'),
    };

    const definedCount = Object.values(mapped).filter((v) => typeof v === 'number').length;
    return definedCount >= 3 ? mapped : null;
  } catch (err) {
    const normalized = normalizeGeminiError(err);
    if (normalized.status === 404 || normalized.kind === 'unsupported-model') {
      console.warn(
        `[geminiService] Decision model "${GEMINI_DECISION_MODEL}" unavailable (404/unsupported); falling back to generative rubric scoring.`,
        normalized.message
      );
    }
    return null;
  }
}

export async function scoreMockAnswer(params: ScoreMockAnswerParams): Promise<RubricScore> {
  const {
    apiKey,
    model,
    useDecisionModel = true,
    question,
    answer,
    config,
    signal,
    timeoutMs = 35_000,
  } = params;

  const trimmedKey = apiKey.trim();
  if (!trimmedKey) {
    throw new GeminiApiError('missing-key', 'Missing Gemini API key. Add it in Settings.');
  }

  const ai = getClient(trimmedKey);
  const scoringPrompt = buildRubricScoringPrompt(question, answer, config);
  const scoped = createScopedAbort(signal, timeoutMs);

  let jsonError: GeminiApiError | null = null;
  let jsonText = '';

  try {
    const [jsonSettled, decisionScores] = await Promise.all([
      withRetry(
        async () => {
          const res = (await ai.interactions.create(
            {
              model,
              system_instruction:
                'You are an exacting hiring bar-raiser. Output strictly valid JSON matching the requested rubric schema with no extra commentary.',
              input: scoringPrompt,
              generation_config: getFastGenerationConfig(model, 'detailed'),
            } as Parameters<typeof ai.interactions.create>[0],
            { signal: scoped.signal, maxRetries: 0 }
          )) as { output_text?: string | null };
          return res.output_text ?? '';
        },
        { maxRetries: 1, baseDelayMs: 500, signal: scoped.signal }
      )
        .then((text) => ({ ok: true as const, text }))
        .catch((err) => ({ ok: false as const, error: normalizeGeminiError(err) })),
      useDecisionModel
        ? scoreWithDecisionModel(trimmedKey, question, answer, config, scoped.signal)
        : Promise.resolve(null),
    ]);

    if (jsonSettled.ok) {
      jsonText = jsonSettled.text;
    } else {
      jsonError = jsonSettled.error;
    }

    const parsed = parseRubricJson(jsonText);

    if (parsed && decisionScores) {
      const technicalDepth = decisionScores.technicalDepth ?? parsed.technicalDepth;
      const clarity = decisionScores.clarity ?? parsed.clarity;
      const structure = decisionScores.structure ?? parsed.structure;
      const relevance = decisionScores.relevance ?? parsed.relevance;
      const conciseness = decisionScores.conciseness ?? parsed.conciseness;
      const overall = Math.round(
        (technicalDepth + clarity + structure + relevance + conciseness) / 5
      );
      return {
        ...parsed,
        overall,
        technicalDepth,
        clarity,
        structure,
        relevance,
        conciseness,
        scoredWith: `${GEMINI_DECISION_MODEL} + ${model}`,
      };
    }

    if (parsed) {
      return { ...parsed, scoredWith: model };
    }

    if (decisionScores) {
      const present = Object.entries(decisionScores).filter(
        (entry): entry is [keyof typeof decisionScores, number] =>
          typeof entry[1] === 'number' && Number.isFinite(entry[1])
      );
      const overall =
        present.length > 0
          ? Math.round(present.reduce((sum, [, val]) => sum + val, 0) / present.length)
          : 0;
      const missingDims = Object.entries(decisionScores)
        .filter(([, val]) => typeof val !== 'number')
        .map(([key]) => key);
      const isPartial = missingDims.length > 0;
      return {
        overall,
        technicalDepth: decisionScores.technicalDepth ?? 0,
        clarity: decisionScores.clarity ?? 0,
        structure: decisionScores.structure ?? 0,
        relevance: decisionScores.relevance ?? 0,
        conciseness: decisionScores.conciseness ?? 0,
        strengths: ['Completed response evaluated with calibrated decision scoring (narrative feedback unavailable).'],
        improvements: isPartial
          ? [
              `Partial rubric returned — missing dimensions: ${missingDims.join(', ')}. Retry for full feedback.`,
            ]
          : ['Detailed narrative coaching was unavailable for this turn. Retry for sample phrasing.'],
        scoredWith: isPartial
          ? `${GEMINI_DECISION_MODEL} (partial fallback)`
          : `${GEMINI_DECISION_MODEL} (decision-only fallback)`,
      };
    }

    // Preserve real provider error instead of masking it with a generic JSON parse failure.
    if (jsonError) {
      throw jsonError;
    }
    if (!jsonText.trim()) {
      throw new GeminiApiError(
        'empty-response',
        'Gemini returned an empty rubric response. Please retry.'
      );
    }
    throw new GeminiApiError(
      'unknown',
      'Could not parse rubric score from Gemini response.'
    );
  } catch (err) {
    if (scoped.didTimeout()) {
      throw new GeminiApiError('timeout', 'Scoring request timed out. Please retry.');
    }
    throw normalizeGeminiError(err);
  } finally {
    scoped.cleanup();
  }
}

export async function testApiKey(
  apiKey: string,
  model: GeminiModelId
): Promise<{ ok: boolean; latencyMs: number; error?: string; errorKind?: ApiErrorKind }> {
  const trimmed = apiKey.trim();
  if (!trimmed) {
    return {
      ok: false,
      latencyMs: 0,
      error: 'Please enter a Gemini API key first.',
      errorKind: 'missing-key',
    };
  }

  const startedAt = Date.now();
  const scoped = createScopedAbort(undefined, 10_000);
  try {
    const ai = getClient(trimmed);
    const interaction = (await ai.interactions.create(
      {
        model,
        input: 'Reply with a single word: OK',
        generation_config: {
          thinking_level: isFlashLiteModel(model) ? 'minimal' : 'low',
          max_output_tokens: 64,
        },
      } as Parameters<typeof ai.interactions.create>[0],
      { signal: scoped.signal, maxRetries: 0 }
    )) as { output_text?: string | null };

    const latencyMs = Date.now() - startedAt;
    const text = (interaction?.output_text ?? '').trim();
    if (!text) {
      return {
        ok: false,
        latencyMs,
        error: 'Gemini returned an empty response during key verification.',
        errorKind: 'empty-response',
      };
    }
    return { ok: true, latencyMs };
  } catch (err) {
    const normalized = scoped.didTimeout()
      ? new GeminiApiError('timeout', 'API key verification timed out after 10s.')
      : normalizeGeminiError(err);
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      error: normalized.message,
      errorKind: normalized.kind,
    };
  } finally {
    scoped.cleanup();
  }
}
