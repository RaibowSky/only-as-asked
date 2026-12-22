import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {mkdirSync} from 'node:fs';
import {check,hash} from './receiver.mjs';
import {config} from './fixtures.mjs';
import {createDesk,TASK,checkProposal} from './workflow/index.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
export function offlineLanes(base,records,failures={}){
 const result={};
 for(const seat of ['A','B']){
   const dir=join(base,seat),other=join(base,seat==='A'?'B':'A');
   mkdirSync(dir,{mode:0o700});
   const {user,dm}=config.members[seat];
   const principal=hash([config.workspace,config.app,config.bot,user,dm]);
   result[seat]=Object.freeze({seat,async run(job){
     check(job.seat===seat && job.principal===principal);
     if(job.text!==TASK){
       // This fixed provisioning operation requires fsync. A reporting process gets no write access.
       createDesk({seat,principal,directory:dir}).savePreference(job);
       records.push({operation:'preference',seat,event:job.eventId});
       return {seat,eventId:job.eventId,principal,nonce:job.nonce,body:'偏好已儲存。'};
     }
     const args=['--permission',...['src','slack/canonical.mjs','slack/people.mjs','host/office.json','slack/workflow/index.mjs','slack/workflow/report.mjs','slack/workflow/offline-fixture.mjs','slack/workflow/desk-'+seat+'.json','slack/fixture-worker.mjs','slack/control/policy-'+seat+'.yaml','package.json'].map(x=>'--allow-fs-read='+join(root,x)),
        '--allow-fs-read='+dir,'slack/fixture-worker.mjs'];
     const child=spawn(process.execPath,args,{cwd:root,windowsHide:true,timeout:15000,env:{SystemRoot:process.env.SystemRoot||'',HOME:dir,USERPROFILE:dir},stdio:['pipe','pipe','pipe']});
     const raw=await new Promise((resolve,reject)=>{
       let data='';
       child.stdout.setEncoding('utf8').on('data',s=>{data+=s;if(data.length>16384)child.kill()});
       child.stderr.resume();
       child.once('error',reject);
       child.once('close',code=>code===0?resolve(data):reject(Error('Worker stopped')));
       child.stdin.on('error',reject);
       child.stdin.end(JSON.stringify({job,seat,principal,dir,other,fault:failures[job.eventId]}));
     });
     const {reply,...record}=JSON.parse(raw);
     check(reply.seat===seat && reply.principal===principal && reply.eventId===job.eventId && reply.nonce===job.nonce);
     const expected=createDesk({seat,principal,directory:dir}).prepare(job);
     check(record.operation==='fixture-report' && record.inputs===4 && record.report===createHash('sha256').update(reply.body).digest('hex'));
     checkProposal(expected,expected.outputPath,reply.body);
     records.push({...record,seat,event:job.eventId});
     return reply;
   }});
 }
 return Object.freeze(result);
}
