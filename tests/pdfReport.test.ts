import { describe, expect, it } from 'vitest';
import { generateSessionPdf } from '../src/services/pdfReport';
import type { SavedSession } from '../src/shared/types';

describe('generateSessionPdf', () => {
  it('generates a valid PDF document for a mock interview with rubric scores', () => {
    const session: SavedSession = {
      id: 'sess_pdf_test',
      kind: 'mock',
      status: 'completed',
      elapsedSeconds: 60,
      title: 'Staff Frontend Mock',
      createdAt: Date.now() - 60_000,
      updatedAt: Date.now(),
      model: 'gemini-4-hydrogen',
      answerMode: 'detailed',
      transcript: [
        {
          id: 't1',
          sessionId: 'sess_pdf_test',
          source: 'system',
          speaker: 'interviewer',
          text: 'Walk me through a performance bottleneck you solved.',
          timestamp: Date.now(),
          isFinal: true,
          isQuestion: true,
        },
      ],
      qaList: [],
      mockConfig: {
        role: 'Staff Frontend Engineer',
        company: 'Acme',
        interviewType: 'technical',
        difficulty: 'staff',
        questionCount: 3,
      },
      overallScore: {
        overall: 86,
        technicalDepth: 88,
        clarity: 84,
        structure: 87,
        relevance: 90,
        conciseness: 81,
        strengths: ['Clear profiling workflow', 'Quantified latency improvement'],
        improvements: ['Mention trade-offs earlier'],
        sampleUpgrade: 'I profiled the render flamegraph and eliminated 60% of wasted commits.',
        scoredWith: 'gemini-decision-2',
      },
      mockTurns: [
        {
          id: 'm1',
          role: 'interviewer',
          content: 'Walk me through a performance bottleneck you solved.',
          timestamp: Date.now(),
        },
        {
          id: 'm2',
          role: 'candidate',
          content: 'We reduced bundle size by 40% and virtualized our main data grid.',
          timestamp: Date.now(),
        },
      ],
      savedExplicitly: true,
    };

    const result = generateSessionPdf(session);
    expect(result.fileName).toMatch(/\.pdf$/);
    expect(result.base64.length).toBeGreaterThan(500);
    const header = Buffer.from(result.base64.slice(0, 16), 'base64').toString('ascii');
    expect(header.startsWith('%PDF-')).toBe(true);
    expect(result.blob.type).toBe('application/pdf');
  });
});
