import { afterEach, expect, it, vi } from 'vitest';
import { AudioEngine } from '../src/services/audioEngine';
import { transcribeAudioChunk } from '../src/services/geminiService';

vi.mock('../src/services/geminiService', () => ({ transcribeAudioChunk: vi.fn() }));

const options = { engine: 'gemini-chunked' as const, language: 'en-US', apiKey: 'fixture', sessionId: 'alpha' };

function setup() {
  vi.useFakeTimers();
  vi.stubGlobal('window', globalThis);
  const track = () => ({ readyState: 'live', muted: false, stop: vi.fn(), onended: null as (() => void) | null });
  const mic = track(), system = track(), video = track();
  class Stream {
    constructor(private tracks: ReturnType<typeof track>[]) {}
    getTracks() { return this.tracks; }
    getAudioTracks() { return this.tracks.filter(t => t !== video); }
    getVideoTracks() { return this.tracks.filter(t => t === video); }
    removeTrack(t: typeof video) { this.tracks = this.tracks.filter(v => v !== t); }
  }
  vi.stubGlobal('MediaStream', Stream);
  const getUserMedia = vi.fn(async () => new Stream([mic]));
  const getDisplayMedia = vi.fn(async () => new Stream([system, video]));
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia, getDisplayMedia } });
  const close = vi.fn(async () => {});
  let level = 0.2;
  vi.stubGlobal('AudioContext', class {
    close = close;
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createAnalyser() { return { getFloatTimeDomainData(data: Float32Array) { data.fill(level); } }; }
  });
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => setTimeout(fn, 50));
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  vi.stubGlobal('MediaRecorder', class {
    static isTypeSupported() { return true; }
    state = 'inactive';
    ondataavailable?: (e: { data: Blob }) => void;
    onstop?: () => void;
    constructor(private stream: Stream) {}
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      const name = this.stream.getAudioTracks()[0] === mic ? 'candidate' : 'interviewer';
      this.ondataavailable?.({ data: new Blob([name.padEnd(1800)]) });
      this.onstop?.();
    }
  });
  vi.stubGlobal('FileReader', class {
    result = '';
    onloadend?: () => void;
    async readAsDataURL(blob: Blob) {
      this.result = 'data:audio/webm;base64,' + btoa((await blob.text()).trim());
      this.onloadend?.();
    }
  });
  const upload = vi.mocked(transcribeAudioChunk).mockReset().mockImplementation(async ({base64}) =>
    atob(base64) === 'candidate' ? 'I wrote the service.' : 'Who wrote the service?'
  );
  const onSegment = vi.fn(), onStatus = vi.fn(), onInterim = vi.fn(), onLevel = vi.fn();
  const engine = new AudioEngine({ onSegment, onStatus, onInterim, onLevel });
  return { engine, mic, system, video, close, upload, onSegment, onStatus, onInterim, onLevel, getUserMedia, getDisplayMedia, Stream, silence: () => { level = 0; } };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('drives off, mic, both, system, off independently and tears down all resources', async () => {
  const {engine, mic, system, video, upload, onSegment, close, onLevel, onStatus} = setup();
  expect(engine.getActiveEngine()).toBe('none');
  await engine.startSource('mic', {...options, deviceId: 'usb'});
  await vi.advanceTimersByTimeAsync(2500);
  expect(onSegment).toHaveBeenCalledWith(expect.objectContaining({source:'mic', text:'I wrote the service.'}));
  await engine.startSource('system', options);
  expect(video.stop).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(2500);
  expect(onSegment).toHaveBeenCalledWith(expect.objectContaining({source:'system', text:'Who wrote the service?'}));
  expect(onLevel).toHaveBeenCalledWith('system', expect.any(Number));
  engine.stopSource('mic');
  expect(mic.stop).toHaveBeenCalledOnce();
  expect(system.stop).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2500);
  expect(upload.mock.calls.map(([req]) => atob(req.base64))).toEqual(['candidate','candidate','interviewer','interviewer']);
  system.onended?.();
  expect(onStatus).toHaveBeenLastCalledWith('system','disconnected',expect.any(String));
  expect(close).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

it('never substitutes microphone for missing system audio', async () => {
  const {engine, getDisplayMedia, getUserMedia, Stream, video, onStatus} = setup();
  getDisplayMedia.mockResolvedValueOnce(new Stream([video]));
  await engine.startSource('system',options);
  expect(getUserMedia).not.toHaveBeenCalled();
  expect(video.stop).toHaveBeenCalledOnce();
  expect(onStatus).toHaveBeenLastCalledWith('system','unavailable',expect.any(String));
});

it('releases a late permission result and stops when recognition initialization throws', async () => {
  const {engine, mic, onStatus} = setup();
  const starting = engine.startSource('mic',options);
  engine.stopAll();
  await starting;
  expect(mic.stop).toHaveBeenCalledOnce();
  vi.stubGlobal('SpeechRecognition', class { constructor(){throw Error('Recognizer blocked');} });
  await engine.startSource('mic',{...options,engine:'web-speech',apiKey:''});
  expect(engine.isSourceActive('mic')).toBe(false);
  expect(mic.stop).toHaveBeenCalledTimes(2);
  expect(onStatus).toHaveBeenLastCalledWith('mic','error',expect.stringContaining('Recognizer blocked'));
});

it('does not transfer speech activity or upload locks across session restarts', async () => {
  const {engine, upload, onSegment, silence} = setup();
  let done!: (value: string) => void;
  upload.mockImplementationOnce(() => new Promise(resolve => { done = resolve; }));
  await engine.startSource('mic',options);
  await vi.advanceTimersByTimeAsync(2500);
  engine.stopAll();
  expect(upload.mock.calls[0][0].signal?.aborted).toBe(true);
  let finish!: (value: string) => void;
  upload.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await engine.startSource('mic',{...options,sessionId:'beta'});
  await vi.advanceTimersByTimeAsync(2500);
  done('stale text');
  await vi.advanceTimersByTimeAsync(2500);
  expect(upload).toHaveBeenCalledTimes(2);
  expect(onSegment).not.toHaveBeenCalled();
  finish('current text');
  await vi.advanceTimersByTimeAsync(1);
  expect(onSegment.mock.calls[0][0]).toMatchObject({sessionId:'beta',text:'current text'});
  engine.stopAll();
  silence();
  await engine.startSource('mic',options);
  await vi.advanceTimersByTimeAsync(8500);
  expect(upload).toHaveBeenCalledTimes(3);
  engine.stopAll();
});

it('reports an initially muted track and preserves distinct multilingual phrases', async () => {
  const {engine, mic, onStatus, onSegment} = setup();
  mic.muted = true;
  vi.stubGlobal('SpeechRecognition', class {
    onstart!: () => void;
    onresult!: (event: unknown) => void;
    start() {
      this.onstart();
      for (const transcript of ['Project हिंदी', 'Project বাংলা', 'Project বাংলা!']) {
        this.onresult({resultIndex:0,results:[{isFinal:true,0:{transcript}}]});
      }
    }
    abort() {}
  });
  await engine.startSource('mic',{...options,engine:'web-speech'});
  expect(onStatus).toHaveBeenLastCalledWith('mic','silence',expect.stringMatching(/muted/i));
  expect(onSegment.mock.calls.map(([seg])=>seg.text)).toEqual(['Project हिंदी','Project বাংলা']);
  engine.stopAll();
});


it('closes a partially initialized analyser and fails closed without a speech detector', async () => {
  const {engine, mic, onStatus, close} = setup();
  vi.stubGlobal('AudioContext', class {
    close = close;
    createMediaStreamSource() { throw new Error('Unsupported device'); }
  });
  await engine.startSource('mic', options);
  expect(engine.isSourceActive('mic')).toBe(false);
  expect(mic.stop).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  expect(onStatus).toHaveBeenLastCalledWith('mic', 'error', expect.stringMatching(/analysis unavailable/));
});

it('requests the chosen input, handles denial, and ignores late track callbacks after switching', async () => {
  const {engine, getUserMedia, mic, onStatus} = setup();
  getUserMedia.mockRejectedValueOnce(Object.assign(new Error('Denied'), {name:'NotAllowedError'}));
  await engine.startSource('mic', options);
  expect(onStatus).toHaveBeenLastCalledWith('mic','permission-required',expect.any(String));
  await engine.startSource('mic', options);
  const staleEnd = mic.onended!;
  await engine.switchMicDevice('external');
  expect(getUserMedia).toHaveBeenLastCalledWith({
    audio: expect.objectContaining({deviceId:{exact:'external'}}),
    video:false
  });
  staleEnd();
  expect(engine.isSourceActive('mic')).toBe(true);
  engine.stopAll();
});

it('never switches a Web Speech selection to Gemini on failure or system input',async()=>{
  const {engine,upload,onStatus}=setup();
  vi.stubGlobal('SpeechRecognition',class{constructor(){throw Error('blocked')}});
  await engine.startSource('mic',{...options,engine:'web-speech'});
  await engine.startSource('system',{...options,engine:'web-speech'});
  await vi.advanceTimersByTimeAsync(5000);
  expect(onStatus).toHaveBeenCalledWith('system','unavailable',expect.stringMatching(/mic-only/));
  expect(upload).not.toHaveBeenCalled();
  engine.stopAll();
});
