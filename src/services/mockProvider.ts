import {providers,type Choice} from '../../electron/providers';
import {buildRubricScoringPrompt} from '../shared/promptBuilder';
import {generateMockTurn,scoreMockAnswer,parseRubricJson,type GenerateMockTurnParams,type ScoreMockAnswerParams} from './geminiService';

async function request(selected:Choice,system:string,prompt:string,signal?:AbortSignal) {
  const bridge=window.larkDesktop;
  if (!bridge?.hosted) throw Error('Open Lark desktop to use this provider.');
  const id=crypto.randomUUID();
  const abort=()=>{void bridge.hosted({provider:selected.provider,action:'cancel',id});};
  signal?.throwIfAborted();
  signal?.addEventListener('abort',abort,{once:true});
  try {
    const result=await bridge.hosted({...selected,action:'mock',id,system,prompt});
    signal?.throwIfAborted();
    if (!result.text?.trim()) throw Error(result.error || 'Empty interview response. Retry.');
    return result.text;
  } finally { signal?.removeEventListener('abort',abort); }
}

export async function interviewTurn(selected:Choice|undefined,params:GenerateMockTurnParams,history=''):ReturnType<typeof generateMockTurn> {
  if (!selected) return generateMockTurn(params);
  const prompt=history ? history+'\n\n'+params.prompt : params.prompt;
  return {text:await request(selected,params.systemInstruction,prompt,params.signal)};
}

export async function interviewScore(selected:Choice|undefined,params:ScoreMockAnswerParams):ReturnType<typeof scoreMockAnswer> {
  if (!selected) return scoreMockAnswer(params);
  const result=await request(selected,'Evaluate the answer. Return only the requested JSON rubric.',
    buildRubricScoringPrompt(params.question,params.answer,params.config),params.signal);
  const rubric=parseRubricJson(result);
  if (!rubric) throw Error('The selected model did not return a valid score.');
  return {...rubric,scoredWith:providers[selected.provider].label+' · '+selected.model};
}
