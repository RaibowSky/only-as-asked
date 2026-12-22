// Several people talk to the offline gateway at the same time. usage: node native/chat.mjs NAME [person]
import {spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
const tag=process.argv[2],only=process.argv[3];
const all=JSON.parse(readFileSync(new URL('./chats.json',import.meta.url),'utf8'));
const say=(who,text)=>new Promise(done=>{
  const t=Date.now(),c=spawn(process.execPath,['native/start.mjs','--offline','agent','--agent',who,'--session-key',`agent:${who}:${tag}`,'--message',text],{stdio:['ignore','pipe','pipe'],windowsHide:true});
  let out='';c.stdout.on('data',d=>out+=d);c.stderr.on('data',()=>{});c.on('close',()=>done({out:out.trim(),s:((Date.now()-t)/1000).toFixed(0)}));
});
await Promise.all(Object.entries(all).filter(([w])=>!only||w===only).map(async([who,lines])=>{
  for(const text of lines){const r=await say(who,text);console.log(`\n[${who}] ${text}\n(${r.s}s) ${r.out}`)}
}));
