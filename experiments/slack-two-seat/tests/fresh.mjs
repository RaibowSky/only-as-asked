// Offline release drill. Run only in a reviewed, unmodified Kit checkout.
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {copyFileSync, cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync} from 'node:fs';
import {createRequire} from 'node:module';
import {basename, dirname, join, sep} from 'node:path';
import {root, childEnv} from '../kit/config.mjs';

const state=join(root,'.state');
mkdirSync(state,{recursive:true,mode:0o700});
assert.equal(realpathSync.native(state),state);
const dir=mkdtempSync(join(state,'install-'));
assert.deepEqual(readdirSync(dir),[]);
const options={cwd:root,env:childEnv(),encoding:'utf8',windowsHide:true};
const paths=execFileSync('git',['ls-files','-z'],options).split('\0').filter(Boolean);
assert(paths.includes('README.md')&&paths.includes('kit/cli.mjs'));
for(const file of paths){
  assert(/^(?:[a-zA-Z0-9_.-]+\/)*[a-zA-Z0-9_.-]+$/.test(file));
  assert(!file.split('/').some(s=>['.','..','.git','.local','.state','node_modules','private','config.json'].includes(s)||/\.env|\.(?:pem|key|sqlite|log)$/i.test(s)));
  const from=join(root,file),to=join(dir,file);
  assert(lstatSync(from).isFile()&&realpathSync.native(from)===from);
  mkdirSync(dirname(to),{recursive:true});
  copyFileSync(from,to);
}
const modules=join(dir,'node_modules');
cpSync(join(root,'node_modules'),modules,{recursive:true,force:false,errorOnExist:true,
  filter:p=>!lstatSync(p).isSymbolicLink()&&!/^\.npmrc$|^\.env(?:\.|$)/i.test(basename(p))});
assert(createRequire(join(dir,'package.json')).resolve('typebox').startsWith(modules+sep));
const result={test:13,folder:basename(dir),sources:paths.length,dependencies:'offline installed tree',check:false};
for(const cmd of ['check','demo']){
  const r=spawnSync(process.execPath,['kit/cli.mjs',cmd],{...options,cwd:dir,timeout:330000});
  assert.equal(r.status,0,'Fresh '+cmd+' failed. Examine the isolated test folder.');
  if(cmd==='check')result.check=true;
  else for(const seat of ['A','B']){
    const match=r.stdout.match(new RegExp('^'+seat+' DELIVERED ([0-9]+) ms','m'));
    assert(match);
    result[seat]=Number(match[1]);
  }
}
const jobs=join(dir,'.state','offline');
const receipts=readdirSync(jobs).filter(x=>/^[a-f0-9]{32}$/.test(x))
 .map(x=>JSON.parse(readFileSync(join(jobs,x,'evidence.json'))));
assert.deepEqual(receipts.map(r=>r.seat+' '+r.kind).sort(),['A peek','A peek','A peek','A report','B notice','B report','C notice']);
assert(receipts.every(v=>v.status==='PASS'&&v.mode==='offline'&&v.boundary==='fake'));
for(const v of receipts){
  if(v.kind==='report')assert((v.chats.length===3||v.chats.length===4)&&v.readback.unchanged===4);
  else assert(v.chats.length===2&&v.chats.every(c=>c.tickets===0)&&v.tried[2]===(v.seat==='C'||v.grant?0:13));
}
console.log(JSON.stringify({...result,verified:receipts.length,device:receipts[0].device,units:'ms'}));
