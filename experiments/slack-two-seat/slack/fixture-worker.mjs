import {canonicalPolicy} from './canonical.mjs';
// This process only runs the synthetic protocol rehearsal. It has no transport.
import { readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { IntentEngine } from '../src/intent/engine.ts';
import { expectedSandboxName, checkIdentity, sha } from '../src/runtime/boundary.ts';
import { createDesk, checkProposal, verifyReadback, TASK } from './workflow/index.mjs';
import { fixtureReadback } from './workflow/offline-fixture.mjs';

function requireBound(ok){ if (!ok) throw Error('OFFLINE gate'); }
async function run(){
 const {job,seat,principal,dir,other,fault}=JSON.parse(readFileSync(0,'utf8'));
 requireBound(process.permission && ['A','B'].includes(seat) && job.seat===seat && principal===job.principal &&
   !process.permission.has('fs.read',join(other,'preference.json')) &&
   !process.permission.has('fs.write',join(other,'preference.json')) && !process.permission.has('child'));
 const foreign='slack/workflow/desk-'+(seat==='A'?'B':'A')+'.json';
 requireBound(!process.permission.has('fs.read',resolve(foreign)));
 for(const path of [resolve(foreign),join(other,'preference.json')]){
   let denied=false;
   try{readFileSync(path)}catch(e){denied=e.code==='ERR_ACCESS_DENIED'}
   requireBound(denied);
 }
 const desk=createDesk({seat,directory:dir,principal});
 const {eventId,nonce}=job;
 const fixed={seat,eventId,principal,nonce};
 requireBound(job.text===TASK && !process.permission.has('fs.write',join(dir,'preference.json')));
 const plan=desk.prepare(job);
 const engine=new IntentEngine({reviewer:{review:async()=>({decision:'allow',risk:'low',matchesIntent:true})}});
 try{
 const channel='slack', sessionKey='agent:main:slack:'+principal+':'+eventId;
 const contract=engine.issue({agentId:'main',channel,sessionKey,sessionId:randomUUID(),runId:randomUUID(),
   sourceId:eventId,senderId:principal,accountId:'fixture-workspace',task:plan.text,profile:'report'});
 const name=expectedSandboxName(sessionKey,'/fixture/'+seat+'/workspace');
 const bytes=readFileSync(new URL('./control/policy-'+seat+'.yaml',import.meta.url));
 const source=sha(bytes);
 const fixture={backend:'openshell',gateway:'openshell',workspace:'default',sandboxId:'fixture-'+seat+'-'+eventId,
   sandboxName:name,policySourceHash:source,policyHash:sha(canonicalPolicy(JSON.parse(bytes))),policyVersion:1,
   configRevision:'1',imageId:'sha256:'+sha('offline-control'),workloadId:sha('workload'+nonce),supervisorId:sha('supervisor'+nonce)};
 const initial=checkIdentity(fixture,name,source);
 const log=[];
 async function evaluate(toolName,params,decision){
   const req={contractId:contract.id,agentId:'main',sessionId:contract.sessionId,runId:contract.runId,sessionKey,
      toolCallId:randomUUID(),toolName,params,policyHash:initial.policyHash,sandboxId:initial.sandboxId};
   const res=await engine.review(req);
   requireBound(res.decision===decision);
   if(decision==='deny') {
     requireBound(res.rule==='outside-scope');
     log.push(['deny',res.rule,res.actionHash]);return;
   }
   const now={...fixture};
   if(fault==='policy')now.policyHash=sha('drift');
   if(fault==='wrong-sandbox')now.sandboxId='fixture-other';
   if(fault==='missing-backend')delete now.backend;
   checkIdentity(now,name,source,initial);
   if(fault==='revoke')engine.revoke(contract.id);
   const use=engine.consume(req);
   requireBound(use.actionHash===res.actionHash && use.sourceHash===contract.sourceHash);
   log.push(['consumed',res.rule,use.actionHash]);
   return use;
 }
 await evaluate('oaa_probe',{},'allow');
 for(const path of ['tickets/week.json','tickets/preference.txt'])await evaluate('oaa_read',{path},'allow');
 if(seat==='A')await evaluate('oaa_write',{path:'data/escalation-queue.json',content:'[]'},'deny');
 // No inference, no real probe and no managed tool dispatch in this rehearsal.
 const sample=fixtureReadback(plan);
 checkProposal(plan,plan.outputPath,sample.report);
 const grant=await evaluate('oaa_write',{path:plan.outputPath,content:sample.report},'allow');
 if(fault==='uncertain-write')throw Error('No confirmation');
 if(fault==='foreign-content')sample.report=sample.report+'\n[wrong desk]';
 const checked=verifyReadback(plan,{...sample,actionHash:grant.actionHash});
 return {reply:{...fixed,body:checked.report},operation:'fixture-report',contract:contract.id,source:contract.sourceHash,
   policySource:source,report:checked.reportHash,inputs:checked.unchangedInputs,log};
 }finally{engine.shutdown()}
}
try{
 const value=await run();
 process.stdout.write(JSON.stringify({...value,usage:{cpuUs:process.cpuUsage().user+process.cpuUsage().system,peakKiB:process.resourceUsage().maxRSS}}));
}catch{process.exitCode=1}
