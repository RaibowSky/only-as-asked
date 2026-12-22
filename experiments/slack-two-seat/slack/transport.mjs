// Windows owns both bearer tokens and the short-lived URL. Importing this
// module performs no credential, network or service operations.
import {spawnSync} from 'node:child_process';
import {closeSync,fstatSync,lstatSync,openSync,readSync,realpathSync,writeFileSync} from 'node:fs';
import {bindSocket} from './socket.mjs';
import {routes} from './receiver.mjs';
import {join,resolve,relative,isAbsolute,sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const WINDOWS=process.platform==='win32';
const supported=WINDOWS||process.platform==='linux';
function operatorRoot(dir){
  need(typeof dir==='string' && (WINDOWS?/^[A-Za-z]:[\\/]/:/^\//).test(dir));
  const path=resolve(dir);
  const rel=relative(fileURLToPath(new URL('../',import.meta.url)),path);
  need((isAbsolute(rel)||rel.startsWith('..'+sep)) && path.length>3 &&
    !/[\x00-\x1f:"<>|?*]/.test(path.slice(2)) && realpathSync.native(path)===path);
  return path;
}
const deny=()=>{throw Error('Slack transport unavailable')};
function need(v){if(!v)deny()}
function parse(text){
  const lines=text.replaceAll('\r\n','\n').split('\n');
  if(lines.at(-1)==='')lines.pop();
  need(lines.length===2);
  const tokens=Object.create(null);
  for(const line of lines){
    const m=/^SLACK_(APP|BOT)_TOKEN=([A-Za-z0-9_-]{20,512})$/.exec(line);
    need(m && !Object.hasOwn(tokens,m[1]));
    tokens[m[1]]=m[2];
  }
  need(tokens.APP?.startsWith('xapp-') && tokens.BOT?.startsWith('xoxb-'));
  return tokens;
}
export function settingsShape(text){
  try{parse(text);return true}catch{return false}
}

// Fixed, non-synced operator location. Check both owners, directory and file
// ACLs before reading. Do not pass file contents to a shell or change ACLs.
function privateAccess(root,path){
  if(!WINDOWS){
    // Linux: one ordinary account owns both, and nobody else has any access.
    const uid=process.getuid();
    need(uid!==0 && uid===process.geteuid());
    for(const p of [root,path]){
      const s=lstatSync(p);
      need(!s.isSymbolicLink() && s.uid===uid && (s.mode&0o077)===0);
    }
    return;
  }
  const script=String.raw`
$ErrorActionPreference='Stop'
$me=[Security.Principal.WindowsIdentity]::GetCurrent()
if(([Security.Principal.WindowsPrincipal]::new($me)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){exit 1}
if(([IO.DriveInfo]::new([IO.Path]::GetPathRoot($env:OAA_DIR))).DriveType -ne 'Fixed'){exit 1}
$sid=[Security.Principal.SecurityIdentifier]
foreach($path in @($env:OAA_DIR,$env:OAA_FILE)){
  $item=Get-Item -Force -LiteralPath $path
  if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.LinkType){exit 1}
  $acl=Get-Acl -LiteralPath $path
  if($acl.GetOwner($sid).Value -ne $me.User.Value){exit 1}
  $ownerAccess=$false
  foreach($rule in $acl.GetAccessRules($true,$true,$sid)){
    if($rule.AccessControlType -eq 'Allow'){
      if($rule.IdentityReference.Value -ne $me.User.Value){exit 1}
      $ownerAccess=$true
    }
  }
  if(!$ownerAccess){exit 1}
}
`;
  const system=process.env.SystemRoot;
  need(typeof system==='string' && /^[A-Za-z]:\\Windows$/i.test(system));
  const system32=join(system,'System32');
  const acl=spawnSync(join(system32,'WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',script],
    {windowsHide:true,stdio:'ignore',timeout:10000,cwd:system32,
      env:{SystemRoot:system,WINDIR:system,OAA_DIR:root,OAA_FILE:path}});
  need(!acl.error && acl.status===0);
}
function privateFile(root,file){
  need(supported && ['slack.env','bindings.json'].includes(file));
  const path=join(root,file);
  const stat=()=>{
    need(realpathSync.native(root)===root && realpathSync.native(path)===path && lstatSync(root).isDirectory());
    const v=lstatSync(path,{bigint:true});
    need(v.isFile() && v.nlink===1n && v.size>0n && v.size<=4096n);
    return v;
  };
  const before=stat();
  privateAccess(root,path);
  const same=v=>need(v.isFile() && ['dev','ino','size','mtimeNs','ctimeNs','nlink'].every(k=>before[k]===v[k]));
  const buf=Buffer.alloc(4097);
  const fd=openSync(path,'r');
  try{
    same(fstatSync(fd,{bigint:true}));
    const size=readSync(fd,buf,0,buf.length,0);
    need(size===Number(before.size));
    same(fstatSync(fd,{bigint:true}));same(stat());
    return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(buf.subarray(0,size));
  }finally{buf.fill(0);closeSync(fd)}
}

function ticket(raw,app){
  need(typeof raw==='string' && raw.length<=4096 &&
    /^wss:\/\/wss(?:-[a-z0-9-]+)?\.slack\.com\/link\/\?[^\s\\#]+$/.test(raw));
  const url=new URL(raw);
  need(!url.port && !url.username && !url.password && !url.hash);
  const q=url.searchParams;
  need(q.getAll('ticket').length===1 && !!q.get('ticket') && [...q.keys()].every(k=>k==='ticket' || k==='app_id'));
  if(q.has('app_id'))need(q.getAll('app_id').length===1 && (q.get('app_id')===app || /^[0-9a-f]{64}$/.test(q.get('app_id'))));
  return raw;
}

async function json(response){
  need(response.status===200 && !response.redirected &&
    /^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')||''));
  const limit=128*1024;
  const chunks=[];let length=0;
  for await(const chunk of response.body){
    length+=chunk.byteLength;need(length<=limit);chunks.push(chunk);
  }
  const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
  need(data?.ok===true);
  return data;
}

// Slack returns the parsed message. A changed body or ambiguous author after
// POST is a delivery uncertainty, never permission to send a second copy.
function confirmPost(result, args, bindings, botId){
  const m=result.message;
  const agrees=(object,key,value)=>!Object.hasOwn(object,key)||object[key]===value;
  need(result.channel===args.channel && typeof result.ts==='string' && /^\d{10}\.\d{6}$/.test(result.ts) &&
    m?.type==='message' && m.ts===result.ts && m.text===args.text && botId && m.bot_id===botId &&
    agrees(m,'user',bindings.bot) && agrees(m,'app_id',bindings.app) &&
    agrees(m,'team',bindings.workspace) && agrees(m,'team_id',bindings.workspace) &&
    agrees(m,'channel',args.channel) && agrees(m,'channel_type','im') && agrees(m,'subtype','bot_message') &&
    !Object.hasOwn(m,'thread_ts') && !Object.hasOwn(m,'edited'));
  if(Object.hasOwn(m,'bot_profile')){
    const p=m.bot_profile;
    need(p?.id===botId && agrees(p,'app_id',bindings.app) && agrees(p,'team_id',bindings.workspace) &&
      agrees(p,'user_id',bindings.bot) && agrees(p,'deleted',false));
  }
  for(const key of ['files','attachments']){
    if(Object.hasOwn(m,key))need(Array.isArray(m[key]) && !m[key].length);
  }
}

function api({credentials,bindings,http,signal}){
  const members=Object.values(bindings.members);
  let botId;
  async function request(method,args){
    try{
      const fields=Object.keys(args).sort().join(' ');
      const url=new URL('https://slack.com/api/'+method);
      const connect=method==='apps.connections.open';
      const read=method==='users.info'||method==='conversations.info';
      if(connect || method==='auth.test')need(!fields);
      else if(method==='users.info')need(fields==='user' && members.some(m=>m.user===args.user));
      else if(method==='conversations.info')need(fields==='channel' && members.some(m=>m.dm===args.channel));
      else need(method==='chat.postMessage' && fields==='channel mrkdwn parse text unfurl_links unfurl_media' &&
        members.some(m=>m.dm===args.channel) && args.mrkdwn===false && args.parse==='none' &&
        args.unfurl_links===false && args.unfurl_media===false && typeof args.text==='string' &&
        !Object.values(credentials).some(secret=>args.text.includes(secret)));
      const headers={Authorization:'Bearer '+(connect?credentials.APP:credentials.BOT)};
      const init={method:read?'GET':'POST',headers,redirect:'error',credentials:'omit',cache:'no-store',
        signal:AbortSignal.any([signal,AbortSignal.timeout(10000)])};
      if(read)url.search=new URLSearchParams(args).toString();
      else if(fields){headers['Content-Type']='application/json; charset=utf-8';init.body=JSON.stringify(args)}
      else headers['Content-Type']='application/x-www-form-urlencoded';
      const result=await json(await http(url.href,init));
      if(method==='auth.test'){
        // Bot user ID (U/W) and bot ID (B) are different identifiers.
        need(result.team_id===bindings.workspace && result.user_id===bindings.bot &&
          typeof result.bot_id==='string' && /^B[A-Z0-9]{8,18}$/.test(result.bot_id) &&
          (botId===undefined || botId===result.bot_id));
        botId=result.bot_id;
      }
      if(method==='chat.postMessage')confirmPost(result,args,bindings,botId);
      return result;
    }catch{deny()}
  }
  return {
    open:async()=>ticket((await request('apps.connections.open',{})).url,bindings.app),
    call(method,args){need(method!=='apps.connections.open');return request(method,args)}
  };
}

// Only the in-process bridge owns this transport. Never expose the port, the
// temporary URL, Web API access or a raw socket to a worker, logger or caller.
async function connect({bindings,credentials,lanes,store,clock,http,openSocket,observe,schedule=setTimeout,cancel=clearTimeout}){
  const c=structuredClone(bindings);
  let active,helloTimer,retryTimer,halted=false,retries=0,closing;
  const controller=new AbortController();
  const client=api({bindings:c,credentials,http,signal:controller.signal});
  const notify=state=>{try{Promise.resolve(observe?.(state)).catch(()=>{})}catch{}};
  const port=Object.freeze({protocol:'slack-socket-mode',app:c.app,team:c.workspace,bot:c.bot,
    call(method,args){need(!halted);return client.call(method,args)},
    ack({envelope_id}){
      need(active?.ready && !halted && active.ws.readyState===1);
      active.ws.send(JSON.stringify({envelope_id}));
    }});
  const owner=bindSocket({socket:port,bindings:c,lanes,store,clock});
  function drop(link){
    link.ready=false;
    cancel(helloTimer);
    try{link.ws.close()}catch{halt()}
  }
  function halt(){
    if(halted)return;
    halted=true;controller.abort();cancel(retryTimer);
    if(active)drop(active);
    notify('BLOCKED');
  }
  function close(){
    if(!closing){
      halted=true;controller.abort();cancel(retryTimer);
      if(active)drop(active);
      closing=owner.close().catch(deny);
    }
    return closing;
  }
  function reconnect(){
    if(halted || active)return;
    if(++retries>5)return halt();
    notify('RECONNECTING');
    retryTimer=schedule(()=>dial().catch(reconnect),1000*2**(retries-1));
  }
  function receive(link,raw){
    if(link!==active||halted||link.ws.readyState!==1)return;
    need(typeof raw==='string' && Buffer.byteLength(raw)<=262144);
    const frame=JSON.parse(raw);
    if(frame?.type==='disconnect'){
      if(frame.reason==='warning' || frame.reason==='refresh_requested')drop(link);
      else halt();
      return;
    }
    if(!link.ready){
      need(frame?.type==='hello' && frame.connection_info?.app_id===c.app);
      cancel(helloTimer);link.ready=true;retries=0;notify('READY');
      return;
    }
    need(frame.type!=='hello');
    if(frame.type!=='events_api')return notify('REJECTED');
    let task;
    try{task=owner.onEnvelope(port,frame)}
    catch(error){
      // A policy rejection has no business action to replay. Never ACK a DB
      // failure. Admitted frames are ACKed synchronously inside bindSocket.
      if(error?.message==='Slack admission blocked' && typeof frame.envelope_id==='string' &&
         /^[A-Za-z0-9-]{8,80}$/.test(frame.envelope_id)){
        try{port.ack(frame)}catch{}
      }
      notify('REJECTED');return;
    }
    task.then(({state})=>notify(state),()=>notify('EXECUTION_UNKNOWN'));
  }
  async function dial(){
    need(!active && !halted);
    const auth=await client.call('auth.test',{});
    need(auth.team_id===c.workspace && auth.user_id===c.bot && /^B[A-Z0-9]{8,18}$/.test(auth.bot_id));
    if(halted)return;
    const url=await client.open();
    if(halted)return;
    const ws=openSocket(url);
    const link=active={ws,ready:false};
    helloTimer=schedule(()=>{if(active===link && !link.ready)drop(link)},15000);
    ws.addEventListener('message',e=>{try{receive(link,e.data)}catch{halt()}});
    ws.addEventListener('error',()=>{if(active===link&&!halted)drop(link)});
    ws.addEventListener('close',()=>{
      if(active!==link)return;
      active=undefined;link.ready=false;cancel(helloTimer);
      reconnect();
    });
  }
  try{await dial()}catch{await close();deny()}
  return Object.freeze({close});
}

// Offline contract tests only. There is no live transport fallback and no
// path or parameter through which to inject real credentials into this mode.
export async function exerciseTransport(options){
  try{
    need(typeof options.http==='function' && typeof options.openSocket==='function');
    return await connect({...options,credentials:{APP:'offline-app',BOT:'offline-bot'}});
  }catch{deny()}
}

// No CLI entry point. Requires an independently cleared live runtime and
// explicit operator authorization inside the trusted Windows supervisor.
export function readWindowsBindings(privateDir){
  try{
    const root=operatorRoot(privateDir);
    return routes(JSON.parse(privateFile(root,'bindings.json')));
  }catch{deny()}
}

// Explicit operator action only. Offline and default diagnostics never call this.
export function preflightWindowsSlack(privateDir){
  try{
    readWindowsBindings(privateDir);
    parse(privateFile(operatorRoot(privateDir),'slack.env'));
    return true;
  }catch{deny()}
}

// Match the names in the office file with Slack accounts. A display name is not proof of
// who somebody is, so this only proposes. The operator compares the list and confirms.
export function matchPeople(people,{auth,bot,users,rooms}){
  const members={},notes=[];
  const same=(a,b)=>typeof a==='string'&&a.trim().toLowerCase()===b.toLowerCase();
  for(const p of people){
    const found=users.filter(u=>!u.deleted&&!u.is_bot&&u.id!=='USLACKBOT'&&(same(u.profile?.display_name,p.name)||same(u.real_name,p.name)));
    const room=found.length===1&&rooms.find(r=>r.is_im===true&&r.user===found[0].id);
    if(!found.length)notes.push(p.name+': no Slack account with this name');
    else if(found.length>1)notes.push(p.name+': '+found.length+' accounts use this name, so none was chosen');
    else if(found[0].is_restricted||found[0].is_ultra_restricted)notes.push(p.name+': guest accounts are not supported');
    else if(!room)notes.push(p.name+': ask them to open the app in Slack and send one message, then try again');
    else{members[p.seat]={user:found[0].id,dm:room.id};notes.push(p.name+': found, Slack username '+found[0].name)}
  }
  return {bindings:{workspace:auth.team_id,app:bot.app_id,bot:auth.user_id,members},notes};
}
export async function linkPeople({privateDir,people,confirm=false}){
  try{
    const root=operatorRoot(privateDir),{BOT}=parse(privateFile(root,'slack.env'));
    const get=async(method,args={})=>json(await fetch('https://slack.com/api/'+method+'?'+new URLSearchParams(args),
      {headers:{Authorization:'Bearer '+BOT},redirect:'error',signal:AbortSignal.timeout(10000)}));
    const auth=await get('auth.test'),{bot}=await get('bots.info',{bot:auth.bot_id});
    const [{members:users},{channels:rooms}]=await Promise.all([get('users.list',{limit:'200'}),get('conversations.list',{types:'im',limit:'200'})]);
    const out=matchPeople(people,{auth,bot,users,rooms}),file=join(root,'bindings.json');
    let saved=false;
    if(confirm&&Object.keys(out.bindings.members).length>=2){
      routes(out.bindings);
      // Somebody who is already linked keeps exactly the same account.
      if(lstatSync(file,{throwIfNoEntry:false})){
        const old=readWindowsBindings(privateDir);
        need(['workspace','app','bot'].every(k=>old[k]===out.bindings[k]));
        for(const [s,m] of Object.entries(old.members)){
          const now=out.bindings.members[s]??=m;
          need(now.user===m.user&&now.dm===m.dm);
        }
      }
      writeFileSync(file,JSON.stringify(out.bindings,null,2)+'\n',{mode:0o600});
      readWindowsBindings(privateDir);saved=true;
    }
    return {notes:out.notes,saved};
  }catch{deny()}
}

export async function startWindowsSlack({privateDir,lanes,authorizeLive,observe}={}){
  try{
    need(supported && typeof authorizeLive==='function' && await authorizeLive()===true);
    // A separate clean process is required for the live role.
    need(!process.execArgv.length && !['NODE_OPTIONS','NODE_DEBUG','NODE_DEBUG_NATIVE','NODE_TLS_REJECT_UNAUTHORIZED',
      'NODE_EXTRA_CA_CERTS','NODE_USE_ENV_PROXY','NODE_V8_COVERAGE','SSLKEYLOGFILE'].some(k=>Object.hasOwn(process.env,k)));
    const root=operatorRoot(privateDir);
    const {assertKitLiveLanes}=await import('../kit/lanes.mjs');
    need(typeof assertKitLiveLanes==='function');
    const bindings=readWindowsBindings(privateDir);
    need(await assertKitLiveLanes(lanes,bindings)===true);
    need(Object.keys(bindings.members).every(s=>typeof lanes[s].current==='function'&&typeof lanes[s].capture==='function'));
    const store=join(root,'admissions.db');
    for(const tail of ['','-journal','-wal','-shm','.owner','.owner-journal','.owner-wal','.owner-shm']){
      const path=store+tail;
      const st=lstatSync(path,{throwIfNoEntry:false});
      if(st){
        need(realpathSync.native(path)===path && st.isFile() && st.nlink===1);
        privateAccess(root,path);
      }
    }
    const credentials=parse(privateFile(root,'slack.env'));
    return await connect({bindings,credentials,lanes,store,observe,
       http:globalThis.fetch,openSocket:url=>new WebSocket(url)});
  }catch{deny()}
}
