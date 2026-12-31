const {_electron}=require('playwright'),fs=require('node:fs'),assert=require('node:assert/strict')
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function run(){
const profile=fs.mkdtempSync('/private/tmp/lark-verify-reopen-')
const env={...process.env};delete env.GEMINI_API_KEY
const app=await _electron.launch({executablePath:process.argv[2],env,args:['--use-mock-keychain','--user-data-dir='+profile]})
try{
const p=await app.firstWindow();await p.getByText('Home',{exact:true}).first().waitFor()
const toggle=async isOpen=>assert.ok((await p.evaluate(isOpen=>window.larkDesktop.sendCommand({type:'overlay:set',patch:{isOpen}}),isOpen)).ok)
await toggle(true)
const o=app.windows().find(w=>w!==p)||await app.waitForEvent('window')
await o.getByLabel('Collapse overlay to pill').waitFor()
const w=await app.browserWindow(o)
for(const delay of [122,135,180]){
let ms=[],hidden=0
for(let i=0;i<12;i++){
await toggle(false)
assert.ok(await w.evaluate(win=>win.getOpacity()===0&&!win.isFocused()))
await sleep(delay)
if(!await w.evaluate(win=>win.isVisible()))hidden++
let t=performance.now();await toggle(true); const ack=performance.now()
assert.ok(await w.evaluate(win=>win.isVisible()&&win.getOpacity()>=.5&&!win.isFocused()))
ms.push([+(ack-t).toFixed(1),+(performance.now()-ack).toFixed(1)])
await sleep(135)
assert.ok(await w.evaluate(win=>win.isVisible()&&win.getOpacity()>=.5))
}
console.log({delay,nativeHidden:hidden,reopenAndNativeCheckMs:ms})
assert.ok(ms.every(([ack])=>ack<100),"slow native reopen")
if(delay===180)assert.equal(hidden,12)
}
console.log('PASS 36 cycles')
}finally{await app.close();fs.rmSync(profile,{recursive:true,force:true})}
}
run().catch(e=>{console.error(e);process.exitCode=1})
