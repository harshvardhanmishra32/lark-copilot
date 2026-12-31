// Run only on an isolated, mocked profile. No external provider traffic.
const {_electron}=require('playwright'),fs=require('node:fs'),assert=require('node:assert/strict')
const cases={
 nvidia:['NVIDIA','meta/llama-3.3-70b-instruct','https://integrate.api.nvidia.com/v1/'],
 openrouter:['OpenRouter','nvidia/nemotron-3.5-lightning:free','https://openrouter.ai/api/v1/'],
 openai:['OpenAI','gpt-4.1-mini','https://api.openai.com/v1/'],
 xai:['Grok (xAI)','grok-4.7','https://api.x.ai/v1/'],
 groq:['Groq','llama-3.1-8b-instant','https://api.groq.com/openai/v1/'],
 anthropic:['Anthropic','claude-sonnet-4-6','https://api.anthropic.com/v1/']
}
async function run(provider){
 const [label,model,endpoint]=cases[provider]
 console.log(label)
 const profile=fs.mkdtempSync('/private/tmp/lark-provider-test-')
 const app=await _electron.launch({executablePath:process.argv[2],env:{HOME:process.env.HOME,PATH:process.env.PATH,TMPDIR:process.env.TMPDIR},args:['--use-mock-keychain','--user-data-dir='+profile,'--host-resolver-rules=MAP * ~NOTFOUND']})
 try{
 const p=await app.firstWindow()
 p.setDefaultTimeout(8000)
 const button=name=>p.getByRole('button',{name,exact:true}).first()
 await button('Home').waitFor()
 assert.ok(await app.evaluate(({app},profile)=>app.getPath('userData')===profile,profile))
 await app.evaluate((_,{provider,model,endpoint})=>{
 global.calls=[]
 global.fetch=async(url,opts)=>{
 const claude=provider==='anthropic'
 if(!url.startsWith(endpoint)||opts.redirect!=='error')throw Error()
 if(claude ? opts.headers['x-api-key']!=='mock-replacement'||!opts.headers['anthropic-version'] : opts.headers.Authorization!=='Bearer mock-replacement')throw Error()
 if(url.endsWith('/models'))return Response.json({data:[{id:model}]})
 const body=JSON.parse(opts.body)
 if(provider==='openrouter' && body.provider?.allow_fallbacks!==false)throw Error()
 if(url!==endpoint+(claude?'messages':'chat/completions') || (claude && (!body.system||!body.max_tokens||body.messages[0].role!=='user')))throw Error()
 global.calls.push({model:body.model,stream:body.stream,leaked:opts.body.includes('PRIVATE_DOCUMENT_MARKER')})
 const score=opts.body.includes('Evaluate this candidate interview answer')
 const first=score?JSON.stringify({overall:83,technicalDepth:85,clarity:85,structure:80,relevance:85,conciseness:80,strengths:['Mock strength'],improvements:['Mock improvement']}):'First test chunk'
 const last=score?' ':' complete'
 const stream=new ReadableStream({async start(c){
 const frame=data=>c.enqueue(new TextEncoder().encode('data: '+JSON.stringify(data)+'\n\n'))
 if(claude){
 frame({type:'content_block_delta',delta:{type:'text_delta',text:first}})
 await new Promise(r=>setTimeout(r,750))
 frame({type:'content_block_delta',delta:{type:'text_delta',text:last}})
 frame({type:'message_delta',delta:{stop_reason:'end_turn'}})
 frame({type:'message_stop'});c.close();return
 }
 frame({choices:[{delta:{content:first}}]})
 await new Promise(r=>setTimeout(r,750))
 frame({choices:[{delta:{content:last},finish_reason:'stop'}]})
 if(provider==='openrouter')frame({choices:[],usage:{completion_tokens_details:{reasoning_tokens:7}}})
 c.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));c.close()
 }})
 return new Response(stream,{headers:{'Content-Type':'text/event-stream'}})
 }
 },{provider,model,endpoint})
 await p.evaluate(()=>{window.otherCalls=0; window.fetch=()=>{window.otherCalls++;throw Error()}})
 const cmd=async(type,args={})=>{const ack=await p.evaluate(c=>window.larkDesktop.sendCommand(c),{type,...args});assert.ok(ack.ok)}
 const snap=()=>p.evaluate(()=>window.larkDesktop.getSnapshot())
 const until=async fn=>{for(let i=0;i<150;i++){const s=await snap();if(fn(s))return;await new Promise(r=>setTimeout(r,40))}throw Error('condition timed out')}
 await button('Settings').click();await button('AI').click()
 await button(label).click()
 const field=p.getByLabel(label+' API key',{exact:true})
 assert.equal(await field.getAttribute('type'),'password')
 await p.getByLabel('Model to activate when saving this key').selectOption(model)
 await field.fill('fake-test-value')
 await button('Save key').click()
 await button('Replace key').waitFor()
 await field.fill('mock-replacement')
 await button('Replace key').click()
 if(provider==='nvidia'){
   await app.evaluate(({clipboard,BrowserWindow})=>{
     clipboard.writeText=value=>{global.copyMatched=value==='mock-replacement'}
     BrowserWindow.getAllWindows().find(w=>w.isVisible())?.focus()
   })
   const saved=p.getByLabel('Saved NVIDIA key',{exact:true})
   const masked=async()=>assert.ok(await saved.evaluate(el=>el.type==='password' && el.value!=='mock-replacement'))
   await masked()
   await button('Show').click()
   await button('Hide').waitFor()
   assert.ok(await saved.evaluate(el=>el.type==='text' && el.value==='mock-replacement' && el.readOnly))
   await button('Hide').click()
   await masked()
   await button('Copy').click()
   await p.getByText(/key copied to the system clipboard/).waitFor()
   assert.ok(await app.evaluate(()=>global.copyMatched))
   await masked()
   await button('Show').click()
   await button('Hide').waitFor()
   await p.evaluate(()=>window.dispatchEvent(new Event('blur')))
   await button('Show').waitFor()
   await masked()
   await button('Show').click()
   await button('Hide').waitFor()
   await button('Show').waitFor({timeout:18000})
   await masked()
   console.log('PASS masked by default, reveal, hide, mock clipboard, blur and timer')
 }
 await button('Check '+label+' models').click()
 await p.getByText(/Catalog checked/).waitFor()
 const legacy=provider==='nvidia'
 const selector=p.getByLabel('Answer provider and model for new live sessions')
 assert.equal(await selector.inputValue(),legacy?model:provider+':'+model)
 await selector.selectOption('')
 await until(s=>!s.app.settings.defaultExternalAnswer && !s.app.settings.defaultNvidiaModel)
 await button('Use saved key for Live and Mock').click()
 await until(s=>legacy?s.app.settings.defaultNvidiaModel===model:s.app.settings.defaultExternalAnswer?.model===model)
 assert.ok(!JSON.stringify(await snap()).includes('mock-replacement'))
 assert.ok(!fs.readFileSync(profile+'/'+provider+'.enc').includes('mock-replacement'))
 await p.screenshot({path:'docs/qa-evidence/key-controls/'+provider+'.png'})
 console.log('PASS masked save, replacement, no secret in snapshot or disk plaintext, catalog and selection')
 await p.reload()
 await button('Home').waitFor()
 await p.evaluate(()=>{window.otherCalls=0;window.fetch=()=>{window.otherCalls++;throw Error()}})
 await button('Mock').click()
 await p.getByText('Questions, follow-ups and scoring · '+label+' · '+model,{exact:true}).waitFor()
 await button('Start mock').click()
 await p.getByText('First test chunk complete',{exact:true}).first().waitFor()
 await p.getByPlaceholder(/Type your answer/).fill('Indexes reduce the number of rows scanned, but increase write cost.')
 await button('Send answer').click()
 await p.getByText('Mock strength',{exact:true}).first().waitFor()
 await p.getByText('First test chunk complete',{exact:true}).nth(1).waitFor()
 assert.equal(await p.evaluate(()=>window.otherCalls),0)
 assert.deepEqual(await app.evaluate(()=>global.calls),Array(3).fill({model,stream:true,leaked:false}))
 await app.evaluate(()=>{global.calls=[]})
 console.log('PASS key activation, saved key reuse, reload, mock question, follow-up and scoring without Gemini')
 await button('Settings').click()
 await button('AI').click()
 await button(label).click()
 await cmd('document:upsert',{document:{id:'test',name:'test.txt',kind:'reference',textContent:'PRIVATE_DOCUMENT_MARKER',mimeType:'text/plain',parsedStatus:'success',createdAt:Date.now()}})
 const config={company:'QA',position:'Test',jobDescription:'',interviewLanguage:'en-US',answerLanguage:'en-US',simpleLanguage:true,customInstructions:'',documentIds:[],additionalNotes:'',model:'gemini-4-hydrogen',...(legacy?{nvidiaModel:model}:{externalAnswer:{provider,model}}),answerMode:'short',autoAnswer:false,saveTranscript:false,defaultSystemAudio:false,defaultMic:false}
 await cmd('session:create',{config,activateNow:true})
 const ask=()=>cmd('live:request',{action:'chatSubmit',payload:{text:'Explain the tradeoffs of database indexing.'}})
 await ask()
 await until(s=>s.live.streaming?.answer==='First test chunk')
 await until(s=>s.live.qaList.length===1)
 assert.equal((await snap()).live.qaList[0].answer,'First test chunk complete')
 assert.deepEqual(await app.evaluate(()=>global.calls),[{model,stream:true,leaked:false}])
 console.log('PASS selected model, live IPC streaming, excluded unrelated documents')
 await button('Remove '+label+' key').click()
 await button('Save key').waitFor()
 await ask()
 await until(s=>s.live.qaList.length===2)
 assert.match((await snap()).live.qaList[1].error,new RegExp(label.replace(/[()]/g,'.')+' key'))
 assert.equal(await p.evaluate(()=>window.otherCalls),0)
 assert.equal(await app.evaluate(()=>global.calls.length),1)
 assert.ok(!fs.existsSync(profile+'/'+provider+'.enc'))
 console.log('PASS removal, visible missing-key error, no fallback')
 }finally{await app.close();fs.rmSync(profile,{recursive:true,force:true})}
}
(async()=>{for(const provider of (process.argv[3] ? [process.argv[3]] : Object.keys(cases)))await run(provider)})().catch(e=>{console.error(e.name,e.stack?.match(/provider-check.cjs:\d+/)?.[0]);process.exitCode=1})
