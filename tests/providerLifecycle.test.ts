import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectQuestionWithDecision, streamAnswer, testApiKey } from '../src/services/geminiService';
import { QuestionStitcher, classifyUtterance, isDuplicateQuestion } from '../src/shared/questionDetector';

const { create, decide } = vi.hoisted(() => ({ create: vi.fn(), decide: vi.fn() }));
vi.mock('@google/genai', () => ({
  GoogleGenAI: class {
    interactions = { create };
    decisions = { create: decide };
  },
}));
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});
const request = {
  model: 'gemini-4-neon' as const,
  prompt: 'Explain database indexing.',
  systemInstruction: 'Avoid unsupported personal claims.',
  apiKey: 'fixture',
};
const delta = { event_type: 'step.delta', delta: { type: 'text', text: 'Index' } };
const completed = { event_type: 'interaction.completed', interaction: { id: 'next', status: 'completed' } };
const created = { event_type: 'interaction.created', interaction: { id: 'next', status: 'in_progress' } };

describe('provider lifecycle with deterministic SDK fixtures', () => {
  it('passes model, follow-up context, image, PDF and signal and commits one ID', async () => {
    create.mockResolvedValue([created, delta, completed]);
    const onInteractionId = vi.fn();
    const onChunk = vi.fn();
    const result = await streamAnswer({
      ...request, previousInteractionId: 'prior', onInteractionId, onChunk,
      attachments: [{ mimeType: 'image/png', data: 'eA==' }, { mimeType: 'application/pdf', data: 'eQ==' }],
    });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      model: request.model, previous_interaction_id: 'prior', system_instruction: request.systemInstruction,
      input: [{ type: 'image', mime_type: 'image/png', data: 'eA==' },
        { type: 'document', mime_type: 'application/pdf', data: 'eQ==' }, { type: 'text', text: request.prompt }],
    }), { maxRetries: 0, signal: expect.any(AbortSignal) });
    expect(onInteractionId).toHaveBeenCalledTimes(1);
    expect(onChunk).toHaveBeenCalledWith('Index');
    expect(result).toMatchObject({ interactionId: 'next', text: 'Index' });
  });
  it.each(['incomplete', 'failed', 'missing'])('rejects %s completion without poisoning context', async status => {
    const onInteractionId = vi.fn();
    create.mockResolvedValue([created, delta, ...(status === 'missing' ? [] :
      [{ event_type: 'interaction.completed', interaction: { status } }])]);
    await expect(streamAnswer({ ...request, onInteractionId })).rejects.toBeInstanceOf(Error);
    expect(onInteractionId).not.toHaveBeenCalled();
  });
  it('stops even when the iterator exits silently after cancellation', async () => {
    const controller = new AbortController();
    create.mockResolvedValue([created, delta]);
    await expect(streamAnswer({ ...request, signal: controller.signal, onChunk: () => controller.abort() }))
      .rejects.toMatchObject({ kind: 'cancelled' });
  });
  it('rejects empty output', async () => {
    create.mockResolvedValue([completed]);
    await expect(streamAnswer(request)).rejects.toMatchObject({ kind: 'empty-response' });
  });
  it('reads output steps when the response has no deltas', async () => {
    create.mockResolvedValue([{ ...completed, interaction: { steps: [{ type: 'model_output', content: [{ type: 'text', text: 'Result' }] }] } }]);
    await expect(streamAnswer(request)).resolves.toMatchObject({ text: 'Result' });
  });
  it('retries one transient failure with the selected model', async () => {
    vi.useFakeTimers();
    create.mockRejectedValueOnce(new Error('503 unavailable')).mockResolvedValueOnce([delta, completed]);
    const onRetry = vi.fn();
    const pending = streamAnswer({ ...request, model: 'gemini-4-carbon', onRetry });
    await vi.advanceTimersByTimeAsync(2000);
    await expect(pending).resolves.toMatchObject({ text: 'Index' });
    expect(create).toHaveBeenCalledTimes(2);
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[1][0].model).toBe('gemini-4-carbon');
  });
  it('does not retry exhausted quota', async () => {
    create.mockRejectedValue(new Error('429 quota exceeded'));
    await expect(streamAnswer(request)).rejects.toMatchObject({ kind: 'quota' });
    expect(create).toHaveBeenCalledTimes(1);
  });
  it('classifies failed credentials without echoing provider input', async () => {
    create.mockRejectedValue(new Error('401 API key invalid: fixture'));
    const result = await testApiKey('fixture', request.model);
    expect(result).toMatchObject({ ok: false, errorKind: 'invalid-key' });
    expect(result.error).not.toContain('fixture');
  });
  it.each(['404 unsupported model', 'Unexpected upstream failure'])('keeps request details private for %s', async message => {
    create.mockRejectedValue(new Error(message + ' https://example.invalid/?key=fixture'));
    const result = await testApiKey('fixture', request.model);
    expect(result.ok).toBe(false);
    expect(result.error).not.toContain('fixture');
  });
  it('times out an unresponsive request and aborts the underlying transport', async () => {
    vi.useFakeTimers();
    create.mockImplementation((_, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))));
    const assertion = expect(streamAnswer({ ...request, timeoutMs: 30 })).rejects.toMatchObject({ kind: 'timeout' });
    await vi.advanceTimersByTimeAsync(31);
    await assertion;
  });
  it('passes cancellation via the second SDK argument for decision requests', async () => {
    const controller = new AbortController();
    decide.mockImplementation(() => new Promise(() => {}));
    const pending = detectQuestionWithDecision({ apiKey: 'fixture', text: request.prompt, signal: controller.signal });
    controller.abort();
    await pending;
    expect(decide.mock.calls[0][1]?.signal.aborted).toBe(true);
  });
});
describe('rapid and multilingual prompts', () => {
  it('keeps distinct rapid questions separate, including two in one segment', () => {
    vi.useFakeTimers();
    const result: string[] = [];
    const stitcher = new QuestionStitcher({ onEmit: item => result.push(item.text) });
    stitcher.push('system', 'What is SQL? How does it work?');
    stitcher.push('system', 'Why use an index?');
    vi.advanceTimersByTime(1500);
    expect(result).toEqual(['What is SQL?', 'How does it work?', 'Why use an index?']);
  });
  it('retains language-specific distinctions and concise follow-ups', () => {
    expect(isDuplicateQuestion('कैसे काम करता है?', ['क्या होता है?'])).toBe(false);
    expect(classifyUtterance('Why?').isQuestion).toBe(true);
    expect(classifyUtterance('Explain database indexing.').isQuestion).toBe(true);
  });
});

