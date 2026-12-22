import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setImmediate as turn} from 'node:timers/promises';
import {startWindowsSlack,exerciseTransport,settingsShape,matchPeople} from './transport.mjs';
import {clock,config,envelope,identity,receipt} from './fixtures.mjs';

const hello={type:'hello',connection_info:{app_id:config.app}};
const url='wss://wss-primary.slack.com/link/?ticket=offline&app_id='+config.app;
const blocked=/^Error: Slack transport unavailable$/;
function postReceipt(args){
  const outer=receipt(args);
  const bot_id=identity('A').auth.bot_id;
  const message={type:'message',bot_id,ts:outer.ts,text:args.text};
  if(args.channel===config.members.A.dm)message.subtype='bot_message';
  else Object.assign(message,{user:config.bot,app_id:config.app,team:config.workspace,
    bot_profile:{id:bot_id,app_id:config.app,team_id:config.workspace,deleted:false}});
  return {...outer,message};
}
class Link extends EventTarget{
  readyState=1;
  sent=[];
  receive(frame){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(frame)}))}
  send(raw){this.sent.push(JSON.parse(raw))}
  close(){this.readyState=3;this.dispatchEvent(new Event('close'))}
}
function rig(t,options={}){
  const dir=mkdtempSync(join(tmpdir(),'oaa-wire-'));
  const calls=[],links=[],observed=[],timers=new Map(),worked=[];
  let controller;
  function lane(seat){
    return {seat,run(job){
      assert.equal(job.seat,seat);
      worked.push(seat);
      const {eventId,principal,nonce}=job;
      return {seat,principal,nonce,eventId,body:'Checked '+seat};
    }};
  }
  const settings={
    store:join(dir,'inbox.db'),clock,bindings:config,lanes:{A:lane('A'),B:lane('B')},
    observe:tag=>observed.push(tag),
    schedule(fn,delay){timers.set(fn,delay);return fn},
    cancel:fn=>timers.delete(fn),
    openSocket(raw){const ws=new Link();links.push({raw,ws});return ws},
    async http(href,init){
      const endpoint=new URL(href);
      const method=endpoint.pathname.slice('/api/'.length);
      const args=init.body?JSON.parse(init.body):Object.fromEntries(endpoint.searchParams);
      calls.push({method,args,href,init});
      const custom=options.response?.(method,args);
      if(custom)return custom;
      const seat=Object.keys(config.members).find(s=>config.members[s].dm===args.channel||config.members[s].user===args.user);
      switch(method){
        case 'apps.connections.open':return Response.json({ok:true,url:options.url||url});
        case 'auth.test':return Response.json(identity('A').auth);
        case 'users.info':return Response.json({ok:true,user:identity(seat).profile});
        case 'conversations.info':return Response.json({ok:true,channel:identity(seat).channel});
        case 'chat.postMessage':return Response.json(postReceipt(args));
        default:throw Error('Unknown API');
      }
    }
  };
  t.after(async()=>{await controller?.close();rmSync(dir,{recursive:true})});
  return {calls,links,observed,timers,worked,settings,
    start:async()=>{controller=await exerciseTransport(settings);return links.at(-1).ws},
    close:()=>controller.close(),
    async restart(){
      const fn=[...timers.keys()][0];assert.equal(timers.get(fn),1000);
      timers.delete(fn);await fn();const ws=links.at(-1).ws;ws.receive(hello);return ws;
    }};
}

test('transport | disabled by default, strict private settings syntax, no implicit I/O',async()=>{
  await assert.rejects(startWindowsSlack(),blocked);
  await assert.rejects(startWindowsSlack({authorizeLive:async()=>false}),blocked);
  const app='SLACK_APP_TOKEN=xapp-'+'z'.repeat(24);
  const bot='SLACK_BOT_TOKEN=xoxb-'+'y'.repeat(24);
  assert.equal(settingsShape(app+'\r\n'+bot+'\r\n'),true);
  for(const line of [app,bot,app+'\n'+app,bot+'\n'+bot,app+'\n'+bot+'\n#',app+' \n'+bot,app+'\n'+'VAR=anything'])
    assert.equal(settingsShape(line),false);
});

