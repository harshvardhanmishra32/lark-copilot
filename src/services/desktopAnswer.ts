import type {Choice} from '../../electron/providers';
import type { StreamAnswerParams, StreamAnswerResult } from './geminiService';

export async function streamDesktopAnswer(options: StreamAnswerParams, {model,provider}: Choice, id: string, sessionId: string): Promise<StreamAnswerResult> {
  const bridge = window.larkDesktop;
  if (!bridge?.hosted) throw new Error('Hosted AI requires the desktop app.');
  if (options.attachments?.length) throw new Error('This Hosted AI model accepts text only. Start a new session without documents or screenshots.');
  const start = Date.now();
  let firstTokenMs: number | undefined;
  const cancel = () => { void bridge.hosted({provider,action:'cancel',id}); };
  if (options.signal?.aborted) throw new DOMException('Cancelled','AbortError');
  const off = bridge.onProviderChunk(id, text => {
    if (options.signal?.aborted) return;
    if (firstTokenMs === undefined) {
      firstTokenMs = Date.now() - start;
      options.onFirstToken?.(firstTokenMs);
    }
    options.onChunk?.(text);
  });
  options.signal?.addEventListener('abort',cancel,{once:true});
  try {
    const result = await bridge.hosted({provider,action:'answer',id,sessionId,model,system:options.systemInstruction,prompt:options.prompt})
      .catch(() => { throw new Error('Hosted AI connection interrupted. Retry.'); });
    if (!result.text) throw new Error(result.error || 'No Hosted AI answer. Retry.');
    return {text:result.text,firstTokenMs,durationMs:Date.now()-start};
  } finally {
    options.signal?.removeEventListener('abort',cancel);
    off();
  }
}
