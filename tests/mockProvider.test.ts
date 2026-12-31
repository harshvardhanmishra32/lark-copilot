import {afterEach,expect,it,vi} from 'vitest';
import {interviewScore,interviewTurn} from '../src/services/mockProvider';
const selected={provider:'nvidia',model:'meta/llama-3.3-70b-instruct'} as const;
const base={apiKey:'',model:'gemini-4-hydrogen',systemInstruction:'Interview',prompt:'Next question'} as const;
const config={company:'',difficulty:'senior',interviewType:'mixed',role:'Engineer',questionCount:3} as const;
afterEach(()=>vi.unstubAllGlobals());
it('keeps the hosted interview context and never invokes Gemini on failure',async()=>{
 const hosted=vi.fn().mockResolvedValue({error:'NVIDIA HTTP 429'});
 vi.stubGlobal('window',{larkDesktop:{hosted}});
 await expect(interviewTurn(selected,base,'Question one')).rejects.toThrow(/429/);
 expect(hosted).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({...selected,action:'mock',prompt:'Question one\n\nNext question'}));
});
it('does not substitute a Gemini score when the selected model sends invalid JSON',async()=>{
 const hosted=vi.fn().mockResolvedValue({text:'I cannot score this.'});
 vi.stubGlobal('window',{larkDesktop:{hosted}});
 await expect(interviewScore(selected,{...base,config,question:'Why?',answer:'Because'})).rejects.toThrow(/valid score/);
 expect(hosted).toHaveBeenCalledOnce();
});
it('cancels the correct mock request and discards a late answer',async()=>{
 const controller=new AbortController();
 const hosted=vi.fn().mockResolvedValue({text:'late'});
 vi.stubGlobal('window',{larkDesktop:{hosted}});
 const result=interviewTurn(selected,{...base,signal:controller.signal});
 controller.abort();
 await expect(result).rejects.toMatchObject({name:'AbortError'});
 expect(hosted.mock.calls[1][0]).toEqual({action:'cancel',provider:selected.provider,id:hosted.mock.calls[0][0].id});
});
