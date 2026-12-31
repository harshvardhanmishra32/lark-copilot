import {label as providerLabel} from '../../electron/providers';
import { jsPDF } from 'jspdf';
import { getModelInfo } from '../shared/models';
import type { RubricScore, SavedSession } from '../shared/types';

export type PdfOutputFormat = 'base64' | 'blob' | 'both';

export interface GeneratePdfOptions {
  format?: PdfOutputFormat;
  includeTranscript?: boolean;
}

export interface GeneratedPdfResult {
  fileName: string;
  base64: string;
  blob: Blob;
  hasNonLatinText?: boolean;
}

function slugifyFileName(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || 'lark-copilot-session';
}

function safeDate(ts: number): Date {
  const date = new Date(Number.isFinite(ts) ? ts : Date.now());
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

function formatDuration(session: SavedSession): string {
  const ms =
    typeof session.elapsedSeconds === 'number' &&
    Number.isFinite(session.elapsedSeconds) &&
    session.elapsedSeconds >= 0
      ? session.elapsedSeconds * 1000
      : Math.max(0, (session.updatedAt || 0) - (session.createdAt || 0));
  const mins = Math.floor(ms / 60000);
  const secs = Math.floor((ms % 60000) / 1000);
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    return `${hrs}h ${mins % 60}m`;
  }
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
}

