// Admission shared by the offline harness and the Windows Socket Mode adapter.
// The socket owner must attest metadata, never trust it in an event or model output.
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import {parseRequest,canRun,CONTROL} from './request.mjs';
export function check(ok){ if(!ok) throw Error('Slack admission blocked'); }
export const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const id=(v,p)=> typeof v==='string' && v.startsWith(p) && /^[A-Z][A-Z0-9]{8,18}$/.test(v);
const exact=(o,s)=>o && Object.keys(o).sort().join(' ')===s;
// This pilot accepts one workspace installation only. Optional signals are
// checked for contradictions, never used as proof in place of the bound tuple.
const optional=(o,k,v)=>!Object.hasOwn(o,k)||o[k]===v;
const none=(o,keys)=>keys.every(k=>optional(o,k,false));
const local=(o,keys,team)=>keys.every(k=>optional(o,k,team));
const noOrg=o=>optional(o,'enterprise_id',null)&&optional(o,'context_enterprise_id',null)&&optional(o,'is_enterprise_install',false);
const slackUserId=v=>(id(v,'U')||id(v,'W')) && v!=='USLACKBOT';
const stampValid=v=>typeof v==='string' && /^\d{10}\.\d{6}$/.test(v);
export function routes(raw) {
 const c=structuredClone(raw);
 check(exact(c,'app bot members workspace') && id(c.workspace,'T') && id(c.app,'A') && slackUserId(c.bot));
 const seats=Object.keys(c.members),all=Object.values(c.members);
 check(seats.length>=2 && seats.length<=20 && seats.every(s=>/^[A-Z]$/.test(s)));
 // IDs are opaque. A prefix is only a syntax filter, never evidence of DM type.
 for (const m of all) check(exact(m,'dm user') && slackUserId(m.user) && (id(m.dm,'D')||id(m.dm,'C')) && m.user!==c.bot);
 for(const k of ['user','dm'])check(new Set(all.map(m=>m[k])).size===all.length);
 return c;
}
const UNSAFE=/[<>&\u0000-\u0009\u000b-\u001f]/u;
function admit(c,env,now,free){
 const p=env.payload,m=p?.event;
 check(env.type==='events_api' && typeof env.envelope_id==='string' && /^[A-Za-z0-9-]{8,80}$/.test(env.envelope_id) &&
   (!Object.hasOwn(env,'accepts_response_payload')||typeof env.accepts_response_payload==='boolean'));
 check(p?.type==='event_callback' && p.api_app_id===c.app && p.team_id===c.workspace && noOrg(p) &&
   optional(p,'context_team_id',c.workspace) && optional(p,'is_ext_shared_channel',false) &&
   typeof p.event_id==='string' && /^Ev[A-Z0-9]{8,18}$/.test(p.event_id) &&
   Number.isSafeInteger(p.event_time) && p.event_time<=now+5 && p.event_time>=now-120);
 check(Array.isArray(p.authorizations) && p.authorizations.length===1);
 const a=p.authorizations[0];
 // The authorized installation is the bot. Only event.user is the sender.
 check(a?.user_id===c.bot && a.team_id===c.workspace && a.is_bot===true && a.is_enterprise_install===false && noOrg(a));
 check(m?.type==='message' && m.channel_type==='im' && noOrg(m) &&
    local(m,['team','team_id','user_team','source_team','context_team_id'],c.workspace) &&
    none(m,['is_ext_shared_channel','is_external','is_stranger','is_shared']) &&
    stampValid(m.ts) && stampValid(m.event_ts) && Math.abs(Number(m.ts)-p.event_time)<6 &&
    Math.abs(Number(m.event_ts)-p.event_time)<6 && Number(m.event_ts)>=Number(m.ts) &&
    !['subtype','is_bot','bot_id','bot_profile','app_id','edited','hidden','thread_ts','files','attachments',
      'previous_message','message','metadata','parent_user_id','deleted_ts','assistant_app_thread'].some(k=>Object.hasOwn(m,k)));
 const seat=Object.keys(c.members).find(k=>c.members[k].user===m.user && c.members[k].dm===m.channel);
 // Free wording is read later. It never decides who is speaking.
 check(seat && (free?typeof m.text==='string' && m.text.trim() && m.text.length<=4000:parseRequest(m.text)));
 return Object.freeze({seat,eventId:p.event_id,text:m.text,principal:hash([c.workspace,c.app,c.bot,m.user,m.channel]),stamp:m.ts});
}
function member(c,job,identity){
 const {user,dm}=c.members[job.seat];
 const {auth,profile:u,channel:d}=identity;
 check(auth?.ok===true && auth.team_id===c.workspace && auth.user_id===c.bot && id(auth.bot_id,'B') && noOrg(auth));
 // is_app_user means authorized to use the app, not a classifier for humans.
 // is_stranger=false (or omitted) also occurs for Slack Connect members.
 check(u?.id===user && u.team_id===c.workspace && noOrg(u) && optional(u,'enterprise_user',null) &&
   local(u,['team','context_team_id'],c.workspace) &&
   ['deleted','is_bot','is_restricted','is_ultra_restricted'].every(k=>u[k]===false) &&
   !Object.hasOwn(u,'bot_id') && (!Object.hasOwn(u,'is_app_user')||typeof u.is_app_user==='boolean') &&
   none(u,['is_stranger','is_external','is_agentforce_bot','is_workflow_bot','is_forgotten','is_invited_user','is_profile_only_user']));
 if(Object.hasOwn(u,'profile')){
   const nested=u.profile;
   check(nested && typeof nested==='object' && !Array.isArray(nested) && !Object.hasOwn(nested,'bot_id') &&
     local(nested,['team','team_id'],c.workspace) && none(nested,['is_bot','is_external','is_stranger','is_ultra_restricted']) &&
     (nested.is_restricted===null || optional(nested,'is_restricted',false)));
 }
 // conversations.info returns a compact IM object. Its peer and type remain mandatory.
 check(d?.id===dm && d.is_im===true && d.user===user && noOrg(d) &&
   local(d,['team_id','context_team_id','conversation_host_id'],c.workspace) &&
   optional(d,'is_private',true) && optional(d,'num_members',2) &&
   none(d,['is_mpim','is_channel','is_group','is_shared','is_ext_shared','is_org_shared','is_pending_ext_shared',
           'is_ext_ws_shared','is_user_deleted','is_archived','is_frozen','is_migrating','has_barrier']));
 for(const k of ['connected_team_ids','pending_connected_team_ids','pending_shared']){
   if(Object.hasOwn(d,k))check(Array.isArray(d[k]) && d[k].length===0);
 }
 for(const [record,k] of [[u,'teams'],[d,'shared_team_ids'],[d,'internal_team_ids']]){
   if(Object.hasOwn(record,k))check(Array.isArray(record[k]) && record[k].every(v=>v===c.workspace));
 }
 if(Object.hasOwn(d,'members'))check(Array.isArray(d.members) && d.members.length===2 &&
   d.members.includes(c.bot) && d.members.includes(user));
}
export const RECEIVED='收到，正在準備交班報告。';
export const RECEIVED_EN='Got it. Preparing your handoff.';
// Fixed texts only. The request picks a language, never any content.
export const TRYING='收到，正在你的沙盒裡嘗試。';
export const TRYING_EN='Got it. Trying that in your sandbox.';
export const READING='收到，正在看你的工單。';
export const READING_EN='Got it. Looking at your tickets.';
export const ACKS=Object.freeze([RECEIVED,RECEIVED_EN,TRYING,TRYING_EN,READING,READING_EN]);
export const receivedFor=(text,kind=parseRequest(text)?.kind)=>{
 const english=!/[\u3400-\u9fff]/u.test(text);
 return kind==='report'?(english?RECEIVED_EN:RECEIVED):kind==='ask'?(english?READING_EN:READING):(english?TRYING_EN:TRYING);
};
export function receiver({bindings,store,identity,lanes,send,clock=Date.now}){
 const c=routes(bindings),seats=Object.keys(c.members);
 check(typeof store==='string' && store && store!==':memory:' && new Set(seats.map(s=>lanes[s])).size===seats.length &&
   seats.every(s=>lanes[s]?.seat===s && typeof lanes[s].run==='function'));
 const workers=Object.fromEntries(seats.map(s=>[s,lanes[s].run.bind(lanes[s])]));
 // Kit lanes capture a lease synchronously at admission. The paired hooks are
 // mandatory for every seat in Kit mode. Old offline fixtures have neither.
 const guarded=seats.some(s=>'capture' in lanes[s] || 'current' in lanes[s]);
 const guards={};
 if(guarded)for(const s of seats){
   check(typeof lanes[s].capture==='function'&&typeof lanes[s].current==='function');
   guards[s]={capture:lanes[s].capture.bind(lanes[s]),current:lanes[s].current.bind(lanes[s])};
 }
 // With a reader, any wording is admitted and becomes a known request before it is queued.
 const free=guarded&&seats.every(s=>typeof lanes[s].understand==='function');
 const readers=free?Object.fromEntries(seats.map(s=>[s,lanes[s].understand.bind(lanes[s])])):{};
 const pending=new Set(),waiting=Object.fromEntries(seats.map(s=>[s,0])),reading=Object.fromEntries(seats.map(s=>[s,Promise.resolve()]));
 let closing;
 const db=new DatabaseSync(store);
 db.exec("PRAGMA synchronous=FULL; PRAGMA busy_timeout=1500; CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY, message TEXT UNIQUE NOT NULL, seat TEXT NOT NULL, digest TEXT NOT NULL, state TEXT NOT NULL)");
 const reserve=db.prepare("INSERT INTO events VALUES(?,?,?,?,'RESERVED') ON CONFLICT DO NOTHING");
 const update=db.prepare("UPDATE events SET state=? WHERE id=? AND state=?");
 // Work is one at a time per person. Decisions such as allow or suspend have their
 // own queue, so they never wait behind a report that is still being written.
 const tails=Object.fromEntries(seats.flatMap(s=>[[s,Promise.resolve()],[s+' control',Promise.resolve()]]));
 const inspect=async j=>member(c,j,await identity(j.seat));
 function accept(input){
   check(!closing);
   const received=clock(),wall=Date.now(),tick=performance.now();
   const elapsed=()=>Math.max(clock()-received,Date.now()-wall,Math.floor(performance.now()-tick));
   const frame=structuredClone(input);
   const job=admit(c,frame,Math.floor(clock()/1000),free);
   const {seat,eventId,principal,stamp}=job;
   const id=hash(eventId), msg=hash([principal,stamp]),digest=hash(job);
   const ack=Object.freeze({envelope_id:frame.envelope_id});
   if(!reserve.run(id,msg,seat,digest).changes){
      check(db.prepare('SELECT id FROM events WHERE id=? AND message=? AND digest=?').get(id,msg,digest));
      return {ack,result:Promise.resolve({seat,state:'DUPLICATE'})};
   }
   let generation;
   if(guarded){
     try{
       check(free?waiting[seat]<8:canRun(parseRequest(job.text),seat));
       generation=guards[seat].capture(job);
       check(Number.isSafeInteger(generation)&&generation>0);
     }catch{
       check(update.run('REJECTED',id,'RESERVED').changes===1);
       return {ack,result:Promise.resolve({seat,state:'REJECTED'})};
     }
   }
   function authorized(limit){
     check(elapsed()<limit);
     if(guarded)check(!closing&&guards[seat].current(generation)===true);
   }
   const channel=c.members[seat].dm;
   const post=async(text,to=channel)=>{
     const channel=to;
     const receipt=await send(Object.freeze({channel,text,mrkdwn:false,unfurl_links:false,unfurl_media:false,parse:'none'}));
     check(receipt?.ok===true && receipt.channel===channel && stampValid(receipt.ts));
   };
   // One queue for decisions, one for work. Both keep the order of a person's messages.
   function enqueue(request){
     const control=CONTROL.includes(request.kind),queue=guarded&&control?seat+' control':seat;
     const run=tails[queue].then(()=>perform(request,control));
     tails[queue]=run.catch(()=>{});
     return run;
   }
   async function perform(request,control){
     const start=clock();
     let state='RESERVED',told;
     function transition(to){check(update.run(to,id,state).changes===1);state=to}
     try{
       authorized(120000);
       await inspect(job);
       authorized(120000);
       if(guarded&&!control){
         transition('ACK_SENDING');
         authorized(120000);
         await post(receivedFor(job.text,request.kind));
         transition('ACKED');
         authorized(120000);
       }
       const nonce=randomUUID();
       transition('RUNNING');
       authorized(120000);
       const task=Object.freeze({...job,nonce});
       const reply=structuredClone(await (guarded?
         workers[seat](task,Object.freeze({generation,deadline:wall+300000,...(free?{request}:{})})):workers[seat](task)));
       const tell=reply?.tell??[];
       check(exact(reply,'body eventId nonce principal seat'+(guarded&&Object.hasOwn(reply,'tell')?' tell':'')) && reply.eventId===eventId && reply.nonce===nonce &&
         reply.principal===principal && reply.seat===seat && typeof reply.body==='string' && reply.body.length>0 &&
         reply.body.length<3000 && !UNSAFE.test(reply.body));
       check(Array.isArray(tell) && tell.length<=1 && tell.every(t=>exact(t,'seat text') && seats.includes(t.seat) && t.seat!==seat &&
         typeof t.text==='string' && t.text.length>0 && t.text.length<400 && !UNSAFE.test(t.text)));
       const body=reply.body;
       check(request.kind!=='preference' || body==='偏好已儲存。');
       authorized(300000);
       await inspect(job);
       authorized(300000);
       transition('SENDING');
       // No await or user callback between this check and invoking the POST.
       authorized(300000);
       await post(body);
       transition('DELIVERED');
       // One short fixed message to the other person of a request, for example
       // "may they look once?". It never carries file contents.
       for(const {seat:other,text} of tell){
         try{
           const g=guards[other].capture();
           await inspect({seat:other});
           check(g && !closing && guards[other].current(g)===true);
           await post(text,c.members[other].dm);
         }catch{told=false}
       }
     }catch{ transition(state==='RESERVED'?'REJECTED':state==='SENDING'?'DELIVERY_UNKNOWN':state==='ACK_SENDING'?'ACK_UNKNOWN':'EXECUTION_UNKNOWN'); }
     return {seat,state,...(told===false?{told}:{}),queueMs:start-received,elapsedMs:clock()-received};
   }
   let result;
   if(free){
     waiting[seat]++;
     const read=reading[seat].then(async()=>{
       try{
         authorized(120000);
         await inspect(job);
         authorized(120000);
         return structuredClone(await readers[seat](job,generation));
       }catch{}
     });
     reading[seat]=read;
     result=read.then(request=>{
       if(request&&canRun(request,seat))return enqueue(Object.freeze(request));
       check(update.run('REJECTED',id,'RESERVED').changes===1);
       return {seat,state:'REJECTED'};
     }).finally(()=>{waiting[seat]--});
   }else result=enqueue(parseRequest(job.text));
   const settled=result.catch(()=>{}).finally(()=>pending.delete(settled));
   pending.add(settled);
   return {ack,result};
 }
 return {accept,close:()=>closing??=Promise.all(pending).then(()=>db.close())};
}
