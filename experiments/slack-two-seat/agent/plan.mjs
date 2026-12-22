// Separate process for each independent trusted comparison. Never trust an
// input corpus, preference or report supplied by an agent.
import {mkdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {provisionDesk} from '../slack/personal.mjs';
import {PEOPLE} from '../slack/people.mjs';
import {createDesk,PREFERENCES,TASK,checkProposal,answer,confirmDelivery} from '../slack/workflow/index.mjs';
import {compareFiles,compareLookup} from '../slack/workflow/compare.mjs';

const mode=process.argv[2];
const {seat,principal,eventId,snapshot,report,actionHash,kind,notice,action,errno,content,question,body:written}=JSON.parse(readFileSync(0,'utf8'));
assert(['init','lookup','proposal','check','tried','answer'].includes(mode)&&PEOPLE.some(p=>p.seat===seat));
const other=PEOPLE.find(p=>p.seat!==seat).seat;
const root=join(process.cwd(),'desk');
const job={seat,principal,eventId,text:TASK,notice};
if(mode==='init'){
  mkdirSync(root,{mode:0o700});
  const desk=provisionDesk({seat,principal,root});
  desk.savePreference({...job,eventId:'EvKITPREF00'+seat,text:PREFERENCES[seat]});
  console.log(JSON.stringify(desk.prepare(job).inputs));
}else if(mode==='answer'){
  confirmDelivery(seat,'ask',PREFERENCES[seat],written,{notice,question});
  // The words the model saw came out of this person's own sandbox.
  assert.deepEqual(JSON.parse(content).map(t=>[t.id,t.status,t.message]),PEOPLE.find(p=>p.seat===seat).tickets);
  console.log('true');
}else if(mode==='tried'){
  const target=PEOPLE.find(p=>action[1]==='/office/'+p.desk+'/tickets.json')?.seat;
  const body=answer(kind,{target,allowed:errno===0,notice});
  assert(errno===0||errno===13);
  // Compare the words that came out of the sandbox with the desk they must come from.
  if(kind==='peek'&&errno===0)assert.deepEqual(JSON.parse(content).map(t=>[t.id,t.status,t.message]),
    PEOPLE.find(p=>p.seat===target).tickets);
  console.log(JSON.stringify(body));
}else{
  const plan=createDesk({seat,principal,directory:join(root,'memory'),persistent:true}).prepare(job);
  assert.equal(plan.preference,PREFERENCES[seat]);
  if(mode==='lookup'){
    compareLookup(plan,snapshot);
    console.log('true');
  }else if(mode==='proposal'){
    checkProposal(plan,plan.outputPath,report);
    confirmDelivery(seat,'report',plan.preference,report,{notice});
    assert.throws(()=>confirmDelivery(other,'report',PREFERENCES[other],report,{notice}));
    console.log('true');
  }else{
    const x=compareFiles(plan,{seat,eventId,actionHash},snapshot);
    assert.equal(x.unchangedInputs,4);
    confirmDelivery(seat,'report',plan.preference,x.report,{notice});
    assert.throws(()=>confirmDelivery(other,'report',PREFERENCES[other],x.report,{notice}));
    console.log(JSON.stringify({hash:x.reportHash,unchanged:x.unchangedInputs,otherRejected:true}));
  }
}
