import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SessionController } from '../electron/sessionController';
import { StateStore } from '../electron/store';
import { DEFAULT_SETTINGS, createDefaultSessionConfig } from '../src/shared/types';
import { safeStorage } from 'electron';

vi.mock('electron', () => ({ safeStorage: { isEncryptionAvailable: vi.fn(() => false), encryptString: vi.fn() } }));

let dir: string;
let controller: SessionController;
function setup() {
  dir = mkdtempSync(join(tmpdir(), 'lark-store-test-'));
  const file = join(dir, 'test.json');
  const store = new StateStore(file);
  const onLiveAction = vi.fn();
  controller = new SessionController(store, store.load().state, {
    onSnapshot() {}, onLiveAction, onPrivacySync() {}, onShortcutsSync() {},
    onOverlayBoundsCmd() {}, onFocusMain() {}, onHideMain() {},
  });
  const send = (type: string, args = {}) => controller.handleCommand({ type, ...args });
  const create = async (activateNow = true) => {
    const result = await send('session:create', { config: createDefaultSessionConfig(DEFAULT_SETTINGS), activateNow });
    expect(result.ok).toBe(true);
    return result.sessionId!;
  };
  return { send, create, store, file, onLiveAction, snapshot: () => controller.getSnapshot() };
}

afterEach(() => {
  controller.destroy();
  rmSync(dir, {force: true, recursive: true});
  vi.restoreAllMocks();
});

it('isolates late final, interim, stream and answer callbacks between two sessions', async () => {
  const { send, create, snapshot } = setup();
  const sessionId = await create();
  const next = await create();
  const segment = { id: 'stale', sessionId, text: 'private A', timestamp: Date.now() };
  await send('transcript:add', { segment });
  await send('transcript:setInterim', { source: 'mic', segment });
  await send('answers:setStreaming', { streaming: { sessionId, requestId: 'a' } });
  await send('answers:add', { entry: { sessionId, id: 'answer' } });
  expect(snapshot().live).toMatchObject({ sessionId: next, transcript: [], interimMic: null, streaming: null, qaList: [] });
});

it('stops recording when moving to a created session and preserves elapsed status', async () => {
  const { create, snapshot, onLiveAction } = setup();
  const sessionId = await create();
  onLiveAction.mockClear();
  await create(false);
  expect(onLiveAction).toHaveBeenCalledWith({ action: 'stopAudio', sessionId });
  expect(snapshot().live).toMatchObject({status:'created',timerRunning:false});
  expect(snapshot().app.sessions.find(s => s.id === sessionId)?.status).toBe('exited');
});

it.each(['pause','exit','end'])('stops capture on failed %s save without losing the transcript', async action => {
  const { send, create, snapshot, onLiveAction, store } = setup();
  const sessionId = await create();
  await send('transcript:add', {segment:{sessionId, id:'s', text:'keep', timestamp:Date.now()}});
  await send('audio:state', {patch:{mic:'active'}});
  onLiveAction.mockClear();
  vi.spyOn(store,'save').mockResolvedValueOnce({ok:false,error:'disk full'});
  expect(await send('session:'+action)).toMatchObject({ok:false,error:'disk full'});
  expect(onLiveAction).toHaveBeenCalledWith({action:'stopAudio', sessionId});
  expect(snapshot().audio.mic).toBe('off');
  expect(snapshot().live.transcript[0].text).toBe('keep');
});

it('clears pending speech and invalidates the streaming request immediately', async () => {
  const { send, create, snapshot, onLiveAction } = setup();
  const sessionId = await create();
  const streaming = { sessionId, requestId: 'a', qaId: 'qa', startedAt: Date.now()-100 };
  await send('answers:setStreaming', { streaming });
  expect(snapshot().live.streaming).toMatchObject(streaming);
  await send('transcript:clear');
  await send('answers:setStreaming', { streaming });
  await send('answers:add', {entry:{id:'qa',sessionId}});
  expect(onLiveAction).toHaveBeenCalledWith({action:'cancelGeneration', sessionId});
  expect(snapshot().live).toMatchObject({streaming:null,qaList:[]});
});

it('returns failures for consecutive overlapping saves to an unwritable target', async () => {
  const {store,file} = setup();
  const state = store.load().state;
  writeFileSync(file,'not a directory');
  const bad = new StateStore(join(file,'state.json'));
  const results = await Promise.all([bad.save(state),bad.save(state)]);
  expect(results.map(r => r.ok)).toEqual([false,false]);
});

