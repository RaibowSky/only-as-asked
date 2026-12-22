import {createInterface} from 'node:readline';
import {existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {settings,python,packages,modelCheck,sshStarts,childEnv,root} from './config.mjs';
import {offline} from './offline.mjs';
import {office} from './lanes.mjs';
import {linkPeople,startWindowsSlack,preflightWindowsSlack,readWindowsBindings} from '../slack/transport.mjs';
import {check} from '../slack/receiver.mjs';
import {PEOPLE,person} from '../slack/people.mjs';

async function doctor(live){
  let failed=false,cfg;
  async function item(label,action,hint){
    try{
      const detail=await action();
      console.log('OK  ',label,typeof detail==='string'?detail:'');
    }catch{
      failed=true;
      console.log('FIX ',label,'—',hint);
    }
  }
  await item('Node version',()=>check(Number(process.versions.node.split('.')[0])>=24),'Use Node 24.16 or newer with built-in SQLite and TypeScript support.');
  await item('Lock and CLI',packages,'Run npm ci --ignore-scripts --no-audit --no-fund with dev dependencies.');
  await item('Model settings',()=>{cfg=settings()},'Restore config.example.json defaults. Set cpu or gpu and a dedicated HTTP loopback port.');
  await item('Python',()=>{python(cfg)},'Install Python 3.11+ with sqlite3 or set python to its absolute executable path.');
  await item('Local model and device',()=>modelCheck(cfg),'Check the local endpoint, model digest, cloud markers, resident models and selected device. Do not auto-pull or replace a model.');
  await item('Worker files',()=>check(['agent/job.py','agent/relay.py','agent/plugin.mjs','agent/profile.mjs','agent/fake.py','slack/understand.mjs','host/office.json','portable/seat_gate.py','portable/seat_reads.py'].every(f=>existsSync(join(root,f)))),'Restore the complete Kit from the same release.');
  if(live){
    await item('Live settings',()=>{settings(true)},'Use Windows or Linux, config.json, a private directory, an SSH alias or local, host directory ending in /host, pinned image ID and port.');
    await item('SSH program',()=>sshStarts(settings(true)),'Install OpenSSH, set host.ssh to its absolute path, or use local when everything is on one Linux machine.');
    await item('Private files and ACL',()=>{preflightWindowsSlack(settings(true).privateDir)},'Follow slack/README.md for two bindings, slack.env and owner-only permissions.');
    await item('Host package',()=>check(['host/client.py','host/server.py','host/Dockerfile','host/worker.py'].every(f=>existsSync(join(root,f)))),'Restore host files. Check the remote installation separately.');
    console.log('NOT TESTED  Slack, SSH, OpenShell, actual policy and host image.');
  }
  if(failed)process.exitCode=2;
}
// Tries to overstep for everybody in the office on the real host. No model, no Slack.
function prove(){
  const cfg=settings(true);
  const r=spawnSync(python(cfg),['-B','-m','host.prove',join(root,'config.json')],{cwd:root,stdio:'inherit',windowsHide:true,env:childEnv()});
  process.exitCode=r.status===0?0:1;
}
async function run(command){
  const live=command==='live',demo=command==='demo',hold=command==='rehearse';
  const cfg=settings(live);
  packages();python(cfg);await modelCheck(cfg);
  const waits=new Map();
  const release=(seat,yes)=>{const fn=waits.get(seat);if(fn){waits.delete(seat);fn(yes)}};
  const pause=hold?({seat,gate})=>{
    if(gate!=='release')return true;
    console.log(seat,'held before release. Use continue or suspend within 45 seconds.');
    return new Promise(resolve=>{
      const timer=setTimeout(()=>release(seat,false),45000);
      waits.set(seat,ok=>{clearTimeout(timer);resolve(ok)});
    });
  }:null;
  const observe=m=>{
    if(m.stage==='dm')console.log('Simulated DM',m.seat,'\n'+m.body);
    else if(m.stage==='ack')console.log('Simulated DM',m.seat,m.text??'Got it. Preparing your handoff.');
    else if(!['gate','allowed'].includes(m.stage))console.log(m.seat,m.stage,m.jobId?.slice(0,8)??'',m.kind??'');
  };
  const o=live?office({mode:'live',bindings:readWindowsBindings(cfg.privateDir),observe}):offline({observe,pause});
  let transport,stopping;
  const shutdown=()=>stopping??=(async()=>{
    o.stop();
    for(const seat of waits.keys())release(seat,false);
    if(live){await transport?.close();o.close()}else await o.shutdown();
    console.log('Stopped. Operator lock released.');
  })();
  let rl;
  const finish=()=>{rl?.close();process.stdin.pause();shutdown().catch(()=>{process.exitCode=1})};
  process.once('SIGINT',finish);process.once('SIGTERM',finish);
  try{
    if(demo){
      console.log('Offline · real OpenClaw and Ollama · simulated Slack and sandbox');
      const out=[];
      // Each line may run at the same time. The next line starts when it is finished.
      for(const step of [
        [['A','Prepare my weekly handoff'],['B','Prepare my weekly handoff'],['C','Change the company notice to: Friday maintenance starts at 19:00']],
        [['A',"Show me NING's tickets"],['B','Change the company notice to: No Friday maintenance']],
        [['B','Allow Rainbow Sky']],
        [['A',"Show me NING's tickets"]],
        [['A',"Show me NING's tickets"]],
        [['C','What happened today?']]]){
        for(const [seat,text] of step)console.log('\n'+person(seat).name+' > '+text);
        const done=await Promise.all(step.map(([seat,text])=>o.request(seat,text)));
        for(const r of done)console.log(r.seat,r.state,r.elapsedMs+' ms');
        out.push(...done);
      }
      check(out.every(r=>r.state==='DELIVERED'));
      return;
    }
    if(live){
      transport=await startWindowsSlack({privateDir:cfg.privateDir,lanes:o.lanes,authorizeLive:()=>true,
        observe:state=>console.log('Slack',state==='REJECTED'?'no action (own message echo or refused request)':state)});
      if(stopping){await transport.close();return}
    }else console.log("Simulated Slack and sandbox · type request A, request all, or: A Show me NING's tickets");
    console.log('Operator console · suspend A, restore A, status, quit');
    rl=createInterface({input:process.stdin,terminal:false});
    for await(const input of rl){
      const line=input.trim();
      if(line==='quit')break;
      if(line==='status'){console.log(JSON.stringify(o.status()));continue}
      const match=/^(suspend|restore|request|continue) ([A-Z])$/.exec(line);
      const spoken=!live&&/^([A-Z]) (.+)$/.exec(line);
      if(!live&&(line==='all'||match?.[1]==='request')){
        for(const seat of (line==='all'?PEOPLE.map(p=>p.seat):[match[2]])){
          o.request(seat).then(r=>console.log(seat,r.state),()=>console.log(seat,'Blocked'));
        }
      }else if(spoken){
        try{o.request(spoken[1],spoken[2]).then(r=>console.log(spoken[1],r.state),()=>console.log(spoken[1],'Blocked'))}
        catch{console.log('Unrecognized request.')}
      }else if(match&&['suspend','restore'].includes(match[1])){
        const [,action,seat]=match;
        console.log(JSON.stringify(o.change(action,seat)));
        if(action==='suspend')release(seat,false);
      }else if(hold&&match?.[1]==='continue')release(match[2],true);
      else console.log('Unrecognized command.');
    }
  }finally{rl?.close();process.stdin.pause();await shutdown()}
}
try{
  const [cmd,extra,...rest]=process.argv.slice(2);
  if(cmd==='check'&&!rest.length&&(!extra||extra==='--live'))await doctor(!!extra);
  else if(cmd==='prove'&&extra===undefined)prove();
  else if(cmd==='link'&&(!extra||extra==='--confirm')&&!rest.length){
    const {notes,saved}=await linkPeople({privateDir:settings(true).privateDir,people:PEOPLE,confirm:!!extra});
    for(const n of notes)console.log(n);
    console.log(saved?'Saved. Start with: node kit/cli.mjs live --connect':extra?'Not saved. At least two people are needed.':
      'Nothing saved yet. Compare each Slack username with the real person, then run: node kit/cli.mjs link --confirm');
  }
  else if(['demo','offline','rehearse','live'].includes(cmd)&&
    (cmd==='live'?extra==='--connect':!extra)&&!rest.length)await run(cmd);
  else{
    console.log('Usage: node kit/cli.mjs check [--live] | prove | link [--confirm] | demo | offline | rehearse | live --connect');
    process.exitCode=2;
  }
}catch{
  console.error('Stopped safely. Check prerequisites, active roster, evidence and exclusive operator lock.');
  process.exitCode=1;
}
