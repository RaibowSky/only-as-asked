// Contract-level tests. The Kit's complete offline exercise uses real OpenClaw.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setImmediate as turn} from 'node:timers/promises';
import {receiver,RECEIVED} from './receiver.mjs';
import {config,clock,envelope,identity,receipt} from './fixtures.mjs';
import {TASK} from './workflow/index.mjs';

function setup(t,hooks={}){
 const base=mkdtempSync(join(tmpdir(),'kit-intake-'));
 const posts=[],calls=[],generation={A:1,B:1};
 let delta=0;
 const lane=seat=>({
   seat,
   capture:()=>generation[seat],
   current:n=>generation[seat]===n,
   async run({eventId,principal,nonce},lease){
     assert.equal(lease.generation,generation[seat]);
     assert.ok(lease.deadline>Date.now()&&lease.deadline<=Date.now()+300000);
     calls.push([seat,eventId]);
     await hooks.work?.(seat);
     return {seat,principal,nonce,eventId,body:'Report '+seat};
   }
 });
 const lanes={A:lane('A'),B:lane('B')};
 const r=receiver({bindings:config,lanes,store:join(base,'state.db'),clock:()=>clock()+delta,
   async identity(seat){await hooks.inspect?.(seat);return identity(seat)},
   async send(req){posts.push([req.channel,req.text]);await hooks.send?.(req);return receipt(req)}});
 t.after(async()=>{await r.close();rmSync(base,{recursive:true})});
 return {r,posts,calls,generation,advance:n=>{delta+=n},accept:(s,n)=>r.accept(envelope(s,n)).result};
}

test('Kit | simultaneous verification and receipt on separate seats, FIFO within a seat',async t=>{
 const gate=Promise.withResolvers();
 const {accept,posts,calls}=setup(t,{work:async s=>{if(s==='A')await gate.promise}});
 const first=accept('A',1),second=accept('A',2),peer=accept('B',3);
 try{
   assert.equal((await peer).state,'DELIVERED');
   assert.deepEqual(posts,[[config.members.A.dm,RECEIVED],[config.members.B.dm,RECEIVED],
     [config.members.B.dm,'Report B']]);
   assert.deepEqual(calls.map(c=>c[0]),['A','B']);
 }finally{gate.resolve()}
 for(const x of await Promise.all([first,second]))assert.equal(x.state,'DELIVERED');
 assert.deepEqual(calls.map(c=>c[0]),['A','B','A']);
});
test('Kit | queued requests cannot cross suspension and immediate restore',async t=>{
 const gate=Promise.withResolvers();
 const {accept,generation,posts,calls}=setup(t,{work:()=>gate.promise});
 const running=accept('A',1),queued=accept('A',2);
 await turn();
 generation.A=null;
 const blocked=accept('A',3);
 generation.A=2;
 gate.resolve();
 assert.deepEqual((await Promise.all([running,queued,blocked])).map(x=>x.state),
   ['EXECUTION_UNKNOWN','REJECTED','REJECTED']);
 assert.equal(calls.length,1);
 assert.deepEqual(posts,[[config.members.A.dm,RECEIVED]]);
 assert.equal((await accept('A',3)).state,'DUPLICATE');
 assert.equal((await accept('A',4)).state,'DELIVERED');
});
test('Kit | suspension during either identity check or after receipt prevents the next action',async t=>{
 for(const stage of ['admit','ack','recipient']){
   let reads=0;
   const {generation,accept,calls,posts}=setup(t,{
     inspect(){if(++reads===(stage==='admit'?1:stage==='recipient'?2:0))generation.B=null},
     send(){if(stage==='ack')generation.B=null}
   });
   assert.notEqual((await accept('B',2)).state,'DELIVERED');
   assert.equal(calls.length,stage==='recipient'?1:0);
   assert.equal(posts.length,stage==='admit'?0:1);
   assert.ok(posts.every(([,text])=>text===RECEIVED));
 }
});
test('Kit | a lost receipt suppresses work and cannot be replayed',async t=>{
 const {accept,calls,posts}=setup(t,{send(){throw Error('ambiguous')}});
 assert.equal((await accept('A',1)).state,'ACK_UNKNOWN');
 assert.equal((await accept('A',1)).state,'DUPLICATE');
 assert.equal(calls.length,0);assert.equal(posts.length,1);
});
test('Kit | retain both admission deadlines with an injected clock',async t=>{
 const queued=setup(t,{inspect(){queued.advance(120000)}});
 assert.equal((await queued.accept('A',1)).state,'REJECTED');
 assert.equal(queued.calls.length,0);assert.equal(queued.posts.length,0);
 const late=setup(t,{work(){late.advance(300000)}});
 assert.equal((await late.accept('B',2)).state,'EXECUTION_UNKNOWN');
 assert.deepEqual(late.posts,[[config.members.B.dm,RECEIVED]]);
});
test('Kit | close cancels pending delivery and rejects new intake',async t=>{
 const gate=Promise.withResolvers();
 const {r,accept,posts}=setup(t,{work:()=>gate.promise});
 const pending=accept('B',2);await turn();
 const closing=r.close();gate.resolve();
 await closing;
 assert.equal((await pending).state,'EXECUTION_UNKNOWN');
 assert.throws(()=>accept('A',1));
 assert.deepEqual(posts,[[config.members.B.dm,RECEIVED]]);
});
test('Kit | a decision never waits behind a report, and one message goes to the other person',async t=>{
 const gate=Promise.withResolvers(),base=mkdtempSync(join(tmpdir(),'kit-control-')),posts=[],open={A:1,B:1};
 let tell=[{seat:'A',text:'NING said yes.'}];
 const lane=seat=>({seat,capture:()=>open[seat],current:g=>open[seat]===g,async run({eventId,principal,nonce,text}){
   if(text===TASK)await gate.promise;
   return {seat,principal,nonce,eventId,body:'ok '+seat,...(text===TASK?{}:{tell})}}});
 const r=receiver({bindings:config,lanes:{A:lane('A'),B:lane('B')},store:join(base,'state.db'),clock,identity,
   async send(m){posts.push([m.channel,m.text]);return receipt(m)}});
 t.after(async()=>{gate.resolve();await r.close();rmSync(base,{recursive:true})});
 const {A,B}=config.members,say=(n,text)=>r.accept(envelope('B',n,text)).result;
 const slow=say(1,TASK);
 assert.equal((await say(2,'Allow Rainbow Sky')).state,'DELIVERED');
 assert.deepEqual(posts,[[B.dm,RECEIVED],[B.dm,'ok B'],[A.dm,'NING said yes.']]);
 // Nobody can be told anything by an unsafe, repeated or self-addressed message.
 for(const [n,bad] of [[3,[{seat:'B',text:'x'}]],[4,[{seat:'A',text:'<!here>'}]],[5,[{seat:'A',text:'x'},{seat:'A',text:'y'}]],[6,[{seat:'Z',text:'x'}]]]){
   tell=bad;assert.equal((await say(n,'Allow Rainbow Sky')).state,'EXECUTION_UNKNOWN');
 }
 assert.equal(posts.length,3);
 // A suspended person receives nothing. The sender still gets the answer.
 tell=[{seat:'A',text:'NING said yes.'}];open.A=null;
 const out=await say(7,'Allow Rainbow Sky');
 assert(out.state==='DELIVERED'&&out.told===false&&posts.length===4);
 gate.resolve();assert.equal((await slow).state,'DELIVERED');
});
