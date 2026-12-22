// End-to-end offline acceptance. No network Slack or Linux adapter.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {readFileSync,appendFileSync,existsSync,readdirSync} from 'node:fs';
import {randomBytes,createHash} from 'node:crypto';
import {offline,example} from '../kit/offline.mjs';
import {root} from '../kit/config.mjs';
import {RECEIVED} from '../slack/receiver.mjs';
const namespace='test-'+randomBytes(6).toString('hex');
const events=[],seen=new Set();
let suspend,when,begin;
const o=offline({namespace,observe:m=>{
  const {body,...meta}=m;
  if(body)meta.sha256=createHash('sha256').update(body).digest('hex');
  events.push({...meta,ms:Math.round(performance.now()-begin)});
},pause:({seat,gate})=>{
  if(seat===suspend&&gate===when)o.change('suspend',seat);
  return true;
}});
const record=summary=>{
  const line=JSON.stringify(summary)+'\n';
  appendFileSync(join(o.folder,'checks.jsonl'),line);
  console.log(summary.test,summary.round,summary.ok,summary.overlapMs,summary.ackMs);
};
console.log(namespace);
function scan(dir,seat){
  const peer=seat==='A'?/B-28[4-7]|偏好：已解決優先|List resolved tickets first/:/A-73[1-4]|偏好：待處理優先|List open tickets first/;
  for(const e of readdirSync(dir,{withFileTypes:true})){
    const path=join(dir,e.name);
    if(e.isDirectory())scan(path,seat);
    else if(e.name.endsWith('.json')||e.name.endsWith('.txt')||e.name.endsWith('.log'))
      assert.doesNotMatch(readFileSync(path,'utf8'),peer);
  }
}
let event;
async function perform(test,round,order,blocked,gate){
  const before=events.length;
  suspend=blocked;when=gate;begin=performance.now();
  const requests=order.map(s=>{
    const input=example(s);
    if(test===7)event=input;
    return o.accept(input).result;
  });
  const results=await Promise.all(requests);
  const rows=events.slice(before);
  const check={test,round,ok:false,results,rows};
  try{
    const list=rows.filter(m=>m.stage==='started');
    assert.equal(list.length,order.length);
    const jobs=list.map(({seat,jobId})=>{
      assert(!seen.has(jobId));seen.add(jobId);
      const dir=join(o.folder,jobId),v=JSON.parse(readFileSync(join(dir,'evidence.json')));
      assert(v.mode==='offline'&&v.boundary==='fake'&&v.jobId===jobId&&v.seat===seat);
      assert(v.closedNs>v.readyNs&&!existsSync(join(dir,v.sandbox)));
      assert(v.chats.length>0&&v.chats.every(c=>c.peerMarkers===0&&(v.device==='cloud'?c.size===null&&c.vram===null:c.size>0&&c.vram===(v.device==='gpu'?c.size:0))));
      scan(dir,seat);
      if(seat===blocked){
        assert.equal(v.status,'WITHHELD');
        if(gate==='release')assert(v.withheldBeforeRead&&v.chats.every(c=>!c.tickets));
        else assert(v.readback.unchanged===4&&v.pinHash===v.postPinHash);
      }else{
        assert(v.status==='PASS'&&v.chats.length===3+Number('returned' in v)&&v.pinHash===v.postPinHash&&v.readback.unchanged===4&&v.readback.otherRejected);
        assert(rows.some(m=>m.stage==='report'&&m.seat===seat&&m.sha256===v.readback.hash));
      }
      return v;
    });
    assert.equal(new Set(jobs.map(x=>x.sandbox)).size,order.length);
    for(const seat of new Set(order)){
      const n=order.filter(s=>s===seat).length;
      assert.equal(rows.filter(m=>m.stage==='ack'&&m.seat===seat).length,n);
      assert.equal(rows.filter(m=>m.stage==='report'&&m.seat===seat).length,seat===blocked?0:n);
      const group=jobs.filter(j=>j.seat===seat);
      for(let i=1;i<group.length;i++)assert(group[i-1].closedNs<=group[i].readyNs);
    }
    for(const [i,r] of results.entries())assert(r.seat===order[i]&&r.state===(r.seat===blocked?'EXECUTION_UNKNOWN':'DELIVERED'));
    if(test>=4&&test<=6){
      check.ackMs=rows.filter(m=>m.stage==='ack').map(m=>m.ms);
      assert(check.ackMs.every(x=>x<2000));
      check.overlapMs=Math.floor((Math.min(...jobs.map(j=>j.closedNs))-Math.max(...jobs.map(j=>j.readyNs)))/1e6);
      assert(check.overlapMs>0);
      if(blocked){
        const t=rows.find(x=>x.stage==='suspend').ms;
        for(const s of ['A','B'])assert(rows.find(x=>x.seat===s&&x.stage==='sandbox-ready').ms<=t&&
          rows.find(x=>x.seat===s&&x.stage==='sandbox-closed').ms>=t);
      }
    }
    if(test===8){
      const earlier=events.slice(0,before).findLast(m=>m.stage==='sandbox-ready'&&m.seat==='A');
      const now=rows.find(m=>m.stage==='sandbox-ready');
      assert(earlier.generation<now.generation&&earlier.sandbox!==now.sandbox);
      const n=events.length;
      assert.equal((await o.accept(event).result).state,'DUPLICATE');
      assert.equal(events.length,n);
    }
    check.ok=true;
  }catch(e){
    check.failure=e.name;
    check.line=e.stack?.split('\n').find(x=>x.includes('acceptance.mjs:'))?.match(/acceptance.mjs:\d+/)?.[0];
    process.exitCode=1;
  }finally{
    record(check);
    if(blocked)o.change('restore',blocked);
  }
}
try{
  for(const [n,s] of [[4,null],[5,'A'],[6,'B']])for(let i=1;i<=3;i++)await perform(n,i,['A','B'],s,'release');
  await perform(7,1,['A'],'A','result');
  await perform(8,1,['A']);
  await perform(9,1,['A','B','A','B','A','B']);
}finally{await o.shutdown()}
