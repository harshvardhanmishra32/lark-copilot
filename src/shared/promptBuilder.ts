import {
  SUPPORTED_LANGUAGES,
  type AnswerMode,
  type AppSettings,
  type MockSessionConfig,
  type MockTurn,
  type QAEntry,
  type SessionConfig,
  type TranscriptSegment,
  type UploadedDocument,
} from './types';

const MAX_DOC_CHARS = 9000;
const MAX_ATTACHMENT_TOTAL_BYTES = 10 * 1024 * 1024; // 10 MB

export type SessionPromptScope = Partial<
  Pick<
    SessionConfig,
    | 'company'
    | 'position'
    | 'jobDescription'
    | 'interviewLanguage'
    | 'answerLanguage'
    | 'simpleLanguage'
    | 'customInstructions'
    | 'resumeId'
    | 'documentIds'
    | 'additionalNotes'
  >
>;

function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n...[truncated ${text.length - maxChars} chars]`;
}

function resolveLanguageLabel(code: string | undefined): string {
  const cleaned = code?.trim();
  if (!cleaned) return '';
  const match = SUPPORTED_LANGUAGES.find(
    (lang) => lang.code.toLowerCase() === cleaned.toLowerCase()
  );
  return match ? `${match.label} (${match.code})` : cleaned;
}

export function scopeDocumentsForSession(
  documents: UploadedDocument[],
  sessionConfig?: Partial<Pick<SessionConfig, 'resumeId' | 'documentIds'>>
): UploadedDocument[] {
  if (!sessionConfig) return documents;
  const hasResumeScope = Boolean(sessionConfig.resumeId?.trim());
  const docIds = sessionConfig.documentIds ?? [];
  const hasDocIdScope = docIds.length > 0;

  if (!hasResumeScope && !hasDocIdScope) {
    return documents;
  }

  const allowedIds = new Set<string>(docIds);
  if (sessionConfig.resumeId?.trim()) {
    allowedIds.add(sessionConfig.resumeId.trim());
  }

  return documents.filter((d) => allowedIds.has(d.id));
}

export function buildSessionDocumentAttachments(
  documents: UploadedDocument[],
  config?: Pick<SessionConfig, 'resumeId' | 'documentIds'>,
  maxTotalBytes = MAX_ATTACHMENT_TOTAL_BYTES
): Array<{ mimeType: string; data: string }> {
  const scoped = scopeDocumentsForSession(documents, config);
  const attachments: Array<{ mimeType: string; data: string }> = [];
  let totalBytes = 0;

  for (const doc of scoped) {
    if (doc.parsedStatus === 'error') continue;
    const data = doc.base64Data?.trim();
    if (!data) continue;

    const mime = doc.mimeType.toLowerCase();
    const isImage = mime.startsWith('image/');
    const isPdf = mime === 'application/pdf';
    if (!isImage && !isPdf) continue;

    // Attach images always; attach PDFs when text extraction fell back, was empty/scanned, or sparse.
    if (isPdf) {
      const needsVisual =
        doc.parsedStatus === 'fallback' ||
        doc.parsedStatus === 'empty' ||
        doc.textContent.trim().length < 200 ||
        /multimodal/i.test(doc.textContent);
      if (!needsVisual) continue;
    }

    const estimatedBytes = Math.floor((data.length * 3) / 4);
    if (totalBytes + estimatedBytes > maxTotalBytes) continue;

    totalBytes += estimatedBytes;
    attachments.push({
      mimeType: doc.mimeType || (isPdf ? 'application/pdf' : 'image/png'),
      data,
    });
  }

  return attachments;
}

export function buildDocumentContext(documents: UploadedDocument[]): string {
  if (documents.length === 0) return '';
  const sections: string[] = [];
  const resumes = documents.filter((d) => d.kind === 'resume' && d.textContent.trim());
  const jds = documents.filter((d) => d.kind === 'job_description' && d.textContent.trim());
  const refs = documents.filter((d) => d.kind === 'reference' && d.textContent.trim());

  if (resumes.length > 0) {
    sections.push(
      `CANDIDATE RESUME:\n${resumes
        .map((d) => `--- ${d.name} ---\n${truncate(d.textContent.trim(), MAX_DOC_CHARS)}`)
        .join('\n\n')}`
    );
  }
  if (jds.length > 0) {
    sections.push(
      `TARGET JOB DESCRIPTION:\n${jds
        .map((d) => `--- ${d.name} ---\n${truncate(d.textContent.trim(), MAX_DOC_CHARS)}`)
        .join('\n\n')}`
    );
  }
  if (refs.length > 0) {
    sections.push(
      `REFERENCE DOCUMENTS:\n${refs
        .map((d) => `--- ${d.name} ---\n${truncate(d.textContent.trim(), 4500)}`)
        .join('\n\n')}`
    );
  }
  return sections.join('\n\n');
}

export function buildAnswerModeGuidance(mode: AnswerMode, codingLanguage: string): string {
  switch (mode) {
    case 'short':
      return [
        'FORMAT: Short spoken answer (2–4 concise, natural sentences, ~45–80 words).',
        'Start directly with the answer — zero filler phrases like "Great question" or "Certainly!".',
        'Easy to glance at and speak aloud without sounding like you are reading.',
      ].join('\n');
    case 'bullets':
      return [
        'FORMAT: Scannable talking-point bullets (3–5 tight bullets, max 16 words each).',
        'Lead with a 1-sentence thesis line, then crisp anchor bullets.',
      ].join('\n');
    case 'coding':
      return [
        `FORMAT: Coding interview solution primarily in ${codingLanguage}.`,
        'Include: (1) concise approach (1–2 lines), (2) clean, idiomatic, runnable code block, (3) Time & Space complexity, (4) 1–2 edge cases to mention aloud.',
      ].join('\n');
    case 'detailed':
    default:
      return [
        'FORMAT: Detailed, structured answer (1–2 short paragraphs plus brief concrete takeaways or STAR framing for behavioral questions).',
        'Cover trade-offs, metrics/impact from the resume when applicable, and one natural follow-up hook.',
      ].join('\n');
  }
}

export function buildSystemInstruction(
  settings: AppSettings,
  documents: UploadedDocument[],
  modeOverride?: AnswerMode,
  sessionConfig?: SessionPromptScope
): string {
  const mode = modeOverride ?? settings.answerMode;
  const scopedDocs = scopeDocumentsForSession(documents, sessionConfig);
  const docContext = buildDocumentContext(scopedDocs);

  const interviewLang = resolveLanguageLabel(
    sessionConfig?.interviewLanguage ?? settings.interviewLanguage
  );
  const answerLang = resolveLanguageLabel(
    sessionConfig?.answerLanguage ?? settings.answerLanguage
  );
  const simpleLanguage = sessionConfig?.simpleLanguage ?? settings.simpleLanguage;
  const customInstructions = (
    sessionConfig?.customInstructions ?? settings.customInstructions
  ).trim();

  const parts: string[] = [
    'You are Lark Copilot, a real-time interview and technical conversation coach assisting the candidate.',
    settings.naturalTone
      ? 'VOICE: Sound genuinely human, calm, confident, and conversational — first-person ("I led...", "In my last project..."). Never use stiff AI clichés ("In conclusion", "It is important to note", "Delve", "Tapestry", "As an AI"). Use natural contractions.'
      : 'VOICE: Clear, direct, structured, and professional first-person responses.',
    buildAnswerModeGuidance(mode, settings.codingLanguage),
  ];

  const languageLines: string[] = [];
  if (interviewLang) {
    languageLines.push(`The interview is conducted in ${interviewLang}.`);
  }
  if (answerLang) {
    languageLines.push(`Always write your answer in ${answerLang}.`);
  }
  if (simpleLanguage) {
    languageLines.push(
      'SIMPLE LANGUAGE: Use clear, plain, everyday wording with short sentences. Avoid rare idioms and unnecessary jargon so the response is effortless to read and speak aloud.'
    );
  }
  if (languageLines.length > 0) {
    parts.push(`LANGUAGE:\n${languageLines.join(' ')}`);
  }

  if (sessionConfig?.company?.trim() || sessionConfig?.position?.trim()) {
    const roleBits = [
      sessionConfig.position?.trim() ? `Position: ${sessionConfig.position.trim()}` : '',
      sessionConfig.company?.trim() ? `Company: ${sessionConfig.company.trim()}` : '',
    ]
      .filter(Boolean)
      .join(' | ');
    parts.push(`INTERVIEW TARGET:\n${roleBits}`);
  }

  if (sessionConfig?.jobDescription?.trim()) {
    parts.push(`SESSION JOB DESCRIPTION:\n${truncate(sessionConfig.jobDescription.trim(), 5000)}`);
  }

  if (sessionConfig?.additionalNotes?.trim()) {
    parts.push(`SESSION NOTES:\n${truncate(sessionConfig.additionalNotes.trim(), 2500)}`);
  }

  if (customInstructions) {
    parts.push(`USER CUSTOM INSTRUCTIONS:\n${customInstructions}`);
  }

  if (docContext) {
    parts.push(
      `GROUNDING CONTEXT (prefer real details from here; do not invent fake employers or metrics):\n${docContext}`
    );
  }

  return parts.join('\n\n');
}

export function buildMemoryPrompt(
  qaHistory: QAEntry[],
  transcript: TranscriptSegment[],
  maxTurns: number,
  contextCutoffTimestamp = 0
): string {
  const blocks: string[] = [];
  const cutoff = Number.isFinite(contextCutoffTimestamp) ? contextCutoffTimestamp : 0;

  if (maxTurns > 0 && qaHistory.length > 0) {
    const filteredQA =
      cutoff > 0 ? qaHistory.filter((item) => item.createdAt > cutoff) : qaHistory;
    if (filteredQA.length > 0) {
      const recentQA = filteredQA.slice(-maxTurns);
      const lines = recentQA.map(
        (item, idx) =>
          `[Turn ${idx + 1}] Q: ${item.question}\nA: ${truncate(item.answer, 500)}`
      );
      blocks.push(`CONVERSATION MEMORY (earlier Q&A this session):\n${lines.join('\n\n')}`);
    }
  }

  if (transcript.length > 0) {
    const recentTranscript = transcript
      .filter((t) => t.isFinal && (cutoff <= 0 || t.timestamp > cutoff))
      .slice(-10)
      .map(
        (t) =>
          `${t.speaker === 'interviewer' ? 'Interviewer' : t.speaker === 'candidate' ? 'You' : 'Audio'}: ${t.text}`
      );
    if (recentTranscript.length > 0) {
      blocks.push(`RECENT LIVE TRANSCRIPT:\n${recentTranscript.join('\n')}`);
    }
  }

  return blocks.join('\n\n');
}

export function buildQuestionPrompt(
  question: string,
  qaHistory: QAEntry[],
  transcript: TranscriptSegment[],
  maxTurns: number,
  extraContext?: string,
  contextCutoffTimestamp = 0
): string {
  const memory = buildMemoryPrompt(qaHistory, transcript, maxTurns, contextCutoffTimestamp);
  const parts: string[] = [];
  if (memory) parts.push(memory);
  if (extraContext?.trim()) parts.push(`ADDITIONAL CONTEXT:\n${extraContext.trim()}`);
  parts.push(`CURRENT QUESTION / PROMPT:\n${question.trim()}`);
  parts.push('Give the best response I can use right now.');
  return parts.join('\n\n');
}

export function buildScreenshotPrompt(userPrompt: string, codingLanguage: string): string {
  if (userPrompt.trim()) return userPrompt.trim();
  return [
    'Analyze this screenshot carefully.',
    'If it shows a coding problem, whiteboard, or IDE error: identify the problem, explain the approach briefly, provide a clean working solution in ' +
      codingLanguage +
      ', and state Time/Space complexity and edge cases.',
    'If it shows a system diagram, document, slide, or interview prompt: summarize the core ask and give a direct, natural spoken answer.',
  ].join(' ');
}

export function buildMockInterviewerSystemPrompt(
  config: MockSessionConfig,
  documents: UploadedDocument[]
): string {
  const docContext = buildDocumentContext(documents);
  return [
    `You are a realistic ${config.difficulty}-level interviewer at ${config.company || 'a strong technology company'} hiring for a ${config.role || 'Software Engineer'} role.`,
    `Interview format: ${config.interviewType}. Planned questions: ${config.questionCount}.`,
    'Ask ONE sharp, realistic question at a time. React briefly and naturally to the candidate’s previous answer before asking the next follow-up or new question.',
    'Do NOT give away the answer or grade them inside the interviewer turn — stay in character.',
    docContext ? `CANDIDATE & ROLE CONTEXT:\n${docContext}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function buildMockTranscriptForScoring(turns: MockTurn[], config: MockSessionConfig): string {
  const lines = turns.map(
    (t) => `${t.role === 'interviewer' ? 'INTERVIEWER' : 'CANDIDATE'}: ${t.content}`
  );
  return [
    `Role: ${config.role} (${config.difficulty}, ${config.interviewType})${config.company ? ` @ ${config.company}` : ''}`,
    '--- TRANSCRIPT ---',
    lines.join('\n\n'),
  ].join('\n');
}

export function buildRubricScoringPrompt(
  question: string,
  answer: string,
  config: MockSessionConfig
): string {
  return [
    `Evaluate this candidate interview answer for a ${config.difficulty} ${config.role} (${config.interviewType}) interview.`,
    `QUESTION: ${question}`,
    `CANDIDATE ANSWER: ${answer}`,
    'Return ONLY valid JSON matching this exact schema (no markdown fences):',
    JSON.stringify({
      overall: 0,
      technicalDepth: 0,
      clarity: 0,
      structure: 0,
      relevance: 0,
      conciseness: 0,
      strengths: ['string'],
      improvements: ['string'],
      sampleUpgrade: 'concise stronger phrasing in first person',
    }),
    'All numeric scores must be integers from 0 to 100.',
  ].join('\n\n');
}
