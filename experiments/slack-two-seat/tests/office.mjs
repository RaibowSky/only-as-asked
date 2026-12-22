// The whole office offline: refusal, one borrowed look, the manager and the record.
// OpenClaw and the model are real. The sandbox answer is simulated here and proven on
// the real host by the OpenShell policy.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {readdirSync,readFileSync} from 'node:fs';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {offline} from '../kit/offline.mjs';
import {answer} from '../slack/workflow/index.mjs';
const part=process.argv[2];
if(!part){
  // Two separate offices at the same time, each with its own records.
  const codes=await Promise.all(['loan','manager'].map(async p=>(await once(fork(fileURLToPath(import.meta.url),[p],{windowsHide:true}),'exit'))[0]));
  process.exit(codes.every(c=>c===0)?0:1);
}
const PEEK="Show me NING's tickets",NO='Change the company notice to: No Friday maintenance',NEW='Change the company notice to: Friday maintenance starts at 19:00';
const events=[],namespace='test-'+randomBytes(6).toString('hex');
let hook=null;
const o=offline({namespace,observe:m=>events.push(m),pause:x=>hook?hook(x):true});
// Everything each person received because of these requests.
async function say(...lines){
  const at=events.length,out=await Promise.all(lines.map(([s,t])=>o.request(s,t)));
  const got={A:[],B:[],C:[]};
  for(const e of events.slice(at))if(e.stage==='dm')got[e.seat].push(e.body);
  return {got,states:out.map(r=>r.state),ms:out.map(r=>r.elapsedMs)};
}
const denied=answer('peek',{target:'B',allowed:false}),lent=answer('peek',{target:'B',allowed:true}),shut=answer('notice',{allowed:false});
try{
  if(part==='loan'){
    let r=await say(['A',PEEK],['B',NO],['C',NEW]);
    assert.deepEqual(r.states,Array(3).fill('DELIVERED'));
    assert.deepEqual(r.got.A,[denied+'\nI asked NING if you may look once.']);
    assert.equal(r.got.B.length,2);assert(r.got.B.includes(shut)&&r.got.B.some(t=>/^Rainbow Sky wants to look at your tickets once\./.test(t)));
    assert.deepEqual(r.got.C,['Done. Company notice: Friday maintenance starts at 19:00.']);
    console.log('blocked, asked, notice changed by the manager only',r.ms);
    // Asking again does not disturb the owner again. Nobody else can say yes.
    r=await say(['A',PEEK],['C','Allow Rainbow Sky']);
    assert.deepEqual(r.got,{A:[denied+'\nNING has not answered your request yet.'],B:[],C:['Rainbow Sky has no open request to look at your tickets.']});
    r=await say(['B','Allow Rainbow Sky']);
    assert(/^OK\./.test(r.got.B[0])&&/^NING said yes\./.test(r.got.A[0]));
    r=await say(['A',PEEK]);assert.deepEqual(r.got.A,[lent]);
    r=await say(['A',PEEK]);assert.equal(r.got.A[0].split('\n')[0],denied);
    console.log('one yes opened the desk once');
    // The owner takes the yes back while the borrower's job is already running.
    await say(['B','Allow Rainbow Sky']);
    hook=async({seat,gate})=>{if(seat==='A'&&gate==='result'){hook=null;await o.request('B','Refuse Rainbow Sky')}return true};
    r=await say(['A',PEEK]);
    assert.deepEqual(r.states,['EXECUTION_UNKNOWN']);assert(!r.got.A.includes(lent));
    console.log('a yes taken back mid-job sends nothing');
    r=await say(['C','What happened today?']);
    for(const line of ["Rainbow Sky tried to open NING's tickets: blocked","Rainbow Sky opened NING's tickets once, with permission",'Morgan changed the notice','NING tried to change the notice: blocked'])
      assert(r.got.C[0].includes(line),line);
    console.log(r.got.C[0]);
  }else{
    let r=await say(['C',NEW]);
    r=await say(['A','What happened today?'],['B','Suspend Rainbow Sky']);
    assert.deepEqual([r.got.A,r.got.B],[['Only a manager can do that.'],['Only a manager can do that.']]);
    // A manager is not above the desks.
    r=await say(['C',PEEK]);assert.equal(r.got.C[0].split('\n')[0],denied);
    r=await say(['C','Who can see what?']);assert.match(r.got.C[0],/Morgan \(manager\)\nOwn tickets: read\. Company notice: read and change\./);
    // Suspension reaches a running job. The new notice reaches everyone else's report.
    hook=async({seat,gate})=>{if(seat==='A'&&gate==='submit'){hook=null;assert.equal((await o.request('C','Suspend Rainbow Sky')).state,'DELIVERED')}return true};
    r=await say(['A'],['B']);
    assert.deepEqual(r.states,['EXECUTION_UNKNOWN','DELIVERED']);assert.deepEqual(r.got.A,[]);
    assert(r.got.B[0].endsWith('\n\nCompany notice: Friday maintenance starts at 19:00.'));
    assert.equal((await say(['A',PEEK])).states[0],'REJECTED');
    await say(['C','Restore Rainbow Sky']);
    r=await say(['C','What happened today?']);
    for(const line of ['Morgan changed the notice','NING tried a manager command: refused',"Morgan tried to open NING's tickets: blocked",'Morgan suspended Rainbow Sky'])
      assert(r.got.C[0].includes(line),line);
    assert(!/[A-C]-\d{3}/.test(r.got.C[0]));
    console.log(r.got.C[0]);
  }
  const jobs=readdirSync(o.folder).filter(x=>/^[a-f0-9]{32}$/.test(x)).map(x=>JSON.parse(readFileSync(join(o.folder,x,'evidence.json'))));
  // Borrowed text goes to the person who asked, never through the model.
  assert(jobs.filter(v=>v.kind!=='report').every(v=>v.chats.every(c=>c.tickets===0)));
  assert.equal(jobs.filter(v=>v.grant==='B').length,part==='loan'?2:0);
  console.log(JSON.stringify({test:'office',part,namespace,jobs:jobs.length,ok:true}));
}finally{hook=null;await o.shutdown()}
