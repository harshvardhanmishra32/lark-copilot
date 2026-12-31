// QA-only adapter. Feed Lark's real system PCM to Apple Speech and stream Apple Foundation Models into its overlay.
// No network, no real key, no stored audio. Run once per synthetic question with an isolated profile.
const {_electron}=require('playwright'),fs=require('node:fs'),{spawn}=require('node:child_process')
const questions=['How does a database index speed up read queries?', 'What is the time complexity of binary search on a sorted array?', 'How does a database index affect write performance?', 'How does a stack differ from a queue?', 'Why should you use a transaction when transferring money between two accounts?', 'What is the difference between a process and a thread?', 'How does TCP differ from UDP?', 'What is a cache miss?', 'Why can adding more indexes slow down inserts?', 'What is the average lookup time in a hash table?', 'What is the purpose of a mutex?', 'Why do we use a foreign key in a relational database?', 'How does a cache hit reduce latency?', 'What is a race condition in concurrent programming?']
const normalize=s=>s.replace(/[^a-z0-9]/gi,'').toLowerCase()
async function run(){
 const q=questions[Number(process.argv[3]||0)]
 if(!q)throw Error()
 const profile=fs.mkdtempSync('/private/tmp/lark-local-speech-')
 let app,worker
 try {
 app=await _electron.launch({executablePath:'/Applications/Lark Copilot.app/Contents/MacOS/Lark Copilot',args:['--user-data-dir='+profile,'--use-mock-keychain','--host-resolver-rules=MAP * ~NOTFOUND'],env:{HOME:process.env.HOME,PATH:process.env.PATH,TMPDIR:process.env.TMPDIR}})
 if(!await app.evaluate(({app},dir)=>app.getPath('userData')===dir,profile))throw Error()
 const p=await app.firstWindow()
 await p.waitForFunction(()=>!!window.larkDesktop)
 const cmd=async(type,args)=>{if(!(await p.evaluate(c=>window.larkDesktop.sendCommand(c),{type,...args})).ok)throw Error()}
 const t={};let final='',answer='',raw='',frames=0,active=false,asked=false
 await p.exposeFunction('feedPCM',pcm=>{if(active&&!asked){worker.stdin.write(pcm+'\n');frames++}})
 await p.exposeFunction('askApple',text=>{
   if(asked||!final||!text.includes(final.replace(/[?!.]$/,'')))return false
   t.request=Date.now();asked=true
   worker.stdin.write('question:'+final.replace(/[\r\n]/g,' ')+'\n')
   return true
 })
 await p.evaluate(()=>{
  window.WebSocket=class {
    constructor(){window.sock=this;setTimeout(()=>this.onopen({}),0)}
    close(){}
    receive(data){this.onmessage({data:JSON.stringify(data)})}
    send(raw){
      const msg=JSON.parse(raw)
      if(msg.setup)setTimeout(()=>{this.receive({setupComplete:{}});window.connected=true},1)
      const pcm=msg.realtimeInput?.audio?.data
      if(pcm)window.feedPCM(pcm)
    }
  }
  window.fetch=async(url,opts)=>{
    const req=new Request(url,opts)
    if(!req.url.includes('/interactions'))throw Error('Offline only')
    const prompt=JSON.stringify((await req.json()).input)
    const stream=new ReadableStream({start(c){
      const send=e=>c.enqueue(new TextEncoder().encode('data: '+JSON.stringify(e)+'\n\n'))
      send({event_type:'interaction.created',interaction:{id:'local-test',status:'in_progress'}})
      window.pushText=text=>send({event_type:'step.delta',delta:{type:'text',text}})
      window.finishText=()=>{send({event_type:'interaction.completed',interaction:{id:'local-test',status:'completed'}});c.close()}
    }})
    if(!await window.askApple(prompt))throw Error('Missing final question')
    return new Response(stream,{headers:{'Content-Type':'text/event-stream'}})
  }
  window.timing={}
  window.larkDesktop.onSnapshot(s=>{
    if(s.audio.mic!=='off')timing.micUnexpected=true
    if(s.live.queuedQuestions.length)timing.queue??=Date.now()
    if(s.live.qaList.length){timing.done??=Date.now();timing.auto=s.live.qaList[0].source==='auto-speech';timing.ok=!s.live.qaList[0].error}
  })
 })
 await cmd('settings:update',{patch:{geminiApiKey:'offline-fixture',speechEngine:'gemini-live',useDecisionModel:false,autoDetectQuestions:true,saveTranscript:false,saveAnswerHistory:false}})
 await cmd('session:create',{activateNow:true,config:{company:'Synthetic QA',position:'Software Engineer',jobDescription:'',interviewLanguage:'en-US',answerLanguage:'en-US',simpleLanguage:true,customInstructions:'Answer in one short sentence.',documentIds:[],additionalNotes:'',model:'gemini-3.5-flash-lite',answerMode:'short',autoAnswer:true,saveTranscript:false,defaultSystemAudio:false,defaultMic:false}})
 await cmd('overlay:set',{patch:{isOpen:true,showAnswers:true,isCollapsed:false}})
 const o=app.windows().find(w=>w!==p)||await app.waitForEvent('window')
 await o.evaluate(()=>{
  window.observed=[]
  new MutationObserver(()=>{
    const el=document.querySelector('[aria-label="AI answer panel"]')
    if(el?.getClientRects().length)window.observed.push([Date.now(),el.innerText])
  }).observe(document.body,{subtree:true,childList:true,characterData:true})
 })
 worker=spawn(process.argv[2],[],{stdio:['pipe','pipe','ignore']})
 worker.stdin.on('error',()=>{})
 let ready=false
 const reader=require('node:readline').createInterface({input:worker.stdout})
 const consume=(async()=>{
 for await(const line of reader){
   const [kind,text]=JSON.parse(line)
   if(kind==='raw')raw=text
   if(kind==='ready')ready=true
   if((kind==='partial'||kind==='final')&&!asked&&text.trim()){
     if(kind==='final'){final=text.trim();t.final=Date.now()}else t.partial??=Date.now()
     await p.evaluate(({text,kind})=>window.sock.receive({serverContent:{inputTranscription:{text,finished:kind==='final'}}}),{text,kind})
   }
   if(kind==='answer'&&text.length>answer.length){
     if(!text.startsWith(answer))throw Error('revised')
     t.token??=Date.now()
     await p.evaluate(delta=>window.pushText(delta),text.slice(answer.length))
     answer=text
   }
   if(kind==='done'){await p.evaluate(()=>window.finishText());break}
 }
 })().catch(()=>{t.workerError=true})
 const sleep=ms=>new Promise(r=>setTimeout(r,ms))
 for(let i=0;i<200&&!ready;i++)await sleep(50)
 if(!ready)throw Error('offline engine unavailable')
 const toggle=()=>cmd('live:request',{action:'toggleSystemAudio'})
 await toggle()
 await p.waitForFunction(()=>window.connected,null,{timeout:6000})
 await sleep(500)
 active=true
 await new Promise(resolve=>spawn('/usr/bin/say',['-r','163',q],{stdio:'ignore'}).once('exit',resolve))
 const end=Date.now()
 for(let i=0;i<100&&!final;i++)await sleep(50)
 active=false
 await toggle()
 if(final)await p.waitForFunction(()=>timing.done,null,{timeout:12000}).catch(()=>{})
 await sleep(300)
 const timing=await p.evaluate(()=>window.timing)
 const seen=await o.evaluate(()=>window.observed)
 const match=normalize(answer)
 if(match){
  t.visible=seen.find(([ts,s])=>ts>=t.token&&normalize(s).includes(match.slice(0,14)))?.[0]
  t.complete=seen.find(([ts,s])=>ts>=t.token&&normalize(s).includes(match))?.[0]
 }
 const result={...t,...timing,frames,exact:normalize(final)===normalize(q),model:'Apple on-device',q}
 for(const k in result)if(result[k]>1e12)result[k]-=end
 const words=q.toLowerCase().match(/[a-z]+/g)
 if(result.exact||words.filter(x=>normalize(final).includes(x)).length>=words.length-2){
    result.answer=answer;result.transcript=final;result.raw=raw
 }
 console.log(JSON.stringify(result))
 if(!timing.ok||!timing.auto||!t.complete||timing.micUnexpected)process.exitCode=1
 await cmd('session:end',{})
 }finally{worker?.kill();await app?.close();fs.rmSync(profile,{recursive:true,force:true})}
}
run().catch(e=>{console.error(e.name,e.stack?.match(/apple-loopback-check.cjs:\d+/)?.[0]);process.exitCode=1})