describe('live latency budgets',()=>{
  it('ends a rate-limited attempt without repeating it', async()=>{
    create.mockRejectedValue(new Error('429 temporary'));
    await expect(streamAnswer(request)).rejects.toMatchObject({kind:'rate-limit'});
    expect(create).toHaveBeenCalledTimes(1);
  });
  it('releases the queue even if the SDK ignores abort',async()=>{
    vi.useFakeTimers();
    create.mockImplementation(()=>new Promise(()=>{}));
    const check=expect(streamAnswer(request)).rejects.toMatchObject({kind:'timeout'});
    await vi.advanceTimersByTimeAsync(12001);
    await check;
    expect(create.mock.calls[0][1].signal.aborted).toBe(true);
  });
  it('publishes the first delta and bounds a stalled iterator',async()=>{
    vi.useFakeTimers();
    const onChunk=vi.fn();
    create.mockResolvedValue((async function*(){yield delta;await new Promise(()=>{});})());
    const check=expect(streamAnswer({...request,onChunk})).rejects.toMatchObject({kind:'timeout'});
    await vi.advanceTimersByTimeAsync(1);
    expect(onChunk).toHaveBeenCalledWith('Index');
    await vi.advanceTimersByTimeAsync(12001);
    await check;
  });
  it('keeps earlier sources in order and joins an unfinished prompt',()=>{
    vi.useFakeTimers();
    const emitted:string[]=[];
    const stitcher=new QuestionStitcher({completedPauseMs:100,onEmit:x=>emitted.push(x.text)});
    stitcher.push('system','Explain database replication',1);
    stitcher.push('mic','What if',2);
    vi.advanceTimersByTime(350);
    expect(emitted).toEqual([]);
    stitcher.push('mic','the primary fails?',352);
    vi.advanceTimersByTime(101);
    expect(emitted).toEqual(['Explain database replication','What if the primary fails?']);
    vi.advanceTimersByTime(1500);
    expect(emitted).toHaveLength(2);
  });
});

it('emits a finalized explicit question next tick without shortening continuation guards',()=>{
 vi.useFakeTimers();
 const emitted:string[]=[];
 const stitcher=new QuestionStitcher({pauseMs:1200,completedPauseMs:0,onEmit:s=>emitted.push(s.text)});
 stitcher.push('system','How does a database index',1);
 vi.advanceTimersByTime(850);
 expect(emitted).toEqual([]);
 stitcher.push('system','speed up read queries?',851);
 vi.advanceTimersByTime(1);
 expect(emitted).toEqual(['How does a database index speed up read queries?']);
 stitcher.push('system','How would you recover from a database outage.',900);
 vi.advanceTimersByTime(390);
 expect(emitted).toHaveLength(1);
 stitcher.clear();
 vi.advanceTimersByTime(1500);
 expect(emitted).toHaveLength(1);
});
