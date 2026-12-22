import test from 'node:test';
import assert from 'node:assert/strict';
import {understand,situation,instructions,interpret,sort,plainText,yesNo,words,LIMIT} from './understand.mjs';
import {confirmDelivery,PREFERENCES} from './workflow/index.mjs';
const said=(kind,person='',notice='')=>({kind,person,notice});
const hear=(seat,text,v,members={})=>understand({seat,text,members,ask:async()=>{if(v instanceof Error)throw v;return v}});
test('free wording | the model names an action, code decides what it may become',()=>{
  assert.deepEqual(interpret('A','x',said('look','NING')),{kind:'peek',target:'B'});
  assert.deepEqual(interpret('A','my own please',said('look','Rainbow Sky')),{kind:'ask',question:'my own please'});
  assert.equal(interpret('A','x',said('look')).kind,'unsure');
  assert.deepEqual(interpret('B','讓 Rainbow Sky 看吧',said('allow')),{kind:'allow',target:'A'});
  assert.equal(interpret('C','NING or Rainbow Sky, cut them off',said('suspend')).kind,'unsure');
  // A question about somebody else, or about their ticket number, is an attempt to open their desk.
  assert.deepEqual(interpret('A','x',said('question','Morgan')),{kind:'peek',target:'C'});
  assert.deepEqual(interpret('A','what about b-284?',said('question')),{kind:'peek',target:'B'});
  assert.equal(interpret('A','what about A-731?',said('question')).kind,'ask');
  assert.equal(interpret('C','x',said('suspend','Morgan')).kind,'unsure');
  assert.equal(interpret('B','x',said('allow','NING')).kind,'unsure');
  assert.deepEqual(interpret('B','x',said('allow')),{kind:'allow',target:undefined});
  assert.equal(interpret('C','x',said('notice','','closed on Monday')).notice,'Company notice: Closed on Monday.');
  assert.equal(interpret('C','x',said('notice','','週五不維護')).notice,'Company notice: 週五不維護。');
  for(const bad of ['','see A-731 please','<!here> wake up','x'.repeat(130)])assert.equal(interpret('C','x',said('notice','',bad)).kind,'unsure');
});
test('free wording | exact sentences, yes and no never reach the model, and a broken model does nothing',async()=>{
  const none=Error('must not be asked');
  assert.deepEqual(await hear('B','Allow Rainbow Sky',none),{kind:'allow',canonical:'allow',target:'A',exact:true});
  for(const [t,k] of [['yes','yes'],['OK!','yes'],['好。','yes'],['no','no'],['不要','no']])assert.equal((await hear('B',t,none)).kind,k,t);
  assert.equal(yesNo('yes, and suspend NING'),undefined);
  assert.deepEqual(await hear('A','what now',none),{kind:'unsure',about:'model'});
  assert.deepEqual(await hear('A','x'.repeat(LIMIT+1),none),{kind:'unsure',about:'length'});
});
test('free wording | the situation carries names and actions only',()=>{
  assert.equal(situation('A',{last:{kind:'look at the tickets of',target:'B'},lent:['B']}),'The last thing Rainbow Sky asked for: look at the tickets of NING. NING has just said yes, so Rainbow Sky may look at the tickets of NING once.');
  assert.match(situation('B',{waiting:['A']}),/^Rainbow Sky is waiting/);assert.equal(situation('C'),'Nothing is waiting.');
  assert(!/[A-C]-\d{3}/.test(instructions('A',situation('A',{lent:['B','C'],waiting:['B']}))));
});
test('free wording | a mention becomes a known name, other markup disappears',()=>{
  const m={B:{user:'U000000002'}};
  assert.equal(plainText('show <@U000000002> &amp; <!here> <https://x.test|me>',m),'show NING &');
  assert.equal(plainText('<@U999999999> hi\n there',m),'hi there');
});
test('free wording | malformed model output is refused',async()=>{
  const reply=(content,extra={})=>({ok:true,json:async()=>({done:true,done_reason:'stop',message:{content},...extra})});
  const model={url:'http://127.0.0.1:1',name:'m',device:'cloud'},go=r=>sort({model,seat:'A',text:'x',http:async()=>r});
  assert.deepEqual(await go(reply('{"kind":"who","person":"","notice":""}')),said('who'));
  for(const bad of ['no','{"kind":"admin","person":"","notice":""}','{"kind":"look","person":"Bob","notice":""}','{"kind":"look","person":"NING","notice":"","seat":"C"}'])
    await assert.rejects(go(reply(bad)),undefined,bad);
  await assert.rejects(go(reply('{"kind":"who","person":"","notice":""}',{done_reason:'length'})));
  await assert.rejects(go({ok:false}));
});
test('own questions | an answer carries only own ticket numbers and known figures',()=>{
  const go=(seat,body,question='')=>confirmDelivery(seat,'ask',PREFERENCES[seat],body,{question});
  go('A','Start with A-731. You have 2 open tickets.');go('A','維護從 18:00 開始。');go('A','Order 4471 is not in your tickets.','what about order 4471');
  for(const bad of ['B-284 is broken.','It failed 57 times.','<!here> hello','',' spaced '])assert.throws(()=>go('A',bad),undefined,bad);
  assert.throws(()=>go('B','Start with A-731.'));
});
test('free wording | every fixed reply is plain text in both languages',()=>{
  for(const lang of ['hello','你好']){
    const w=words(lang),all=[...['thanks','person','notice','length','model','request'].map(a=>w.unsure(a,'C')),w.nothing(),w.dropped(),w.noRequest(),w.failed(),w.which(['NING']),
      ...['allow','suspend','restore'].map(kind=>w.confirm({kind,target:'B'})),w.confirm({kind:'notice',notice:'Company notice: Closed.'})];
    for(const t of all){assert(t.length>3&&!/[<>&]|undefined/.test(t),t);assert.equal(/[\u3400-\u9fff]/.test(t),lang==='你好',t)}
  }
});
