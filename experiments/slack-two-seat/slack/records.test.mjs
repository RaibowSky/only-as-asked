import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {records} from '../kit/records.mjs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {NOTICE} from './people.mjs';
const min=60000;
function book(){
  const db=new DatabaseSync(':memory:'),at={ms:new Date(2026,0,5,9,30).getTime()};
  return {at,db,b:records(db,NOTICE,()=>at.ms)};
}
test('loan | one question, one yes, one look',()=>{
  const {b}=book();
  assert(!b.spend('A','B','j0')&&!b.allow('B','A'));
  assert.equal(b.ask('A','B'),'NEW');assert.equal(b.ask('A','B'),'WAITING');
  // A yes from somebody else does not open this desk.
  assert(!b.allow('C','A')&&!b.allow('A','B')&&!b.spend('A','B','j1'));
  assert(b.allow('B','A')&&!b.allow('B','A'));
  assert(!b.spend('C','B','j2')&&!b.spend('B','A','j2'));
  assert(b.spend('A','B','j3')&&b.spending('j3')&&!b.spend('A','B','j4'));
  b.finish('j3');assert(!b.spending('j3')&&!b.spend('A','B','j5'));
});
test('loan | expires, can be taken back, ends with a suspension or a restart',()=>{
  let x=book();x.b.ask('A','B');x.at.ms+=10*min;assert(!x.b.allow('B','A'));
  x=book();x.b.ask('A','B');x.b.allow('B','A');x.at.ms+=10*min;assert(!x.b.spend('A','B','j'));
  x=book();x.b.ask('A','B');x.b.allow('B','A');assert(x.b.refuse('B','A')&&!x.b.spend('A','B','j'));
  assert.equal(x.b.ask('A','B'),'REFUSED');x.at.ms+=60*min;assert.equal(x.b.ask('A','B'),'NEW');
  x=book();x.b.ask('A','B');x.b.allow('B','A');x.b.spend('A','B','j');assert(x.b.refuse('B','A')&&!x.b.spending('j'));
  for(const who of ['A','B']){
    x=book();x.b.ask('A','B');x.b.allow('B','A');x.b.dropLoans(who);assert(!x.b.spend('A','B','j'));
    x=book();x.b.ask('A','B');x.b.allow('B','A');x.b.spend('A','B','j');x.b.dropLoans(who);assert(!x.b.spending('j'));
  }
  x=book();x.b.ask('A','B');x.b.allow('B','A');x.b.spend('A','B','j');
  assert(!records(x.db,NOTICE,()=>x.at.ms).spending('j'));
});
test('manager view | who and today name people and results, never contents',()=>{
  const {b,at}=book(),on=s=>s==='C'?undefined:{enabled:Number(s==='A')};
  b.ask('A','B');b.allow('B','A');b.log('A','peek-denied','B');b.log('A','suspend-refused','B');b.log(null,'suspend','B');
  const who=b.who(on),today=b.today();
  assert.match(who,/Rainbow Sky\nOwn tickets: read\. Company notice: read\.\nOne look, lent by: NING\./);
  assert.match(who,/NING: suspended/);assert.match(who,/Morgan \(manager\): no Slack account yet/);
  assert.match(today,/09:30  Rainbow Sky asked NING for one look\n09:30  NING said yes to Rainbow Sky\n09:30  Rainbow Sky tried to open NING's tickets: blocked/);
  assert.match(today,/tried a manager command: refused\n09:30  The operator suspended NING$/);
  assert.doesNotMatch(who+today,/[A-C]-\d{3}/);
  at.ms+=24*60*min;assert.equal(b.today(),'Nothing happened today.');
  b.post('Company notice: New.');assert.equal(b.notice(),'Company notice: New.');
});
test('command line | loads and prints its usage',()=>{
  const r=spawnSync(process.execPath,[fileURLToPath(new URL('../kit/cli.mjs',import.meta.url))],{encoding:'utf8',windowsHide:true});
  assert(r.status===2&&/^Usage: .*prove \| link/.test(r.stdout)&&!r.stderr);
});
