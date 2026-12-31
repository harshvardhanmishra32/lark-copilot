import {it,expect,vi,afterEach,beforeEach} from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {importProjectKeys} from '../electron/projectKeys';
import {StateStore,createDefaultStateSnapshot} from '../electron/store';
import {manageKey,savedNvidiaKey} from '../electron/hosted';
import {ids} from '../electron/providers';
const mock=vi.hoisted(()=>({dir:'',locked:false}));
vi.mock('electron',()=>({
 app:{getPath:()=>mock.dir},
 safeStorage:{isEncryptionAvailable:()=>!mock.locked,encryptString:(s:string)=>Buffer.from([...s].reverse().join('')),decryptString:(b:Buffer)=>[...b.toString()].reverse().join('')}
}));
let file:string;
const header='# Lark Copilot key import v1\n';
beforeEach(()=>{
 mock.dir=fs.mkdtempSync(path.join(os.tmpdir(),'lark-import-'));
 file=path.join(mock.dir,'.env');
 mock.locked=false;
});
afterEach(()=>fs.rmSync(mock.dir,{recursive:true,force:true}));
it('imports all seven, keeps provider selection and unrelated lines, and does not reimport',()=>{
 const state=createDefaultStateSnapshot();
 state.settings.defaultNvidiaModel='meta/llama-3.3-70b-instruct';
 const store=new StateStore();
 const content=header+'OTHER=keep\n'+['OPENROUTER','NVIDIA','GEMINI','OPENAI','XAI','ANTHROPIC','GROQ'].map(id=>id+'_API_KEY="fixture-'+id+'"').join('\n');
 fs.writeFileSync(file,content);
 importProjectKeys(file,store,state);
 expect(fs.readFileSync(file,'utf8')).not.toContain('fixture');
 expect(fs.readFileSync(file,'utf8')).toContain('OTHER=keep');
 for(const id of ids) expect(manageKey('status',undefined,id).configured).toBe(true);
 expect(savedNvidiaKey()==='fixture-NVIDIA').toBe(true);
 expect(store.load().state.settings.geminiApiKey==='fixture-GEMINI').toBe(true);
 expect(store.load().state.settings.defaultNvidiaModel).toBe(state.settings.defaultNvidiaModel);
 expect(fs.readFileSync(store.getFilePath(),'utf8')).not.toContain('fixture');
 manageKey('remove');
 importProjectKeys(file,store,state);
 expect(manageKey('status').configured).toBe(false);
});
it('preserves blank entries and fails closed when keychain is locked',()=>{
 const store=new StateStore(), state=createDefaultStateSnapshot();
 manageKey('save','original');
 fs.writeFileSync(file,header+'NVIDIA_API_KEY=\n');
 importProjectKeys(file,store,state);
 expect(savedNvidiaKey()==='original').toBe(true);
 const input=header+'NVIDIA_API_KEY=replacement';
 fs.writeFileSync(file,input);
 mock.locked=true;
 expect(()=>importProjectKeys(file,store,state)).toThrow();
 mock.locked=false;
 expect(savedNvidiaKey()==='original').toBe(true);
 expect(fs.readFileSync(file,'utf8')===input).toBe(true);
});
it.each(['NVIDIA_API_KEY=test',header+'NVIDIA_API_KEY=a\nNVIDIA_API_KEY=b',header+'OPENAI_API_KEY=a b'])('refuses malformed import %#',input=>{
 fs.writeFileSync(file,input);
 expect(()=>importProjectKeys(file,new StateStore(),createDefaultStateSnapshot())).toThrow();
 expect(fs.readFileSync(file,'utf8')===input).toBe(true);
});
it('does not clear a failed Gemini import',()=>{
 const store=new StateStore(),state=createDefaultStateSnapshot();
 vi.spyOn(store,'saveSync').mockReturnValue({ok:false,error:'failed'});
 fs.writeFileSync(file,header+'GEMINI_API_KEY=fixture');
 expect(()=>importProjectKeys(file,store,state)).toThrow();
 expect(state.settings.geminiApiKey).toBe('');
 expect(fs.readFileSync(file,'utf8').includes('fixture')).toBe(true);
});
