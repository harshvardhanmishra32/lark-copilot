import { describe, expect, it } from 'vitest';
import {
  buildAnswerModeGuidance,
  buildDocumentContext,
  buildMemoryPrompt,
  buildMockInterviewerSystemPrompt,
  buildQuestionPrompt,
  buildRubricScoringPrompt,
  buildSystemInstruction,
} from '../src/shared/promptBuilder';
import {
  DEFAULT_SETTINGS,
  type AppSettings,
  type MockSessionConfig,
  type QAEntry,
  type TranscriptSegment,
  type UploadedDocument,
} from '../src/shared/types';

const sampleDocs: UploadedDocument[] = [
  {
    id: 'doc_1',
    kind: 'resume',
    name: 'resume.pdf',
    mimeType: 'application/pdf',
    sizeBytes: 1200,
    textContent: 'Staff Engineer at Acme Corp. Built distributed queue handling 50k RPS.',
    uploadedAt: 1000,
  },
  {
    id: 'doc_2',
    kind: 'job_description',
    name: 'jd.txt',
    mimeType: 'text/plain',
    sizeBytes: 800,
    textContent: 'Hiring Senior Platform Engineer experienced with Kubernetes and Go.',
    uploadedAt: 2000,
  },
  {
    id: 'doc_3',
    kind: 'reference',
    name: 'notes.md',
    mimeType: 'text/markdown',
    sizeBytes: 400,
    textContent: 'Reduced p99 latency from 420ms to 95ms.',
    uploadedAt: 3000,
  },
];

const sampleSettings: AppSettings = {
  ...DEFAULT_SETTINGS,
  codingLanguage: 'Python',
  customInstructions: 'Always quantify latency improvements.',
  naturalTone: true,
};

const sampleQA: QAEntry[] = [
  {
    id: 'qa_1',
    sessionId: 'sess_test',
    question: 'What was your biggest project?',
    answer: 'I rebuilt our event ingestion pipeline.',
    mode: 'short',
    model: 'gemini-4-hydrogen',
    source: 'auto-speech',
    createdAt: 1000,
  },
  {
    id: 'qa_2',
    sessionId: 'sess_test',
    question: 'How did you test it?',
    answer: 'Shadow traffic replay and synthetic load tests.',
    mode: 'short',
    model: 'gemini-4-hydrogen',
    source: 'manual',
    createdAt: 2000,
  },
];

const sampleTranscript: TranscriptSegment[] = [
  {
    id: 'seg_1',
    sessionId: 'sess_test',
    source: 'system',
    speaker: 'interviewer',
    text: 'Draft interim line',
    timestamp: 1000,
    isFinal: false,
    isQuestion: false,
  },
  {
    id: 'seg_2',
    sessionId: 'sess_test',
    source: 'system',
    speaker: 'interviewer',
    text: 'Can you talk about failover?',
    timestamp: 2000,
    isFinal: true,
    isQuestion: true,
  },
  {
    id: 'seg_3',
    sessionId: 'sess_test',
    source: 'mic',
    speaker: 'candidate',
    text: 'Sure, we ran multi-region active-passive.',
    timestamp: 3000,
    isFinal: true,
    isQuestion: false,
  },
];

const sampleMockConfig: MockSessionConfig = {
  role: 'Staff Backend Engineer',
  company: 'Stripe',
  interviewType: 'system-design',
  difficulty: 'staff',
  questionCount: 5,
};

describe('buildDocumentContext', () => {
  it('returns empty string when no documents are provided', () => {
    expect(buildDocumentContext([])).toBe('');
  });

  it('groups resume, job description, and reference documents with headers', () => {
    const ctx = buildDocumentContext(sampleDocs);
    expect(ctx).toContain('CANDIDATE RESUME:');
    expect(ctx).toContain('resume.pdf');
    expect(ctx).toContain('TARGET JOB DESCRIPTION:');
    expect(ctx).toContain('jd.txt');
    expect(ctx).toContain('REFERENCE DOCUMENTS:');
    expect(ctx).toContain('notes.md');
  });

  it('truncates excessively long document content', () => {
    const longDoc: UploadedDocument = {
      id: 'long',
      kind: 'resume',
      name: 'long.txt',
      mimeType: 'text/plain',
      sizeBytes: 12000,
      textContent: 'A'.repeat(10500),
      uploadedAt: 1,
    };
    const ctx = buildDocumentContext([longDoc]);
    expect(ctx).toContain('...[truncated 1500 chars]');
  });
});

