export const providers = {
  nvidia: {label:'NVIDIA', endpoint:'https://integrate.api.nvidia.com/v1/', models:[
    'meta/llama-3.1-8b-instruct','meta/llama-3.3-70b-instruct','qwen/qwen2.5-coder-32b-instruct']},
  openrouter: {label:'OpenRouter', endpoint:'https://openrouter.ai/api/v1/', models:['nvidia/nemotron-3.5-lightning:free','nvidia/nemotron-3.5-super-vl:free']},
  openai: {label:'OpenAI', endpoint:'https://api.openai.com/v1/', models:['gpt-4.1-mini','gpt-4.1-nano','gpt-4o-mini']},
  anthropic: {label:'Anthropic', endpoint:'https://api.anthropic.com/v1/', models:['claude-sonnet-4-6','claude-haiku-4-5-20251001']},
  xai: {label:'Grok (xAI)', endpoint:'https://api.x.ai/v1/', models:['grok-4.7']},
  groq: {label:'Groq', endpoint:'https://api.groq.com/openai/v1/', models:['llama-3.1-8b-instant','llama-3.3-70b-versatile']},
};
export type Provider = keyof typeof providers;
export const ids = Object.keys(providers) as Provider[];
export type Choice = {provider:Provider;model:string};
export function validChoice(value:unknown): value is Choice {
  const c = value as Choice;
  return !!c && ids.includes(c.provider) && providers[c.provider].models.includes(c.model);
}
export function choice(config?: {externalAnswer?:Choice;nvidiaModel?:string}|null):Choice|undefined {
  return config?.externalAnswer ?? (config?.nvidiaModel ? {provider:'nvidia',model:config.nvidiaModel} : undefined);
}
export function label(config:Parameters<typeof choice>[0]) {
  const c=choice(config);
  return c ? (providers[c.provider]?.label || 'Unavailable')+' · '+c.model : undefined;
}

export function defaultChoice(settings:{defaultExternalAnswer?:Choice|null;defaultNvidiaModel?:string}) {
  return choice({externalAnswer:settings.defaultExternalAnswer ?? undefined,nvidiaModel:settings.defaultNvidiaModel});
}
