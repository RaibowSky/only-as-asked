import test from 'node:test';
import assert from 'node:assert/strict';
import {parseRequest,canRun} from './request.mjs';
test('office requests | fixed phrases, other desk only',()=>{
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
