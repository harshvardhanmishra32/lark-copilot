import { afterEach, expect, it, vi } from 'vitest';
import { jsPDF } from 'jspdf';
import { parseUploadedFile, MAX_DOCUMENT_BYTES, MAX_PDF_PAGES } from '../src/services/documentParser';
import { downloadOrSavePdf, generateSessionPdf } from '../src/services/pdfReport';
import { createDefaultSessionConfig, DEFAULT_SETTINGS, type SavedSession } from '../src/shared/types';

afterEach(() => vi.unstubAllGlobals());

it.each([
  ['empty.png', '', /empty/i],
  ['resume.txt', '   ', /empty/i],
  ['broken.pdf', 'not a PDF', /PDF/i],
  ['binary.bin', 'data', /Unsupported/],
])('prevents %s from replacing a saved resume', async (name, contents, message) => {
  await expect(parseUploadedFile(new File([contents], name), 'resume')).rejects.toThrow(message);
});

it('propagates text read failures before saving a replacement', async () => {
  const file = new File(['text'], 'document.md');
  vi.spyOn(file, 'text').mockRejectedValue(new Error('I/O failure'));
  await expect(parseUploadedFile(file, 'reference')).rejects.toThrow('I/O failure');
});

it('checks the byte limit before reading a large document', async () => {
  const file = new File([new Uint8Array(MAX_DOCUMENT_BYTES + 1)], 'large.txt');
  const read = vi.spyOn(file, 'text');
  await expect(parseUploadedFile(file, 'reference')).rejects.toThrow('15 MB');
  expect(read).not.toHaveBeenCalled();
});

const pdfFile = (pdf: jsPDF) => new File([pdf.output('arraybuffer')], 'test.pdf', { type: 'application/pdf' });

it('preserves valid textless PDFs for multimodal use', async () => {
  const pdf = new jsPDF();
  pdf.rect(10,10,40,40);
  const file = pdfFile(pdf);
  const parsed = await parseUploadedFile(file, 'resume');
  expect(parsed.parsedStatus).toBe('empty');
  expect(parsed.base64Data).toBe(Buffer.from(await file.arrayBuffer()).toString('base64'));
});

it('rejects PDFs exceeding the page limit', async () => {
  const pdf = new jsPDF();
  for (let i = 0; i < MAX_PDF_PAGES; i++) pdf.addPage();
  await expect(parseUploadedFile(pdfFile(pdf), 'reference')).rejects.toThrow('page limit');
});

function session(saveTranscript: boolean): SavedSession {
  return {
    id: 's', title: 'Synthetic', kind: 'live', status: 'completed', elapsedSeconds: 3,
    createdAt: 1000, updatedAt: 4000, model: DEFAULT_SETTINGS.selectedModel,
    answerMode: 'short', savedExplicitly: true, qaList: [],
    config: { ...createDefaultSessionConfig(DEFAULT_SETTINGS), saveTranscript },
    transcript: [{
      id: 't', sessionId: 's', text: 'SyntheticMarker', speaker: 'interviewer', source: 'system',
      timestamp: 2000, isFinal: true, isQuestion: false,
    }],
  };
}

it.each([[true,true,true],[true,false,false],[false,true,false]])(
  'roundtrips the PDF with session preference %s and export preference %s',
  async (saveTranscript, includeTranscript, visible) => {
    const result = generateSessionPdf(session(saveTranscript), { includeTranscript });
    const parsed = await parseUploadedFile(new File([result.blob], result.fileName), 'reference');
    expect(parsed.textContent).toContain('Synthetic');
    expect(parsed.textContent.includes('SyntheticMarker')).toBe(visible);
    expect(parsed.textContent.includes('Transcript Appendix')).toBe(visible);
  }
);

it('keeps desktop PDF cancellation and disk errors separate from success', async () => {
  const savePdfFile = vi.fn().mockResolvedValueOnce({saved:false}).mockRejectedValueOnce(new Error('Disk full'));
  vi.stubGlobal('window', { larkDesktop:{ savePdfFile } });
  await expect(downloadOrSavePdf(session(false))).resolves.toEqual({saved:false});
  await expect(downloadOrSavePdf(session(false))).resolves.toEqual({saved:false,error:'Disk full'});
  expect(savePdfFile).toHaveBeenCalledTimes(2);
});
