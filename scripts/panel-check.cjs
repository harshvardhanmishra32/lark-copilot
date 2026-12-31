const { _electron } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const evidence = path.resolve('docs/qa-evidence/followup');
const label = process.argv[3] || 'panels';
fs.mkdirSync(evidence, {recursive:true});
const record = (...args) => {
  const line = args.map(x=>typeof x==='string'?x:JSON.stringify(x)).join(' ');
  console.log(line);
  fs.appendFileSync(path.join(evidence,label+'.log'),line+'\n');
};
async function verify(){
 const executablePath = fs.realpathSync(process.argv[2] || 'release-final/Lark Copilot.app/Contents/MacOS/Lark Copilot');
 const env = {...process.env};
 delete env.GEMINI_API_KEY;
 delete env.GOOGLE_API_KEY;
 delete env.VITE_DEV_SERVER_URL;
 const profile = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'lark-panels-'));
 const app = await _electron.launch({executablePath, env, args:['--user-data-dir='+profile,'--use-mock-keychain'],timeout:60000});
 try {
   const [packaged,dir] = await app.evaluate(({app})=>[app.isPackaged,app.getPath('userData')]);
   assert.ok(packaged);
   assert.equal(fs.realpathSync(dir),fs.realpathSync(profile));
   record(new Date().toISOString(),'isolated packaged binary',executablePath);
   const p = await app.firstWindow();
   const snapshot = () => p.evaluate(()=>window.larkDesktop.getSnapshot());
   const send = async (type,params) => {
     const result=await p.evaluate(command=>window.larkDesktop.sendCommand(command),{type,...params});
     assert.ok(result.ok,result.error);
   };
   const patch = patch => send('overlay:set',{patch});
   await p.getByText('Home',{exact:true}).first().waitFor();
   assert.equal((await snapshot()).app.sessions.length,0);
   const config={company:'QA',position:'Sample',jobDescription:'',interviewLanguage:'en-US',answerLanguage:'en-US',simpleLanguage:true,customInstructions:'',documentIds:[],additionalNotes:'',model:'gemini-4-hydrogen',answerMode:'short',autoAnswer:false,saveTranscript:false,defaultSystemAudio:false,defaultMic:false};
   await send('session:create',{config,activateNow:true});
   const sessionId = (await snapshot()).live.sessionId;
   await send('answers:add',{entry:{id:'example',sessionId,question:'Explain an index.',answer:'An index narrows down a table search. '.repeat(220),source:'chat',mode:'short',model:config.model,createdAt:Date.now()}});
   await send('transcript:add',{segment:{sessionId,id:'s',source:'system',speaker:'interviewer',text:'Synthetic interview question. '.repeat(100),timestamp:Date.now(),isFinal:true,isQuestion:true}});
   await patch({isOpen:true,showAnswers:true,showTranscript:true,transcriptExpanded:true,showChat:true,answerPanelHeight:620});
   const o = app.windows().find(w=>w!==p) || await app.waitForEvent('window',{timeout:8000});
   o.setDefaultTimeout(6000);
   const by = label => o.getByLabel(label,{exact:true});
   const bar = o.getByRole('toolbar');
   const win = await app.browserWindow(o);
   await by('Overlay options menu').click();
   await by('Close options menu').waitFor();
   await o.waitForFunction(()=>innerHeight>500);
   const inspect = () => bar.evaluate(el=>{
     const root=el.parentElement;
     const b=el.getBoundingClientRect();
     const chat=document.querySelector('[aria-label="Chat message"]').getBoundingClientRect();
     return {scroll:root.scrollTop,total:root.scrollHeight,viewport:root.clientHeight,top:b.top,barBottom:b.bottom,chatBottom:chat.bottom,chatTop:chat.top,height:innerHeight};
   });
   await bar.evaluate(el=>el.parentElement.scrollTop=0);
   const before=await inspect();
   assert.ok(before.total>before.viewport+100);
   await o.screenshot({path:path.join(evidence,label+'-top.png'),scale:'css'});
   await bar.evaluate(el=>el.parentElement.scrollTop=el.parentElement.scrollHeight);
   await by('Chat message').click({trial:true});
   const after = await inspect();
   record('F007 stacked view',before,after,'native bounds',await win.evaluate(w=>w.getBounds()));
   assert.ok(after.scroll>0 && after.barBottom<after.chatTop && after.chatBottom<=after.height);
   assert.ok(Math.abs(after.top-before.top)<=1);
   assert.ok((await snapshot()).overlay.showMenu);
   await o.screenshot({path:path.join(evidence,label+'-bottom.png'),scale:'css'});
   await by('Overlay options menu').click();
   await by('Close options menu').waitFor({state:'hidden'});
   await by('Chat message').fill('Accessible after scrolling');
   await p.waitForFunction(async()=> (await window.larkDesktop.getSnapshot()).overlay.chatDraft==='Accessible after scrolling');
   record('F007 PASS toolbar pinned, menu toggled, chat editable');
   await patch({showChat:false,showTranscript:false,answerPanelHeight:230,overlayWidth:740});
   await o.waitForFunction(()=>innerHeight<400);
   const h=by('Resize overlay width and answer height');
   for(let i=0;i<15;i++){
     await by('Hide answer panel').click();
     await by('Show answer panel').click();
     await h.click({trial:true});
     const r=await h.boundingBox();
     assert.ok(r&&r.width>0&&r.height>0);
     const start=await win.evaluate(w=>w.getBounds());
     const d=i%2? -1:1;
     const x=r.x+r.width/2, y=r.y+r.height/2;
     await o.mouse.move(x,y);
     await o.mouse.down();
     await o.mouse.move(x+d*46,y+d*20,{steps:6});
     await o.mouse.up();
     await o.waitForFunction(({width,height,d})=>(innerWidth-width)*d>10 && (innerHeight-height)*d>5,{...start,d},{timeout:3000});
     const end=await win.evaluate(w=>w.getBounds());
     const snap=await snapshot();
     record('F046',i+1,start,end,snap.overlay.overlayWidth);
     assert.ok((end.width-start.width)*d>10 && (end.height-start.height)*d>5);
     assert.equal(snap.live.qaList.length,1);
   }
   record('F046 PASS 15 native drag cycles after hide/restore');
   await send('session:end');
 } finally {await app.close()}
}
verify().catch(e=>{record('FAIL',e.message);process.exitCode=1});
