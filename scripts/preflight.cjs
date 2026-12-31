const {_electron}=require('playwright'),fs=require('fs')
async function run(){
const profile=fs.mkdtempSync('/private/tmp/lark-preflight-')
const app=await _electron.launch({executablePath:process.argv[2],args:['--user-data-dir='+profile,'--use-mock-keychain']})
try{
const p=await app.firstWindow()
await p.getByText('Home',{exact:true}).first().waitFor()
console.log('permissions',await p.evaluate(()=>window.larkDesktop.getPermissions()))
}finally{await app.close()}
}
Promise.all([run(),(async()=>{
if(!process.env.GEMINI_API_KEY)return console.log('no credential')
const r=await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000',{headers:{'x-goog-api-key':process.env.GEMINI_API_KEY},signal:AbortSignal.timeout(15000)})
const j=await r.json()
console.log('models',r.status,j.error?.status,j.error?.details?.[0]?.reason,j.models?.map(m=>m.name).filter(x=>/hydrogen|neon|carbon|transcribe|flash-lite/.test(x)))
})().catch(e=>console.log(e.name,e.cause?.code))]).catch(e=>console.log(e.name))
