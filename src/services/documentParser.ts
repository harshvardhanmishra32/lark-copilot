import { createId } from '../shared/storage';
import type { UploadedDocument } from '../shared/types';

export const MAX_DOCUMENT_BYTES = 15 * 1024 * 1024; // 15 MB
export const MAX_PDF_PAGES = 100;

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

interface PdfTextExtractionResult {
  text: string;
  pageCount: number;
}

const ALLOWED_TEXT_EXTENSIONS = new Set([
  'txt',
  'md',
  'markdown',
  'json',
  'csv',
  'tsv',
  'log',
  'xml',
  'yaml',
  'yml',
  'html',
  'htm',
  'js',
  'jsx',
  'ts',
  'tsx',
  'py',
  'java',
  'go',
  'rs',
  'c',
  'cpp',
  'h',
  'hpp',
  'cs',
  'rb',
  'php',
  'sql',
  'sh',
  'bash',
  'ini',
  'toml',
  'cfg',
  'conf',
]);

async function runPdfExtraction(
  pdfjs: typeof import('pdfjs-dist'),
  buffer: ArrayBuffer
): Promise<PdfTextExtractionResult> {
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer.slice(0)),
    useSystemFonts: true,
  } as Parameters<typeof pdfjs.getDocument>[0]);

  let pdf: Awaited<typeof loadingTask.promise> | null = null;
  try {
    pdf = await loadingTask.promise;
    const pageCount = pdf.numPages;

    if (pageCount > MAX_PDF_PAGES) {
      throw new Error(
        `PDF exceeds the ${MAX_PDF_PAGES}-page limit (${pageCount} pages). Please split or trim the file.`
      );
    }

    const pageTexts: string[] = [];
    for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
      const page = await pdf.getPage(pageNum);
      try {
        const content = await page.getTextContent();
        const lines: string[] = [];
        for (const item of content.items) {
          if ('str' in item && typeof item.str === 'string' && item.str.trim()) {
            lines.push(item.str);
          }
        }
        if (lines.length > 0) {
          pageTexts.push(lines.join(' '));
        }
      } finally {
        page.cleanup?.();
      }
    }

    return {
      text: pageTexts.join('\n\n').trim(),
      pageCount,
    };
  } finally {
    if (pdf) {
      await pdf.destroy().catch(() => undefined);
    } else {
      await loadingTask.destroy?.().catch?.(() => undefined);
    }
  }
}

async function extractPdfText(buffer: ArrayBuffer): Promise<PdfTextExtractionResult> {
  const pdfjs = await import('pdfjs-dist');

  if (pdfjs.GlobalWorkerOptions && !pdfjs.GlobalWorkerOptions.workerSrc) {
    const workerUrl = new URL(
      'pdfjs-dist/build/pdf.worker.min.mjs',
      import.meta.url
    ).toString();
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  }

  return runPdfExtraction(pdfjs, buffer);
}

export async function parseUploadedFile(
  file: File,
  kind: UploadedDocument['kind']
): Promise<UploadedDocument> {
  // Replacements are committed immediately by the document view. Never return
  // a successful document if the file could not be read.
  if (file.size === 0) throw new Error(`"${file.name}" is empty.`);
  if (file.size > MAX_DOCUMENT_BYTES) {
    const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
    throw new Error(
      `"${file.name}" is ${sizeMb} MB, which exceeds the 15 MB upload limit.`
    );
  }

  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  const mime = file.type || '';
  const isPdf = mime === 'application/pdf' || ext === 'pdf';
  const isImage =
    mime.startsWith('image/') ||
    ext === 'png' ||
    ext === 'jpg' ||
    ext === 'jpeg' ||
    ext === 'webp';

  if (isPdf) {
    const buffer = await file.arrayBuffer();
    let result: PdfTextExtractionResult;
    try {
      result = await extractPdfText(buffer);
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'PDF text extraction failed.';
      throw new Error(`Could not read PDF "${file.name}". ${reason}`, { cause: err });
    }

    return {
      id: createId('doc'),
      kind,
      name: file.name,
      mimeType: 'application/pdf',
      sizeBytes: file.size,
      textContent: result.text || `[Scanned or image-based PDF attached: ${file.name}. Preserved for multimodal Gemini analysis.]`,
      base64Data: arrayBufferToBase64(buffer),
      parsedStatus: result.text ? 'ok' : 'empty',
      uploadedAt: Date.now(),
    };
  }

  if (isImage) {
    const buffer = await file.arrayBuffer();
    const base64Data = arrayBufferToBase64(buffer);
    const resolvedMime =
      mime ||
      (ext === 'png'
        ? 'image/png'
        : ext === 'webp'
          ? 'image/webp'
          : 'image/jpeg');

    return {
      id: createId('doc'),
      kind,
      name: file.name,
      mimeType: resolvedMime,
      sizeBytes: file.size,
      textContent: `[Image attached: ${file.name} (${resolvedMime}). Preserved for multimodal Gemini analysis.]`,
      base64Data,
      parsedStatus: 'ok',
      uploadedAt: Date.now(),
    };
  }

  const isTextFile =
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/xml' ||
    ALLOWED_TEXT_EXTENSIONS.has(ext);

  if (!isTextFile) {
    throw new Error(
      `Unsupported file format "${file.name}". Please upload a PDF, image, or plain-text file (.txt, .md, .json, .csv).`
    );
  }

  // Text-based formats (.txt, .md, .json, .csv, .log, and source files)
  const textContent = (await file.text()).trim();
  if (!textContent) throw new Error(`"${file.name}" is empty.`);

  const resolvedMime =
    mime ||
    (ext === 'json'
      ? 'application/json'
      : ext === 'md'
        ? 'text/markdown'
        : ext === 'csv'
          ? 'text/csv'
          : 'text/plain');

  return {
    id: createId('doc'),
    kind,
    name: file.name,
    mimeType: resolvedMime,
    sizeBytes: file.size,
    textContent,
    parsedStatus: 'ok',
    uploadedAt: Date.now(),
  };
}

export function createDocumentFromText(
  title: string,
  text: string,
  kind: UploadedDocument['kind']
): UploadedDocument {
  const cleanedTitle = title.trim() || `${kind.replace('_', ' ')} note`;
  const cleanedText = text.trim();
  const sizeBytes = new Blob([cleanedText]).size;

  return {
    id: createId('doc'),
    kind,
    name: cleanedTitle,
    mimeType: 'text/plain',
    sizeBytes,
    textContent: cleanedText,
    parsedStatus: cleanedText ? 'ok' : 'empty',
    uploadedAt: Date.now(),
  };
}
