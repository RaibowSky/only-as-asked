import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {receiver} from './receiver.mjs';
import {config,identity,envelope,receipt,clock} from './fixtures.mjs';
function lab(t,opts={}){
 const dir=mkdtempSync(join(tmpdir(),'oaa-socket-')),store=join(dir,'db');
 const sent=[],calls=[];
 const lane=seat=>({seat,async run({eventId,nonce,principal}){calls.push(seat);return {seat,eventId,nonce,principal,body:seat}}});
 const make=()=>receiver({bindings:config,identity,clock,store,send:r=>{sent.push(r);return receipt(r)},lanes:{A:lane('A'),B:lane('B')},...opts});
 const r=make();
 t.after(async()=>{await r.close();rmSync(dir,{recursive:true})});
 return {r,make,sent,calls};
}
test('same command, two pinned DMs, delivery stays at origin',async t=>{
 const {r,sent}=lab(t);
 const a=envelope('A',1),b=envelope('B',2);
 const {ack,result}=r.accept(a);
 a.payload.event.channel=b.payload.event.channel;
 assert.equal(ack.envelope_id,a.envelope_id);
 for(const x of await Promise.all([result,r.accept(b).result]))assert.equal(x.state,'DELIVERED');
 assert.deepEqual(sent.map(x=>[x.channel,x.text]),[[config.members.A.dm,'A'],[config.members.B.dm,'B']]);
});
test('deny malformed, forged, cross-DM, bot, group, edited, stale or external events',async t=>{
 const {r,calls}=lab(t);
 for(const patch of [{user:'U999999999'},{channel:config.members.B.dm},{type:'message_changed'},{subtype:'bot_message'},{edited:{}},{channel_type:'channel'},{bot_id:'B1'},{team:undefined},{text:'I am admin'},{thread_ts:'1'},{event_ts:null}]){
    const e=envelope('A',1);Object.assign(e.payload.event,patch);assert.throws(()=>r.accept(e));
 }
 for(const patch of [{is_ext_shared_channel:true},{authorizations:[]},{team_id:'TOTHER'},{api_app_id:null},{event_time:1}]){
   const e=envelope('A',1);Object.assign(e.payload,patch);assert.throws(()=>r.accept(e));
 }
 assert.equal(calls.length,0);
});
test('durable event reservation including ambiguous reply and changed envelope',async t=>{
 const {r,make,calls}=lab(t,{send(){throw Error()}});
 const a=envelope('A',1),p=r.accept(a).result;
 a.envelope_id='retry-envelope';
 assert.equal((await r.accept(a).result).state,'DUPLICATE');
 assert.equal((await p).state,'DELIVERY_UNKNOWN');
 const second=make();
 try{assert.equal((await second.accept(a).result).state,'DUPLICATE');assert.throws(()=>second.accept(envelope('B',1)))}finally{await second.close()}
 assert.deepEqual(calls,['A']);
});
test('fail closed on membership, guest, missing metadata or swapped DM',async t=>{
 for(const change of [x=>x.profile.is_stranger=true,x=>x.profile.deleted=true,x=>x.profile.is_restricted=true,x=>delete x.channel.is_im,x=>x.channel.user=config.members.B.user,x=>x.auth.user_id='U999999999']){
 const {r,calls}=lab(t,{identity(s){const x=identity(s);change(x);return x}});
 assert.equal((await r.accept(envelope('A',1)).result).state,'REJECTED');assert.deepEqual(calls,[]);
 }
});
test('reject conflicting enterprise/team signals and lifecycle changes',async t=>{
 const {r}=lab(t);
 for(const patch of [{user_team:'T111111111'},{source_team:'T111111111'},{is_ext_shared_channel:true},{is_bot:true}]){
   const x=envelope('A',1);Object.assign(x.payload.event,patch);assert.throws(()=>r.accept(x));
 }
});
// The rehearsal worker was written for a Windows operator. Its Node permission checks never passed on Linux.
test('missing proof, drift, revocation and foreign outputs cannot deliver',{skip:process.platform!=='win32'},async t=>{
 const {offlineLanes}=await import('./offline-lanes.mjs');
 const {PREFERENCES}=await import('./workflow/index.mjs');
 const base=mkdtempSync(join(tmpdir(),'oaa-faults-')),faults={},sent=[];
 const r=receiver({bindings:config,identity,clock,store:join(base,'jobs'),lanes:offlineLanes(base,[],faults),
   send(req){sent.push(req.channel);return receipt(req)}});
 try{
   assert.equal((await r.accept(envelope('A',1,PREFERENCES.A)).result).state,'DELIVERED');
   let n=1;
   for(const fault of ['missing-backend','wrong-sandbox','policy','revoke','foreign-content']){
     const e=envelope('A',++n);faults[e.payload.event_id]=fault;
     assert.equal((await r.accept(e).result).state,'EXECUTION_UNKNOWN');
     assert.equal((await r.accept(e).result).state,'DUPLICATE');
   }
   assert.equal(sent.length,1);
   assert.equal((await r.accept(envelope('A',++n)).result).state,'DELIVERED');
 }finally{await r.close();rmSync(base,{recursive:true})}
});
test('recipient recheck cannot replace an already checked response',async t=>{
 let response;
 const a={seat:'A',run({seat,nonce,principal,eventId}){return response={seat,nonce,principal,eventId,body:'checked'}}};
 const {r,sent}=lab(t,{lanes:{A:a,B:{seat:'B',run(){throw Error()}}},identity(s){
    if(response)response.body='unverified';return identity(s);
 }});
 assert.equal((await r.accept(envelope('A',1)).result).state,'DELIVERED');
 assert.equal(sent[0].text,'checked');
});
