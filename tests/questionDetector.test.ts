import { describe, expect, it } from 'vitest';
import {
  classifyUtterance,
  extractLikelyQuestionSentence,
  isDuplicateQuestion,
} from '../src/shared/questionDetector';

describe('classifyUtterance', () => {
  it('detects behavioral interview questions', () => {
    const res = classifyUtterance(
      'Tell me about a time you had a conflict with a difficult coworker and how you resolved it.'
    );
    expect(res.isQuestion).toBe(true);
    expect(res.category).toBe('behavioral');
    expect(res.confidence).toBeGreaterThanOrEqual(0.48);
  });

  it('detects coding interview questions', () => {
    const res = classifyUtterance(
      'How would you implement an LRU cache and what is its time complexity?'
    );
    expect(res.isQuestion).toBe(true);
    expect(res.category).toBe('coding');
    expect(res.confidence).toBeGreaterThanOrEqual(0.8);
  });

  it('detects system design questions', () => {
    const res = classifyUtterance(
      'Design a distributed rate limiter that can scale to 100k requests per second.'
    );
    expect(res.isQuestion).toBe(true);
    expect(res.category).toBe('system-design');
  });

  it('detects technical questions', () => {
    const res = classifyUtterance('Can you explain the difference between TCP and UDP?');
    expect(res.isQuestion).toBe(true);
    expect(res.category).toBe('technical');
  });

  it('detects general questions with a question mark', () => {
    const res = classifyUtterance('What excites you most about joining our team?');
    expect(res.isQuestion).toBe(true);
    expect(res.category).toBe('general');
  });

  it('rejects short fillers and greetings', () => {
    const fillers = [
      'okay',
      'yeah',
      'great',
      'Thanks!',
      'Makes sense.',
      'Can you hear me?',
      'Let me share',
      'hi there',
    ];
    for (const f of fillers) {
      const res = classifyUtterance(f);
      expect(res.isQuestion).toBe(false);
      expect(res.category).toBe('none');
      expect(res.confidence).toBe(0);
    }
  });

  it('rejects declarative non-question statements', () => {
    const res = classifyUtterance(
      'Our platform runs on AWS and we deploy every Tuesday morning.'
    );
    expect(res.isQuestion).toBe(false);
    expect(res.category).toBe('none');
  });

  it('normalizes extra whitespace in cleanedQuestion', () => {
    const res = classifyUtterance('  How   does  Redis   replication work?  ');
    expect(res.cleanedQuestion).toBe('How does Redis replication work?');
    expect(res.isQuestion).toBe(true);
  });
});

describe('extractLikelyQuestionSentence', () => {
  it('extracts the last question sentence from a multi-sentence chunk', () => {
    const chunk =
      'Thanks for explaining that project. Sounds like a tough migration. How did you handle rollback if the database schema change failed?';
    expect(extractLikelyQuestionSentence(chunk)).toBe(
      'How did you handle rollback if the database schema change failed?'
    );
  });

  it('returns the full cleaned chunk when no sentence classifies as a question', () => {
    const chunk = '  We use PostgreSQL for transactional workloads.  ';
    expect(extractLikelyQuestionSentence(chunk)).toBe(
      'We use PostgreSQL for transactional workloads.'
    );
  });

  it('returns empty string for blank input', () => {
    expect(extractLikelyQuestionSentence('   ')).toBe('');
  });
});

describe('isDuplicateQuestion', () => {
  it('flags exact and punctuation-insensitive duplicates', () => {
    expect(
      isDuplicateQuestion('How do you optimize React rendering?', [
        'how do you optimize react rendering',
      ])
    ).toBe(true);
  });

  it('flags near-duplicate questions with high word overlap', () => {
    expect(
      isDuplicateQuestion('Can you explain how garbage collection works in Java', [
        'Can you explain how garbage collection works in Java today',
      ])
    ).toBe(true);
  });

  it('does not falsely suppress distinct longer follow-ups sharing a short substring', () => {
    expect(
      isDuplicateQuestion('Walk me through your last project', [
        'So, walk me through your last project in detail',
      ])
    ).toBe(false);
  });

  it('rejects conversational filler checks ending with a question mark', () => {
    expect(classifyUtterance('Makes sense?').isQuestion).toBe(false);
    expect(classifyUtterance('Sound good?').isQuestion).toBe(false);
  });

  it('detects concise implicit follow-up questions without a question mark', () => {
    expect(classifyUtterance('What about scale').isQuestion).toBe(true);
    expect(classifyUtterance('Any edge cases').isQuestion).toBe(true);
  });

  it('allows distinct new questions', () => {
    expect(
      isDuplicateQuestion('How would you shard a multi-tenant PostgreSQL database?', [
        'Tell me about a time you mentored a junior engineer.',
        'What is the time complexity of quicksort?',
      ])
    ).toBe(false);
  });

  it('only checks the last 5 recent questions', () => {
    const recent = [
      'How do you debug memory leaks in Node?',
      'Question two about caching?',
      'Question three about testing?',
      'Question four about CI pipelines?',
      'Question five about monitoring?',
      'Question six about incident response?',
    ];
    expect(isDuplicateQuestion('How do you debug memory leaks in Node?', recent)).toBe(false);
  });

  it('treats empty candidates as duplicates', () => {
    expect(isDuplicateQuestion('   ', ['Any question?'])).toBe(true);
  });
});
