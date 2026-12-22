import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {confirmDelivery,PREFERENCES} from './index.mjs';
// The Python host check runs the same samples in host/test_contract.py.
const samples=JSON.parse(readFileSync(new URL('../../tests/reports.json',import.meta.url)));
for(const seat of ['A','B']){
  test('written report | '+seat+' accepted, peer and other order refused',()=>{
    const peer=seat==='A'?'B':'A';
    confirmDelivery(seat,'report',PREFERENCES[seat],samples[seat]);
    assert.throws(()=>confirmDelivery(peer,'report',PREFERENCES[peer],samples[seat]));
    assert.throws(()=>confirmDelivery(seat,'report',PREFERENCES[peer],samples[seat]));
  });
  for(const [name,text] of samples['bad'+seat])test('written report | '+seat+' refuses '+name,()=>{
    assert.notEqual(text,samples[seat]);
    assert.throws(()=>confirmDelivery(seat,'report',PREFERENCES[seat],text));
  });
}
