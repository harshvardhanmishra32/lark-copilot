// Explicit local capture smoke test. Never persist capture data or send it to an AI.
const {_electron}=require('playwright'),fs=require('node:fs'),assert=require('node:assert/strict'),{spawn}=require('node:child_process')
async function run(){
 const dir=fs.mkdtempSync('/private/tmp/lark-local-capture-')
 let app
 try{
 app=await _electron.launch({executablePath:process.argv[2],args:['--user-data-dir='+dir,'--use-mock-keychain','--host-resolver-rules=MAP * ~NOTFOUND'],env:{HOME:process.env.HOME,PATH:process.env.PATH,TMPDIR:process.env.TMPDIR}})
 assert.equal(fs.realpathSync(await app.evaluate(({app})=>app.getPath('userData'))),dir)
 const p=await app.firstWindow()
 await p.waitForFunction(()=>window.larkDesktop?.getPermissions!==undefined)
 const perm=await p.evaluate(async()=> (await window.larkDesktop.getPermissions()).screen)
 console.log('screen permission',perm)
 assert.equal(perm,'granted')
 const png=await p.evaluate(async()=>{
  try{
   const capture=await window.larkDesktop.captureScreenshot()
   const image=new Image()
   image.src=capture.dataUrl
   await image.decode()
   return {png:capture.base64.startsWith('iVBOR'),width:image.naturalWidth,height:image.naturalHeight,bytes:atob(capture.base64).length}
  }catch{return {png:false}}
 })
 console.log('desktop:capture-screenshot',png)
 const rate=44100,n=rate*1.2,buf=Buffer.alloc(44+n*2)
 buf.write('RIFF');buf.writeUInt32LE(buf.length-8,4);buf.write('WAVEfmt ',8);buf.writeUInt32LE(16,16);buf.writeUInt16LE(1,20);buf.writeUInt16LE(1,22);buf.writeUInt32LE(rate,24);buf.writeUInt32LE(rate*2,28);buf.writeUInt16LE(2,32);buf.writeUInt16LE(16,34);buf.write('data',36);buf.writeUInt32LE(n*2,40)
 for(let i=0;i<n;i++)buf.writeInt16LE(Math.round(1800*Math.min(1,i/1200,(n-i)/1200)*Math.sin(2*Math.PI*937.5*i/rate)),44+i*2)
 fs.writeFileSync(dir+'/tone.wav',buf)
 await p.exposeFunction('playTestSignal',()=>{spawn('/usr/bin/afplay',[dir+'/tone.wav'],{stdio:'ignore'})})
 const result=await p.evaluate(async()=>{
  let stream,ctx
  try{
   stream=await navigator.mediaDevices.getDisplayMedia({video:true,audio:true})
   for(const v of stream.getVideoTracks()){v.stop();stream.removeTrack(v)}
   const track=stream.getAudioTracks()[0]
   if(!track)return {error:'missing audio track'}
   ctx=new AudioContext()
   await ctx.resume()
   const meter=ctx.createAnalyser()
   meter.fftSize=4096;meter.smoothingTimeConstant=0
   ctx.createMediaStreamSource(stream).connect(meter)
   const arr=new Float32Array(meter.frequencyBinCount),k=Math.round(937.5*meter.fftSize/ctx.sampleRate)
   async function measure(ms){
    const end=Date.now()+ms
    let peak=-160,hits=0
    while(Date.now()<end){
     await new Promise(resolve=>setTimeout(resolve,50))
     meter.getFloatFrequencyData(arr)
     const level=Math.max(arr[k-1],arr[k],arr[k+1])
     if(level>-65 && level>arr[k-8]+15 && level>arr[k+8]+15)hits++
     peak=Math.max(peak,level)
    }
    return {peak:Math.round(peak),hits}
   }
   const before=await measure(600)
   await window.playTestSignal()
   const tone=await measure(2200)
   return {state:track.readyState,muted:track.muted,before,tone}
  }catch(e){return {error:e.name}}finally{stream?.getTracks().forEach(t=>t.stop());await ctx?.close()}
 })
 console.log('system audio 937.5 Hz',result)
 assert.ok(png.png && png.width>0 && png.height>0 && png.bytes>500)
 assert.ok(result.state==='live' && result.tone.hits>=5 && result.tone.peak>result.before.peak+6)
 console.log('PASS screenshot and system audio')
 }finally{await app?.close();fs.rmSync(dir,{recursive:true,force:true})}
}
run().catch(e=>{console.error(e.name,e.stack?.match(/capture-local-check.cjs:\d+/)?.[0]);process.exitCode=1})
