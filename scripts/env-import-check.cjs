// Packaged-only smoke test using a temporary profile and synthetic credentials.
const { _electron }=require('playwright')
const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path')
async function run(){
 const profile=fs.mkdtempSync('/private/tmp/lark-env-test-')
 const providers=['nvidia','openrouter','openai','anthropic','groq','xai']
 const file=path.join(profile,'.env')
 const fake='# Lark Copilot key import v1\n'+[...providers,'gemini'].map(id=>id.toUpperCase()+'_API_KEY=fixture-'+id).join('\n')
 fs.writeFileSync(file,fake,{mode:0o600})
 try {
 for(let i=0;i<2;i++){
 const instance=await _electron.launch({executablePath:process.argv[2],env:{HOME:profile,PATH:process.env.PATH,TMPDIR:process.env.TMPDIR},args:['--use-mock-keychain','--user-data-dir='+profile,'--host-resolver-rules=MAP * ~NOTFOUND']})
 try{
 const page=await instance.firstWindow()
 assert.ok(await instance.evaluate(({app},dir)=>app.isPackaged && app.getPath('userData')===dir,profile))
 await page.getByRole('button',{name:'Home',exact:true}).first().waitFor({timeout:8000})
 assert.ok(!fs.readFileSync(file,'utf8').includes('fixture-'))
 assert.ok(await page.evaluate(async()=> (await window.larkDesktop.getSnapshot()).app.settings.geminiApiKey==='fixture-gemini'))
 for(const provider of providers){
 assert.ok(await page.evaluate(async provider=>(await window.larkDesktop.hosted({provider,action:'status'})).configured,provider))
 assert.ok(!fs.readFileSync(path.join(profile,provider+'.enc')).includes('fixture-'))
 }
 assert.ok(!fs.readFileSync(path.join(profile,'lark-copilot-state.json')).includes('fixture-'))
 console.log('PASS',i?'restart':'startup','7 synthetic keys, cleared template and encrypted state')
 } finally {await instance.close()}
 }
 } finally {fs.rmSync(profile,{recursive:true,force:true})}
}
run().catch(e=>{console.error(e.name,e.stack?.match(/env-import-check.cjs:\d+/)?.[0]);process.exitCode=1})
