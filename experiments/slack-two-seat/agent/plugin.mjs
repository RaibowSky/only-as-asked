// OAA_SYNTHETIC_ONLY. Fresh embedded agent; the controller owns all I/O.
import {definePluginEntry} from 'openclaw/plugin-sdk/plugin-entry';
import {Type} from 'typebox';
import {readFileSync,writeFileSync,renameSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
const root=process.env.OPENCLAW_HOME;
if(!root||root!==process.cwd()||!/^oc-(local|live|revoke)-[A-Z]-[\w-]+$/.test(root.split(/[\\/]/).at(-1)))throw Error('Not a private trial');
const config=JSON.parse(readFileSync(join(root,'job.json')));
const report=config.kind==='report',asked=config.kind==='ask',names=report?['oaa_open','oaa_submit']:asked?['oaa_open','oaa_reply']:['oaa_office'];
const one=(...xs)=>Type.Union(xs.map(x=>Type.Literal(x))),text=description=>Type.String({description});
const item=Type.Object({id:Type.String(),status:one('open','resolved'),priority:one('High','Medium','Low'),
 what_happened:text('One plain sentence. Only facts from this ticket.'),next_step:text('One concrete action for the next shift.'),
 evidence:text('A short phrase copied from this ticket, character for character.')},{additionalProperties:false});
const schemas=asked?[Type.Object({},{additionalProperties:false}),Type.Object({answer:text('The answer to my question in plain sentences.'),
 used:Type.Array(Type.Object({id:Type.String(),quote:text('A short phrase copied from this ticket, character for character.')},{additionalProperties:false}))},{additionalProperties:false})]:report?[Type.Object({},{additionalProperties:false}),Type.Object({headline:text('One sentence. Name the ticket the next shift should start with.'),items:Type.Array(item)},{additionalProperties:false})]:
 [Type.Object({action:one('read','write'),path:Type.String(),content:Type.Optional(Type.String({description:'New text. Only for write.'}))},{additionalProperties:false})];
const descriptions=asked?['Read my own synthetic tickets. Call first with {}.','Send the answer to my question. If it is returned with problems, fix them and send it once more.']:!report?['Read or write one office file from my sandbox. The sandbox policy decides whether it is allowed.']:['Read my assigned synthetic tickets. Call first with {}.','Submit the finished handoff with one item per ticket. If it is returned with problems, fix them and submit the full report once more.'];
function need(x){if(!x)throw Error('Synthetic task stopped. Do not retry.')}
function save(file,obj){const path=join(root,file);writeFileSync(path+'.part',JSON.stringify(obj),{flag:'wx',mode:0o600});renameSync(path+'.part',path)}
export default definePluginEntry({id:'oaa-trial',name:'OAA trial',description:'Isolated synthetic handoff',register(api){
 let active=null,step=0,count=0,pending=null,busy=false;
 const match=c=>active && c.agentId==='main' && c.sessionKey===config.key && c.sessionId===active.sessionId && c.runId===active.runId;
 api.on('before_agent_run',(e,c)=>{
   if(active||c.agentId!=='main'||c.sessionKey!==config.key||!c.sessionId||!c.runId||e.prompt.trim()!==config.prompt){save('blocked.json',{agent:c.agentId,key:c.sessionKey===config.key,sid:!!c.sessionId,rid:!!c.runId,prompt:e.prompt.trim()===config.prompt});return {outcome:'block',reason:'Unbound trial'}}
   active={runId:c.runId,sessionId:c.sessionId};save('start.json',active);
 });
 api.on('before_tool_call',(e,c)=>{
  const call=c.toolCallId??e.toolCallId;
  if(!match(c)||!call||busy||pending||e.toolName!==names[step]||c.toolName!==e.toolName)return {block:true,blockReason:'Only perform the next assigned step.'};
  pending={call,name:e.toolName,params:structuredClone(e.params)};
 });
 api.registerTool({contextVersion:2,create(ctx){return names.map((name,i)=>({name,label:name,description:descriptions[i],parameters:schemas[i],async execute(call,params,signal){
   need(match(ctx)&&step===i&&pending?.call===call&&pending.name===name&&!busy&&JSON.stringify(pending.params)===JSON.stringify(params));
   ctx.assertInvocationCurrent();signal?.throwIfAborted();busy=true;pending=null;
   const n=count++;need(n<3);
   save('call'+n+'.json',{...active,name,call,params});const f=join(root,'reply'+n+'.json');
   for(let j=0;j<3200&&!existsSync(f);j++){signal?.throwIfAborted();await sleep(50)}
   const msg=JSON.parse(readFileSync(f));need(msg.call===call && msg.ok===true && typeof msg.text==='string');
   ctx.assertInvocationCurrent();signal?.throwIfAborted();need(!msg.retry||n===1);if(!msg.retry)step++;busy=false;
   return {content:[{type:'text',text:msg.text}],details:{scope:'OAA_SYNTHETIC_ONLY'}};
 }}))}},{names});
 api.on('agent_end',(e,c)=>{if(match(c))save('end.json',{success:e.success,step,count,busy,pending:!!pending})});
}});
