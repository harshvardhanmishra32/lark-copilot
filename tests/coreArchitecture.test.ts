import { describe, expect, it } from 'vitest';
import { migrateStateSnapshot } from '../src/shared/migrations';
import {
  findShortcutConflicts,
  formatAcceleratorForDisplay,
  keyboardEventToAccelerator,
} from '../src/hooks/useShortcuts';
import { QuestionStitcher } from '../src/shared/questionDetector';
import { resampleToPcm16 } from '../src/services/liveTranscribe';
import {
  buildMemoryPrompt,
  buildSessionDocumentAttachments,
  buildSystemInstruction,
  scopeDocumentsForSession,
} from '../src/shared/promptBuilder';
import { normalizeGeminiError } from '../src/services/geminiService';
import { generateSessionPdf, stripMarkdown } from '../src/services/pdfReport';
import { createDocumentFromText } from '../src/services/documentParser';
import { DEFAULT_SETTINGS, DEFAULT_SHORTCUTS, type SavedSession, type UploadedDocument } from '../src/shared/types';

describe('migrateStateSnapshot', () => {
  it('migrates legacy v1 settings and preserves custom shortcut bindings', () => {
    const migrated = migrateStateSnapshot({
      settings: {
        language: 'es-ES',
        overlayOpacity: 0.45,
        memoryTurns: 99,
        shortcuts: [
          { id: 'toggleOverlay', accelerator: 'CommandOrControl+Shift+Y', enabled: true },
        ],
      },
      sessions: [
        {
          id: 'legacy_1',
          title: 'Old Session',
          createdAt: 1000,
          updatedAt: 5000,
          transcript: [{ id: 't1', text: 'Hello?', timestamp: 2000 }],
          qaList: [{ id: 'q1', question: 'Hello?', answer: 'Hi.' }],
        },
      ],
    });

    expect(migrated.schemaVersion).toBe(2);
    expect(migrated.settings.interviewLanguage).toBe('es-ES');
    expect(migrated.settings.answerLanguage).toBe('es-ES');
    expect(migrated.settings.backgroundOpacity).toBe(0.45);
    expect(migrated.settings.memoryTurns).toBe(20);
    expect(migrated.settings.shortcuts.find((s) => s.id === 'toggleOverlay')?.accelerator).toBe(
      'CommandOrControl+Shift+Y'
    );
    expect(migrated.settings.shortcuts.length).toBe(DEFAULT_SHORTCUTS.length);
    expect(migrated.sessions[0].status).toBe('completed');
    expect(migrated.sessions[0].transcript[0].sessionId).toBe('legacy_1');
  });

  it('safely handles corrupt/non-object input', () => {
    expect(migrateStateSnapshot(null).sessions).toEqual([]);
    expect(migrateStateSnapshot('broken').schemaVersion).toBe(2);
  });
});

describe('shortcuts helpers', () => {
  it('detects duplicate enabled accelerators and ignores disabled ones', () => {
    const conflicts = findShortcutConflicts([
      { ...DEFAULT_SHORTCUTS[0], id: 'aiAnswer', accelerator: 'CommandOrControl+Shift+K', enabled: true },
      { ...DEFAULT_SHORTCUTS[1], id: 'analyzeScreen', accelerator: 'CommandOrControl+Shift+K', enabled: true },
      { ...DEFAULT_SHORTCUTS[2], id: 'toggleOverlay', accelerator: 'CommandOrControl+Shift+K', enabled: false },
    ]);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].ids).toEqual(['aiAnswer', 'analyzeScreen']);
  });

  it('formats accelerators cleanly for macOS and Windows', () => {
    expect(formatAcceleratorForDisplay('CommandOrControl+Shift+Enter', 'darwin')).toBe('⌘⇧↩');
    expect(formatAcceleratorForDisplay('CommandOrControl+Shift+Enter', 'win32')).toBe('Ctrl+Shift+Enter');
  });

  it('converts keyboard events to Electron accelerators', () => {
    const fakeEvent = {
      code: 'KeyO',
      key: 'O',
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: true,
    } as unknown as KeyboardEvent;
    expect(keyboardEventToAccelerator(fakeEvent)).toBe('CommandOrControl+Shift+O');
  });
});

describe('QuestionStitcher', () => {
  it('stitches split fragments from the same source and isolates system vs mic', () => {
    const stitcher = new QuestionStitcher({ pauseMs: 1200 });
    const first = stitcher.push('system', 'How would you design', 1000);
    expect(first).toBeNull();
    const micFrag = stitcher.push('mic', 'Let me think about that.', 1200);
    expect(micFrag?.source).toBe('mic');
    const second = stitcher.push('system', 'a rate limiter?', 1500);
    expect(second?.text).toBe('How would you design a rate limiter?');
    stitcher.dispose();
  });

  it('clears pending fragments cleanly', () => {
    const stitcher = new QuestionStitcher({ pauseMs: 1200 });
    stitcher.push('system', 'Tell me about', 1000);
    stitcher.clear();
    expect(stitcher.flushAll()).toEqual([]);
    stitcher.dispose();
  });
});

describe('resampleToPcm16', () => {
  it('downsamples 48kHz float32 audio to 16kHz PCM16 base64', () => {
    const input = new Float32Array(4800);
    for (let i = 0; i < input.length; i++) input[i] = Math.sin((i / 48000) * 440 * Math.PI * 2) * 0.5;
    const b64 = resampleToPcm16(input, 48000);
    const bytes = Buffer.from(b64, 'base64');
    expect(bytes.length).toBe(1600 * 2);
    expect(resampleToPcm16(new Float32Array(0), 48000)).toBe('');
  });
});