it('writes no plaintext key when encryption is unavailable or fails', async () => {
  const {store,file} = setup();
  const state = store.load().state;
  state.settings.geminiApiKey='synthetic-key';
  expect((await store.save(state)).ok).toBe(true);
  expect(readFileSync(file,'utf8')).not.toContain('synthetic-key');
  if(process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
  vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValueOnce(true);
  vi.mocked(safeStorage.encryptString).mockImplementationOnce(()=>{ throw new Error('encryption failed'); });
  expect(store.saveSync(state).ok).toBe(false);
  expect(readFileSync(file,'utf8')).not.toContain('synthetic-key');
});

it('persists elapsed time on a clean quit even with no transcript activity', async () => {
  const { create, store } = setup();
  await create();
  vi.spyOn(Date,'now').mockReturnValue(Date.now()+12_000);
  expect(controller.flushLiveSessionSync().ok).toBe(true);
  expect(store.load().state.sessions[0]).toMatchObject({status:'paused', elapsedSeconds:12});
});

it('rebases duplicated history onto the new session ID for follow-up prompts', async () => {
  const { send, create, snapshot } = setup();
  const sessionId = await create();
  await send('transcript:add',{segment:{id:'s',sessionId,text:'A',timestamp:Date.now()}});
  await send('answers:add',{entry:{id:'qa',sessionId,answer:'B'}});
  await send('session:end');
  const copy = await send('session:duplicate',{sessionId});
  expect(copy.ok).toBe(true);
  expect(copy.sessionId).not.toBe(sessionId);
  await send('session:activate',{sessionId:copy.sessionId});
  expect(snapshot().live.transcript[0].sessionId).toBe(copy.sessionId);
  expect(snapshot().live.qaList[0].sessionId).toBe(copy.sessionId);
});

it('removes unreadable encrypted credentials on explicit wipe', async () => {
  const { send, file, store } = setup();
  writeFileSync(file,JSON.stringify({settings:{encryptedGeminiApiKey:'synthetic-locked'}}));
  store.load();
  expect((await send('data:wipeAll')).ok).toBe(true);
  expect(readFileSync(file,'utf8')).not.toContain('synthetic-locked');
});

it('keeps the second settings edit when a concurrent first write fails', async () => {
  const { send, store, snapshot } = setup();
  vi.spyOn(store,'save').mockResolvedValueOnce({ok:false,error:'disk full'});
  const [failed,success] = await Promise.all([
    send('settings:update',{patch:{theme:'dark'}}),
    send('settings:update',{patch:{theme:'light'}})
  ]);
  expect(failed.ok).toBe(false);
  expect(success.ok).toBe(true);
  expect(snapshot().app.settings.theme).toBe('light');
  expect(store.load().state.settings.theme).toBe('light');
});

it.each(['session:exit','session:end'])('detaches live contents on %s and rejects stale actions',async type=>{
 const {create,send,snapshot}=setup();
 const sessionId=await create();
 await send('overlay:set',{patch:{chatDraft:'private'}});
 await send('answers:add',{entry:{id:'a',sessionId,answer:'retained'}});
 expect((await send(type)).ok).toBe(true);
 expect(snapshot().overlay.chatDraft).toBe('');
 expect(snapshot().live).toMatchObject({sessionId:null,qaList:[]});
 expect((await send('live:request',{action:'toggleMic'})).ok).toBe(false);
 expect(snapshot().app.sessions[0].qaList[0].answer).toBe('retained');
});

it('keeps the first 20 FIFO questions and rejects stale or overflow requests', async () => {
  const { create, send, snapshot } = setup();
  const prior = await create();
  const sessionId = await create();
  const push = (owner: string, id: number) => send('queue:push', {
    question: { sessionId: owner, id: String(id), text: 'Question ' + id, source: 'system', confidence: 1, detectedAt: Date.now() },
  });
  expect((await push(prior, 1)).ok).toBe(false);
  expect(snapshot().live.queuedQuestions).toEqual([]);
  for (let i = 0; i < 20; i++) expect((await push(sessionId, i)).ok).toBe(true);
  expect((await push(sessionId, 20)).ok).toBe(false);
  expect(snapshot().live.queuedQuestions.map(q => q.id)).toEqual(Array.from({ length: 20 }, (_, i) => String(i)));
  expect((await send('queue:shift', {questionId:'1'})).ok).toBe(false);
  await send('queue:shift', { questionId: '0' });
  expect((await push(sessionId, 20)).ok).toBe(true);
  expect(snapshot().live.queuedQuestions[0].id).toBe('1');
});

it('rejects busy chat without interrupting the answer, then atomically commits it', async () => {
  const { create, send, snapshot, onLiveAction } = setup();
  const sessionId = await create();
  const streaming = { sessionId, requestId: 'req1', qaId: 'qa1', startedAt: Date.now() };
  await send('answers:setStreaming', { streaming });
  await send('overlay:set', { patch: { chatDraft: 'follow up' } });
  const chat = () => send('live:request', { action: 'chatSubmit', payload: { text: 'follow up' } });
  onLiveAction.mockClear();
  expect(await chat()).toMatchObject({ok: false, error: expect.stringContaining('current answer')});
  expect(onLiveAction).not.toHaveBeenCalled();
  expect(snapshot().overlay.chatDraft).toBe('follow up');
  expect(snapshot().live.streaming).toEqual(streaming);
  await send('answers:add', { entry: { sessionId, id: 'qa1', answer: 'index' } });
  expect(snapshot().live.streaming).toBeNull();
  expect(snapshot().live.qaList[0].answer).toBe('index');
});

it('cannot reinsert a cancelled answer after clearing its stream', async () => {
  const { create, send, snapshot } = setup();
  const sessionId = await create();
  await send('answers:setStreaming', { streaming: { sessionId, requestId: 'r', qaId: 'q', startedAt: Date.now() } });
  await send('answers:setStreaming', { streaming: null });
  await send('answers:clear');
  await send('answers:add', { entry: { id: 'q', sessionId, answer: 'late' } });
  expect(snapshot().live.qaList).toEqual([]);
});

it('preserves unsent chat on missing credentials and paused sessions',async()=>{
 const {create,send,snapshot}=setup();
 await create();
 await send('overlay:set',{patch:{chatDraft:'question'}});
 for(const action of ['active','paused']){
  if(action==='paused') await send('session:pause');
  expect((await send('live:request',{action:'chatSubmit',payload:{text:'question'}})).ok).toBe(false);
  expect(snapshot().overlay.chatDraft).toBe('question');
 }
});

it('removes persisted transcript when history metadata opts out', async()=>{
 const {create,send,snapshot}=setup();
 const sessionId=await create();
 await send('transcript:add',{segment:{id:'note',sessionId,text:'private',timestamp:Date.now()}});
 await send('session:end');
 const saved=snapshot().app.sessions[0];
 expect(saved.transcript).toHaveLength(1);
 expect((await send('session:updateMeta',{sessionId,patch:{config:{...saved.config,saveTranscript:false}}})).ok).toBe(true);
 expect(snapshot().app.sessions[0].transcript).toEqual([]);
});

it('persists the new-session provider without rerouting active sessions', async()=>{
 const {send,create,snapshot,store}=setup();
 const id=await create();
 const model='meta/llama-3.3-70b-instruct';
 await send('settings:update',{patch:{defaultNvidiaModel:model}});
 expect(store.load().state.settings.defaultNvidiaModel).toBe(model);
 expect(snapshot().live.config?.nvidiaModel).toBeUndefined();
 const config={...snapshot().live.config!,nvidiaModel:model};
 expect((await send('session:updateMeta',{sessionId:id,patch:{config}})).ok).toBe(false);
 const next=createDefaultSessionConfig(snapshot().app.settings);
 expect(next.nvidiaModel).toBe(model);
 expect(next.allowGeminiSpeech).toBeFalsy();
 await send('session:create',{config:next,activateNow:true});
 await send('settings:update',{patch:{defaultNvidiaModel:''}});
 expect(snapshot().live.config?.nvidiaModel).toBe(model);
 expect(snapshot().app.settings.defaultNvidiaModel).toBeUndefined();
});

it('keeps the selected hosted provider across reload and locks active routing',async()=>{
 const {send,create,snapshot,store}=setup();
 const id=await create();
 const externalAnswer={provider:'openai',model:'gpt-4.1-mini'} as const;
 await send('settings:update',{patch:{defaultExternalAnswer:externalAnswer}});
 const next=createDefaultSessionConfig(store.load().state.settings);
 expect(next.externalAnswer).toEqual(externalAnswer);
 expect(next.allowGeminiSpeech).toBeFalsy();
 expect((await send('session:updateMeta',{sessionId:id,patch:{config:next}})).ok).toBe(false);
 await send('session:create',{config:next,activateNow:true});
 await send('settings:update',{patch:{defaultNvidiaModel:''}});
 expect(snapshot().live.config?.externalAnswer).toEqual(externalAnswer);
 expect(snapshot().app.settings.defaultExternalAnswer).toBeUndefined();
});