export function stripMarkdown(md: string): string {
  const codeBlocks: string[] = [];
  const stash = (value: string): string => {
    const token = `\u0000CODE_${codeBlocks.length}\u0000`;
    codeBlocks.push(value);
    return token;
  };

  const masked = md
    .replace(/```[\w-]*\n?([\s\S]*?)```/g, (_m, code: string) => stash(code.replace(/\n$/, '')))
    .replace(/`([^`\n]+)`/g, (_m, code: string) => stash(code));

  const stripped = masked
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1') // images
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1') // links (drop URL)
    .replace(/^\|?(?:\s*:?-+:?\s*\|)+\s*$/gm, '') // table divider rows
    .replace(/^\|\s*/gm, '')
    .replace(/\s*\|\s*$/gm, '')
    .replace(/\s*\|\s*/g, '  ·  ') // table cells
    .replace(/^>\s?/gm, '') // blockquotes
    .replace(/^(\s*)[-*+]\s+/gm, '$1• ') // unordered bullets
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/(?<!\w)__([^_\n]+)__(?!\w)/g, '$1')
    .replace(/\*(.*?)\*/g, '$1')
    .replace(/(?<!\w)_([^_\n]+)_(?!\w)/g, '$1')
    .replace(/^#+\s*/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return stripped.replace(/\u0000CODE_(\d+)\u0000/g, (_m, idx: string) => codeBlocks[Number(idx)] ?? '');
}

function containsNonWinAnsi(text: string): boolean {
  // Flags characters outside standard ASCII / Latin-1 / common punctuation supported by built-in Helvetica WinAnsi.
  // eslint-disable-next-line no-control-regex
  return /[^\x00-\xFF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026\u00B7]/.test(text);
}

function scoreColorRgb(score: number): [number, number, number] {
  if (score >= 80) return [16, 185, 129]; // emerald #10b981
  if (score >= 60) return [245, 158, 11]; // amber #f59e0b
  return [239, 68, 68]; // coral #ef4444
}

export function generateSessionPdf(
  session: SavedSession,
  options: GeneratePdfOptions = {}
): GeneratedPdfResult {
  const format = options.format ?? 'both';
  const includeTranscript =
    session.config?.saveTranscript !== false && options.includeTranscript !== false;

  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 44;
  const contentWidth = pageWidth - margin * 2;
  const bottomLimit = pageHeight - 52;
  let y = 0;

  const sampleText = [
    session.title,
    session.notes ?? '',
    ...session.qaList.map((q) => `${q.question} ${q.answer}`),
    ...(session.mockTurns?.map((t) => t.content) ?? []),
    ...(includeTranscript ? session.transcript.map((t) => t.text) : []),
  ].join(' ');
  const hasNonLatinText = containsNonWinAnsi(sampleText);

  const ensureSpace = (needed: number) => {
    if (y + needed > bottomLimit) {
      doc.addPage();
      y = 48;
    }
  };

  // Editorial dark header banner
  doc.setFillColor(14, 15, 17);
  doc.rect(0, 0, pageWidth, 108, 'F');

  // Emerald accent strip
  doc.setFillColor(16, 185, 129);
  doc.rect(0, 105, pageWidth, 3, 'F');

  doc.setTextColor(52, 211, 153);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text(
    session.kind === 'mock'
      ? 'LARK COPILOT  ·  MOCK INTERVIEW REPORT'
      : 'LARK COPILOT  ·  LIVE SESSION REPORT',
    margin,
    36
  );

  doc.setTextColor(237, 237, 240);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(19);
  const titleLines = doc.splitTextToSize(session.title || 'Untitled Session', contentWidth);
  doc.text(titleLines.slice(0, 2), margin, 62);

  doc.setTextColor(154, 156, 166);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  const modelLabel = providerLabel(session.config ?? session.mockConfig) || getModelInfo(session.model).label;
  const dateStr = safeDate(session.createdAt).toLocaleString();
  doc.text(`${dateStr}  ·  ${modelLabel}  ·  Duration: ${formatDuration(session)}`, margin, 91);

  y = 132;

  if (hasNonLatinText) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(7.5);
    doc.setTextColor(140, 110, 40);
    doc.text(
      'Note: Built-in Helvetica (WinAnsi) PDF font may not render non-Latin characters accurately.',
      margin,
      y - 10
    );
  }

  // Metadata summary card
  doc.setFillColor(246, 247, 249);
  doc.setDrawColor(226, 229, 234);
  doc.roundedRect(margin, y, contentWidth, 48, 6, 6, 'FD');

  const metaItems: Array<{ label: string; value: string }> = [
    { label: 'TYPE', value: session.kind === 'mock' ? 'Mock Interview' : 'Live Copilot' },
    { label: 'ANSWER MODE', value: session.answerMode.toUpperCase() },
    {
      label: session.kind === 'mock' ? 'TURNS' : 'Q&A ENTRIES',
      value: String(session.kind === 'mock' ? session.mockTurns?.length ?? 0 : session.qaList.length),
    },
    {
      label: 'TRANSCRIPT',
      value: includeTranscript ? `${session.transcript.length} segments` : 'Opted out',
    },
  ];

  const colW = contentWidth / metaItems.length;
  metaItems.forEach((item, idx) => {
    const x = margin + idx * colW + 14;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(115, 120, 130);
    doc.text(item.label, x, y + 18);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(22, 24, 29);
    doc.text(item.value, x, y + 35);
  });

  y += 68;

  // Rubric breakdown helper (all 5 dimensions + balanced pagination for columns)
  const renderRubric = (rubric: RubricScore, heading: string) => {
    ensureSpace(140);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(22, 24, 29);
    doc.text(heading, margin, y);

    const [or, og, ob] = scoreColorRgb(rubric.overall);
    doc.setTextColor(or, og, ob);
    doc.setFontSize(13);
    doc.text(`${rubric.overall}/100`, pageWidth - margin, y, { align: 'right' });

    y += 10;
    doc.setDrawColor(226, 229, 234);
    doc.line(margin, y, pageWidth - margin, y);
    y += 16;

    const dims: Array<{ label: string; value: number }> = [
      { label: 'Technical Depth', value: rubric.technicalDepth },
      { label: 'Clarity', value: rubric.clarity },
      { label: 'Structure', value: rubric.structure },
      { label: 'Relevance', value: rubric.relevance },
      { label: 'Conciseness', value: rubric.conciseness },
    ];

    const barWidth = 220;
    const barHeight = 7;

    for (const dim of dims) {
      ensureSpace(20);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9.5);
      doc.setTextColor(65, 70, 80);
      doc.text(dim.label, margin, y);

      const barX = margin + 120;
      doc.setFillColor(232, 235, 240);
      doc.roundedRect(barX, y - 6.5, barWidth, barHeight, 3, 3, 'F');

      const clamped = Math.max(0, Math.min(100, dim.value));
      const [r, g, b] = scoreColorRgb(clamped);
      doc.setFillColor(r, g, b);
      if (clamped > 0) {
        doc.roundedRect(barX, y - 6.5, (barWidth * clamped) / 100, barHeight, 3, 3, 'F');
      }

      doc.setFont('helvetica', 'bold');
      doc.setTextColor(22, 24, 29);
      doc.text(String(clamped), barX + barWidth + 14, y);
      y += 18;
    }

    // Balanced row-pair pagination for Strengths / Improvements (fixes leftY/rightY page drift).
    if (rubric.strengths.length > 0 || rubric.improvements.length > 0) {
      y += 6;
      const halfW = (contentWidth - 18) / 2;
      const rightX = margin + halfW + 18;

      const leftWrapped = rubric.strengths.map((s) =>
        doc.splitTextToSize(`• ${stripMarkdown(s)}`, halfW) as string[]
      );
      const rightWrapped = rubric.improvements.map((imp) =>
        doc.splitTextToSize(`• ${stripMarkdown(imp)}`, halfW) as string[]
      );

      ensureSpace(26);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9);
      if (leftWrapped.length > 0) {
        doc.setTextColor(16, 148, 104);
        doc.text('STRENGTHS', margin, y);
      }
      if (rightWrapped.length > 0) {
        doc.setTextColor(194, 120, 3);
        doc.text('IMPROVEMENTS', rightX, y);
      }
      y += 14;

      const pairCount = Math.max(leftWrapped.length, rightWrapped.length);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(55, 60, 70);

      for (let i = 0; i < pairCount; i++) {
        const lLines = leftWrapped[i] ?? [];
        const rLines = rightWrapped[i] ?? [];
        const rowLines = Math.max(lLines.length, rLines.length, 1);
        const rowHeight = rowLines * 12 + 4;

        ensureSpace(rowHeight);
        if (lLines.length > 0) {
          doc.text(lLines, margin, y);
        }
        if (rLines.length > 0) {
          doc.text(rLines, rightX, y);
        }
        y += rowHeight;
      }

      y += 8;
    }

    if (rubric.sampleUpgrade) {
      const upgradeLines = doc.splitTextToSize(
        stripMarkdown(rubric.sampleUpgrade),
        contentWidth - 24
      ) as string[];
      const boxH = upgradeLines.length * 12.5 + 24;
      if (boxH + 10 <= bottomLimit - 48) {
        ensureSpace(boxH + 10);
        doc.setFillColor(244, 246, 248);
        doc.setDrawColor(218, 222, 228);
        doc.roundedRect(margin, y, contentWidth, boxH, 5, 5, 'FD');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.5);
        doc.setTextColor(65, 70, 80);
        doc.text('SAMPLE STRONGER PHRASING', margin + 12, y + 14);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
        doc.setTextColor(35, 40, 48);
        doc.text(upgradeLines, margin + 12, y + 28);
        y += boxH + 16;
      } else {
        // Very long upgrade wraps line-by-line instead of leaving a blank page.
        ensureSpace(24);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.5);
        doc.setTextColor(65, 70, 80);
        doc.text('SAMPLE STRONGER PHRASING', margin, y);
        y += 14;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
        doc.setTextColor(35, 40, 48);
        for (const line of upgradeLines) {
          ensureSpace(14);
          doc.text(line, margin + 8, y);
          y += 12.5;
        }
        y += 12;
      }
    }
  };

  if (session.overallScore) {
    renderRubric(session.overallScore, 'Overall Evaluation');
  }

  // Mock interview turns — line-wrapped pagination eliminates blank pages on long answers.
  if (session.kind === 'mock' && session.mockTurns && session.mockTurns.length > 0) {
    ensureSpace(32);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(22, 24, 29);
    doc.text('Interview Dialogue', margin, y);
    y += 16;

    for (const turn of session.mockTurns) {
      const speakerLabel = turn.role === 'interviewer' ? 'INTERVIEWER' : 'CANDIDATE';
      const bodyLines = doc.splitTextToSize(
        stripMarkdown(turn.content),
        contentWidth - 16
      ) as string[];

      ensureSpace(28);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(
        turn.role === 'interviewer' ? 16 : 65,
        turn.role === 'interviewer' ? 148 : 70,
        turn.role === 'interviewer' ? 104 : 80
      );
      doc.text(speakerLabel, margin, y);
      y += 12;

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9.5);
      doc.setTextColor(35, 40, 48);
      for (const line of bodyLines) {
        ensureSpace(14);
        doc.text(line, margin + 8, y);
        y += 12.5;
      }
      y += 6;

      if (turn.score) {
        const scoreLine = `Turn score: ${turn.score.overall}/100  (Depth ${turn.score.technicalDepth} · Clarity ${turn.score.clarity} · Structure ${turn.score.structure} · Relevance ${turn.score.relevance} · Conciseness ${turn.score.conciseness})`;
        const scoreLines = doc.splitTextToSize(scoreLine, contentWidth - 16) as string[];
        doc.setFont('helvetica', 'italic');
        doc.setFontSize(8.2);
        doc.setTextColor(95, 100, 110);
        for (const sl of scoreLines) {
          ensureSpace(12);
          doc.text(sl, margin + 8, y);
          y += 11.5;
        }
        y += 4;
      }

      ensureSpace(12);
      doc.setDrawColor(236, 238, 242);
      doc.line(margin, y, pageWidth - margin, y);
      y += 12;
    }
  }

  // Live Q&A entries
  if (session.qaList.length > 0) {
    ensureSpace(32);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(22, 24, 29);
    doc.text('Questions & Answers', margin, y);
    y += 16;

    session.qaList.forEach((entry, idx) => {
      const qLines = doc.splitTextToSize(
        `Q${idx + 1}: ${stripMarkdown(entry.question)}`,
        contentWidth
      ) as string[];
      const aLines = doc.splitTextToSize(
        stripMarkdown(entry.answer),
        contentWidth - 10
      ) as string[];

      ensureSpace(30);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);
      doc.setTextColor(22, 24, 29);
      for (const ql of qLines) {
        ensureSpace(14);
        doc.text(ql, margin, y);
        y += 13;
      }
      y += 3;

      ensureSpace(14);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(115, 120, 130);
      doc.text(
        `${entry.source.toUpperCase()} · ${entry.mode.toUpperCase()} · ${providerLabel(entry) || getModelInfo(entry.model).label}`,
        margin,
        y
      );
      y += 12;

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9.5);
      doc.setTextColor(45, 50, 58);

      for (const line of aLines) {
        ensureSpace(14);
        doc.text(line, margin + 8, y);
        y += 12.5;
      }

      y += 8;
      ensureSpace(14);
      doc.setDrawColor(232, 235, 240);
      doc.line(margin, y, pageWidth - margin, y);
      y += 14;
    });
  }

  // Transcript appendix (honors saveTranscript opt-out)
  const finalSegments = includeTranscript ? session.transcript.filter((t) => t.isFinal) : [];
  if (finalSegments.length > 0) {
    ensureSpace(36);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11.5);
    doc.setTextColor(22, 24, 29);
    doc.text('Transcript Appendix', margin, y);
    y += 15;

    for (const seg of finalSegments) {
      const time = new Date(seg.timestamp).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
      const prefix = `[${time}] ${seg.speaker.toUpperCase()}${seg.isQuestion ? ' (Q)' : ''}: `;
      const lines = doc.splitTextToSize(prefix + seg.text, contentWidth) as string[];
      doc.setFont('helvetica', seg.isQuestion ? 'bold' : 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(
        seg.isQuestion ? 16 : 85,
        seg.isQuestion ? 130 : 90,
        seg.isQuestion ? 92 : 100
      );
      for (const line of lines) {
        ensureSpace(13);
        doc.text(line, margin, y);
        y += 11.5;
      }
      y += 4;
    }
  }

  // Footer page numbering
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(140, 145, 155);
    doc.text('Generated locally by Lark Copilot', margin, pageHeight - 24);
    doc.text(`Page ${p} of ${totalPages}`, pageWidth - margin, pageHeight - 24, {
      align: 'right',
    });
  }

  const fileName = `${slugifyFileName(session.title)}-${safeDate(session.createdAt)
    .toISOString()
    .slice(0, 10)}.pdf`;

  let base64 = '';
  let blob = new Blob([], { type: 'application/pdf' });

  if (format === 'base64' || format === 'both') {
    const dataUri = doc.output('datauristring');
    const comma = dataUri.indexOf(',');
    base64 = comma >= 0 ? dataUri.slice(comma + 1) : '';
  }
  if (format === 'blob' || format === 'both') {
    blob = doc.output('blob');
  }

  return { fileName, base64, blob, hasNonLatinText };
}

export async function downloadOrSavePdf(
  session: SavedSession,
  options?: { includeTranscript?: boolean }
): Promise<{ saved: boolean; filePath?: string; error?: string }> {
  try {
    const hasDesktopSaver =
      typeof window !== 'undefined' && Boolean(window.larkDesktop?.savePdfFile);

    if (hasDesktopSaver && window.larkDesktop?.savePdfFile) {
      const { fileName, base64 } = generateSessionPdf(session, {
        format: 'base64',
        includeTranscript: options?.includeTranscript,
      });
      return await window.larkDesktop.savePdfFile(fileName, base64);
    }

    const { fileName, blob } = generateSessionPdf(session, {
      format: 'blob',
      includeTranscript: options?.includeTranscript,
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    return { saved: true };
  } catch (err) {
    return {
      saved: false,
      error: err instanceof Error ? err.message : 'Unable to generate or save PDF report.',
    };
  }
}
