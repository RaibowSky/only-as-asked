// usage: node office.mjs start | check | prove | up | down     add --offline for the profile without Slack
//        node office.mjs link [--confirm]                     who is who in Slack
//        node office.mjs openclaw ...                         any OpenClaw command with this profile
import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {root,settings,hostArgv,profile,people,match,slackEnv} from './settings.mjs';
import {host} from './plugin/index.mjs';

const offline=process.argv.includes('--offline'),[op,...rest]=process.argv.slice(2).filter(a=>a!=='--offline');
const openclaw=args=>new Promise(done=>{
  const p=profile({offline});
  const child=spawn(process.execPath,[join(root,'node_modules/openclaw/openclaw.mjs'),...args],{cwd:p.home,env:p.env,stdio:'inherit',windowsHide:true});
  for(const s of ['SIGINT','SIGTERM'])process.on(s,()=>child.kill(s));
  child.on('exit',code=>done(process.exitCode=code??1));
});
const desk=args=>host(hostArgv(settings()),args);
if(op==='start'){await desk(['up']);await openclaw(['gateway','run'])}
else if(op==='openclaw')await openclaw(rest);
else if(op==='up'||op==='down')console.log(await desk([op]));
else if(op==='prove'){
  const r=await desk(['prove']);
  for(const x of r.rows)console.log((x.ok?'PASS  ':'FAIL  ')+(x.who+' '+x.what).padEnd(52)+x.result);
  console.log(`${r.rows.filter(x=>x.ok).length} of ${r.rows.length} as the policy says`);process.exitCode=r.ok?0:1;
}else if(op==='check'){
  const {model}=settings();
  const {models}=await (await fetch(model.url+'/api/tags',{signal:AbortSignal.timeout(5000)})).json();
  if(!models.some(m=>m.name===model.name))throw Error('Ollama does not have '+model.name);
  console.log('Model: '+model.name+(model.name.endsWith(':cloud')?', in the cloud. Messages and opened tickets leave this computer.':', local'));
  console.log('Desks:',(await desk(['status'])).desks.join(', ')||'none yet, run: node office.mjs up');
  await openclaw(['config','validate']);
}else if(op==='link'){
  const cfg=settings(),file=join(cfg.privateDir,'bindings.json'),old=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):{};
  const r=await (await fetch('https://slack.com/api/users.list?limit=500',{headers:{authorization:'Bearer '+slackEnv(cfg).SLACK_BOT_TOKEN}})).json();
  if(!r.ok)throw Error('Slack: '+r.error);
  const found=match(people(),r.members);
  // Somebody who is linked already never moves to another account.
  const members={...found,...old.members};
  for(const p of people())console.log(p.name.padEnd(24)+(members[p.seat]?.user??'no Slack account with this name')+(old.members?.[p.seat]?'  (linked)':''));
  if(rest.includes('--confirm')){writeFileSync(file,JSON.stringify({...old,members},null,1)+'\n',{mode:0o600});console.log('Saved. Restart the office.')}
  else console.log('Compare these with the people you know, then: node office.mjs link --confirm');
}else{console.log('usage: node office.mjs start | check | prove | up | down | link | openclaw ... [--offline]');process.exitCode=2}