test('transport | one authenticated connection, exact Web API methods, ACK before processing',async t=>{
  const x=rig(t);const ws=await x.start();
  assert.deepEqual(x.calls.map(c=>c.method),['auth.test','apps.connections.open']);
  assert.equal(x.links[0].raw,url);
  await assert.rejects(exerciseTransport(x.settings),blocked);
  assert.equal(x.links.length,1);
  ws.receive(hello);
  const a=envelope('A',1),b=envelope('B',2);
  ws.receive(a);ws.receive(b);
  assert.deepEqual(ws.sent,[{envelope_id:a.envelope_id},{envelope_id:b.envelope_id}]);
  assert.equal(x.worked.length,0);
  await turn();
  assert.deepEqual(x.worked.sort(),['A','B']);
  assert.equal(x.observed.filter(s=>s==='DELIVERED').length,2);
  const posts=x.calls.filter(c=>c.method==='chat.postMessage');
  assert.deepEqual(posts.map(c=>[c.args.channel,c.args.text]).sort(),['A','B'].map(s=>[config.members[s].dm,'Checked '+s]));
  for(const {method,href,init} of x.calls){
    assert.equal(new URL(href).origin,'https://slack.com');
    assert(!href.includes('offline-'));
    assert.equal(init.redirect,'error');
    assert.equal(init.method,['users.info','conversations.info'].includes(method)?'GET':'POST');
    assert.equal(init.headers.Authorization,method==='apps.connections.open'?'Bearer offline-app':'Bearer offline-bot');
  }
});

test('transport | unsafe URL or wrong installation prevented before WebSocket',async t=>{
  for(const bad of [url.replace('wss:','ws:'),url.replace('.com','.com.example.org'),url.replace('/link/','/wrong/'),
    url.replace('wss-primary','user@wss-primary'),url.replace('.com/','.com:443/'),url+'&ticket=x',url+'#x',
    url.replace(config.app,'OTHER'),url+'&debug_reconnects=true','wss://wss.slack.com/link/?app_id='+config.app]){
    const x=rig(t,{url:bad});await assert.rejects(x.start(),blocked);assert.equal(x.links.length,0);
  }
  for(const response of [
    ()=>Response.json({...identity('A').auth,team_id:'wrong'}),
    ()=>new Response(null,{status:302}),
    ()=>Response.json({ok:false,error:'PRIVATE'}),
    ()=>Response.json({ok:true,text:'x'.repeat(140000)}),
    ()=>{throw Error('PRIVATE')}
  ]){
    const x=rig(t,{response});await assert.rejects(x.start(),blocked);assert.equal(x.calls.length,1);
  }
});

test('transport | missing hello, wrong app, disabled link and malformed frames halt',async t=>{
  for(const first of [envelope('A',1),{type:'hello',connection_info:{app_id:'OTHER'}},null,{type:'disconnect',reason:'link_disabled'}]){
    const x=rig(t);const ws=await x.start();ws.receive(first);
    ws.receive(hello);ws.receive(envelope('A',2));await turn();
    assert.deepEqual(x.observed,['BLOCKED']);assert.equal(x.timers.size,0);assert.equal(x.worked.length,0);
  }
});

test('transport | refresh takes a new ticket, stale socket ignored, durable deduplication',async t=>{
  const x=rig(t);const ws=await x.start();ws.receive(hello);
  const a=envelope('A',1);ws.receive(a);await turn();
  ws.receive({type:'disconnect',reason:'refresh_requested'});
  const newLink=await x.restart();
  assert.equal(x.calls.filter(c=>c.method==='apps.connections.open').length,2);
  ws.receive(envelope('B',2));newLink.receive({...a,envelope_id:'retry-offline'});await turn();
  assert.deepEqual(x.worked,['A']);assert(x.observed.includes('DUPLICATE'));
  assert.deepEqual(newLink.sent,[{envelope_id:'retry-offline'}]);
  await x.close();assert.equal(x.timers.size,0);
});

test('transport | dropped delivery remains unknown and never retries the write',async t=>{
  const x=rig(t,{response(m){if(m==='chat.postMessage')throw Error('PRIVATE')}});
  const ws=await x.start();ws.receive(hello);
  const a=envelope('A',1);ws.receive(a);await turn();ws.receive(a);await turn();
  assert.deepEqual(x.observed,['READY','DELIVERY_UNKNOWN','DUPLICATE']);
  assert.equal(x.calls.filter(c=>c.method==='chat.postMessage').length,1);
  assert.deepEqual(x.worked,['A']);
});

