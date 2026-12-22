// Synthetic message.im contract probes. No Slack transport or credentials.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {bindSocket} from './socket.mjs';
import {TASK} from './workflow/index.mjs';

const workspace='T90000001',app='A90000001',bot='W90000001',other='T90000002';
const bindings={workspace,app,bot,members:{A:{user:'W90000002',dm:'C90000001'},B:{user:'U90000003',dm:'D90000002'}}};
const now=1797900000;
function example(seat,n){
  const {dm,user}=bindings.members[seat];
  const ts=now+'.'+String(n).padStart(6,'0');
  return {
    frame:{type:'events_api',envelope_id:randomUUID(),accepts_response_payload:false,
      payload:{type:'event_callback',team_id:workspace,api_app_id:app,event_time:now,
        event_id:'Ev'+String(n).padStart(8,'0'),
        authorizations:[{enterprise_id:null,team_id:workspace,user_id:bot,is_bot:true,is_enterprise_install:false}],
        event:{type:'message',channel:dm,user,text:TASK,ts,event_ts:now+'.900000',channel_type:'im'}}},
    auth:{ok:true,team_id:workspace,user_id:bot,bot_id:'B90000001'},
    person:{ok:true,user:{id:user,team_id:workspace,deleted:false,is_restricted:false,is_ultra_restricted:false,
      is_bot:false,profile:{team:workspace,display_name:'A'}}},
    room:{ok:true,channel:{id:dm,created:now-100,is_im:true,is_org_shared:false,user,is_open:true}}
  };
}
function harness(t){
  const dir=mkdtempSync(join(tmpdir(),'oaa-contract-'));
  let current,n=0,checked=0;
  const work=[],posts=[],acks=[];
  const socket={protocol:'slack-socket-mode',team:workspace,app,bot,
    ack(body){acks.push(body)},
    call(method,params){
      const {seat,sample,change}=current;
      const {dm,user}=bindings.members[seat];
      switch(method){
        case 'auth.test':
          if(++checked===2)change(sample);
          assert.deepEqual(params,{});
          return sample.auth;
        case 'users.info':assert.deepEqual(params,{user});return sample.person;
        case 'conversations.info':assert.deepEqual(params,{channel:dm});return sample.room;
        case 'chat.postMessage':
          posts.push(params.channel);
          return {ok:true,channel:params.channel,ts:now+'.999999'};
        default:throw Error('Unexpected method');
      }
    }};
  const lane=seat=>({seat,run({nonce,eventId,principal}){
    work.push(seat);
    return {seat,eventId,principal,nonce,body:'Reviewed handoff'};
  }});
  const rx=bindSocket({socket,bindings,store:join(dir,'events.sqlite'),lanes:{A:lane('A'),B:lane('B')},clock:()=>now*1000});
  t.after(async()=>{await rx.close();rmSync(dir,{recursive:true})});
  return {work,posts,acks,send(seat,edit=()=>{},change=()=>{}){
    const sample=example(seat,++n);
    checked=0;
    edit(sample);
    current={seat,sample,change};
    return rx.onEnvelope(socket,sample.frame);
  }};
}

test('official compact IM and user shapes, bot installation separate from the sender', async t=>{
  const h=harness(t);
  assert.equal((await h.send('A',x=>{x.person.user.is_app_user=true})).state,'DELIVERED');
  assert.equal((await h.send('B',x=>{
    delete x.room.channel.is_org_shared;
    x.room.channel.is_user_deleted=false;
    x.person.user.profile.is_restricted=null;
  })).state,'DELIVERED');
  assert.deepEqual(h.work,['A','B']);
  assert.deepEqual(h.posts,[bindings.members.A.dm,bindings.members.B.dm]);
  for(const body of h.acks)assert.deepEqual(Object.keys(body),['envelope_id']);
});

test('expanded responses agree on team, exact member pair and absence of sharing',async t=>{
  const h=harness(t);
  const result=await h.send('B',x=>{
    Object.assign(x.frame.payload,{is_ext_shared_channel:false,context_team_id:workspace});
    Object.assign(x.frame.payload.event,{team:workspace,source_team:workspace,user_team:workspace});
    Object.assign(x.person.user,{is_stranger:false,is_external:false,is_app_user:false});
    Object.assign(x.room.channel,{is_private:true,is_shared:false,is_ext_shared:false,is_mpim:false,is_user_deleted:false,
      is_archived:false,context_team_id:workspace,shared_team_ids:[workspace],internal_team_ids:[workspace],
      pending_connected_team_ids:[],connected_team_ids:[],members:[bindings.members.B.user,bot]});
  });
  assert.equal(result.state,'DELIVERED');
});

