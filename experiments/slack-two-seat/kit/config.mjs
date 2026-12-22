import {readFileSync,existsSync,statSync,realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve,isAbsolute,join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {check} from '../slack/receiver.mjs';
export const root=realpathSync.native(fileURLToPath(new URL('../',import.meta.url)));
export function childEnv(){
  const env={};
  // Windows OpenSSH exits at once, without a message, if ProgramData is missing.
  for(const key of ['ProgramData','SystemRoot','COMSPEC','WINDIR','PATH','PATHEXT','LANG','LC_ALL'])
    if(process.env[key])env[key]=process.env[key];
  return env;
}
export const MODELS=Object.freeze({
  'nemotron-3-super:cloud':{digest:'c6398e09afd407f9988333b6e48629c0afb143c1116f5f79e877552b68a684e4',devices:['cloud']},
  'qwen3.5:4b':{digest:'2a654d98e6fba55d452b7043684e9b57a947e393bbffa62485a7aac05ee4eefd',devices:['cpu','gpu']}
});
const load=path=>JSON.parse(readFileSync(join(root,path),'utf8'));
function shape(value,reference){
  check(value && typeof value==='object' && !Array.isArray(value) &&
    JSON.stringify(Object.keys(value).sort())===JSON.stringify(Object.keys(reference).sort()));
}
export function settings(live=false){
  const sample=load('config.example.json');
  const local=existsSync(join(root,'config.json'));
  check(!live||local);
  const cfg=local?load('config.json'):sample;
  shape(cfg,{python:0,privateDir:0,model:0,host:0});
  shape(cfg.model,{name:0,digest:0,url:0,device:0});
  shape(cfg.host,{ssh:0,sshConfig:0,destination:0,port:0,root:0,image:0});
  const m=cfg.model;
  check(Object.hasOwn(MODELS,m.name)&&MODELS[m.name].digest===m.digest&&MODELS[m.name].devices.includes(m.device));
  const url=new URL(m.url);
  check(url.protocol==='http:'&&url.hostname==='127.0.0.1'&&url.origin===m.url&&Number(url.port)>=1024);
  check(cfg.python==='auto'||typeof cfg.python==='string'&&isAbsolute(cfg.python));
  if(live){
    const h=cfg.host;
    check(['win32','linux'].includes(process.platform)&&isAbsolute(cfg.privateDir)&&
      /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(h.destination)&&
      /^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)+$/.test(h.root)&&
      h.root.endsWith('/host')&&(h.ssh==='ssh'||h.ssh==='local'&&process.platform==='linux'||(isAbsolute(h.ssh)&&/[\\/]ssh(?:\.exe)?$/i.test(h.ssh)))&&
      (h.sshConfig===''||(typeof h.sshConfig==='string'&&isAbsolute(h.sshConfig)&&statSync(h.sshConfig).isFile()))&&
      /^sha256:[0-9a-f]{64}$/.test(h.image)&&h.image!=='sha256:'+'0'.repeat(64)&&
      Number.isInteger(h.port)&&h.port>=1024&&h.port<=65535);
  }
  return Object.freeze({...cfg,host:Object.freeze(cfg.host),model:Object.freeze(cfg.model)});
}
export function python(cfg){
  const windows=process.platform==='win32';
  const candidates=cfg.python==='auto'?(windows?[['py','-3'],['python']]:[['python3']]):[[cfg.python]];
  for(const [exe,...args] of candidates){
    const r=spawnSync(exe,[...args,'-I','-S','-B','-c',
      'import sys,sqlite3; assert sys.version_info >= (3,11);print(sys.executable)'],
      {timeout:8000,encoding:'utf8',windowsHide:true,env:childEnv()});
    const path=r.stdout?.trim();
    if(!r.error&&r.status===0&&path&&isAbsolute(path)&&statSync(path).isFile())return path;
  }
  throw Error('Python 3.11+ with sqlite3 required');
}
export function sshStarts(cfg){
  if(cfg.host.ssh==='local')return 'not needed, same machine';
  const r=spawnSync(cfg.host.ssh,['-V'],{timeout:8000,windowsHide:true,env:childEnv()});
  check(!r.error&&r.status===0);
}
export function packages(){
  for(const name of ['openclaw','@openclaw/openshell-sandbox'])
    check(load('node_modules/'+name+'/package.json').version==='2026.12.16');
  check(existsSync(resolve(root,'node_modules/openclaw/openclaw.mjs')));
}
export async function modelCheck(cfg){
  const {url,name,digest,device}=cfg.model;
  const cloud=device==='cloud';
  for(const path of cloud?['tags']:['tags','ps']){
    const res=await fetch(url+'/api/'+path,{redirect:'error',signal:AbortSignal.timeout(5000)});
    check(res.ok);
    const {models}=await res.json();
    check(Array.isArray(models));
    if(path==='ps'&&!models.length)return 'unloaded';
    const rows=path==='ps'?models:models.filter(x=>x.name===name);
    const [m]=rows;
    check(rows.length===1&&m.name===name&&m.model===name&&m.digest===digest&&(cloud?m.remote_host==='https://ollama.com'&&m.remote_model==='nemotron-3-super':
      m.details?.format==='gguf'&&!m.remote_model&&!m.remote_host));
    if(path==='ps')check(m.size>0&&m.size_vram===(device==='gpu'?m.size:0));
  }
  return cloud?'cloud, released ticket text leaves this computer':'resident';
}