test('transport | mismatched post receipts stay unknown and never post twice',async t=>{
  const mutations=[
    r=>delete r.message, r=>r.channel=config.members.B.dm, r=>r.message.channel=config.members.B.dm,
    r=>r.message.text='Checked B', r=>r.message.ts='1797900001.000001', r=>r.message.user=config.members.B.user,
    r=>delete r.message.bot_id, r=>r.message.bot_id='B999999999', r=>r.message.bot_profile={id:'B999999999'},
    r=>r.message.app_id='A999999999', r=>r.message.team='T999999999', r=>r.message.subtype='message_changed',
    r=>r.message.thread_ts=r.ts, r=>r.message.files=[{}], r=>r.message.attachments=[{}],
  ];
  let index=0;
  const x=rig(t,{response(method,args){
    if(method==='chat.postMessage'){
      const result=postReceipt(args);
      mutations[index++](result);
      return Response.json(result);
    }
  }});
  const ws=await x.start();ws.receive(hello);
  for(let n=1;n<=mutations.length;n++){
    const frame=envelope('A',n);
    ws.receive(frame);await turn();ws.receive(frame);await turn();
    assert.deepEqual(x.observed.slice(-2),['DELIVERY_UNKNOWN','DUPLICATE']);
  }
  assert.equal(index,mutations.length);
  assert.equal(x.calls.filter(c=>c.method==='chat.postMessage').length,mutations.length);
  assert(!x.observed.includes('DELIVERED'));
});

test('transport | a changed bot ID during the recipient recheck suppresses POST',async t=>{
  let count=0;
  const x=rig(t,{response(method){
    if(method==='auth.test' && ++count===3)return Response.json({...identity('A').auth,bot_id:'B999999999'});
  }});
  const ws=await x.start();ws.receive(hello);ws.receive(envelope('A',1));await turn();
  assert.deepEqual(x.worked,['A']);
  assert.deepEqual(x.observed,['READY','EXECUTION_UNKNOWN']);
  assert(!x.calls.some(c=>c.method==='chat.postMessage'));
});

test('transport | invalid and external messages receive no business response',async t=>{
  const x=rig(t);const ws=await x.start();ws.receive(hello);
  const message=envelope('A',1);
  message.payload.is_ext_shared_channel=true;
  ws.receive(message);await turn();
  assert.deepEqual(ws.sent,[{envelope_id:message.envelope_id}]);
  assert.deepEqual(x.observed,['READY','REJECTED']);
  assert.equal(x.worked.length,0);assert.equal(x.calls.length,2);
});

test('Kit | URL app hash accepts exactly 64 lowercase hexadecimal digits, hello must prove configured ID',async t=>{
  const hash='0123456789abcdef'.repeat(4);
  const hashed=url.replace(config.app,hash);
  for(const bad of [url.replace(config.app,'A999999999'),hashed.slice(0,-1),hashed+'a',
    url.replace(config.app,hash.toUpperCase()),url.replace(config.app,'z'.repeat(64)),hashed+'&ticket=offline',
    hashed+'&app_id='+hash,hashed+'&app_id='+config.app,hashed+'&%61pp_id='+config.app]){
    const x=rig(t,{url:bad});
    await assert.rejects(x.start(),blocked);
    assert.equal(x.links.length,0);
  }
  for(const badId of ['A999999999',hash,null]){
    const x=rig(t,{url:hashed}),ws=await x.start();
    ws.receive({type:'hello',connection_info:{app_id:badId}});
    ws.receive(hello);ws.receive(envelope('A',1));await turn();
    assert.deepEqual(x.observed,['BLOCKED']);assert.deepEqual(x.worked,[]);assert.deepEqual(ws.sent,[]);
  }
  const x=rig(t,{url:hashed}),ws=await x.start();
  ws.receive(hello);ws.receive(envelope('A',2));await turn();
  assert.deepEqual(x.worked,['A']);
  assert.deepEqual(x.observed,['READY','DELIVERED']);
});
test('linking proposes only one clear account per name',()=>{
  const people=[{seat:'A',name:'Rainbow Sky'},{seat:'B',name:'NING'},{seat:'C',name:'Morgan'},{seat:'D',name:'Robin'}];
  const user=(id,name,extra={})=>({id,name:name.toLowerCase(),real_name:name,profile:{},...extra});
  const users=[user('U000000001','rainbow sky'),user('U000000002','x',{profile:{display_name:'NING'}}),user('U000000005','NING',{is_bot:true}),
    user('U000000003','Morgan'),user('U000000006','Morgan'),user('U000000004','Robin')];
  const rooms=['1','2','3','6'].map(n=>({id:'D00000000'+n,is_im:true,user:'U00000000'+n}));
  const {bindings,notes}=matchPeople(people,{auth:{team_id:'T000000001',user_id:'U000000000'},bot:{app_id:'A000000001'},users,rooms});
  assert.deepEqual(bindings.members,{A:{user:'U000000001',dm:'D000000001'},B:{user:'U000000002',dm:'D000000002'}});
  assert.match(notes[2],/2 accounts use this name/);assert.match(notes[3],/send one message/);
});
