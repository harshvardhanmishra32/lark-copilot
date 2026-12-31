import {defaultChoice,ids,providers,type Provider} from '../../electron/providers';
import { useEffect, useRef, useState } from 'react';
import type { AppSettings, CommandAck } from '../shared/types';

const field = 'rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[13px] text-[var(--ink)]';
const button = field + ' hover:bg-[var(--surface-raised)] disabled:opacity-40';

export function ProviderSettings({settings, save, secure}: {
  settings: AppSettings;
  save: (patch: Partial<AppSettings>) => Promise<CommandAck>;
  secure: boolean;
}) {
  const active=defaultChoice(settings);
  const [tab,setTab]=useState<Provider>(active?.provider ?? 'nvidia');
  const valueFor=(id:Provider,model:string)=>id==='nvidia'?model:id+':'+model;
  const [draftModels,setDraftModels]=useState<Partial<Record<Provider,string>>>({});
  const target=draftModels[tab] ?? (active?.provider===tab ? active.model : providers[tab].models[0]);
  const [catalog,setCatalog]=useState<Partial<Record<Provider,string[]>>>({});
  const external=settings.defaultExternalAnswer;
  const selected=external ? valueFor(external.provider,external.model) : settings.defaultNvidiaModel || '';
  const [error,setError]=useState('');
  async function select(value:string) {
    const separator=value.indexOf(':');
    const provider=separator<0 ? 'nvidia' : value.slice(0,separator);
    const model=separator<0 ? '' : value.slice(separator+1);
    if (value) {
      const id=model ? provider as Provider : 'nvidia';
      setTab(id);
      setDraftModels(old=>({...old,[id]:model || value}));
    }
    const ack=await save(model ? {defaultExternalAnswer:{provider:provider as Provider,model}} : {defaultNvidiaModel:value});
    setError(ack.ok?'':ack.error || 'Could not save selection.');
  }
  return <div className="space-y-3 text-[13px]">
    <label className="flex flex-col gap-1.5 font-medium">Answer provider and model for new live sessions and mock interviews
      <select className={field} value={selected} onChange={e=>void select(e.target.value)}>
        <option value="">Google Gemini · {settings.selectedModel}</option>
        {ids.map(id=><optgroup key={id} label={providers[id].label}>
          {providers[id].models.map(model=>{
            const value=id==='nvidia'?model:id+':'+model;
            const missing=catalog[id] && !catalog[id]?.includes(model);
            return <option key={value} value={value} disabled={missing}>{providers[id].label} · {model}{missing?' (not listed)':''}</option>;
          })}
        </optgroup>)}
      </select>
    </label>
    {error && <p role="alert">{error}</p>}
    <p className="text-[var(--ink-secondary)]">Existing sessions keep their provider. Other providers receive text only, including your question, recent conversation and written context. Gemini transcription requires separate consent. Mock questions, follow-ups and scoring use the selected model.</p>
    <div className="border-t border-[var(--border)] pt-3 font-medium">Additional API keys</div>
    <div className="flex flex-wrap gap-2">{ids.map(id=><button key={id} className={button+' aria-pressed:ring-2'} aria-pressed={tab===id} onClick={()=>setTab(id)}>{providers[id].label}</button>)}</div>
    {tab==='openrouter' && <p>Use an OpenRouter key. OpenRouter forwards prompts to a model host. Text only. Free model availability and limits vary.</p>}
    <label className="flex flex-col gap-1">Model to activate when saving this key
      <select className={field} value={target} onChange={e=>setDraftModels({...draftModels,[tab]:e.target.value})}>
        {providers[tab].models.map(m=><option key={m}>{m}</option>)}
      </select>
    </label>
    <p>Save or replace to use {providers[tab].label} · {target} for new Live and Mock sessions.</p>
    <KeyEditor activate={()=>select(valueFor(tab,target))} key={tab} provider={tab} secure={secure} listed={catalog[tab]} setListed={models=>setCatalog(old=>({...old,[tab]:models}))}/>
    <p className="text-[var(--ink-secondary)]">Keys are encrypted on this device. Removing a key never switches providers.</p>
  </div>;
}

