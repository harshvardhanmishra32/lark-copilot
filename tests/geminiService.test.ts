import { describe, expect, it } from 'vitest';
import { getFastGenerationConfig, parseRubricJson } from '../src/services/geminiService';

describe('parseRubricJson', () => {
  it('parses clean valid rubric JSON', () => {
    const raw = JSON.stringify({
      overall: 84,
      technicalDepth: 88,
      clarity: 82,
      structure: 80,
      relevance: 90,
      conciseness: 78,
      strengths: ['Clear trade-off reasoning', 'Good concrete metrics'],
      improvements: ['Mention observability earlier'],
      sampleUpgrade: 'I would start by isolating write traffic onto a partitioned queue.',
    });

    const parsed = parseRubricJson(raw);
    expect(parsed).not.toBeNull();
    expect(parsed?.overall).toBe(84);
    expect(parsed?.technicalDepth).toBe(88);
    expect(parsed?.clarity).toBe(82);
    expect(parsed?.structure).toBe(80);
    expect(parsed?.relevance).toBe(90);
    expect(parsed?.conciseness).toBe(78);
    expect(parsed?.strengths).toEqual(['Clear trade-off reasoning', 'Good concrete metrics']);
    expect(parsed?.improvements).toEqual(['Mention observability earlier']);
    expect(parsed?.sampleUpgrade).toBe(
      'I would start by isolating write traffic onto a partitioned queue.'
    );
  });

  it('parses markdown-fenced JSON responses', () => {
    const raw = [
      'Here is the evaluation:',
      '```json',
      JSON.stringify({
        overall: 76,
        technicalDepth: 74,
        clarity: 80,
        structure: 75,
        relevance: 78,
        conciseness: 73,
        strengths: ['Structured response'],
        improvements: ['Add edge cases'],
      }),
      '```',
    ].join('\n');

    const parsed = parseRubricJson(raw);
    expect(parsed).not.toBeNull();
    expect(parsed?.overall).toBe(76);
    expect(parsed?.strengths).toEqual(['Structured response']);
    expect(parsed?.improvements).toEqual(['Add edge cases']);
  });

  it('clamps out-of-range numeric scores to 0..100', () => {
    const raw = JSON.stringify({
      overall: 145,
      technicalDepth: -12,
      clarity: 100.4,
      structure: 0,
      relevance: 999,
      conciseness: -50,
      strengths: [],
      improvements: [],
    });

    const parsed = parseRubricJson(raw);
    expect(parsed).not.toBeNull();
    expect(parsed?.overall).toBe(100);
    expect(parsed?.technicalDepth).toBe(0);
    expect(parsed?.clarity).toBe(100);
    expect(parsed?.structure).toBe(0);
    expect(parsed?.relevance).toBe(100);
    expect(parsed?.conciseness).toBe(0);
  });

  it('returns null for invalid JSON or non-object payloads', () => {
    expect(parseRubricJson('')).toBeNull();
    expect(parseRubricJson('Not JSON at all')).toBeNull();
    expect(parseRubricJson('{ broken json')).toBeNull();
    expect(parseRubricJson('null')).toBeNull();
  });
});

describe('getFastGenerationConfig', () => {
  it('uses minimal thinking for Flash-Lite models for fastest latency', () => {
    expect(getFastGenerationConfig('gemini-3.5-flash-lite', 'short')).toEqual({
      thinking_level: 'minimal',
      max_output_tokens: 420,
    });
    expect(getFastGenerationConfig('gemini-3.1-flash-lite', 'detailed')).toEqual({
      thinking_level: 'minimal',
      max_output_tokens: 1100,
    });
  });

  it('uses low thinking on Gemini 4 models (never unsupported minimal) and medium for coding', () => {
    expect(getFastGenerationConfig('gemini-4-hydrogen', 'short')).toEqual({
      thinking_level: 'low',
      max_output_tokens: 420,
    });
    expect(getFastGenerationConfig('gemini-4-neon', 'bullets')).toEqual({
      thinking_level: 'low',
      max_output_tokens: 520,
    });
    expect(getFastGenerationConfig('gemini-4-carbon', 'coding')).toEqual({
      thinking_level: 'medium',
      max_output_tokens: 2400,
    });
  });
});
