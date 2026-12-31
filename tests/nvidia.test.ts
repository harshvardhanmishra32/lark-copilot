import {it,expect,vi,afterEach} from 'vitest';
import {mkdtempSync,readFileSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {manageKey,HostedProvider,NVIDIA_MODELS,readChat} from '../electron/hosted';
const mock=vi.hoisted(()=>({dir:'',locked:false}));
vi.mock('electron',()=>({
 app:{getPath:()=>mock.dir},
 safeStorage:{isEncryptionAvailable:()=>!mock.locked,encryptString:(s:string)=>Buffer.from([...s].reverse().join('')),decryptString:(b:Buffer)=>[...b.toString()].reverse().join('')}
}));
afterEach(()=>{if(mock.dir)rmSync(mock.dir,{recursive:true,force:true});mock.locked=false;vi.unstubAllGlobals()});
function setup(){
 mock.dir=mkdtempSync(join(tmpdir(),'lark-keys-'));
 const fetch=vi.fn();vi.stubGlobal('fetch',fetch);
 const provider=new HostedProvider();
 const call=(action:string,model=NVIDIA_MODELS[0])=>provider.handle({action,id:'mock',model,system:'role',prompt:'prompt'},()=>{});
 return {call,fetch,provider};
}
it('fails closed with unavailable secure storage, supports replacement and deletion',async()=>{
 const {call,fetch}=setup();
 mock.locked=true;
 expect(()=>manageKey('save','synthetic')).toThrow();
 mock.locked=false;
 manageKey('save','synthetic');
 const file=join(mock.dir,'nvidia.enc');
 expect(readFileSync(file,'utf8')).not.toContain('synthetic');
 expect(statSync(file).mode&0o777).toBe(0o600);
 expect(JSON.stringify(manageKey('save','replacement'))).not.toContain('replacement');
 fetch.mockResolvedValue(Response.json({data:[{id:NVIDIA_MODELS[1]},{id:'unsupported'}]}));
 expect(await call('list')).toEqual({models:[NVIDIA_MODELS[1]]});
 expect(fetch.mock.calls[0][1].headers.Authorization==='Bearer replacement').toBe(true);
 expect(manageKey('remove').configured).toBe(false);
 expect(await call('answer')).toMatchObject({error:expect.stringMatching(/key/)});
 expect(fetch).toHaveBeenCalledTimes(1);
});
it('rejects unsupported models before network access',async()=>{
 const {call,fetch}=setup();
 expect(await call('answer','other')).toHaveProperty('error');
 expect(fetch).not.toHaveBeenCalled();
});
it.each([401,429,503])('redacts upstream errors and never retries HTTP %i',async status=>{
 const {call,fetch}=setup();
 manageKey('save','fixture');
 fetch.mockResolvedValue(new Response('fixture',{status}));
 const result=JSON.stringify(await call('answer'));
 expect(result).toContain(String(status));expect(result).not.toContain('fixture');
 expect(fetch).toHaveBeenCalledTimes(1);
});
it('handles fragmented UTF-8, stop and interrupted streams',async()=>{
 const stream=(text:string)=>new ReadableStream<Uint8Array>({start(c){for(const byte of new TextEncoder().encode(text))c.enqueue(Uint8Array.of(byte));c.close()}});
 const data='data: {"choices":[{"delta":{"content":"café"}}]}\r\n\r\n';
 const onChunk=vi.fn();
 expect(await readChat(stream(data+'data: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'),onChunk)).toBe('café');
 expect(onChunk).toHaveBeenCalledOnce();
 await expect(readChat(stream(data),onChunk)).rejects.toThrow(/interrupt/);
});
it('cancels only the owning request',async()=>{
 const {provider,fetch,call}=setup();
 manageKey('save','fixture');
 fetch.mockImplementation((_,{signal})=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error()))));
 const pending=call('answer');
 await provider.handle({action:'cancel',id:'other'},()=>{});
 expect(fetch.mock.calls[0][1].signal.aborted).toBe(false);
 await call('cancel');
 expect(await pending).toMatchObject({error:expect.stringMatching(/cancel/)});
});

it('isolates encrypted files and rejects cross-provider models before fetch',async()=>{
 const {fetch}=setup();
 const openai=new HostedProvider('openai');
 const groq=new HostedProvider('groq');
 await openai.handle({action:'save',value:'synthetic-a'},()=>{});
 expect(await groq.handle({action:'status'},()=>{})).toMatchObject({configured:false});
 await groq.handle({action:'save',value:'synthetic-b'},()=>{});
 await groq.handle({action:'remove'},()=>{});
 expect(await openai.handle({action:'status'},()=>{})).toMatchObject({configured:true});
 expect(await openai.handle({action:'answer',model:'llama-3.1-8b-instant',prompt:'test',system:'test',id:'q'},()=>{})).toHaveProperty('error');
 expect(fetch).not.toHaveBeenCalled();
});
it('rejects incomplete Claude text and redacts stream errors',async()=>{
 const stream=(event:unknown)=>new Response('data: '+JSON.stringify(event)+'\n\n').body!;
 await expect(readChat(stream({type:'message_stop'}),()=>{},'anthropic')).rejects.toThrow(/incomplete/);
 await expect(readChat(stream({type:'error',error:{message:'private'}}),()=>{},'anthropic')).rejects.toThrow(/^Anthropic stream failed. Retry.$/);
});
