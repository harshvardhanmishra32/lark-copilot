export interface QuestionDetectionResult {
  isQuestion: boolean;
  confidence: number; // 0..1
  cleanedQuestion: string;
  category: 'behavioral' | 'technical' | 'coding' | 'system-design' | 'general' | 'none';
}

export interface StitchedFragment {
  source: string;
  text: string;
  timestamp: number;
}

export interface DuplicateCheckOptions {
  threshold?: number;
  windowSize?: number;
}

export interface QuestionStitcherOptions {
  pauseMs?: number;
  completedPauseMs?: number;
  maxBufferChars?: number;
  onEmit?: (stitched: StitchedFragment) => void;
}

const QUESTION_STARTERS =
  /^(?:what|why|how|when|where|who|which|whose|whom|can|could|would|will|do|does|did|have|has|had|are|is|was|were|should|shall|tell me|walk me through|explain|describe|give me an example|compare|contrast|design|implement|write a|code a|solve|debug|optimize|suppose|imagine|let's say)\b/i;

const INTERVIEW_PROMPT_PHRASES =
  /\b(?:walk me through|tell me about a time|give an example|how would you|how did you|what would you do|what was your|why do you want|why should we|strengths and weaknesses|biggest challenge|time complexity|space complexity|big[- ]o|scale this|architect|trade[- ]?offs?|difference between|compare\s+.+\s+(?:and|vs|versus)|implement\s+(?:a|an|the)|write\s+(?:a|an|the)\s+(?:function|query|algorithm|class|script)|find the|reverse a|sort a|design a)\b/i;

const IMPLICIT_FOLLOW_UP_PHRASES =
  /^(?:(?:and\s+|so\s+)?(?:what about|how about)\s+.+|any\s+(?:edge cases|trade[- ]?offs?|bottlenecks?|risks?|limitations?|downsides?|constraints?|assumptions?|concerns?|optimizations?|alternatives?|metrics?|tests?)\b.*|(?:and\s+)?(?:the\s+)?(?:trade[- ]?offs?|edge cases?|bottlenecks?|complexity|scalability|scale|latency|throughput|consistency|failover|retries|caching|sharding|replication|security|cost|testing|observability|monitoring|rollback|concurrency|deadlocks?)\s*\?|(?:what if|how so|why not|and why|elaborate|go deeper|tell me more)\b.*)$/i;

const SHORT_QUESTION_PREFIXES =
  /^(?:what is|what are|how does|how do|have you|did you|tell me about)\b/i;

const CODING_TERMS =
  /\b(?:algorithm|time complexity|space complexity|leetcode|lru cache|binary tree|linked list|hash ?map|dynamic programming|recursion|dfs|bfs|sql|query|function|method|class|api endpoint|regex|big[- ]o|mutex|deadlock|concurrency|memoize|debounce|throttle|implement|refactor|bug|debug|edge cases?)\b/i;

const SYSTEM_DESIGN_TERMS =
  /\b(?:system design|architect|architecture|scalability|scale to|scale|scaling|load balancer|sharding|replication|caching|cache|cdn|kafka|queue|microservices?|rate limit|idempoten|consistent hash|database schema|cap theorem|high availability|failover|distributed|trade[- ]?offs?|throughput|bottlenecks?)\b/i;

const STRONG_CODING_TERMS =
  /\b(?:algorithm|time complexity|space complexity|leetcode|lru cache|binary tree|linked list|hash ?map|dynamic programming|recursion|dfs|bfs|write a function|implement\s+(?:a|an|the)|big[- ]o|memoize|debounce|throttle)\b/i;

const BEHAVIORAL_TERMS =
  /\b(?:tell me about a time|conflict|disagree|mistake|failure|proud of|leadership|mentor|deadline|prioriti[sz]e|stakeholder|feedback|ambiguity|difficult coworker|challenge you faced|why leave|why this role|where do you see yourself)\b/i;

const FILLER_ONLY =
  /^(?:(?:okay|ok|yeah|yes|sure|right|well|so|alright|cool|great|hmm|um|uh|ah|oh)[\s,]+)*(?:yeah|yes|yep|yup|no|nope|okay|ok|alright|right|sure|cool|great|awesome|nice|perfect|fair enough|sounds? good|makes? sense|does that make sense|is that clear|all good|got it|gotcha|understand|understood|you know|you see|i see|uh[- ]?huh|mm[- ]?hmm|hmm|um|uh|ah|oh|thanks|thank you|hi|hello|hey|hi there|good morning|good afternoon|good evening|nice to meet you|bye|goodbye|see you|take care|one moment|just a second|hold on|let me share|let me pull that up|can you see my screen|can you hear me|am i audible|you'?re muted|sorry go ahead|go ahead|no worries|that works)[\s.,!?]*$/i;

function normalizeForMatch(raw: string): string {
  return raw
    .toLowerCase()
    .normalize('NFC')
    .replace(/[^\p{L}\p{M}\p{N}\s+#]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function classifyUtterance(rawText: string): QuestionDetectionResult {
  const text = rawText.trim().replace(/\s+/g, ' ');
  if (!text) {
    return { isQuestion: false, confidence: 0, cleanedQuestion: '', category: 'none' };
  }

  // Always reject conversational filler / backchannels even when ending with "?"
  if (FILLER_ONLY.test(text)) {
    return { isQuestion: false, confidence: 0, cleanedQuestion: text, category: 'none' };
  }

  const isImplicitFollowUp = IMPLICIT_FOLLOW_UP_PHRASES.test(text);
  const isShortQuestion = SHORT_QUESTION_PREFIXES.test(text);
  const explicitQuestion = /[?？؟]$/.test(text) && /[\p{L}\p{N}]/u.test(text);
  if (text.length < 10 && !isImplicitFollowUp && !isShortQuestion && !explicitQuestion) {
    return { isQuestion: false, confidence: 0, cleanedQuestion: text, category: 'none' };
  }

  let score = 0;
  const wordCount = text.split(' ').length;
  if (explicitQuestion) score += 0.58;
  if (QUESTION_STARTERS.test(text)) score += 0.34;
  if (INTERVIEW_PROMPT_PHRASES.test(text)) score += 0.42;
  if (isImplicitFollowUp) score += 0.56;
  if (isShortQuestion || /^(?:explain|describe|implement|design|compare|optimize|debug)\s+\S/i.test(text)) score += 0.18;

  // Multi-word sentence containing an embedded question marker
  if (
    /\b(?:what|why|how|when|where|could you|can you|would you)\b/i.test(text) &&
    wordCount >= 5
  ) {
    score += 0.16;
  }

  const confidence = Math.min(1, Number(score.toFixed(2)));
  const isQuestion = confidence >= 0.48;

  let category: QuestionDetectionResult['category'] = 'none';
  if (isQuestion) {
    if (STRONG_CODING_TERMS.test(text)) category = 'coding';
    else if (SYSTEM_DESIGN_TERMS.test(text)) category = 'system-design';
    else if (CODING_TERMS.test(text)) category = 'coding';
    else if (BEHAVIORAL_TERMS.test(text)) category = 'behavioral';
    else if (
      /\b(?:react|typescript|javascript|python|java|go|rust|css|html|http|tcp|dns|docker|kubernetes|postgres|postgresql|redis|git|linux|memory|cpu|thread|async)\b/i.test(
        text
      )
    ) {
      category = 'technical';
    } else {
      category = 'general';
    }
  }

  return {
    isQuestion,
    confidence,
    cleanedQuestion: text,
    category,
  };
}

export function extractLikelyQuestionSentence(transcriptChunk: string): string {
  const cleaned = transcriptChunk.trim().replace(/\s+/g, ' ');
  if (!cleaned) return '';
  const sentences = cleaned.split(/(?<=[.?!])\s+/).filter(Boolean);
  for (let i = sentences.length - 1; i >= 0; i--) {
    if (classifyUtterance(sentences[i]).isQuestion) {
      return sentences[i];
    }
  }
  return cleaned;
}

export function isDuplicateQuestion(
  candidate: string,
  recentQuestions: string[],
  options: DuplicateCheckOptions = {}
): boolean {
  const threshold = options.threshold ?? 0.78;
  const windowSize = options.windowSize ?? 5;

  const a = normalizeForMatch(candidate);
  if (!a) return true;

  const aWords = new Set(a.split(' ').filter(Boolean));
  const slice = windowSize > 0 ? recentQuestions.slice(-windowSize) : recentQuestions;

  return slice.some((prev) => {
    const b = normalizeForMatch(prev);
    if (!b) return false;
    if (a === b) return true;

    const bWords = new Set(b.split(' ').filter(Boolean));
    let overlap = 0;
    for (const w of aWords) {
      if (bWords.has(w)) overlap++;
    }
    const union = aWords.size + bWords.size - overlap;
    return union > 0 && overlap / union >= threshold;
  });
}

export function isDuplicateAcrossStates(
  candidate: string,
  states: {
    queued?: string[];
    streaming?: string | null;
    completed?: string[];
  },
  options: DuplicateCheckOptions = {}
): boolean {
  const combined: string[] = [];
  if (states.completed?.length) combined.push(...states.completed);
  if (states.queued?.length) combined.push(...states.queued);
  if (states.streaming?.trim()) combined.push(states.streaming);
  const windowSize = options.windowSize ?? Math.max(8, combined.length);
  return isDuplicateQuestion(candidate, combined, { ...options, windowSize });
}

interface SourceBuffer {
  parts: string[];
  firstTimestamp: number;
  lastTimestamp: number;
  timer: ReturnType<typeof setTimeout> | null;
}

export class QuestionStitcher {
  private readonly pauseMs: number;
  private readonly completedPauseMs: number;
  private readonly maxBufferChars: number;
  private readonly onEmit?: (stitched: StitchedFragment) => void;
  private readonly buffers = new Map<string, SourceBuffer>();

  constructor(options: QuestionStitcherOptions = {}) {
    this.pauseMs = options.pauseMs ?? 1200;
    this.completedPauseMs = options.completedPauseMs ?? this.pauseMs;
    this.maxBufferChars = options.maxBufferChars ?? 900;
    this.onEmit = options.onEmit;
  }

  public push(source: string, rawText: string, timestamp = Date.now()): StitchedFragment | null {
    const text = rawText.trim().replace(/\s+/g, ' ');
    if (!text) return null;

    // The callback path can deliver multiple prompts from one finalized segment.
    if (this.onEmit) {
      const prompts = text.split(/(?<=[?？؟])\s+/u);
      if (prompts.length > 1) {
        for (const prompt of prompts) this.push(source, prompt, timestamp);
        return null;
      }
    }
    let emitted: StitchedFragment | null = null;
    const existing = this.buffers.get(source);

    if (existing) {
      const gapMs = timestamp - existing.lastTimestamp;
      const joinedLength = existing.parts.join(' ').length + 1 + text.length;
      const previous = existing.parts.join(' ');
      const boundary = /[?？؟]$/.test(previous) ||
        (!/[,;:，—-]$/.test(previous) && classifyUtterance(previous).isQuestion && classifyUtterance(text).isQuestion && QUESTION_STARTERS.test(text));
      if (boundary || gapMs > this.pauseMs || joinedLength > this.maxBufferChars) {
        emitted = this.flush(source);
      }
    }

    const current = this.buffers.get(source);
    if (current) {
      if (current.timer !== null) {
        clearTimeout(current.timer);
        current.timer = null;
      }
      current.parts.push(text);
      current.lastTimestamp = timestamp;
      this.scheduleFlush(source, current);
    } else {
      const buf: SourceBuffer = {
        parts: [text],
        firstTimestamp: timestamp,
        lastTimestamp: timestamp,
        timer: null,
      };
      this.buffers.set(source, buf);
      this.scheduleFlush(source, buf);
    }

    if (!this.onEmit && !emitted && /[.!?？؟]$/.test(text)) return this.flush(source);
    return this.onEmit ? null : emitted;
  }

  public flush(source: string): StitchedFragment | null {
    const buf = this.buffers.get(source);
    if (!buf) return null;
    if (buf.timer !== null) {
      clearTimeout(buf.timer);
      buf.timer = null;
    }
    this.buffers.delete(source);

    const text = buf.parts.join(' ').replace(/\s+/g, ' ').trim();
    if (!text) return null;
    const stitched: StitchedFragment = {
      source,
      text,
      timestamp: buf.lastTimestamp,
    };
    this.onEmit?.(stitched);
    return stitched;
  }

  public flushAll(): StitchedFragment[] {
    const results: StitchedFragment[] = [];
    for (const source of Array.from(this.buffers.keys())) {
      const item = this.flush(source);
      if (item) results.push(item);
    }
    return results;
  }

  public clear(): void {
    for (const buf of this.buffers.values()) {
      if (buf.timer !== null) {
        clearTimeout(buf.timer);
      }
    }
    this.buffers.clear();
  }

  public dispose(): void {
    this.clear();
  }

  private scheduleFlush(source: string, buf: SourceBuffer): void {
    if (!this.onEmit) return;
    const tail = buf.parts.at(-1) ?? '';
    const wait = /[?？؟]$/.test(tail) ? this.completedPauseMs
      : /[.!。！]$/.test(tail) && classifyUtterance(buf.parts.join(' ')).isQuestion
        ? Math.min(this.pauseMs, Math.max(100, this.completedPauseMs) + 300) : this.pauseMs;
    buf.timer = setTimeout(() => {
      // A fast final from another source cannot overtake an earlier buffered utterance.
      for (const [other, pending] of this.buffers) {
        if (other !== source && pending.lastTimestamp < buf.lastTimestamp) this.flush(other);
      }
      this.flush(source);
    }, wait);
  }
}
