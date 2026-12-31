// No prompts, raw audio, request URLs, or credentials in benchmark logs.
const fs=require('node:fs'),assert=require('node:assert/strict')
const path='docs/qa-evidence/answers/'
const load=name=>fs.readFileSync(path+name+'.jsonl','utf8').trim().split('\n').map(JSON.parse)
const paired=[['Before',['before','pcm-before','queue-before']],['After',['normal-final','pcm-final','queue-final']]]
function stats(values){
 const a=values.filter(Number.isFinite).sort((x,y)=>x-y)
 if(!a.length)return '—'
 return [.5,.95].map(p=>a[Math.ceil(p*a.length)-1]).join(' / ')
}
const rows=[]
for(const [version,files] of paired){
 const data=files.flatMap(load)
 assert.equal(data.length,29)
 const names=['direct','split','decision-stall','ambiguous','noisy-duplex','queue','throttle','provider-stall']
 for(const kind of ['regular',...names]){
  const group=data.filter(x=>kind==='regular'?names.slice(0,6).includes(x.kind):x.kind===kind)
  assert.equal(group.length,kind==='regular'?24:kind==='provider-stall'?1:4)
  const cell=(key,base='end')=>stats(group.map(x=>x[key]-x[base]))
  const errors=group.filter(x=>x.failed).length
  const partial=group.filter(x=>x.visible+16<=x.complete).length
  rows.push('| '+[kind,version,group.length,errors,partial,cell('capture'),cell('final'),cell('decision','final'),cell('queued','final'),cell('request','queued'),cell('request'),cell('token','request'),cell('token'),cell('visible','token'),cell('visible'),cell('complete'),cell('done')].join(' | ')+' |')
 }
}
const header='| Case | Build | n | Failures | Partial ≥16 ms early | Capture | Final | Final → decision start | Final → queued | Queue → request | Request | Request → token | Token | Token → visible | First visible | Complete visible | Terminal state |'
console.log('# Automatic answer timings\n\nMilliseconds, p50 / p95 by nearest rank. Times start at simulated speech end unless the heading specifies a different interval. A dash means the event did not occur or was not measured. Each small group’s p95 is its maximum. Regular includes all six non-fault scenarios. See [method and limits](../../ANSWER_LATENCY_REPORT.md).\n')
console.log(header+'\n|'+'---|'.repeat(17)+'\n'+rows.join('\n'))