test('missing or contradictory provenance never reaches a worker',t=>{
  const h=harness(t);
  for(const change of [
    f=>f.accepts_response_payload='false',f=>f.type='interactive',f=>delete f.envelope_id,
    f=>f.payload.context_team_id=other,f=>f.payload.team_id=other,f=>delete f.payload.api_app_id,
    f=>f.payload.is_ext_shared_channel=true,f=>f.payload.is_ext_shared_channel=null,
    f=>f.payload.authorizations[0].is_bot=false,f=>f.payload.authorizations[0].user_id=bindings.members.A.user,
    f=>f.payload.authorizations[0].is_enterprise_install=true,f=>f.payload.authorizations[0].team_id=other,
    f=>f.payload.event.channel_type='mpim',f=>delete f.payload.event.user,f=>f.payload.event.team=null,
    f=>f.payload.event.channel=bindings.members.B.dm,f=>f.payload.event.team_id=other,
    f=>f.payload.event.event_ts=now+'.000000',f=>f.payload.event.event_ts=(now+60)+'.000000',
    f=>f.payload.event.user='USLACKBOT',f=>f.payload.event.is_external=true,f=>f.payload.event.is_stranger=true
  ])assert.throws(()=>h.send('A',x=>change(x.frame)));
  assert.deepEqual(h.work,[]);
  assert.deepEqual(h.posts,[]);
});

test('absent is_stranger never grants local membership on its own',async t=>{
  const h=harness(t);
  for(const change of [
    x=>x.auth.ok=false,x=>delete x.auth.bot_id,x=>x.auth.team_id=other,x=>x.person.ok=false,
    x=>x.person.user.team_id=other,x=>delete x.person.user.team_id,x=>x.person.user.profile.team=other,
    x=>x.person.user.profile.bot_id='B90000001',x=>x.person.user.is_bot=true,x=>delete x.person.user.deleted,
    x=>x.person.user.is_ultra_restricted=true,x=>delete x.person.user.is_restricted,
    x=>x.person.user.is_stranger='false',x=>x.person.user.is_stranger=null,x=>x.person.user.is_external=true,
    x=>x.person.user.is_invited_user=true,x=>x.person.user.is_profile_only_user=true,x=>x.person.user.is_workflow_bot=true,
    x=>{x.person.user.is_stranger=false;x.person.user.team_id=other},
    x=>{x.person.user.is_stranger=false;x.room.channel.connected_team_ids=[other]}
  ])assert.equal((await h.send('A',change)).state,'REJECTED');
  assert.deepEqual(h.work,[]);
  assert.deepEqual(h.posts,[]);
});

test('DM identity depends on type, peer, workspace and consistent sharing signals',async t=>{
  const h=harness(t);
  for(const values of [
    {id:bindings.members.B.dm},{user:bindings.members.B.user},{user:null},{is_im:false},{is_mpim:true},{is_group:true},
    {is_archived:true},{is_user_deleted:true},{is_frozen:true},{is_private:false},{context_team_id:other},
    {is_ext_shared:true},{is_shared:true},{is_ext_shared:'false'},{is_org_shared:true},{is_pending_ext_shared:true},
    {pending_connected_team_ids:[other]},{internal_team_ids:[workspace,other]},{shared_team_ids:[other]},
    {members:[bot,bindings.members.B.user]},{num_members:3},{has_barrier:true}
  ])assert.equal((await h.send('A',x=>Object.assign(x.room.channel,values))).state,'REJECTED');
  assert.equal((await h.send('A',x=>x.room.ok=false)).state,'REJECTED');
  assert.deepEqual(h.work,[]);
  assert.deepEqual(h.posts,[]);
});

test('loss of local membership or peer continuity before delivery suppresses the reply',async t=>{
  const h=harness(t);
  for(const change of [x=>x.person.user.is_external=true,x=>x.room.channel.user=bindings.members.B.user,
    x=>x.auth.team_id=other,x=>x.room.channel.is_pending_ext_shared=true])
    assert.equal((await h.send('A',undefined,change)).state,'EXECUTION_UNKNOWN');
  assert.deepEqual(h.work,['A','A','A','A']);
  assert.deepEqual(h.posts,[]);
});
