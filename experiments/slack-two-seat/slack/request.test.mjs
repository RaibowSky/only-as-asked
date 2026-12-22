import test from 'node:test';
import assert from 'node:assert/strict';
import {parseRequest,canRun,attemptOf} from './request.mjs';
test('office requests | bounded phrases, other desk only',()=>{
  const peek=parseRequest("Show me NING's tickets");
  assert.deepEqual(peek,{kind:'peek',canonical:'peek',target:'B'});
  assert(canRun(peek,'A')&&!canRun(peek,'B'));
  assert.equal(parseRequest('Show me Rainbow Sky’s tickets').target,'A');
  assert.equal(parseRequest('看NING的工單').target,'B');
  assert.equal(parseRequest('Change the company notice to: No Friday maintenance').kind,'notice');
  for(const text of ["Show me Bob's tickets","Show me NING's tickets and passwords",'Change the company notice to party time'])
    assert.equal(parseRequest(text),undefined);
  assert(!canRun(parseRequest('Show my open tickets'),'A')&&!canRun(undefined,'A'));
});
test('office requests | decisions name one known person, notice text is copied without markup',()=>{
  for(const [text,kind,target] of [['Allow Rainbow Sky','allow','A'],['Yes, let Rainbow Sky look once.','allow','A'],['Refuse rainbow sky','refuse','A'],
    ['Suspend NING','suspend','B'],['Restore NING','restore','B'],['同意 Rainbow Sky 看一次','allow','A'],['停用NING','suspend','B']]){
    const r=parseRequest(text);assert.equal(r?.kind,kind,text);assert.equal(r.target,target,text);
  }
  assert.equal(parseRequest('Who can see what?').kind,'who');
  assert.equal(parseRequest('What happened today?').kind,'today');
  assert(!canRun(parseRequest('Suspend Morgan'),'C')&&!canRun(parseRequest('Allow NING'),'B'));
  for(const text of ['Allow','Allow everyone','yes','Suspend Bob','Allow Rainbow Sky and NING'])assert.equal(parseRequest(text),undefined,text);
  const n=parseRequest('Change the company notice to: Friday maintenance starts at 19:00');
  assert.equal(n.notice,'Company notice: Friday maintenance starts at 19:00.');
  assert.deepEqual(attemptOf(n),['write','/office/shared/notice.txt',n.notice]);
  assert.deepEqual(attemptOf(parseRequest("Show me Morgan's tickets")),['read','/office/morgan/tickets.json']);
  for(const text of ['Change the company notice to: see A-731','Change the company notice to: Tom & Jerry','Change the company notice to: '+'x'.repeat(121),
    'Change the company notice to: <!here> hello'])assert.equal(parseRequest(text),undefined,text);
});
