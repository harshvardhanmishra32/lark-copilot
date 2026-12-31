import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {manageKey} from './hosted';
import type {Provider} from './providers';
import type {StateStore} from './store';
import type {AppStateSnapshot} from './contracts';

const names:Record<string,Provider|'gemini'>={
  OPENROUTER_API_KEY:'openrouter', GEMINI_API_KEY:'gemini', NVIDIA_API_KEY:'nvidia', OPENAI_API_KEY:'openai',
  ANTHROPIC_API_KEY:'anthropic', GROQ_API_KEY:'groq', XAI_API_KEY:'xai',
};
const marker='# Lark Copilot key import v1';

// Only read the dedicated template. Never export its contents to process.env or Vite.
export function importProjectKeys(file:string,store:StateStore,state:AppStateSnapshot) {
  const stat=fs.lstatSync(file,{throwIfNoEntry:false});
  if (!stat) return;
  if (!stat.isFile() || stat.nlink!==1 || stat.size>65536 ||
      (process.getuid && stat.uid!==process.getuid())) throw Error('Unsafe file');
  const original=fs.readFileSync(file,'utf8');
  const lines=original.split('\n');
  if (lines[0].trim()!==marker) throw Error('Missing template header');
  const pending=new Map<Provider|'gemini',string>();
  const cleaned=lines.map(line=>{
    const match=/^\s*([A-Z_]+)\s*=(.*)$/.exec(line.replace(/\r$/,''));
    if (!match || !Object.hasOwn(names,match[1])) {
      if (/^\s*(?:export\s+)?[A-Z_]+_API_KEY\b/.test(line)) throw Error('Invalid entry');
      return line;
    }
    const id=names[match[1]];
    const raw=match[2].trim();
    if (!raw) return line;
    const value=raw.replace(/^(['"])(.*)\1$/,'$2');
    if (!value || /[\s"'\x00-\x1f]/.test(value) || value.length>4096 || pending.has(id))
      throw Error('Invalid or duplicate key');
    pending.set(id,value);
    return match[1]+'='+(line.endsWith('\r')?'\r':'');
  }).join('\n');
  if (!pending.size) return;
  if (!store.isSafeStorageAvailable()) throw Error('Locked');
  for (const [provider,value] of pending) {
    if (provider==='gemini') {
      const settings={...state.settings,geminiApiKey:value,apiKeyStatus:'unverified' as const,
        apiKeyLastVerifiedAt:undefined,apiKeyLastError:undefined};
      if (!store.saveSync({...state,settings},true).ok) throw Error('Save failed');
      state.settings=settings;
    } else manageKey('save',value,provider);
  }
  const tmp=path.join(path.dirname(file),'.env.'+randomUUID());
  try {
    fs.writeFileSync(tmp,cleaned,{mode:0o600,flag:'wx'});
    if (fs.lstatSync(file).ino!==stat.ino || fs.readFileSync(file,'utf8')!==original)
      throw Error('File edited during import');
    fs.renameSync(tmp,file);
  } finally { fs.rmSync(tmp,{force:true}); }
}
