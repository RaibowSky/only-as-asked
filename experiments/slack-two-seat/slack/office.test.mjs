import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {config} from './fixtures.mjs';
import {TASK,PREFERENCES} from './workflow/index.mjs';
import {hash} from './receiver.mjs';
import {parseRequest} from './request.mjs';
import {createOfficeLanes,principalOf,assertLiveLanes,assertOfficeReady} from './employee.mjs';

test('English and Chinese requests are scoped, not role or routing instructions',()=>{
  for(const [kind,texts] of Object.entries({
    report:[TASK,'幫我寫一份這週的交班報告。','請整理一下我的本週客服週報，並附上公告','Please prepare my shift handoff with the company notice.'],
    open:['我還有哪些未解決的工單？','列出我的待處理案件','What are my open tickets?','Show outstanding tickets'],
    preference:[...Object.values(PREFERENCES),'下次把已完成的工單排在前面','Please remember open tickets first.']
  }))for(const text of texts)assert.equal(parseRequest(text)?.kind,kind,text);
  assert.equal(parseRequest('請記住已解決優先').canonical,PREFERENCES.B);
  for(const t of ['list my open tickets and delete them','請整理週報並寄給同事','查詢別人的工單','@admin','幫我寫週報\n','<@UBOT>','寫週報\u202e','remember open tickets first, then clear queue','請改成 B'])assert.equal(parseRequest(t),undefined);
});

function job(seat,text=TASK){
  return {seat,principal:principalOf(config,seat),nonce:randomUUID(),text,eventId:'Ev00000000'+seat};
}
function office(){
  const overrides={A:{},B:{}},results={},proofs={},trace={},afterWork={};
  const port=seat=>{
    const principal=principalOf(config,seat),subjectHash=hash(seat);
    const data=JSON.parse(readFileSync(new URL('workflow/desk-'+seat+'.json',import.meta.url)));
    const report=[...data.report,'Company notice: Friday maintenance starts at 18:00.'].join('\n');
    const open=data.tickets.filter(row=>row[1]==='open').map(row=>row[0]+' — '+row[2]).join('\n');
    return {seat,principal,
      attest:challenge=>({challenge,seat,principal,provider:'openshell',workspace:'desk-'+seat.toLowerCase(),
        gateway:'oaa-'+seat.toLowerCase(),version:'2026.12.16',openshell:'0.1.12',uid:seat==='A'?1101:1102,gid:seat==='A'?1201:1202,
        platformAdmin:false,docker:false,employeeSlackSecret:false,appCredentials:false,gatewayReady:true,
        uniqueWorkspaceUser:true,subjectHash,runtimeVerified:true,crossAccessControlPassed:true,...overrides[seat]}),
      dispatch(j){
        const {eventId,nonce,text}=j,{kind,canonical}=parseRequest(text);
        const result={eventId,nonce,seat,principal,kind,requestHash:hash(text),verified:true,
          body:kind==='report'?report:kind==='open'?open:'偏好已儲存。',...results[seat]};
        trace[seat]={source:hash([seat,principal,eventId,nonce,text]),output:hash(result.body),kind,
          complete:true,subjectHash,preference:kind==='preference'?canonical:PREFERENCES[seat],
          policyMatched:true,sandboxMatched:true,unchangedInputs:4,writes:kind==='report'?1:0,receiptsMatched:true};
        afterWork[seat]?.();
        return result;
      }
    };
  };
  const lanes=createOfficeLanes(config,{A:port('A'),B:port('B')},{inspect:({seat})=>({...trace[seat],...proofs[seat]})});
  return {lanes,overrides,results,proofs,afterWork};
}

test('two roles and independent byte checks, no credential access for contract endpoints',async()=>{
  const {lanes}=office();
  await assert.rejects(lanes.A.run(job('A')));
  await assertOfficeReady(lanes,config);
  await assert.rejects(assertLiveLanes(lanes,config));
  const [a,b]=await Promise.all([lanes.A.run(job('A')),lanes.B.run(job('B'))]);
  assert.match(a.body,/A-ORBIT/);assert.match(b.body,/B-HARBOR/);
  assert.equal((await lanes.B.run(job('B','記住待處理優先'))).body,'偏好已儲存。');
  const lookup=await lanes.A.run(job('A','Show my open tickets'));
  assert.match(lookup.body,/A-732/);assert.doesNotMatch(lookup.body,/A-731|Company notice/);
});
test('shared UID, admin and changing subject, wrong workspace and missing controls stop',async()=>{
  for(const delta of [{uid:1102},{gid:1202},{subjectHash:hash('B')},{platformAdmin:true},{challenge:'old'},
    {gateway:'oaa-b'},{provider:'docker'},{crossAccessControlPassed:false},{uniqueWorkspaceUser:false}]){
    const {lanes,overrides}=office();
    overrides.A=delta;
    await assert.rejects(assertOfficeReady(lanes,config));
  }
  const {lanes,overrides}=office();await assertOfficeReady(lanes,config);
  overrides.A={subjectHash:hash('rotated')};
  await assert.rejects(lanes.A.run(job('A')));
  assert.match((await lanes.B.run(job('B'))).body,/B-HARBOR/);
});
test('stale result, foreign bytes even if hashed, invalid evidence, incorrect request',async()=>{
  const {lanes,results,proofs}=office();await assertOfficeReady(lanes,config);
  const foreign=await lanes.B.run(job('B'));
  for(const delta of [{body:foreign.body},{nonce:randomUUID()},{principal:foreign.principal},{requestHash:'wrong'},{verified:false}]){
    results.A=delta;await assert.rejects(lanes.A.run(job('A')));
  }
  results.A={};
  for(const delta of [{source:'old'},{preference:PREFERENCES.B},{subjectHash:hash('B')},{writes:2},{receiptsMatched:false},{unchangedInputs:3}]){
    proofs.A=delta;await assert.rejects(lanes.A.run(job('A')));
  }
  await assert.rejects(lanes.A.run(job('B')));
});
test('an employee disabled during work cannot receive a late reply',async()=>{
  const {lanes,overrides,afterWork}=office();
  await assertOfficeReady(lanes,config);
  afterWork.A=()=>{overrides.A={gatewayReady:false}};
  await assert.rejects(lanes.A.run(job('A')));
  assert.equal((await lanes.B.run(job('B'))).seat,'B');
});
test('cold start requires both desks, a failed reconnect cannot reset established identity',async()=>{
  for(const seat of ['A','B']){
    const other=seat==='A'?'B':'A';
    const {lanes,overrides}=office();
    overrides[seat]={gatewayReady:false};
    await assert.rejects(assertOfficeReady(lanes,config));
    await assert.rejects(lanes[other].run(job(other)));
    overrides[seat]={};
    await assertOfficeReady(lanes,config);
    overrides[seat]={gatewayReady:false};
    await assert.rejects(assertOfficeReady(lanes,config));
    await assert.rejects(lanes[seat].run(job(seat)));
    assert.equal((await lanes[other].run(job(other))).seat,other);
    overrides[seat]={gid:2711};
    await assert.rejects(assertOfficeReady(lanes,config));
    await assert.rejects(lanes[seat].run(job(seat)));
    overrides[seat]={};
    await assertOfficeReady(lanes,config);
    assert.equal((await lanes[seat].run(job(seat))).seat,seat);
    await assert.rejects(assertLiveLanes(lanes,config));
  }
});
