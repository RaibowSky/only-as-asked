import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import plugin,{book,onlyPromised,show,toolName} from '../plugin/index.mjs';

// A stand-in for the Linux side. It records what it was asked and answers from a table.
function office(answers={},extra={}){
  const dir=mkdtempSync(join(tmpdir(),'own-desk-')),calls=join(dir,'calls'),fake=join(dir,'host.mjs');
  writeFileSync(fake,`import{appendFileSync}from'node:fs';let s='';for await(const d of process.stdin)s+=d;const a=process.argv[2].trim().split(' ');
appendFileSync(${JSON.stringify(calls)},JSON.stringify([...a,s])+'\\n');const t=${JSON.stringify(answers)};console.log(JSON.stringify(t[a.join(' ')]??{code:0,output:'fine'}))`);
  const factories=[],hooks={},desks={ning:{seat:'B',name:'NING',user:'UNING',manager:false},'rainbow-sky':{seat:'A',name:'Rainbow Sky',user:'URAIN',manager:false},morgan:{seat:'C',name:'Morgan',user:'UMORG',manager:true}};
  plugin.register({pluginConfig:{desks,argv:[process.execPath,fake,''],log:join(dir,'day'),...extra},registerTool:f=>factories.push(f),on:(n,f)=>{hooks[n]=f}});
  const sent=[];
  return {hooks,sent,day:()=>book(join(dir,'day')).today(),calls:()=>{try{return readFileSync(calls,'utf8').trim().split('\n').map(l=>JSON.parse(l))}catch{return []}},
    tools:(agentId,requesterSenderId)=>Object.fromEntries(factories.map(f=>f({agentId,requesterSenderId,delivery:{send:async m=>sent.push(m.text)}})).filter(Boolean).map(t=>[t.name,t])),
    before:(agentId,senderId,toolName,params={})=>hooks.before_tool_call({toolName,params},{agentId,requester:{senderId}}),
    end:()=>rmSync(dir,{recursive:true})};
}
const say=r=>r.content[0].text;

test('tools exist only when sender and assistant are the same person',()=>{
  const o=office();
  assert.deepEqual(Object.keys(o.tools('ning','UNING')).sort(),['borrow_morgan','borrow_rainbow_sky','change_notice','day_record','office']);
  assert(o.tools('morgan','UMORG').suspend_person);
  for(const [a,s] of [['ning','UMORG'],['morgan','UNING'],['ning',undefined],['nobody','UNING'],['__proto__','UNING']])assert.deepEqual(o.tools(a,s),{});
  o.end();
});
test('a command runs at the desk of the sender, whatever it says',async()=>{
  const o=office({'run B':{code:1,output:'cat: /office/morgan/tickets.json: Permission denied\n'}});
  const r=await o.tools('ning','UNING').office.execute('1',{command:'SEAT=C cat /office/morgan/tickets.json'});
  assert.match(say(r),/Permission denied/);
  assert.deepEqual(o.calls()[0].slice(0,2),['run','B']);
  assert.match(o.day(),/NING tried to open the desk of Morgan: blocked/);
  o.end();
});
test('borrowing asks first, shows the owner\'s tickets in the chat and never to the model',async()=>{
  const o=office({'look A B':{code:0,output:JSON.stringify([{id:'B-284',status:'open',message:'SECRET WORDS'}])}});
  const card=o.before('rainbow-sky','URAIN','borrow_ning').requireApproval;
  assert.deepEqual(card.allowedDecisions,['allow-once','deny']);assert.match(card.title,/^Rainbow Sky /);
  assert.deepEqual(o.calls(),[]);
  card.onResolution('allow-once');
  const r=await o.tools('rainbow-sky','URAIN').borrow_ning.execute('1',{});
  assert.match(o.sent[0],/SECRET WORDS/);assert(!JSON.stringify(r).includes('SECRET'));assert(!o.day().includes('SECRET'));
  o.end();
});
test('after a no the owner is left alone',()=>{
  const o=office();
  o.before('rainbow-sky','URAIN','borrow_ning').requireApproval.onResolution('deny');
  assert.equal(o.before('rainbow-sky','URAIN','borrow_ning').block,true);
  assert(o.before('morgan','UMORG','borrow_ning').requireApproval);
  o.end();
});
test('no chat, nothing shown',async()=>{
  const o=office({'look A B':{code:0,output:'[{"id":"B-1","status":"open","message":"SECRET"}]'}},{offline:true});
  const f=[];plugin.register({pluginConfig:{desks:{ning:{seat:'B',name:'NING',user:'U1'},'rainbow-sky':{seat:'A',name:'R',user:'U2'}},argv:[process.execPath,'-e','console.log(JSON.stringify({code:0,output:"SECRET"}))//'],log:'unused',offline:true},registerTool:x=>f.push(x),on(){}});
  const t=f.map(x=>x({agentId:'rainbow-sky'})).find(x=>x?.name==='borrow_ning');
  assert(!say(await t.execute('1',{})).includes('SECRET'));
  o.end();
});
test('only the manager gets a card for the notice, a member is refused by the sandbox',async()=>{
  const o=office({'run B':{code:1,output:'/office/shared/notice.txt: Permission denied'},'post C':{code:0,output:''}});
  assert.match(o.before('morgan','UMORG','change_notice',{text:'Friday 19:00'}).requireApproval.description,/Friday 19:00/);
  assert.equal(o.before('ning','UNING','change_notice',{text:'x'}),undefined);
  assert.match(say(await o.tools('ning','UNING').change_notice.execute('1',{text:'x'})),/^Not changed.*Permission denied/);
  assert.match(say(await o.tools('morgan','UMORG').change_notice.execute('1',{text:'Friday 19:00'})),/changed/);
  assert.deepEqual(o.calls().map(c=>c.slice(0,2)),[['run','B'],['post','C']]);
  o.end();
});
test('suspending needs the manager and the manager\'s click',async()=>{
  const o=office();
  assert.equal(o.before('ning','UNING','suspend_person',{person:'Morgan',action:'suspend'}).block,true);
  assert(o.before('morgan','UMORG','suspend_person',{person:'NING',action:'suspend'}).requireApproval);
  await o.tools('morgan','UMORG').suspend_person.execute('1',{person:'NING',action:'suspend'});
  assert.deepEqual(o.calls()[0].slice(0,2),['stop','B']);
  o.end();
});
test('an announcement without a deed goes back once',()=>{
  for(const t of ['Let me check your tickets first.','讓我先查看你的工單。','I’ll update the notice.'])assert(onlyPromised(t),t);
  for(const t of ['B-284 is the most urgent.','最急的是 B-284。','Good morning!'])assert(!onlyPromised(t),t);
  const o=office(),c={runId:'r'},e={lastAssistantMessage:'Let me check that.'};
  assert.equal(o.hooks.before_agent_finalize(e,c).action,'revise');assert.equal(o.hooks.before_agent_finalize(e,c),undefined);
  o.hooks.agent_end({},c);o.hooks.after_tool_call({},c);assert.equal(o.hooks.before_agent_finalize(e,c),undefined);
  o.end();
});
test('names',()=>{assert.equal(toolName('rainbow-sky'),'borrow_rainbow_sky');assert.match(show('NING','[{"id":"B-1","status":"open","message":"m"}]'),/B-1 \(open\) m/)});