function KeyEditor({activate,provider,secure,listed,setListed}:{activate:()=>Promise<void>;provider:Provider;secure:boolean;listed?:string[];setListed:(models?:string[])=>void}) {
  const {label}=providers[provider];
  const [draft,setDraft] = useState('');
  const [configured,setConfigured] = useState(false);
  const [message,setMessage] = useState('');
  const [visible,setVisible]=useState('');
  const generation=useRef(0);
  function hide() {
    generation.current++;
    setVisible('');
  }
  useEffect(()=>{
    window.addEventListener('blur',hide);
    document.addEventListener('visibilitychange',hide);
    return ()=>{
      generation.current++;
      window.removeEventListener('blur',hide);
      document.removeEventListener('visibilitychange',hide);
    };
  },[]);
  useEffect(()=>{
    if (!visible) return;
    const timer=window.setTimeout(hide,15000);
    return ()=>window.clearTimeout(timer);
  },[visible]);
  async function accessSaved(action:'showSaved'|'copySaved') {
    if (!window.larkDesktop || provider!=='nvidia') return;
    const current=++generation.current;
    setBusy(true);
    setMessage('');
    try {
      const result=await window.larkDesktop.hosted({provider,action});
      if (generation.current!==current || !document.hasFocus()) return;
      if (result.error) setMessage(result.error);
      else if (result.copied) setMessage('NVIDIA key copied to the system clipboard.');
      else if (result.savedValue) setVisible(result.savedValue);
    } catch { setMessage('Unable to access the saved key. Try again.'); }
    finally { setBusy(false); }
  }
  const [busy,setBusy] = useState(false);
  async function manage(action: 'status'|'list'|'save'|'remove') {
    if (!window.larkDesktop?.hosted) return;
    hide();
    setBusy(true);
    setMessage('');
    try {
      const response = await window.larkDesktop.hosted({
        provider,action,id:crypto.randomUUID(),value:action==='save'?draft.trim():'',
      });
      if (response.error) { setMessage(response.error); return; }
      if (action==='list') {
        setListed(response.models || []);
        setMessage('Catalog checked. Listing does not guarantee inference access or quota.');
      } else {
        setConfigured(!!response.configured);
        if (action!=='status') setListed(undefined);
        setDraft('');
        if (action==='save') await activate();
        if (action==='remove') setMessage('Key removed. '+label+' sessions will require a new key.');
      }
    } catch { setMessage('Secure storage unavailable. Retry in the desktop app.'); }
    finally { setBusy(false); }
  }
  useEffect(()=>{void manage('status');},[]);
  return <div className="space-y-3 text-[13px]">
    <div className="flex items-center justify-between"><strong>{label} API key</strong>
      <span>{configured?'Saved · ••••••••':'No key saved'}</span>
    </div>
    {configured && provider==='nvidia' && <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <input readOnly aria-label="Saved NVIDIA key" className={field+' flex-1 min-w-0 font-mono'} autoComplete="off" spellCheck={false}
          type={visible?'text':'password'} value={visible || '••••••••'}/>
        <button type="button" className={button} disabled={busy||!secure} onClick={()=>visible?hide():void accessSaved('showSaved')}>{visible?'Hide':'Show'}</button>
        <button type="button" className={button} disabled={busy||!secure} onClick={()=>void accessSaved('copySaved')}>Copy</button>
      </div>
      <p className="text-xs text-[var(--ink-secondary)]">Hides after 15 seconds or when you leave the window. Copy puts the saved key on your system clipboard.</p>
    </div>}
    <div className="flex flex-wrap gap-2">
      <input className={field+' min-w-0 flex-1'} aria-label={label+' API key'} type="password" autoComplete="off" value={draft}
        placeholder={configured?'Enter replacement key':'Enter API key'} onChange={e=>setDraft(e.target.value)} disabled={busy||!secure}/>
      <button className={button} disabled={busy||!secure||!draft.trim()} onClick={()=>void manage('save')}>{configured?'Replace key':'Save key'}</button>
      <button className={button} disabled={busy||!configured} onClick={()=>void manage('remove')}>Remove {label} key</button>
    </div>
    {configured && <button className={button+' mr-2'} disabled={busy||!secure} onClick={()=>void activate()}>Use saved key for Live and Mock</button>}
    <button className={button} disabled={busy||!configured||!secure} onClick={()=>void manage('list')}>Check {label} models</button>
    {listed && <p>Listed supported models · {listed.join(', ') || 'None'}</p>}
    <p role="status"  className="text-[var(--ink-secondary)]">{!secure?'Unlock secure storage to save credentials.':busy?'Checking…':message||'Supported text models shown. Availability unchecked.'}</p>
  </div>;
}
