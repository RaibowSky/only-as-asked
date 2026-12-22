// Trusted operator. Each desk has its own queue in receiver.mjs.
// The supervisor owns the only copy of the current authorization generation.
import {DatabaseSync} from 'node:sqlite';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {createInterface} from 'node:readline';
import {mkdirSync,lstatSync,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {root,childEnv,settings,packages,python} from './config.mjs';
import {check,hash,routes} from '../slack/receiver.mjs';
import {principalOf} from '../slack/employee.mjs';
import {parseRequest,canRun,attemptOf,CONTROL,MANAGER} from '../slack/request.mjs';
import {understand,situation,sort,words} from '../slack/understand.mjs';
import {confirmDelivery,PREFERENCES} from '../slack/workflow/index.mjs';
import {office as synthetic} from '../slack/fixtures.mjs';
import {PEOPLE,NOTICE,person,manages,permits} from '../slack/people.mjs';
import {records} from './records.mjs';

const live=new WeakMap();
export function assertKitLiveLanes(lanes,bindings){
  return live.get(lanes)===hash(routes(bindings));
}
function directory(path){
  mkdirSync(path,{recursive:true,mode:0o700});
  check(lstatSync(path).isDirectory()&&realpathSync.native(path)===resolve(path));
}
function database(folder,name){
  const file=join(folder,name);
  for(const suffix of ['','-journal','-wal','-shm']){
    const f=file+suffix,s=lstatSync(f,{throwIfNoEntry:false});
    if(s)check(s.isFile()&&s.nlink===1&&realpathSync.native(f)===f);
  }
  return new DatabaseSync(file);
}
const CONFIRM=2*60000;
export function office({mode,bindings,namespace=mode,observe=()=>{},pause=null,ask=null}){
  const cfg=settings(mode==='live');
  check(mode==='offline'||!ask);
  const reader=ask??(m=>sort({model:cfg.model,...m}));
  packages();
  const exe=python(cfg),b=routes(bindings);
  // A desk without a Slack account exists but cannot be used. An account without a desk is an error.
  const seats=Object.keys(b.members).sort();
  check(seats.every(s=>PEOPLE.some(p=>p.seat===s)));
  check(mode==='live'?namespace==='live'&&pause===null:
    mode==='offline'&&hash(b)===hash(synthetic)&&/^(offline|test-[a-f0-9]{12})$/.test(namespace));
  const folder=join(root,'.state',namespace);
  directory(join(root,'.state'));directory(folder);
  // An OS-backed lock is released even after a hard process termination.
  const lock=database(folder,'owner.sqlite');
  let db;
  try{
    lock.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');
    db=database(folder,'office.sqlite');
    db.exec('PRAGMA synchronous=FULL;CREATE TABLE IF NOT EXISTS roster(seat TEXT PRIMARY KEY, principal TEXT UNIQUE, generation INTEGER NOT NULL, enabled INTEGER NOT NULL);'+
      'CREATE TABLE IF NOT EXISTS restored(seat TEXT PRIMARY KEY,afterMs INTEGER NOT NULL);'+
      'CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,seat TEXT NOT NULL,generation INTEGER NOT NULL,event TEXT UNIQUE NOT NULL,sandbox TEXT UNIQUE,status TEXT NOT NULL);');
    // Somebody new gets a first row. An existing row never changes to another account.
    db.exec('BEGIN IMMEDIATE');
    for(const s of seats)db.prepare('INSERT INTO roster VALUES(?,?,1,1) ON CONFLICT(seat) DO NOTHING').run(s,principalOf(b,s));
    db.exec('COMMIT');
    for(const s of seats){
      const r=db.prepare('SELECT * FROM roster WHERE seat=?').get(s);
      check(r.principal===principalOf(b,s)&&[0,1].includes(r.enabled)&&Number.isSafeInteger(r.generation)&&r.generation>0);
    }
    db.exec("UPDATE jobs SET status='INTERRUPTED' WHERE status='STARTED'");
  }catch(e){db?.close();lock.close();throw e}
  const book=records(db,NOTICE);
  let closing=false,finished=false;
  const running=new Map();
  const read=s=>db.prepare('SELECT generation,enabled FROM roster WHERE seat=?').get(s);
  function current(s,g){
    if(closing)return false;
    const r=read(s);
    return r.enabled===1&&r.generation===g;
  }
  function status(){
    return Object.fromEntries(seats.map(s=>[s,{...read(s),busy:running.has(s)}]));
  }
  function change(action,seat,by=null){
    check(!closing&&seats.includes(seat)&&['suspend','restore'].includes(action));
    const enable=Number(action==='restore');
    let result;
    db.exec('BEGIN IMMEDIATE');
    try{
      result=db.prepare('UPDATE roster SET enabled=?,generation=generation+? WHERE seat=? AND enabled<>?')
        .run(enable,enable,seat,enable);
      if(enable&&result.changes)db.prepare('INSERT OR REPLACE INTO restored VALUES(?,?)').run(seat,Date.now());
      db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e}
    if(result.changes){
      if(!enable)book.dropLoans(seat);
      book.log(by,action,seat);
      observe({stage:action,seat,generation:read(seat).generation});
      if(!enable)running.get(seat)?.wake();
    }
    return status();
  }
  // The model only suggests what somebody meant. A change of rights or of the notice waits
  // here for that same person's own yes. Exact sentences were read by code and do not wait.
  const questions=new Map(),latest=new Map();
  async function listen(job,generation){
    const {seat}=job,w=words(job.text),say=text=>({kind:'say',text});
    const past=latest.get(seat),last=past&&Date.now()-past.at<10*60000?past:null;
    const r=await understand({seat,text:job.text,members:b.members,ask:reader,now:situation(seat,{last,lent:book.lent(seat),waiting:book.waiting(seat)})});
    if(['ask','report','peek'].includes(r.kind))latest.set(seat,{kind:{ask:'question',report:'handoff',peek:'look at the tickets of'}[r.kind],target:r.target,at:Date.now()});
    // "Show me then" after a yes means the one desk that was just lent.
    const lent=r.look?book.lent(seat):[];
    if(lent.length===1)return {kind:'peek',target:lent[0]};
    const open=questions.get(seat);
    questions.delete(seat);
    observe({stage:'understood',seat,kind:r.kind,...(r.exact?{exact:true}:{}),...(r.target?{target:r.target}:{})});
    if(r.exact||['report','ask','peek','who','today'].includes(r.kind))return r;
    if(r.kind==='unsure')return say(w.unsure(r.about,seat));
    // A yes that was sent before the question existed does not answer it.
    const answered=open&&open.generation===generation&&Date.now()-open.at<CONFIRM&&
      (mode!=='live'||Number(job.stamp)*1000>=open.at);
    if(answered&&r.kind==='yes')return open.request;
    if(answered&&r.kind==='no'&&open.request.kind!=='allow')return say(w.dropped());
    if(r.kind==='yes'&&!book.waiting(seat).length||r.kind==='no'&&!book.waiting(seat,true).length)return say(w.nothing());
    const request={...r,kind:r.kind==='yes'?'allow':r.kind==='no'?'refuse':r.kind};
    if(answered&&r.kind==='no')request.target=open.request.target;
    if(!request.target&&['allow','refuse'].includes(request.kind)){
      const seats=book.waiting(seat,request.kind==='refuse');
      if(seats.length!==1)return say(seats.length?w.which(seats.map(s=>person(s).name)):w.noRequest());
      request.target=seats[0];
    }
    // Closing a door needs no second question. Neither does an attempt that the policy answers.
    if(request.kind==='refuse'||request.kind==='allow'&&!book.waiting(seat).includes(request.target)||
      request.kind!=='allow'&&!manages(seat))return request;
    questions.set(seat,{request,generation,at:Date.now()});
    return say(w.confirm(request));
  }
  // Decisions of people. Fixed code and records only, no model.
  function control(job,request,{generation,deadline}){
    const {seat,principal,eventId,nonce}=job,{kind,target}=request,me=person(seat).name,them=target&&person(target).name;
    check(current(seat,generation)&&principal===principalOf(b,seat)&&Date.now()<deadline);
    const reply=(body,tell)=>({seat,eventId,principal,nonce,body,...(tell&&seats.includes(target)?{tell:[{seat:target,text:tell}]}:{})});
    if(kind==='say')return reply(request.text);
    if(MANAGER.includes(kind)&&!manages(seat)){
      book.log(seat,kind+'-refused',target);
      return reply('Only a manager can do that.');
    }
    if(kind==='allow'){
      if(read(target)?.enabled!==1||!book.allow(seat,target))return reply(them+' has no open request to look at your tickets.');
      return reply('OK. '+them+' can open your tickets once in the next 10 minutes. To take it back, tell me no.',
        me+' said yes. You can open their tickets once in the next 10 minutes.');
    }
    if(kind==='refuse'){
      if(!book.refuse(seat,target))return reply(them+' has no open request to look at your tickets.');
      running.get(target)?.recheck();
      return reply('OK. '+them+' cannot open your tickets.',me+' said no. Their tickets stay closed to you.');
    }
    if(kind==='who')return reply(book.who(s=>read(s)));
    if(kind==='today')return reply(book.today());
    const was=read(target);
    if(!was)return reply(them+' has no Slack account here yet.');
    if(was.enabled===Number(kind==='restore'))return reply(them+(was.enabled?' is not suspended.':' is already suspended.'));
    change(kind,target,seat);
    return reply(kind==='suspend'?them+' is suspended. Running work was stopped and nothing more is sent to them.':
      them+' can use the assistant again.');
  }
  async function work(job,{generation,deadline,request=parseRequest(job.text)}){
    const {seat,principal,eventId,nonce}=job,{kind,target}=request;
    check(canRun(request,seat));
    if(CONTROL.includes(kind))return control(job,request,{generation,deadline});
    check(!running.has(seat)&&current(seat,generation)&&principal===principalOf(b,seat)&&Date.now()<deadline);
    const jobId=randomBytes(16).toString('hex'),dir=join(folder,jobId);
    db.prepare("INSERT INTO jobs VALUES (?,?,?,?,NULL,'STARTED')").run(jobId,seat,generation,hash(eventId));
    // A yes is spent here, before the sandbox exists. A failed job does not give it back.
    const grant=kind==='peek'&&book.spend(seat,target,jobId)?target:null,notice=book.notice(),action=attemptOf(request,seat),question=kind==='ask'?request.question:null;
    const allowed=kind==='ask'||kind!=='report'&&permits(seat,kind,{target,grant});
    const valid=()=>current(seat,generation)&&(!grant||book.spending(jobId));
    mkdirSync(dir,{mode:0o700});
    const note=(stage,detail={})=>observe({stage,seat,generation,jobId,...detail});
    const child=spawn(exe,['-I','-S','-B',join(root,'agent','job.py')],{
      // Windows otherwise kills the entire attached process tree when
      // the operator dies, before the worker can retire its private profile.
      // Keep pipes referenced; EOF still cancels the worker and its child.
      cwd:root,windowsHide:true,detached:process.platform==='win32',stdio:['pipe','pipe','pipe'],env:childEnv()
    });
    const ended=new Promise(resolve=>{
      child.on('error',()=>resolve(-1));
      child.on('close',code=>resolve(code));
    });
    child.stderr.resume();
    child.stdin.on('error',()=>{});
    let wake;
    const revoked=new Promise(resolve=>{wake=resolve});
    const stop=()=>{wake();child.stdin.end()};
    running.set(seat,{stop,wake,ended,recheck:()=>{if(!valid())wake()}});
    const timer=setTimeout(stop,Math.max(1,deadline-Date.now()-3000));
    // Leave the EOF watchdog time to reap this worker's own OpenClaw child.
    const kill=setTimeout(()=>{if(child.exitCode===null)child.kill()},Math.max(1,deadline-Date.now())+6000);
    const gates=kind==='report'?['release','model','submit','model','result']:kind==='ask'?['release','model','model','result']:['release','model','result'];
    let done,opened=false,closed=false,verified=false,sequence=0,denied=false;
    try{
      note('started',{kind});
      child.stdin.write(JSON.stringify({seat,principal,eventId,jobId,mode,generation,node:process.execPath,dir,kind,notice,grant,action,question,
        model:cfg.model,host:mode==='live'?cfg.host:{}})+'\n');
      const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
      for await(const line of lines){
        check(!done&&line.length<=8192);
        const m=JSON.parse(line);
        if(m.stage==='gate'){
          // One returned draft adds exactly one more model turn before submission.
          if(m.gate==='model'&&gates[sequence]==='submit'&&gates.length===5)gates.splice(sequence,0,'model');
          if(kind==='ask'&&m.gate==='model'&&gates[sequence]==='result'&&gates.length===4)gates.splice(sequence,0,'model');
          check(['release','submit','model','result'].includes(m.gate)&&Number.isSafeInteger(m.seq)&&
            m.seq===sequence+1&&m.gate===gates[sequence]&&opened&&!closed);
          sequence=m.seq;
          note('gate',{gate:m.gate});
          let permit=true;
          if(pause)permit=await Promise.race([pause({seat,jobId,gate:m.gate}),revoked])===true;
          permit=permit&&!denied&&valid()&&Date.now()<deadline-3000;
          denied||=!permit;
          if(!child.stdin.writableEnded)child.stdin.write(JSON.stringify({seq:sequence,allow:permit})+'\n');
          note(permit?'allowed':'withheld',{gate:m.gate});
        }else if(m.stage==='sandbox-ready'){
          check(!opened&&typeof m.sandbox==='string'&&m.sandbox.length>=8);
          const sandbox=hash(m.sandbox);
          check(db.prepare('UPDATE jobs SET sandbox=? WHERE id=? AND sandbox IS NULL').run(sandbox,jobId).changes===1);
          opened=true;note(m.stage,{sandbox});
        }else if(m.stage==='sandbox-closed'){
          check(opened&&!closed);closed=true;note(m.stage);
        }else if(m.stage==='done'){
          done=m;
          note('worker-end',{pass:m.status==='PASS'});
        }else if(['agent-started','tickets-released','report-returned','report-verified','answer-verified','access-denied','access-allowed','read-withheld','suspended'].includes(m.stage)){
          if(m.stage===(kind==='report'?'report-verified':kind==='ask'?'answer-verified':allowed?'access-allowed':'access-denied'))verified=true;
          note(m.stage);
        }
      }
      const code=await ended;
      check(code===0&&done?.status==='PASS'&&opened&&closed&&verified&&!denied&&sequence===gates.length&&
        valid()&&Date.now()<deadline);
      const posted=kind==='notice'&&allowed?request.notice:notice;
      confirmDelivery(seat,kind,PREFERENCES[seat],done.body,{target,allowed,notice:posted,question});
      db.prepare("UPDATE jobs SET status='VERIFIED' WHERE id=?").run(jobId);
      if(posted!==notice)book.post(posted);
      book.log(seat,['report','ask'].includes(kind)?kind:kind+(allowed?'-allowed':'-denied'),target);
      const reply={seat,eventId,principal,nonce,body:done.body};
      if(kind!=='peek'||allowed||!seats.includes(target)||read(target).enabled!==1)return reply;
      // The sandbox said no. Only the owner of the desk can change that, once.
      const {name}=person(target),me=person(seat).name,asked=book.ask(seat,target);
      if(asked==='NEW')return {...reply,body:reply.body+'\nI asked '+name+' if you may look once.',
        tell:[{seat:target,text:me+' wants to look at your tickets once. OpenShell blocked it. Is that OK with you? Nothing opens without your yes.'}]};
      return asked==='WAITING'?{...reply,body:reply.body+'\n'+name+' has not answered your request yet.'}:reply;
    }catch(e){
      db.prepare("UPDATE jobs SET status='STOPPED' WHERE id=?").run(jobId);
      book.log(seat,'stopped',target);
      note('stopped');
      // A question changes nothing, so its failure can be said openly.
      if(kind==='ask'&&valid()&&!denied&&Date.now()<deadline)return {seat,eventId,principal,nonce,body:words(job.text).failed()};
      throw e;
    }finally{
      stop();await ended;clearTimeout(timer);clearTimeout(kill);running.delete(seat);
      if(grant)book.finish(jobId);
    }
  }
  const lanes=Object.freeze(Object.fromEntries(seats.map(seat=>[seat,Object.freeze({
    seat,capture(job){
      // Without a job this only asks whether the person may receive a message now.
      if(!job)return read(seat).enabled===1?read(seat).generation:null;
      check(job.seat===seat&&job.principal===principalOf(b,seat));
      // A delayed DM from a previous live grant cannot join the new generation.
      const restored=db.prepare('SELECT afterMs FROM restored WHERE seat=?').get(seat);
      if(mode==='live'&&restored)check(Number(job.stamp)*1000>restored.afterMs);
      const g=read(seat).generation;
      return current(seat,g)?g:null;
    },
    current:g=>current(seat,g),
    understand(job,g){check(job.seat===seat&&job.principal===principalOf(b,seat)&&current(seat,g));return listen(job,g)},
    run(job,options){check(job.seat===seat);return work(job,options)}
  })])));
  if(mode==='live')live.set(lanes,hash(b));
  function stop(){
    closing=true;
    live.delete(lanes);
    for(const child of running.values())child.stop();
  }
  function close(){
    if(finished)return;
    stop();check(!running.size);db.close();lock.close();finished=true;
  }
  return {folder,lanes,status,change,stop,close};
}