describe('buildAnswerModeGuidance', () => {
  it('formats short mode guidance', () => {
    expect(buildAnswerModeGuidance('short', 'TypeScript')).toContain('Short spoken answer');
  });

  it('formats bullets mode guidance', () => {
    expect(buildAnswerModeGuidance('bullets', 'TypeScript')).toContain('Scannable talking-point bullets');
  });

  it('includes the preferred coding language in coding mode', () => {
    const g = buildAnswerModeGuidance('coding', 'Rust');
    expect(g).toContain('Rust');
    expect(g).toContain('Time & Space complexity');
  });

  it('formats detailed mode guidance', () => {
    expect(buildAnswerModeGuidance('detailed', 'Go')).toContain('Detailed, structured answer');
  });
});

describe('buildSystemInstruction', () => {
  it('includes natural voice, mode override, custom instructions, and grounding docs', () => {
    const prompt = buildSystemInstruction(sampleSettings, sampleDocs, 'coding');
    expect(prompt).toContain('Sound genuinely human');
    expect(prompt).toContain('primarily in Python');
    expect(prompt).toContain('Always quantify latency improvements.');
    expect(prompt).toContain('GROUNDING CONTEXT');
    expect(prompt).toContain('50k RPS');
  });

  it('uses formal voice instructions when naturalTone is false', () => {
    const prompt = buildSystemInstruction({ ...sampleSettings, naturalTone: false }, []);
    expect(prompt).toContain('Clear, direct, structured, and professional');
    expect(prompt).not.toContain('GROUNDING CONTEXT');
  });
});

describe('buildMemoryPrompt', () => {
  it('respects maxTurns and excludes non-final transcript segments', () => {
    const mem = buildMemoryPrompt(sampleQA, sampleTranscript, 1);
    expect(mem).not.toContain('What was your biggest project?');
    expect(mem).toContain('How did you test it?');
    expect(mem).not.toContain('Draft interim line');
    expect(mem).toContain('Interviewer: Can you talk about failover?');
    expect(mem).toContain('You: Sure, we ran multi-region active-passive.');
  });

  it('omits QA history when maxTurns is 0', () => {
    const mem = buildMemoryPrompt(sampleQA, [], 0);
    expect(mem).toBe('');
  });
});

describe('buildQuestionPrompt', () => {
  it('combines memory, extra context, and current question', () => {
    const prompt = buildQuestionPrompt(
      'How do you avoid hot shards?',
      sampleQA,
      sampleTranscript,
      2,
      'Interviewer showed a diagram.'
    );
    expect(prompt).toContain('CONVERSATION MEMORY');
    expect(prompt).toContain('ADDITIONAL CONTEXT:\nInterviewer showed a diagram.');
    expect(prompt).toContain('CURRENT QUESTION / PROMPT:\nHow do you avoid hot shards?');
  });
});

describe('buildMockInterviewerSystemPrompt', () => {
  it('includes role, company, difficulty, format, question count, and documents', () => {
    const prompt = buildMockInterviewerSystemPrompt(sampleMockConfig, sampleDocs);
    expect(prompt).toContain('staff-level interviewer at Stripe');
    expect(prompt).toContain('Staff Backend Engineer');
    expect(prompt).toContain('system-design');
    expect(prompt).toContain('Planned questions: 5');
    expect(prompt).toContain('CANDIDATE & ROLE CONTEXT:');
    expect(prompt).toContain('Do NOT give away the answer');
  });
});

describe('buildRubricScoringPrompt', () => {
  it('embeds question, answer, config, and expected JSON schema keys', () => {
    const prompt = buildRubricScoringPrompt(
      'Design a webhook delivery system.',
      'I would use an outbox pattern with exponential backoff retries.',
      sampleMockConfig
    );
    expect(prompt).toContain('staff Staff Backend Engineer (system-design)');
    expect(prompt).toContain('QUESTION: Design a webhook delivery system.');
    expect(prompt).toContain('CANDIDATE ANSWER: I would use an outbox pattern');
    expect(prompt).toContain('"technicalDepth"');
    expect(prompt).toContain('"conciseness"');
    expect(prompt).toContain('"sampleUpgrade"');
    expect(prompt).toContain('0 to 100');
  });
});
