import test from 'node:test';
import assert from 'node:assert/strict';
import {match} from '../settings.mjs';
const all=[{seat:'A',name:'Rainbow Sky'},{seat:'B',name:'NING'}],u=(id,n,x={})=>({id,profile:{display_name:n,real_name:n},...x});
test('people are linked by one exact name',()=>{
  assert.deepEqual(match(all,[u('U1111111','NING'),u('U2222222','Rainbow Sky')]),{A:{user:'U2222222'},B:{user:'U1111111'}});
});
test('two accounts with one name, bots and people who left are not linked',()=>{
  assert.throws(()=>match(all,[u('U1111111','NING'),u('U2222222','NING')]),/NING/);
  assert.deepEqual(match(all,[u('U1111111','NING',{deleted:true}),u('U2222222','Rainbow Sky',{is_bot:true})]),{});
});
