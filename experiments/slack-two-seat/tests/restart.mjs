// Force a loss of the operator process only. Never search for or kill unrelated processes.
import {fork,spawn} from 'node:child_process';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {existsSync,readFileSync} from 'node:fs';
import {setTimeout as wait} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {offline,example} from '../kit/offline.mjs';
import {root,childEnv} from '../kit/config.mjs';

if(process.argv[2]==='child'){
  assert(process.send&&/^test-[a-f0-9]{12}$/.test(process.argv[3]));
  const frame=example('A');
  const desk=offline({namespace:process.argv[3],observe:({stage,jobId})=>{
    if(stage!=='agent-started')return;
    desk.change('suspend','A');
    process.send({frame,jobId});
    // Simulate a non-responsive operator, without any further handshakes.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,15000);
  }});
  await desk.accept(frame).result;
  throw Error('expected operator loss');
}else{
  const namespace='test-'+randomBytes(6).toString('hex');
  const child=fork(fileURLToPath(import.meta.url),['child',namespace],{
    env:childEnv(),windowsHide:true,silent:true
  });
  const exited=once(child,'exit');
  const deadline=setTimeout(()=>child.kill(),100000);
  let notice;
  try{
    notice=await Promise.race([once(child,'message').then(a=>a[0]),exited.then(()=>null)]);
    assert(notice);
    assert.throws(()=>offline({namespace}));
  }finally{clearTimeout(deadline);child.kill();await exited}
  const events=[];
  const desk=offline({namespace,observe:e=>events.push(e.stage)});
  try{
    const result=await desk.accept(notice.frame).result;
    assert.equal(result.state,'DUPLICATE');
    assert.equal(desk.status().A.enabled,0);
    assert.equal((await desk.request('A')).state,'REJECTED');
    desk.change('restore','A');
    assert.equal((await desk.accept(notice.frame).result).state,'DUPLICATE');
    assert.equal(events.join(','),'restore');
    const file=join(desk.folder,notice.jobId,'evidence.json');
    for(let i=0;i<120&&!existsSync(file);i++)await wait(100);
    const v=JSON.parse(readFileSync(file));
    assert.equal(v.status,'WITHHELD');
    assert(v.closedNs>v.readyNs&&!v.readback&&!v.chats.some(x=>x.tickets));
    assert(!existsSync(join(desk.folder,notice.jobId,v.sandbox)));
    console.log(JSON.stringify({test:10,namespace,hardStop:true,lockReacquired:true,
      restoredGeneration:desk.status().A.generation,duplicate:result.state,replies:0,worker:v.status}));
  }finally{await desk.shutdown()}

  // Exercise the actual REPL, including quit with work under way.
  for(const active of [true,false]){
    const cli=spawn(process.execPath,['kit/cli.mjs','offline'],{cwd:root,env:childEnv(),windowsHide:true});
    const done=once(cli,'exit');
    const timer=setTimeout(()=>cli.kill(),45000);
    let text='',sent=false;
    cli.stdout.on('data',b=>{
      text+=b;
      if(!sent&&(active?text.includes('agent-started'):text.includes('Operator console'))){
        sent=true;
        cli.stdin.write('status\nquit\n');
      }
    });
    cli.stderr.resume();
    if(active)cli.stdin.write('request A\n');
    const [code]=await done;clearTimeout(timer);
    assert.equal(code,0);
    assert(sent&&text.includes('lock released')&&!text.includes('DELIVERED'));
    assert(text.includes('"busy":'+active));
    console.log(JSON.stringify({test:12,active,code,quit:true,lockReleased:true}));
  }
}
