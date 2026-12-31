import type { GeminiModelId } from './types';

export interface GeminiModelInfo {
  id: GeminiModelId;
  label: string;
  tier: 'Balanced' | 'Frontier' | 'Reasoning' | 'Fast';
  description: string;
  contextWindow: string;
  bestFor: string;
}

export const GEMINI_MODELS: GeminiModelInfo[] = [
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    tier: 'Balanced',
    description: 'Low-thinking latency default for sharp, grounded live Q&A.',
    contextWindow: '1M tokens',
    bestFor: 'Default for fast + sharp live answers',
  },
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    tier: 'Frontier',
    description: 'Frontier quality with low thinking latency for rapid completion.',
    contextWindow: '1M tokens',
    bestFor: 'Deep technical follow-ups & mock interviews',
  },
  {
    id: 'gemini-4-carbon',
    label: 'Gemini 4 Carbon',
    tier: 'Reasoning',
    description: 'Strongest reasoning (low thinking for chat, medium for coding).',
    contextWindow: '1M tokens',
    bestFor: 'Complex system design & algorithm interviews',
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite',
    tier: 'Fast',
    description: 'Minimal thinking latency for near-instant spoken replies.',
    contextWindow: '1M tokens',
    bestFor: 'Fastest real-time interview responses',
  },
  {
    id: 'gemini-3.1-flash-lite',
    label: 'Gemini 3.1 Flash-Lite',
    tier: 'Fast',
    description: 'Ultra-light minimal thinking for rapid bullet outlines & checks.',
    contextWindow: '1M tokens',
    bestFor: 'Instant bullet outlines & quick checks',
  },
];

export const GEMINI_TRANSCRIBE_MODEL = 'gemini-3.5-transcribe';
export const GEMINI_LIVE_TRANSCRIBE_MODEL = 'gemini-3.5-transcribe-live';
export const GEMINI_DECISION_MODEL = 'gemini-decision-1';

export function getModelInfo(id: GeminiModelId): GeminiModelInfo {
  return GEMINI_MODELS.find((m) => m.id === id) ?? GEMINI_MODELS[0];
}