describe('promptBuilder scoping, languages & cutoff', () => {
  const docs: UploadedDocument[] = [
    {
      id: 'res_a',
      kind: 'resume',
      name: 'resume-a.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 100,
      textContent: 'Resume A content',
      base64Data: Buffer.from('fake-pdf-bytes').toString('base64'),
      parsedStatus: 'fallback',
      uploadedAt: 100,
    },
    {
      id: 'res_b',
      kind: 'resume',
      name: 'resume-b.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 100,
      textContent: 'Resume B content',
      uploadedAt: 200,
    },
  ];

  it('scopes documents strictly to session resumeId and attaches multimodal base64Data', () => {
    const scoped = scopeDocumentsForSession(docs, { resumeId: 'res_a', documentIds: [] });
    expect(scoped.map((d) => d.id)).toEqual(['res_a']);
    const attachments = buildSessionDocumentAttachments(docs, { resumeId: 'res_a', documentIds: [] });
    expect(attachments).toHaveLength(1);
    expect(attachments[0].mimeType).toBe('application/pdf');
  });

  it('includes interviewLanguage, answerLanguage, and simpleLanguage in system instruction', () => {
    const inst = buildSystemInstruction(
      { ...DEFAULT_SETTINGS, interviewLanguage: 'es-ES', answerLanguage: 'en-US', simpleLanguage: true },
      docs,
      'short',
      { interviewLanguage: 'es-ES', answerLanguage: 'en-US', simpleLanguage: true }
    );
    expect(inst).toContain('es-ES');
    expect(inst).toContain('en-US');
    expect(inst.toLowerCase()).toContain('simple');
  });

  it('excludes transcript & QA items at or before contextCutoffTimestamp', () => {
    const mem = buildMemoryPrompt(
      [
        {
          id: 'q1',
          sessionId: 's1',
          question: 'OLD Q',
          answer: 'OLD A',
          mode: 'short',
          model: 'gemini-4-hydrogen',
          source: 'manual',
          createdAt: 1000,
        },
        {
          id: 'q2',
          sessionId: 's1',
          question: 'NEW Q',
          answer: 'NEW A',
          mode: 'short',
          model: 'gemini-4-hydrogen',
          source: 'manual',
          createdAt: 5000,
        },
      ],
      [
        {
          id: 't1',
          sessionId: 's1',
          source: 'system',
          speaker: 'interviewer',
          text: 'OLD TX',
          timestamp: 1500,
          isFinal: true,
          isQuestion: false,
        },
        {
          id: 't2',
          sessionId: 's1',
          source: 'system',
          speaker: 'interviewer',
          text: 'NEW TX',
          timestamp: 6000,
          isFinal: true,
          isQuestion: false,
        },
      ],
      8,
      3000
    );
    expect(mem).not.toContain('OLD Q');
    expect(mem).not.toContain('OLD TX');
    expect(mem).toContain('NEW Q');
    expect(mem).toContain('NEW TX');
  });
});

describe('normalizeGeminiError', () => {
  it('classifies key, rate-limit, quota, and abort errors clearly', () => {
    expect(normalizeGeminiError(new Error('401 API key invalid')).kind).toBe('invalid-key');
    expect(normalizeGeminiError(new Error('429 Too many requests')).kind).toBe('rate-limit');
    expect(normalizeGeminiError(new Error('Quota exceeded for project')).kind).toBe('quota');
    const abortErr = new Error('aborted');
    abortErr.name = 'AbortError';
    expect(normalizeGeminiError(abortErr).kind).toBe('cancelled');
  });
});

describe('pdfReport & documentParser', () => {
  it('strips markdown formatting cleanly', () => {
    expect(stripMarkdown('**Bold** [link](https://example.com) > quote')).not.toContain('https://example.com');
  });

  it('omits transcript section when saveTranscript is false', () => {
    const sess: SavedSession = {
      id: 's_notx',
      kind: 'live',
      status: 'completed',
      title: 'Private Call',
      createdAt: 1000,
      updatedAt: 2000,
      elapsedSeconds: 60,
      model: 'gemini-4-hydrogen',
      answerMode: 'short',
      config: {
        company: 'Acme',
        position: 'Eng',
        jobDescription: '',
        interviewLanguage: 'en-US',
        answerLanguage: 'en-US',
        simpleLanguage: false,
        customInstructions: '',
        documentIds: [],
        additionalNotes: '',
        model: 'gemini-4-hydrogen',
        answerMode: 'short',
        autoAnswer: true,
        saveTranscript: false,
        defaultSystemAudio: true,
        defaultMic: false,
      },
      transcript: [
        {
          id: 't1',
          sessionId: 's_notx',
          source: 'system',
          speaker: 'interviewer',
          text: 'SECRET_TRANSCRIPT_TEXT',
          timestamp: 1500,
          isFinal: true,
          isQuestion: false,
        },
      ],
      qaList: [],
      savedExplicitly: true,
    };
    const pdf = generateSessionPdf(sess, { format: 'base64' });
    const raw = Buffer.from(pdf.base64, 'base64').toString('latin1');
    expect(raw).not.toContain('SECRET_TRANSCRIPT_TEXT');
  });

  it('reports honest parsedStatus on createDocumentFromText', () => {
    expect(createDocumentFromText('Note', 'Real content', 'reference').parsedStatus).toBe('ok');
    expect(createDocumentFromText('Empty', '   ', 'reference').parsedStatus).toBe('empty');
  });
});
