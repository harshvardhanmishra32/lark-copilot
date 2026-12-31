import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  GEMINI_DECISION_MODEL,
  GEMINI_LIVE_TRANSCRIBE_MODEL,
  GEMINI_TRANSCRIBE_MODEL,
} from '../src/shared/models';
import {
  QuestionStitcher,
  classifyUtterance,
} from '../src/shared/questionDetector';
import {
  buildMemoryPrompt,
  buildSessionDocumentAttachments,
} from '../src/shared/promptBuilder';
import { migrateStateSnapshot } from '../src/shared/migrations';
import { stripMarkdown } from '../src/services/pdfReport';
import {
  DEFAULT_SHORTCUTS,
  type UploadedDocument,
} from '../src/shared/types';
import { DEFAULT_SHORTCUTS as ELECTRON_DEFAULT_SHORTCUTS } from '../electron/contracts';

afterEach(() => {
  vi.useRealTimers();
});

describe('QA-015: Verified Gemini API model IDs', () => {
  it('uses verified official live STT, unary STT, and decision model IDs', () => {
    expect(GEMINI_LIVE_TRANSCRIBE_MODEL).toBe('gemini-3.5-transcribe-live');
    expect(GEMINI_TRANSCRIBE_MODEL).toBe('gemini-3.5-transcribe');
    expect(GEMINI_DECISION_MODEL).toBe('gemini-decision-1');
  });
});

describe('QA-003: Shortcut default parity & non-collision', () => {
  it('keeps renderer and Electron DEFAULT_SHORTCUTS identical and avoids hijacking Cmd+H', () => {
    expect(DEFAULT_SHORTCUTS.length).toBe(ELECTRON_DEFAULT_SHORTCUTS.length);
    for (const s of DEFAULT_SHORTCUTS) {
      const match = ELECTRON_DEFAULT_SHORTCUTS.find((e) => e.id === s.id);
      expect(match).toBeDefined();
      expect(s.accelerator).toBe(match?.accelerator);
      expect(s.scope).toBe(match?.scope);
    }
    const toggleOverlay = DEFAULT_SHORTCUTS.find((s) => s.id === 'toggleOverlay');
    expect(toggleOverlay?.accelerator).not.toBe('CommandOrControl+H');
    expect(toggleOverlay?.accelerator).toBe('CommandOrControl+Shift+H');
  });
});

describe('QA-007 & questionDetector regressions', () => {
  it('fires onEmit after pauseMs with zero subsequent utterances and does not double-emit', () => {
    vi.useFakeTimers();
    const emitted: string[] = [];
    const stitcher = new QuestionStitcher({
      pauseMs: 1200,
      onEmit: (u) => emitted.push(u.text),
    });

    const syncReturn = stitcher.push('system', 'How would you design a distributed rate limiter?', 1000);
    expect(syncReturn).toBeNull();
    expect(emitted).toHaveLength(0);

    vi.advanceTimersByTime(1250);
    expect(emitted).toEqual(['How would you design a distributed rate limiter?']);
    stitcher.dispose();
  });

  it('rejects compound backchannel fillers and bare standalone nouns', () => {
    expect(classifyUtterance('Okay, does that make sense?').isQuestion).toBe(false);
    expect(classifyUtterance('Yeah, can you hear me?').isQuestion).toBe(false);
    expect(classifyUtterance('latency').isQuestion).toBe(false);
    expect(classifyUtterance('caching').isQuestion).toBe(false);
  });

  it('catches short questions without question marks', () => {
    expect(classifyUtterance('What is a mutex').isQuestion).toBe(true);
    expect(classifyUtterance('How does TCP work').isQuestion).toBe(true);
    expect(classifyUtterance('Tell me about your background').isQuestion).toBe(true);
  });
});

describe('QA-033 & QA-031: promptBuilder regressions', () => {
  it('never attaches corrupt PDFs marked parsedStatus === error even if text mentions multimodal', () => {
    const badDoc: UploadedDocument = {
      id: 'bad_pdf',
      kind: 'resume',
      name: 'corrupt.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 512,
      textContent: '[PDF attached: corrupt.pdf. Text extraction failed; multimodal fallback.]',
      base64Data: 'QUFBQQ==',
      parsedStatus: 'error',
      uploadedAt: 100,
    };
    expect(buildSessionDocumentAttachments([badDoc], { resumeId: 'bad_pdf', documentIds: [] })).toEqual([]);
  });

  it('excludes items created at the exact contextCutoffTimestamp (strict >)', () => {
    const mem = buildMemoryPrompt(
      [
        {
          id: 'q1',
          sessionId: 's1',
          question: 'AT_CUTOFF_Q',
          answer: 'AT_CUTOFF_A',
          mode: 'short',
          model: 'gemini-4-hydrogen',
          source: 'manual',
          createdAt: 5000,
        },
        {
          id: 'q2',
          sessionId: 's1',
          question: 'AFTER_CUTOFF_Q',
          answer: 'AFTER_CUTOFF_A',
          mode: 'short',
          model: 'gemini-4-hydrogen',
          source: 'manual',
          createdAt: 5001,
        },
      ],
      [
        {
          id: 't1',
          sessionId: 's1',
          source: 'system',
          speaker: 'interviewer',
          text: 'AT_CUTOFF_TX',
          timestamp: 5000,
          isFinal: true,
          isQuestion: false,
        },
      ],
      8,
      5000
    );
    expect(mem).not.toContain('AT_CUTOFF_Q');
    expect(mem).not.toContain('AT_CUTOFF_TX');
    expect(mem).toContain('AFTER_CUTOFF_Q');
  });
});

describe('QA-042 & pdfReport regressions', () => {
  it('drops URLs in stripMarkdown while preserving snake_case identifiers and inline code', () => {
    const out = stripMarkdown('**Bold** [link](https://example.com) `user_id_token` foo_bar_baz > quote');
    expect(out).not.toContain('https://example.com');
    expect(out).toContain('link');
    expect(out).toContain('user_id_token');
    expect(out).toContain('foo_bar_baz');
  });
});

describe('QA-001 & migrations regressions', () => {
  it('forces clickThrough false on migration, rejects arrays, and rounds memoryTurns', () => {
    const migrated = migrateStateSnapshot({
      settings: { clickThrough: true, memoryTurns: 7.6 },
      sessions: [],
      documents: [],
    });
    expect(migrated.settings.clickThrough).toBe(false);
    expect(migrated.settings.memoryTurns).toBe(8);
    expect(migrateStateSnapshot([]).sessions).toEqual([]);
  });
});
