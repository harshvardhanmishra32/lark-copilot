const {_electron}=require('playwright'),fs=require('node:fs'),assert=require('node:assert/strict')
async function run(){
const profile=fs.mkdtempSync(require('node:path').join(require('os').tmpdir(),'lark-latency-'))
const app=await _electron.launch({executablePath:process.argv[2],args:['--use-mock-keychain','--user-data-dir='+profile]})
try{
 const p=await app.firstWindow();await p.getByText('Home',{exact:true}).first().waitFor()
 await p.evaluate(()=>window.larkDesktop.sendCommand({type:'overlay:toggleOpen'}))
 const o=app.windows().find(w=>w!==p)||await app.waitForEvent('window')
 await o.getByLabel('Collapse overlay to pill').waitFor()
 const overlay=await app.browserWindow(o)
 await overlay.evaluate(w=>{
 const original=w.showInactive.bind(w);w.showDurations=[]
 w.showInactive=()=>{const t=performance.now();original();w.showDurations.push(performance.now()-t)}
 })
 const samples=await p.evaluate(async()=>{
 const values=[]
 for(let i=0;i<600;i++){
 for(const isOpen of [false,true]){
 const start=performance.now()
 const a=await window.larkDesktop.sendCommand({type:'overlay:set',patch:{isOpen}})
 const elapsed=performance.now()-start
 const s=await window.larkDesktop.getSnapshot()
 if(!a.ok||s.overlay.isOpen!==isOpen)throw Error('state mismatch')
 if(isOpen)values.push(Math.round(elapsed*10)/10)
 }
 }
 return values})
 const sorted=samples.slice().sort((a,b)=>a-b)
 console.log('show ACK ms',{count:samples.length,median:sorted[300],p95:sorted[570],max:sorted.at(-1)})
 assert.ok(sorted.at(-1)<100,'slow overlay open')
 console.log('showInactive ms',JSON.stringify(await overlay.evaluate(w=>w.showDurations)))
 assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().length),2)
 await p.evaluate(()=>window.larkDesktop.sendCommand({type:'settings:update',patch:{windowOpacity:.65,alwaysOnTop:false}}))
 const win=await app.browserWindow(o)
 const f=await win.evaluate(w=>[w.getOpacity(),w.isAlwaysOnTop()])
 console.log('opacity pin',f)
 assert.ok(Math.abs(f[0]-.65)<.02);assert.equal(f[1],false)
 await p.evaluate(()=>window.larkDesktop.sendCommand({type:'settings:update',patch:{windowOpacity:1,alwaysOnTop:true}}))
 assert.equal(await win.evaluate(w=>w.isAlwaysOnTop()),true)
 const setOpen=isOpen=>p.evaluate(isOpen=>window.larkDesktop.sendCommand({type:'overlay:set',patch:{isOpen}}),isOpen)
 await setOpen(false)
 assert.ok(await win.evaluate(w=>!w.isVisible()||(!w.isFocused()&&w.getOpacity()===0)))
 await p.evaluate(()=>window.larkDesktop.sendCommand({type:'settings:update',patch:{windowOpacity:.8}}))
 assert.ok(await win.evaluate(w=>!w.isVisible()||w.getOpacity()===0))
 await new Promise(r=>setTimeout(r,300))
 assert.equal(await win.evaluate(w=>w.isVisible()),false)
 await setOpen(true)
 assert.ok(await win.evaluate(w=>w.isVisible()&&Math.abs(w.getOpacity()-.8)<.02))
 console.log('PASS immediate concealment, settings while hidden, native hide and restore')
 await o.getByLabel('Toggle live transcript').click()
 await o.getByLabel('Live transcript panel').waitFor()
 console.log('PASS 600 IPC cycles, pin, opacity and interaction')
}finally{await app.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1})
