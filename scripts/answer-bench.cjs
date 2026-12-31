const {_electron}=require('playwright'),fs=require('node:fs'),assert=require('node:assert/strict')
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const pcm=process.argv.includes('pcm')
const speech='How would you handle a database outage during a product launch?'
const cases=process.argv.includes('queue')?[['queue','What would you monitor after rolling back the release',220,750]]:pcm?[['noisy-duplex',speech,400,900]]:[
 ['direct','How would you diagnose a sudden spike in checkout latency',180,850],
 ['split','When migrating a large payments database without downtime,| how would you roll back a failed deployment',350,1200],
 ['decision-stall','What tradeoffs would you make when designing a distributed rate limiter',450,3000],
 ['ambiguous','Describe a time you had to resolve an engineering disagreement',260,650],
 ['throttle','How would you prevent duplicate payment requests',220,300],
 ['provider-stall','How would you tune memory usage in a production service',210,200]]
async function run(){
const profile=fs.mkdtempSync('/private/tmp/lark-bench-')
const app=await _electron.launch({executablePath:process.argv[2],env:{HOME:process.env.HOME,PATH:process.env.PATH,TMPDIR:process.env.TMPDIR},args:['--use-mock-keychain','--user-data-dir='+profile,'--host-resolver-rules=MAP * ~NOTFOUND']})
try{
const p=await app.firstWindow()
await p.getByText('Home',{exact:true}).first().waitFor()
const cmd=async(type,args={})=>assert.ok((await p.evaluate(c=>window.larkDesktop.sendCommand(c),{type,...args})).ok)
await cmd('overlay:set',{patch:{isOpen:true,showAnswers:true,isCollapsed:false}})
const o=app.windows().find(x=>x!==p)||await app.waitForEvent('window')
await o.getByLabel('Collapse overlay to pill').waitFor()
await o.evaluate(()=>{
window.seen={}
new MutationObserver(()=>{
const el=document.querySelector('[aria-label="AI answer panel"]')
if(!el?.getClientRects().length)return
for(const m of el.innerText.matchAll(/(First|Done)\d+Z/g))window.seen[m[0]]??=Date.now()
}).observe(document.body,{childList:true,subtree:true,characterData:true})
})
if(pcm){
 const wav=profile+'/prompt.wav'
 require('node:child_process').execFileSync('/usr/bin/say',['-r','190','-o',wav,'--data-format=LEI16@22050',speech])
 await p.evaluate(async data=>{
 window.ac=new AudioContext();await ac.resume()
 window.voice=await ac.decodeAudioData(Uint8Array.from(atob(data),c=>c.charCodeAt(0)).buffer)
 window.out=ac.createMediaStreamDestination();window.mic=ac.createMediaStreamDestination()
 window.sockets=[]
 window.WebSocket=class{
 constructor(){this.index=sockets.push(this)-1;setTimeout(()=>this.onopen({}),0)}
 close(){}
 receive(data){this.onmessage({data:JSON.stringify(data)})}
 send(raw){
 const msg=JSON.parse(raw)
 if(msg.setup){setTimeout(()=>this.receive({setupComplete:{}}),5);return}
 const audio=msg.realtimeInput?.audio?.data
 if(!audio||!window.b)return
 const b=window.b
 if(this.index){b.micFrames++;return}
 b.frames++
 if(!b.end||b.capture)return
 const bytes=Uint8Array.from(atob(audio),c=>c.charCodeAt(0))
 const pcm=new Int16Array(bytes.buffer)
 if(pcm.some(v=>Math.abs(v)>500))return
 b.capture=Date.now()
 setTimeout(()=>{b.final=Date.now();this.receive({serverContent:{inputTranscription:{text:b.prompt,finished:true}}})},b.delay)
 }
 }
 },fs.readFileSync(wav).toString('base64'))
}
await p.evaluate(pcm=>{
window.larkDesktop.onSnapshot(s=>{
const b=window.b
if(!b)return
if(s.live.queuedQuestions.length)b.queued??=Date.now()
if(b.kind==='queue'&&s.live.qaList.length>0)b.priorDone??=Date.now()
if(s.live.streaming?.answer&&s.live.qaList.length===b.n)b.stream??=Date.now()
if(s.live.qaList.length>b.n){b.done??=Date.now();b.failed=!!s.live.qaList.at(-1).error}
})
if(pcm){
 navigator.mediaDevices.getDisplayMedia=async()=>out.stream
 navigator.mediaDevices.getUserMedia=async()=>mic.stream
}else navigator.mediaDevices.getUserMedia=async()=>{window.ac=new AudioContext();window.out=ac.createMediaStreamDestination();return out.stream}
window.SpeechRecognition=class{start(){window.rec=this;this.onstart()}stop(){}abort(){}}
window.fetch=async(url,opts)=>{
const req=new Request(url,opts),b=window.b
if(req.url.includes('decisions')){
 b.decision=Date.now()
 await new Promise(r=>setTimeout(r,b.lat))
 return Response.json({answers:{is_interview_question:{type:'noul',noul:.98}}})
}
b.request??=Date.now();b.calls++
if(b.kind==='throttle')return Response.json({error:{message:'rate limit',code:429}},{status:429})
if(b.kind==='provider-stall')await new Promise((resolve,reject)=>{let t=setTimeout(resolve,14000);req.signal.addEventListener('abort',()=>{clearTimeout(t);reject(new DOMException('aborted','AbortError'))})})
const body=new ReadableStream({async start(c){
const send=e=>c.enqueue(new TextEncoder().encode('data: '+JSON.stringify(e)+'\n\n'))
send({event_type:'interaction.created',interaction:{id:'mock'+b.id,status:'in_progress'}})
await new Promise(r=>setTimeout(r,300));b.token=Date.now()
send({event_type:'step.delta',delta:{type:'text',text:'First'+b.id+'Z '}})
await new Promise(r=>setTimeout(r,b.kind==='prior'?2900:420))
send({event_type:'step.delta',delta:{type:'text',text:'Done'+b.id+'Z'}})
send({event_type:'interaction.completed',interaction:{id:'mock'+b.id,status:'completed'}});c.close()
}})
return new Response(body,{headers:{'Content-Type':'text/event-stream'}})
}
},pcm)
await cmd('settings:update',{patch:{geminiApiKey:'synthetic-fixture',speechEngine:pcm?'gemini-live':'web-speech',autoAnswerFromMic:!pcm,useDecisionModel:true,autoDetectQuestions:true}})
const config={company:'QA',position:'Test',jobDescription:'',interviewLanguage:'en-US',answerLanguage:'en-US',simpleLanguage:true,customInstructions:'',documentIds:[],additionalNotes:'',model:'gemini-4-hydrogen',answerMode:'short',autoAnswer:true,saveTranscript:false,defaultSystemAudio:false,defaultMic:false}
await cmd('session:create',{config,activateNow:true})
if(pcm){
 await cmd('live:request',{action:'toggleSystemAudio'})
 await p.waitForFunction(()=>sockets.length===1,null,{timeout:4000})
 await sleep(350)
}
await cmd('live:request',{action:'toggleMic'})
await p.waitForFunction(pcm=>pcm?sockets.length===2:!!window.rec,pcm,{timeout:5000})
let id=0
for(let round=0;round<Number(process.argv[3]||4);round++)for(const [kind,prompt,delay,lat] of cases){
if(round&&kind==='provider-stall')continue
await cmd('answers:clear');await cmd('transcript:clear');await sleep(120)
await p.evaluate(async({kind,prompt,delay,lat,id})=>{
if(kind==='queue'){
 window.b={id:100+id,kind:'prior',calls:0,n:0}
 await window.larkDesktop.sendCommand({type:'live:request',action:'chatSubmit',payload:{text:'How did you decide when to roll back?'}})
 for(let i=0;i<100&&!window.b.request;i++)await new Promise(r=>setTimeout(r,10))
 if(!window.b.request)throw Error('initial request missing')
}
const b=window.b={id,kind,lat,n:kind==='queue'?1:0,calls:0}
if(kind==='noisy-duplex'){
 Object.assign(b,{frames:0,micFrames:0,prompt,delay})
 const source=ac.createBufferSource();source.buffer=voice;source.connect(out)
 const echo=ac.createGain();echo.gain.value=.15;source.connect(echo).connect(mic)
 const noise=ac.createBufferSource();noise.buffer=ac.createBuffer(1,ac.sampleRate,ac.sampleRate)
 let seed=71;const samples=noise.buffer.getChannelData(0)
 for(let i=0;i<samples.length;i++){seed=seed*16807%2147483647;samples[i]=(seed/2147483647-.5)*.012}
 noise.loop=true;noise.connect(out);noise.start()
 await new Promise(r=>{source.onended=r;source.start()})
 b.end=Date.now();noise.stop()
 return
}
const say=(transcript,isFinal)=>rec.onresult({resultIndex:0,results:[{0:{transcript},isFinal}]})
const parts=prompt.split('|')
if(parts.length===2)say(parts[0],true)
const tone=ac.createOscillator(),gain=ac.createGain();gain.gain.value=.15;tone.connect(gain).connect(out)
await ac.resume();tone.start();say(parts.at(-1),false)
await new Promise(r=>setTimeout(r,240))
tone.stop();b.end=Date.now()
await new Promise(r=>setTimeout(r,delay))
b.final=Date.now();say(parts.at(-1)+(kind==='ambiguous'?'.':'?'),true)
},{kind,prompt,delay,lat,id:++id})
await p.waitForFunction(()=>window.b.done,null,{timeout:kind==='provider-stall'?21000:8500}).catch(()=>{})
await sleep(100)
const b=await p.evaluate(()=>window.b),seen=await o.evaluate(()=>window.seen)
const row={kind,id,calls:b.calls,failed:b.failed??true}
for(const [k,v] of Object.entries({...b,visible:seen['First'+id+'Z'],complete:seen['Done'+id+'Z']}))if(v>1e12)row[k]=v-b.end
console.log(JSON.stringify(row))
if(kind==='queue')assert.ok(b.queued&&b.queued<b.priorDone&&b.request>=b.priorDone&&b.calls===1)
if(pcm){assert.ok(b.frames>10&&b.micFrames>10&&b.capture&&b.calls===1)}
if(!b.done)throw Error('missing terminal state')
if(process.argv[4]==="verify"){
 assert.equal(b.calls,1)
 assert.equal(b.failed,['throttle','provider-stall'].includes(kind))
 if(!b.failed)assert.ok(row.visible&&row.complete&&row.visible<row.complete)
 if(kind==='split')assert.ok(await p.evaluate(()=>window.larkDesktop.getSnapshot().then(s=>s.live.qaList[0].question.includes('migrating')&&s.live.qaList[0].question.includes('roll back'))))
}
}
}finally{await app.close();fs.rmSync(profile,{recursive:true,force:true})}}
run().catch(e=>{console.error(e.name,e.stack?.match(/answer-bench.cjs:\d+/)?.[0]);process.exitCode=1})
