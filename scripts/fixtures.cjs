const {_electron}=require('playwright'),fs=require('node:fs'),assert=require('node:assert/strict')
async function main(){
 const profile=fs.mkdtempSync(require('path').join(require('os').tmpdir(),'fixture-lark-'))
 const app=await _electron.launch({executablePath:process.argv[2]||require('electron'),args:[...(process.argv[2]?[]:['.']),'--use-mock-keychain','--user-data-dir='+profile],timeout:60000})
 try{
 const p=await app.firstWindow();p.setDefaultTimeout(7000)
 await p.getByText('Home',{exact:true}).first().waitFor()
 const cmd=async(type,args={})=>{let r=await p.evaluate(c=>window.larkDesktop.sendCommand(c),{type,...args});assert.ok(r.ok,r.error)}
 const snap=()=>p.evaluate(()=>window.larkDesktop.getSnapshot())
 assert.equal((await snap()).app.sessions.length,0)
 const wait=async(fn,msg)=>{for(let i=0;i<120;i++){if(fn(await snap()))return;await new Promise(r=>setTimeout(r,65))}const s=await snap();throw Error(msg+' '+JSON.stringify([s.live.lastError,s.live.qaList.map(q=>q.error),s.audio.mic,s.live.queuedQuestions.length]))}
 await app.evaluate(({ipcMain})=>{
 ipcMain.removeHandler('desktop:capture-screenshot')
 ipcMain.handle('desktop:capture-screenshot',()=>({base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZIOsAAAAASUVORK5CYII=',mimeType:'image/png'}))
 })
 const requests=[];let delay=50,fail=false
 await p.exposeFunction('qaResponse',async data=>{
 const n=requests.push(data)
 if(fail) return 'data: '+JSON.stringify({event_type:'error',error:{message:'failed fixture',code:400}})+'\n\n'
 const events=[{event_type:'interaction.created',interaction:{id:'i'+n,status:'in_progress'}},{event_type:'step.delta',delta:{type:'text',text:'Fixture answer '+n}},{event_type:'interaction.completed',interaction:{id:'i'+n,status:'completed'}}]
 await new Promise(r=>setTimeout(r,delay))
 return events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join('')
 })
 await p.evaluate(()=>{
 window.fetch=async(url,opts)=>{
 const req=new Request(url,opts)
 const body=await window.qaResponse(await req.json())
 return new Response(body,{status:200,headers:{'Content-Type':'text/event-stream'}})
 }
 navigator.mediaDevices.getUserMedia=async()=>{window.ac=new AudioContext();const out=ac.createMediaStreamDestination();window.fakeTrack=out.stream.getAudioTracks()[0];return out.stream}
 window.SpeechRecognition=class{start(){window.rec=this;this.onstart()}stop(){}abort(){}}
 })
 await cmd('settings:update',{patch:{geminiApiKey:'synthetic-fixture',speechEngine:'web-speech',autoAnswerFromMic:true,useDecisionModel:false,autoDetectQuestions:true}})
 const config={company:'QA',position:'Test',jobDescription:'',interviewLanguage:'en-US',answerLanguage:'en-US',simpleLanguage:true,customInstructions:'',documentIds:[],additionalNotes:'',model:'gemini-4-hydrogen',answerMode:'short',autoAnswer:true,saveTranscript:false,defaultSystemAudio:false,defaultMic:false}
 await cmd('session:create',{config,activateNow:true})
 const act=(action,text)=>cmd('live:request',{action,payload:{text}})
 await act('toggleMic')
 await p.waitForFunction(()=>!!window.rec)
 const say=(text,isFinal)=>p.evaluate(([transcript,isFinal])=>rec.onresult({resultIndex:0,results:[{0:{transcript},isFinal}]}),[text,isFinal])
 await say('What is',false);await wait(s=>!!s.live.interimMic,'partial')
 await say('What is database indexing?',true)
 const done=async n=>{await wait(s=>s.live.qaList.length===n,'answer '+n);const q=(await snap()).live.qaList.at(-1);console.log("requests",requests.length);assert.equal(q.answer,'Fixture answer '+n,q.error);console.log(n,q.source,q.firstTokenMs,q.durationMs)}
 await done(1);await act('chatSubmit','Can you explain that more simply?');await done(2)
 assert.equal(requests[1].previous_interaction_id,'i1')
 await act('analyzeScreen');await done(3);assert.ok(requests[2].input.some(x=>x.type==='image'))
 await act('aiAnswer');await done(4)
 delay=850;await act('chatSubmit','Cancel this');await wait(s=>s.live.streaming,'stream')
 await act('cancelGeneration');await new Promise(r=>setTimeout(r,1200))
 assert.equal((await snap()).live.qaList.length,4)
 delay=150;fail=true
 await act('chatSubmit','Try again');await wait(s=>!!s.live.qaList.at(-1)?.error,'provider error')
 fail=false;await act('retryLast');await wait(s=>s.live.qaList.length===6,'retry')
 assert.ok((await snap()).live.qaList.at(-1).answer.includes('Fixture'))
 await Promise.all([act('analyzeScreen'),act('analyzeScreen')]);await wait(s=>s.live.qaList.length===7,'double screen')
 await act('analyzeScreen');await wait(s=>s.live.qaList.length===8,'next screen')
 assert.equal(requests.filter(x=>Array.isArray(x.input)&&x.input.some(y=>y.type==='image')).length,3)
 await p.getByText('Live',{exact:true}).first().click()
 await p.getByRole('button',{name:'AI Answer',exact:true}).evaluate(button=>{
  button.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,metaKey:true,key:'Enter',code:'Enter'}))
  button.click()
 })
 console.log('synthetic Cmd+Enter plus AI Answer click')
 await wait(s=>s.live.qaList.length===9,'double manual')
 await new Promise(r=>setTimeout(r,350));assert.equal((await snap()).live.qaList.length,9)
 console.log('PASS provider error retry and rapid manual and screen triggers')
 delay=2200;await act('chatSubmit','Long task');await wait(s=>s.live.streaming,'pending')
 await p.getByText('History',{exact:true}).first().click()
 await say('How would you optimize a database query?',true)
 await wait(s=>s.live.queuedQuestions.length===1,'follow-up queued')
 delay=100;await wait(s=>s.live.qaList.length===11,'follow-up committed')
 assert.equal((await snap()).live.qaList.at(-1).source,'auto-speech')
 console.log('PASS history navigation and follow-up while streaming')
 delay=600;await act('chatSubmit','End now');await wait(s=>s.live.streaming,'pending at end')
 await cmd('session:end');await p.waitForFunction(()=>fakeTrack.readyState==='ended')
 await new Promise(r=>setTimeout(r,800))
 assert.equal((await snap()).app.sessions[0].qaList.length,11)
 console.log('PASS simulated microphone, partial, automatic, follow-up, image, manual, cancel, cleanup')
 }finally{await app.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
