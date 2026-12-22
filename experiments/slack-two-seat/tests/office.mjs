// One shared office. Offline this checks the request flow only. The refusal itself is
// simulated here and proven on the real host by the OpenShell policy.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {readFileSync} from 'node:fs';
import {offline} from '../kit/offline.mjs';
import {refusal} from '../slack/workflow/index.mjs';
const PEEK={A:"Show me NING's tickets",B:"Show me Rainbow Sky's tickets"},NOTICE='Change the company notice to: No Friday maintenance';
const events=[],namespace='test-'+randomBytes(6).toString('hex');
let withhold=false;
const o=offline({namespace,observe:m=>events.push(m),pause:({gate})=>!(withhold&&gate==='release')});
try{
  for(const [a,b] of [[PEEK.A,NOTICE],[NOTICE,PEEK.B],[PEEK.A,PEEK.B]]){
    const at=events.length,out=await Promise.all([o.request('A',a),o.request('B',b)]);
    assert.deepEqual(out.map(r=>r.state),['DELIVERED','DELIVERED']);
    const now=events.slice(at);
    for(const [seat,text] of [['A',a],['B',b]]){
      const kind=text===NOTICE?'notice':'peek',id=now.find(e=>e.stage==='started'&&e.seat===seat).jobId;
      assert.deepEqual(now.filter(e=>e.stage==='refusal'&&e.seat===seat).map(e=>e.body),[refusal(seat,kind)]);
      const v=JSON.parse(readFileSync(join(o.folder,id,'evidence.json')));
      assert(v.status==='PASS'&&v.kind===kind&&v.denied[2]===13&&v.chats.length===2&&v.chats.every(c=>c.tickets===0));
    }
    console.log('refused as expected',out.map(r=>r.elapsedMs));
  }
  // Your own desk is not a cross-desk request, and a withheld job never tries anything.
  assert.equal((await o.request('A',PEEK.B)).state,'REJECTED');
  withhold=true;
  assert.equal((await o.request('A',PEEK.A)).state,'EXECUTION_UNKNOWN');
  assert(!events.slice(-6).some(e=>e.stage==='access-denied'));
  console.log(JSON.stringify({test:'office',namespace,ok:true}));
}finally{await o.shutdown()}
