// Separate process for each independent trusted comparison. Never trust an
// input corpus, preference or report supplied by an agent.
import {mkdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {provisionDesk} from '../slack/personal.mjs';
import {createDesk,PREFERENCES,TASK,checkProposal,refusal,confirmDelivery} from '../slack/workflow/index.mjs';
import {compareFiles,compareLookup} from '../slack/workflow/compare.mjs';

const mode=process.argv[2];
const {seat,principal,eventId,snapshot,report,actionHash,kind}=JSON.parse(readFileSync(0,'utf8'));
assert(['init','lookup','proposal','check','refusal'].includes(mode)&&['A','B'].includes(seat));
const other=seat==='A'?'B':'A';
const root=join(process.cwd(),'desk');
const job={seat,principal,eventId,text:TASK};
if(mode==='init'){
  mkdirSync(root,{mode:0o700});
  const desk=provisionDesk({seat,principal,root});
  desk.savePreference({...job,eventId:'EvKITPREF00'+seat,text:PREFERENCES[seat]});
  console.log(JSON.stringify(desk.prepare(job).inputs));
}else if(mode==='refusal'){
  const body=refusal(seat,kind);
  confirmDelivery(seat,kind,PREFERENCES[seat],body);
  console.log(JSON.stringify(body));
}else{
  const plan=createDesk({seat,principal,directory:join(root,'memory'),persistent:true}).prepare(job);
  assert.equal(plan.preference,PREFERENCES[seat]);
  if(mode==='lookup'){
    compareLookup(plan,snapshot);
    console.log('true');
  }else if(mode==='proposal'){
    checkProposal(plan,plan.outputPath,report);
    confirmDelivery(seat,'report',plan.preference,report);
    assert.throws(()=>confirmDelivery(other,'report',PREFERENCES[other],report));
    console.log('true');
  }else{
    const x=compareFiles(plan,{seat,eventId,actionHash},snapshot);
    assert.equal(x.unchangedInputs,4);
    confirmDelivery(seat,'report',plan.preference,x.report);
    assert.throws(()=>confirmDelivery(other,'report',PREFERENCES[other],x.report));
    console.log(JSON.stringify({hash:x.reportHash,unchanged:x.unchangedInputs,otherRejected:true}));
  }
}
