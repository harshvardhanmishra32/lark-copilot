import { app, safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

import {providers, type Provider} from './providers';
export const NVIDIA_MODELS = providers.nvidia.models;
const keyPath = (provider:Provider) => path.join(app.getPath('userData'), provider+'.enc');
export function manageKey(action: string, value?: string, provider:Provider='nvidia') {
  const file = keyPath(provider);
  if (action === 'remove') fs.rmSync(file, { force: true });
  if (action === 'save') {
    if (!value?.trim() || /\s/.test(value.trim()) || value.length > 4096) throw Error();
    if (!safeStorage.isEncryptionAvailable()) throw Error();
    const encrypted = safeStorage.encryptString(value.trim());
    const tmp = file + '.tmp';
    try {
      fs.writeFileSync(tmp, encrypted, { flag: 'wx', mode: 0o600 });
      fs.renameSync(tmp, file);
    } finally { fs.rmSync(tmp, { force: true }); }
  }
  return { configured: fs.existsSync(file), models: providers[provider].models };
}

class ProviderError extends Error {}
function storedKey(provider:Provider) {
  const {label}=providers[provider];
  if (!fs.existsSync(keyPath(provider))) throw new ProviderError(`Missing ${label} key. Open Settings → AI.`);

  try {
    if (!safeStorage.isEncryptionAvailable()) throw Error();
    return safeStorage.decryptString(fs.readFileSync(keyPath(provider)));
  } catch { throw new ProviderError(`Unlock your keychain or replace the ${label} key.`); }
}

export function savedNvidiaKey() {
  return storedKey('nvidia');
}

async function request(provider:Provider, route: string, signal: AbortSignal, body?: unknown) {
  const {label,endpoint}=providers[provider];
  const key=storedKey(provider);
  const res = await fetch(endpoint + route, {
    method: body ? 'POST' : 'GET', signal, redirect: 'error',
    headers: provider==='anthropic' ? {'x-api-key':key,'anthropic-version':'2023-06-01','Content-Type':'application/json'} : { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    void res.body?.cancel();
    const detail = res.status === 429 ? 'Rate limit or quota reached. Wait before retrying.'
      : [401,403].includes(res.status) ? 'Check the key and model access.'
      : [400,404,422].includes(res.status) ? 'Model or request unsupported. Check model availability.'
      : 'Service unavailable. Retry later.';
    throw new ProviderError(`${label} HTTP ` + res.status + '. ' + detail);
  }
  return res;
}

export async function readChat(body: ReadableStream<Uint8Array>, emit: (text: string) => void, provider:Provider='nvidia') {
  const {label}=providers[provider];
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let rest = '', text = '', finished = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      rest += decoder.decode(value, {stream: !done});
      const lines = rest.split(/\r?\n/);
      rest = done ? '' : lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') {
          if (text.trim() && finished) return text;
          throw new ProviderError(`${label} returned no complete answer. Retry.`);
        }
        const event = JSON.parse(data);
        if (event.error) throw new ProviderError(`${label} stream failed. Retry.`);
        if (provider==='anthropic') {
          if (event.type==='content_block_delta' && event.delta?.type==='text_delta' && typeof event.delta.text==='string') {
            text+=event.delta.text;
            emit(event.delta.text);
          }
          if (event.type==='message_delta') finished=['end_turn','stop_sequence'].includes(event.delta?.stop_reason);
          if (event.type==='message_stop') {
            if (finished && text.trim()) return text;
            throw new ProviderError('Anthropic returned an incomplete answer. Retry.');
          }
          continue;
        }
        const choice = event.choices?.[0];
        const chunk = choice?.delta?.content;
        if (typeof chunk === 'string' && chunk) { text += chunk; emit(chunk); }
        if (choice?.finish_reason) {
          if (choice.finish_reason !== 'stop') throw new ProviderError(`${label} truncated or filtered the answer. Retry with a shorter prompt.`);
          finished = true;
        }
      }
      if (done) break;
    }
    throw new ProviderError(`${label} stream interrupted. Retry.`);
  } finally { await reader.cancel().catch(() => undefined); }
}

export class HostedProvider {
  constructor(private readonly provider:Provider='nvidia') {}
  private active = new Map<string, AbortController>();
  cancelAll() { for (const c of this.active.values()) c.abort(); }
  async handle(input: Record<string,string>, emit: (chunk: string) => void) {
    const provider=this.provider;
    const {label,models}=providers[provider];
    const claude=provider==='anthropic';
    const { action, id, model, system, prompt } = input;
    if (action === 'cancel') { this.active.get(id)?.abort(); return {}; }
    if (['status','save','remove'].includes(action)) {
      try {
        if (action !== 'status') this.cancelAll();
        return manageKey(action, input.value, provider);
      } catch { return { error: `${label} key was not updated. Check secure storage and key format.` }; }
    }
    if (action !== 'list' && (action !== 'answer' || !models.includes(model) ||
        typeof system !== 'string' || typeof prompt !== 'string' || !prompt.trim())) {
      return { error: `Unsupported ${label} model or request.` };
    }
    if (!id || this.active.has(id)) return { error: 'Duplicate request.' };
    const c = new AbortController();
    this.active.set(id,c);
    let timedOut = false;
    const expire = () => { timedOut = true; c.abort(); };
    let idle = setTimeout(expire, action === 'list' ? 8000 : 12000);
    const total = setTimeout(expire, 45000);
    try {
      if (action === 'list') {
        const data = await (await request(provider,'models', c.signal)).json() as { data: {id:string}[] };
        return { models: providers[provider].models.filter(m => data.data.some(x => x.id === m)) };
      }
      const res = await request(provider,claude?'messages':'chat/completions', c.signal, claude ? {
        model, system, stream:true, max_tokens:2048, messages:[{role:'user',content:prompt}],
      } : {
        ...(provider==='openrouter' ? {provider:{allow_fallbacks:false}} : {}),
        model, stream: true, messages: [{role:'system',content:system},{role:'user',content:prompt}],
      });
      if (!res.body) throw new ProviderError(`Empty ${label} response.`);
      const text = await readChat(res.body, chunk => {
        clearTimeout(idle);
        idle = setTimeout(expire, 12000);
        if (!c.signal.aborted) emit(chunk);
      },provider);
      return { text };
    } catch (e) {
      return { error: timedOut ? `${label} timed out. Retry or choose another model.`
        : c.signal.aborted ? `${label} request cancelled.` : e instanceof ProviderError ? e.message
        : `${label} connection or response error. Retry.` };
    } finally {
      clearTimeout(idle); clearTimeout(total); this.active.delete(id);
    }
  }
}
