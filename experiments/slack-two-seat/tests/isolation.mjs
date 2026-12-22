// Inspect only a newly created synthetic test namespace while both jobs run.
// No reply or log content leaves the operator test.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {lstatSync,readdirSync,readFileSync} from 'node:fs';
import {offline,example} from '../kit/offline.mjs';
import {config} from '../slack/fixtures.mjs';
import {FIRST,PEOPLE} from '../slack/people.mjs';

const namespace='test-'+randomBytes(6).toString('hex');
const seats=PEOPLE.map(p=>p.seat),counts={},events=[];
const data=Object.fromEntries(PEOPLE.map(p=>[p.seat,p]));
function inspect(s,text){
  for(const peer of PEOPLE)if(peer.seat!==s)
    for(const marker of [...(peer.first===data[s].first?[]:[FIRST[peer.first]]),...peer.tickets.flatMap(([id,,message])=>[id,message])])
      assert(!text.includes(marker),'Peer data found');
}
function scan(dir,s,stats,inProfile=false){
  for(const file of readdirSync(dir)){
    const path=join(dir,file),st=lstatSync(path);
    assert(!st.isSymbolicLink());
    if(st.isDirectory())scan(path,s,stats,inProfile||file.startsWith('oc-local-'+s+'-job-'));
    else if(st.isFile()){
      assert(st.size<16*1024*1024);
      const text=readFileSync(path,'utf8');
      inspect(s,text);
      stats.files++;
      if(inProfile&&/\.(log|jsonl)$/.test(file))stats.textLogs++;
      // OpenClaw persists the transcript in SQLite. It should not need to
      // duplicate ticket bodies in a diagnostic text log for this test.
      if(inProfile&&/\.(sqlite|sqlite-wal)$/.test(file)&&
         data[s].tickets.every(([id])=>text.includes(id)))stats.ownTicketStores++;
    }
  }
}
const desk=offline({namespace,observe:m=>{
  inspect(m.seat,JSON.stringify(m));
  if(m.stage==='dm')assert(data[m.seat].tickets.every(([id])=>m.body.includes(id)));
  events.push([m.seat,m.stage]);
},pause:({seat,gate,jobId})=>{
  if(gate==='result'){
    const stats=counts[seat]={files:0,textLogs:0,ownTicketStores:0};
    scan(join(desk.folder,jobId),seat,stats);
    assert(stats.textLogs>0&&stats.ownTicketStores>0);
  }
  return true;
}});
try{
  for(const change of [m=>m.user='U999999999',m=>m.channel=config.members.B.dm]){
    const frame=example('A');
    change(frame.payload.event);
    assert.throws(()=>desk.accept(frame),/admission blocked/);
  }
  assert.equal(events.length,0);
  const frame=example('A'),first=desk.accept(frame).result;
  const duplicate=desk.accept(frame).result;
  const second=desk.accept(example('B')).result,third=desk.accept(example('C')).result;
  assert.equal((await duplicate).state,'DUPLICATE');
  assert.deepEqual((await Promise.all([first,second,third])).map(x=>x.state),['DELIVERED','DELIVERED','DELIVERED']);
  for(const s of seats)for(const key of ['started','ack','dm'])
    assert.equal(events.filter(([seat,stage])=>seat===s&&stage===key).length,1);
  console.log(JSON.stringify({tests:[3,11],namespace,invalid:2,duplicate:1,extraJobs:0,extraReplies:0,counts,peerMatches:0}));
}finally{await desk.shutdown()}
