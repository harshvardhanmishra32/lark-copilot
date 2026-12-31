const {_electron}=require('playwright');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
async function main(){
 const profile=fs.mkdtempSync(path.join(require('os').tmpdir(),'lark-settings-'));
 const env={...process.env,VITE_DEV_SERVER_URL:''};
 delete env.GEMINI_API_KEY;delete env.GOOGLE_API_KEY;
 const app=await _electron.launch({env,executablePath:process.argv[2],args:['--use-mock-keychain','--user-data-dir='+profile],timeout:60000});
 try{
  assert.equal(await app.evaluate(({app})=>app.isPackaged),true);
  assert.equal(fs.realpathSync(await app.evaluate(({app})=>app.getPath('userData'))),fs.realpathSync(profile));
  const p=await app.firstWindow();p.setDefaultTimeout(6500);
  const button=name=>p.getByRole('button',{name,exact:true}).first();
  await button('Home').waitFor();
  const snap=()=>p.evaluate(()=>window.larkDesktop.getSnapshot());
  const cmd=async(type,args={})=>{const ack=await p.evaluate(c=>window.larkDesktop.sendCommand(c),{type,...args});assert.ok(ack.ok,ack.error)};
  const check=async(fn,msg)=>{for(let i=0;i<90;i++){if(fn(await snap()))return;await new Promise(r=>setTimeout(r,40))}throw Error(msg)};
  assert.equal((await snap()).app.sessions.length,0);
  await p.route('https://**',r=>r.abort());
  await p.evaluate(()=>{
    window.calls=[];window.tracks=[];window.probes=[];
    const stream=kind=>async()=>{
      calls.push(kind);
      window.ac ||= new AudioContext();
      const media=ac.createMediaStreamDestination().stream;
      tracks.push(media.getAudioTracks()[0]);return media;
    };
    navigator.mediaDevices.getDisplayMedia=stream('system');
    navigator.mediaDevices.getUserMedia=stream('mic');
    window.fetch=()=>new Promise(resolve=>probes.push(()=>resolve(new Response('{"error":{"code":401,"message":"API key invalid"}}',{status:401,headers:{'content-type':'application/json'}}))));
  });
  await cmd('settings:update',{patch:{speechEngine:'gemini-chunked',geminiApiKey:'fixture-only'}});
  const config={company:'QA',position:'Tester',jobDescription:'',interviewLanguage:'en-US',answerLanguage:'en-US',simpleLanguage:true,customInstructions:'',documentIds:[],additionalNotes:'',model:'gemini-4-hydrogen',answerMode:'short',autoAnswer:false,saveTranscript:false};
  for(const mask of [0,1,2,3]){
    const expected=[...(mask&1?['system']:[]),...(mask&2?['mic']:[])];
    await p.evaluate(()=>{calls.length=0});
    await cmd('session:create',{config:{...config,defaultSystemAudio:Boolean(mask&1),defaultMic:Boolean(mask&2)},activateNow:true});
    await button('Live').click();
    await p.getByPlaceholder(/Ask a question/).waitFor();
    const start=p.getByRole('button',{name:/Start listening with/});
    assert.deepEqual(await p.evaluate(()=>calls),[]);
    if(mask){
      await start.click();
      await check(s=>expected.every(k=>['active','silence'].includes(s.audio[k])),'Expected source activity');
    }else assert.equal(await start.count(),0);
    assert.deepEqual((await p.evaluate(()=>calls)).sort(),expected.sort());
    await cmd('session:end');
    await p.waitForFunction(()=>tracks.every(t=>t.readyState==='ended'));
    console.log('F041 PASS mock media',mask,expected.join('+')||'none','no auto-start, expected calls only, tracks ended');
  }
  await button('Settings').click();await button('AI').click();
  const key=p.locator('#set-gemini-key');
  const save=async value=>{await key.fill(value);await key.blur();await check(s=>s.app.settings.geminiApiKey===value,'Key change not saved')};
  await save('synthetic-a');
  await button('Test connection').click();
  await p.waitForFunction(()=>probes.length===1);
  await save('synthetic-b');
  await p.evaluate(()=>probes.shift()());
  await new Promise(r=>setTimeout(r,550));
  const after=(await snap()).app.settings;
  assert.ok(after.geminiApiKey==='synthetic-b'&&after.apiKeyStatus==='unverified'&&!after.apiKeyLastError);
  console.log('F042 PASS mock provider delayed 401 ignored after key replacement');
  await button('Test connection').click();
  await p.waitForFunction(()=>probes.length===1);
  await p.evaluate(()=>probes.shift()());
  await check(s=>s.app.settings.apiKeyStatus==='invalid','Current 401 not processed');
  console.log('F042 PASS positive control, current request 401 classified invalid');
 } finally {await app.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
