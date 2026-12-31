const { _electron }=require('playwright'),fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path')
const profile=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'lark-qa-'))
const [label='dev',root=process.cwd()]=process.argv.slice(2),pack=root.endsWith('/Lark Copilot')
const out='docs/qa-evidence/final/'+label
fs.mkdirSync(out,{recursive:true})
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function run(warm=false){
 const start=Date.now(),errors=[]
 const app=await _electron.launch({executablePath:pack?root:require('electron'),args:["--use-mock-keychain",...(pack?[]:[root]),'--user-data-dir='+profile],env:{...process.env,VITE_DEV_SERVER_URL:''},timeout:60000})
 try{
 assert.equal(fs.realpathSync(await app.evaluate(({app})=>app.getPath('userData'))),fs.realpathSync(profile))
 const monitor=p=>{p.setDefaultTimeout(3500);p.on('pageerror',e=>errors.push(e.message));p.on('console',m=>{if(m.type()==='error')errors.push(m.text())})}
 app.on('window',monitor)
 const p=await app.firstWindow();monitor(p)
 await p.getByText('Home',{exact:true}).first().waitFor()
 const snap=()=>p.evaluate(()=>window.larkDesktop.getSnapshot())
 const cmd=async(type,args={})=>{let a=await p.evaluate(c=>window.larkDesktop.sendCommand(c),{type,...args});assert.ok(a.ok,JSON.stringify(a))}
 const shot=async(page,name)=>{await sleep(180);await page.screenshot({path:out+'/'+name+'.png',scale:'css'})
 const controls=await page.locator('button,input,select,textarea,[role=switch],[role=slider],[role=button],a').evaluateAll(els=>els.map(el=>[el.tagName,el.getAttribute('aria-label')||el.title||el.placeholder||el.innerText?.trim().slice(0,60)||el.type,el.disabled,!!el.offsetWidth]))
 fs.writeFileSync(out+'/'+name+'.json',JSON.stringify(controls))}
 console.log('ready ms',Date.now()-start,'packaged',await app.evaluate(({app})=>app.isPackaged),p.url().split('/').pop(),await p.title())
 assert.equal(await app.evaluate(({app})=>app.isPackaged),pack);assert.match(p.url(),/^file:/)
 if(warm){assert.ok((await snap()).app.sessions.some(s=>s.status==='completed'));assert.deepEqual(errors,[]);console.log('restart persisted');return}
 assert.equal((await snap()).app.sessions.length,0)
 await shot(p,'home')
 const show=async isOpen=>cmd('overlay:set',{patch:{isOpen}})
 await show(true)
 const o=app.windows().find(x=>x!==p)||await app.waitForEvent('window',{timeout:5000})
 const by=name=>o.getByLabel(name,{exact:true})
 await by('Collapse overlay to pill').waitFor()
 await shot(o,'toolbar')
 const metrics=()=>app.evaluate(({app,BrowserWindow})=>({windows:BrowserWindow.getAllWindows().map(w=>[w.isVisible() && w.getOpacity()>0,w.getBounds(),w.webContents.isDevToolsOpened()]),processes:app.getAppMetrics().map(m=>[m.type,m.memory.workingSetSize,m.cpu.percentCPUUsage]),listeners:app.listenerCount('activate')}))
 console.log('initial',JSON.stringify(await metrics()))
 await by('Toggle live transcript').click();await by('Live transcript panel').waitFor();await sleep(240)
 await cmd('overlay:resetPosition');await sleep(250);console.log('reset',JSON.stringify(await metrics()))
 await shot(o,'reset')
 const config={company:'North Test',position:'Systems',jobDescription:'Storage',interviewLanguage:'English',answerLanguage:'English',simpleLanguage:true,customInstructions:'',documentIds:[],additionalNotes:'',model:'gemini-4-hydrogen',answerMode:'short',autoAnswer:false,saveTranscript:false,defaultSystemAudio:false,defaultMic:false}
 const patch=patch=>cmd('overlay:set',{patch})
 const entry=(sessionId,i)=>({sessionId,id:'ans'+i,question:'Index '+i,answer:'Result '+i+'\n\n```ts\nconst x="'+ 'a'.repeat(1100)+'"\n```',mode:'short',model:config.model,source:'chat',createdAt:Date.now()})
 const segment=(sessionId,i)=>({sessionId,id:'seg'+i,text:'What is indexing? '+i,source:'system',speaker:'interviewer',timestamp:Date.now(),isFinal:true,isQuestion:true})
 if(label==='soak'){
 await cmd('settings:update',{patch:{shortcuts:(await snap()).app.settings.shortcuts.map(s=>({...s,enabled:false}))}})
 const t=Date.now();let n=0
 while(Date.now()-t<1800000){
 if(!(n%60)){if(n)await cmd('session:end');await cmd('session:create',{config,activateNow:true})}
 const id=(await snap()).live.sessionId
 await cmd('transcript:add',{segment:segment(id,n)})
 await cmd('answers:add',{entry:entry(id,n)})
 await patch({isOpen:true,isCollapsed:false,showTranscript:true,showAnswers:true,answerPanelHeight:160+n%6*30})
 await sleep(400)
 if(!(n%6)){const s=await snap();console.log(JSON.stringify({n,elapsed:Date.now()-t,...await metrics(),qa:s.live.qaList.length,segments:s.live.transcript.length,pending:s.live.queuedQuestions.length,audio:[s.audio.mic,s.audio.system]}))}
 await patch({isCollapsed:true});await sleep(200);await show(false);n++;await sleep(4350)
 }
 await cmd('session:end');console.log('duration',Date.now()-t,errors);assert.deepEqual(errors,[]);return
 }
 await show(false)
 const nav=async name=>p.getByText(name,{exact:true}).first().click()
 const until=async(fn,msg)=>{for(let i=0;i<80;i++){if(await fn(await snap()))return;await sleep(45)}throw Error(msg)}
 const button=name=>p.getByRole('button',{name,exact:true}).first()
 const settings=patch=>cmd('settings:update',{patch})
 assert.ok((await metrics()).windows.every(w=>!w[2]))
 assert.ok((await metrics()).windows.some(w=>w[1].width===740&&w[1].height>60))
 console.log('shortcuts',Object.keys((await snap()).shortcuts.registered),Object.keys((await snap()).shortcuts.failed))
 for(const theme of ['light','dark']){
 await settings({theme})
 await p.waitForFunction(t=>document.documentElement.dataset.theme===t,theme)
 for(const name of ['Home','Create','Documents','Mock','History','Settings']){
 await nav(name);await shot(p,theme+name)
 if(name==='Settings'){
 for(const tab of ['AI','Audio','Overlay','Keyboard shortcuts','About','Privacy & storage']) {
 await button(tab).click();await shot(p,theme+tab.replaceAll(' ','-'))
 }
 const sw=p.locator('#set-private-mode')
 assert.equal(await sw.count(),1);{await sw.click();await until(s=>!s.app.settings.privateMode&&!s.app.settings.screenCaptureExclusion,'privacy off');await sw.click();await until(s=>s.app.settings.privateMode&&s.app.settings.screenCaptureExclusion,'privacy on')}
 }
 }
 }
 console.log('themes and screens')
 await nav('Documents')
 const input=p.locator('input[type=file]').nth(1)
 await input.setInputFiles({name:'QA Resume.txt',mimeType:'text/plain',buffer:Buffer.from('Casey Test built a search index for North Test.')})
 await until(s=>s.app.documents.some(d=>d.kind==='resume'&&d.textContent.includes('search index')),'resume import')
 await shot(p,'resume')
 await nav('Create');await p.getByPlaceholder('Acme Systems').fill('North Test')
 await p.getByPlaceholder('Senior Backend Engineer').fill('Systems')
 for(let i=2;i<=5;i++){
 await button('Next').click()
 if(i===3)await p.getByText('QA Resume.txt',{exact:true}).click()
 await shot(p,'wizard'+i)
 }
 await button('Create session').click()
 await until(s=>s.live.status==='created','create')
 const s=await snap(),id=s.live.sessionId
 assert.equal(s.live.config.resumeId,s.app.documents[0].id);assert.equal(s.live.timerRunning,false)
 assert.deepEqual([s.audio.mic,s.audio.system],['off','off'])
 console.log('wizard and idle state')
 await button('Activate').click();await until(s=>s.live.status==='active','activate')
 await shot(p,'live');await show(true)
 await patch({showTranscript:true,isCollapsed:false,showAnswers:true})
 await cmd('transcript:add',{segment:segment(id,0)})
 await o.getByText('What is indexing? 0',{exact:true}).waitFor()
 await by('Expand transcript').click();await by('Shrink transcript').click()
 await by('Hide transcript panel').click();await until(s=>!s.overlay.showTranscript&&s.live.transcript.length===1,'hide retains')
 await by('Toggle live transcript').click()
 await by('Generate AI answer').click();await until(s=>/key/i.test(s.live.lastError||''),'missing key')
 await shot(o,'missing-key')
 await cmd('error:clear')
 for(let i=1;i<=2;i++)await cmd('answers:add',{entry:entry(id,i)})
 await by('Previous answer').click();await until(s=>s.overlay.activeAnswerIndex===0,'prev')
 await by('Next answer').click();await until(s=>s.overlay.activeAnswerIndex===1,'next')
 await by('Hide answer panel').click();await by('Show answer panel').click()
 await by('AI answer panel').waitFor()
 const handle=by('Resize overlay width and answer height')
 await handle.click({trial:true})
 const box=await handle.boundingBox()
 assert.ok(box && box.width>0 && box.height>0)
 const prior=(await snap()).overlay.overlayWidth
 await o.mouse.move(box.x+4,box.y+4);await o.mouse.down();await o.mouse.move(box.x+54,box.y+14,{steps:6});await o.mouse.up()
 await until(s=>s.overlay.overlayWidth!==prior,'drag resize')
 await by('Toggle chat input').click()
 const chat=by('Chat message')
 await chat.fill('unsubmitted draft');await chat.press('Shift+Enter');await chat.press('A')
 assert.match(await chat.inputValue(),/\n/);await chat.press('Escape')
 await by('Toggle chat input').click();assert.match(await chat.inputValue(),/draft/)
 await until(s=>s.overlay.chatDraft.includes('draft'),'draft synchronized')
 await cmd('session:pause')
 const studioChat=p.locator('textarea').first()
 assert.match(await studioChat.inputValue(),/draft/)
 await chat.press('Enter')
 await o.reload();await chat.waitFor();assert.match(await chat.inputValue(),/draft/)
 await cmd('session:resume')
 await shot(o,'full')
 await by('Overlay options menu').click();await shot(o,'menu');await by('Close options menu').click()
 await by('Collapse overlay to pill').click();await by('Expand overlay').waitFor();await shot(o,'pill');assert.ok((await metrics()).windows.some(w=>w[1].width<200));await by('Expand overlay').click();await sleep(350)
 assert.ok((await snap()).overlay.overlayWidth>prior)
 await cmd('privacy:toggleClickThrough');assert.equal((await snap()).app.settings.clickThrough,true)
 await show(false);await show(true)
 if((await snap()).app.settings.clickThrough)await cmd('privacy:toggleClickThrough')
 assert.equal((await snap()).app.settings.clickThrough,false)
 const oldX=(await snap()).overlay.bounds?.x
 await cmd('overlay:move',{dx:30,dy:10});await until(s=>s.overlay.bounds?.x!==oldX,'move')
 await settings({windowOpacity:.65,alwaysOnTop:false})
 await shot(o,'opacity');await settings({windowOpacity:1,alwaysOnTop:true})
 for(let i=0;i<3;i++){await o.reload();await by('AI answer panel').waitFor();assert.equal((await snap()).live.qaList.length,2)}
 console.log('overlay actions',JSON.stringify(await metrics()))
 if(!label.startsWith('quick')){
 const times=[]
 for(let i=0;i<50;i++){
 await show(false);assert.equal((await metrics()).windows.length,2);assert.equal((await metrics()).windows.filter(w=>w[0]).length,1)
 const t=Date.now();await show(true);assert.equal((await metrics()).windows.filter(w=>w[0]).length,2);times.push(Date.now()-t)
 await patch({isCollapsed:true});await by('Expand overlay').waitFor()
 await patch({isCollapsed:false});await by('Collapse overlay to pill').waitFor()
 await patch({showTranscript:!!(i%2),showAnswers:!!(i%2)})
 for(const name of ['Live transcript panel','AI answer panel'])await by(name).waitFor({state:i%2?'visible':'hidden'})
 if(i%10===9)console.log('cycles',i+1,JSON.stringify(await metrics()))
 }
 console.log('open ms',JSON.stringify(times))
 await show(false);await sleep(250)
 assert.equal(await (await app.browserWindow(o)).evaluate(w=>w.isVisible()),false)
 await show(true)
 }
 await cmd('session:pause');assert.equal((await snap()).live.timerRunning,false)
 await cmd('session:resume');assert.equal((await snap()).live.timerRunning,true)
 await cmd('session:exit');assert.equal((await snap()).live.sessionId,null)
 await cmd('session:activate',{sessionId:id});assert.equal((await snap()).live.qaList.length,2)
 await cmd('session:end')
 await cmd('session:create',{config,activateNow:true})
 const second=(await snap()).live.sessionId
 await show(true);await patch({showChat:true,isCollapsed:false})
 await chat.waitFor();assert.equal(await chat.inputValue(),'')
 assert.equal((await snap()).live.qaList.length,0)
 await cmd('transcript:add',{segment:segment(second,99)})
 await cmd('session:end');assert.equal((await snap()).app.sessions.find(x=>x.id===second).transcript.length,0)
 await show(false);await nav('History')
 await shot(p,'history-end')
 await p.getByText(/Systems · North Test/).first().click()
 await shot(p,'review')
 const pdf=path.join(profile,'report.pdf')
 await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath})},pdf)
 await button('PDF').click();await until(()=>fs.existsSync(pdf),'export')
 assert.equal(fs.readFileSync(pdf).subarray(0,5).toString(),'%PDF-')
 console.log('mock save dialog, real PDF bytes',fs.statSync(pdf).size)
 console.log('errors',errors);assert.deepEqual(errors,[])
 }finally{await app.close()}
}
run().then(()=>run(true)).catch(e=>{console.error(e);process.exitCode=1})
