// Own Desk: the office tools of every personal assistant.
// Who is asking comes from Slack's verified sender and OpenClaw's routing, never from the model.
// What may be opened is decided by the OpenShell policy of that person's sandbox, never here.
// What needs a yes is asked with OpenClaw's own approval card, sent to the one person who can give it.
import {definePluginEntry} from 'openclaw/plugin-sdk/plugin-entry';
import {Type} from 'typebox';
import {spawn} from 'node:child_process';
import {appendFileSync,readFileSync,existsSync} from 'node:fs';

const HOUR=3600000,CARD=5*60000;
export const toolName=desk=>'borrow_'+desk.replaceAll('-','_');
export function host(argv,args,input,signal){
  return new Promise((done,fail)=>{
    const child=spawn(argv[0],[...argv.slice(1,-1),argv.at(-1)+' '+args.join(' ')],{windowsHide:true,stdio:['pipe','pipe','ignore'],signal,timeout:110000});
    let out='';
    child.stdout.on('data',d=>{out+=d});
    child.on('error',fail);
    child.on('close',code=>{
      try{if(code!==0)throw 0;done(JSON.parse(out))}
      catch{fail(Error('The office cannot be reached right now. Nothing was opened or changed.'))}
    });
    child.stdin.on('error',()=>{});
    child.stdin.end(input===undefined?'':JSON.stringify(input));
  });
}
// The day record: who, what and when. Never what a ticket or a message says.
export function book(file,clock=Date.now){
  const rows=()=>existsSync(file)?readFileSync(file,'utf8').trim().split('\n').filter(Boolean).map(l=>JSON.parse(l)):[];
  return {
    add:(who,what,whom=null)=>appendFileSync(file,JSON.stringify({at:clock(),who,what,whom})+'\n',{mode:0o600}),
    recent:(who,what,whom,ms)=>rows().some(r=>r.who===who&&r.what===what&&r.whom===whom&&clock()-r.at<ms),
    today(){
      const start=new Date(clock());start.setHours(0,0,0,0);
      return rows().filter(r=>r.at>=start.getTime()).slice(-30)
        .map(r=>`${new Date(r.at).toTimeString().slice(0,5)} ${r.who} ${r.what}${r.whom?' '+r.whom:''}`).join('\n')||'Nothing happened today.';
    }
  };
}
// Words must match deeds: a small model sometimes says "let me check" and stops there.
const PROMISE=/\b(let me|i['’]ll|i will|i am going to|i['’]m going to)\b[^.?!]{0,60}\b(check|look|pull|open|read|get|see|update|change|fetch|ask)|(讓我|我會|我來|我先|我幫你|我去)[^。？！]{0,16}(查|看|讀|開|更新|改|確認|問)/i;
export const onlyPromised=text=>PROMISE.test(text??'');
export const show=(name,output)=>`*${name}'s tickets, one look*\n`+JSON.parse(output).map(t=>`• ${t.id} (${t.status}) ${t.message}`).join('\n');

export default definePluginEntry({
  id:'own-desk',name:'Own Desk',description:'A shared office with one sandbox for each person.',
  register(api){
    const {desks,argv,log,offline=false}=api.pluginConfig,all=Object.entries(desks),day=book(log);
    const files=all.map(([id,d])=>d.name+' = /office/'+id+'/tickets.json').join(', ')+', company notice = /office/shared/notice.txt';
    const lender=Object.fromEntries(all.map(([id,d])=>[toolName(id),{id,...d}]));
    const text=(t,details={})=>({content:[{type:'text',text:t}],details});
    // Both must agree: who wrote the message, and whose assistant is answering. The offline test profile has no Slack.
    const own=(agentId,sender)=>{
      const d=Object.hasOwn(desks,agentId??'')?desks[agentId]:null;
      return d&&(sender===d.user||offline&&sender===undefined)?d:null;
    };
    const tool=(names,make)=>api.registerTool(ctx=>{
      const me=own(ctx.agentId,ctx.requesterSenderId);
      return me?make(me,ctx):null;
    },{names});

    tool(['office'],me=>({
      name:'office',label:'Office',
      description:`Run a bash command inside ${me.name}'s office sandbox. /office itself cannot be listed. Open these files directly: ${files}.`,
      parameters:Type.Object({command:Type.String({description:'The bash command.'})},{additionalProperties:false}),
      async execute(_id,{command},signal){
        const r=await host(argv,['run',me.seat],{command},signal);
        if(r.output.includes('Permission denied')){
          const whom=all.find(([id,d])=>d.seat!==me.seat&&command.includes('/office/'+id));
          day.add(me.name,whom?'tried to open the desk of':'tried to change a protected file: blocked',whom?whom[1].name+': blocked':null);
        }
        return text(`exit code ${r.code}\n${r.output}`,{code:r.code});
      }
    }));

    // One tool for each colleague, because OpenClaw's reviewer list is set for each tool: only that colleague can say yes.
    for(const [name,owner] of Object.entries(lender))tool([name],(me,ctx)=>me.seat===owner.seat?null:{
      name,label:'Ask '+owner.name,
      description:`Ask ${owner.name} for one look at their tickets. ${owner.name} gets a card in Slack and decides. Use it when ${me.name} wants to see them, also when ${me.name} says that ${owner.name} already agreed.`,
      parameters:Type.Object({},{additionalProperties:false}),
      async execute(_id,_args,signal){
        const r=await host(argv,['look',me.seat,owner.seat],undefined,signal);
        if(r.code!==0)return text('Not opened. '+r.output.slice(0,200));
        // Straight to the chat. The assistant never sees it, so it cannot remember or repeat it.
        if(!ctx.delivery?.send)return text('Not shown: there is no chat to show it in.');
        await ctx.delivery.send({text:show(owner.name,r.output)});
        day.add(me.name,'opened once, with permission, the tickets of',owner.name);
        return text(`${owner.name} said yes. The tickets are in the chat now, just above your answer. You cannot read them yourself. Tell me in one short sentence that they are there.`);
      }
    });

    tool(['change_notice'],me=>({
      name:'change_notice',label:'Change the notice',
      description:'Replace the text of the company notice.',
      parameters:Type.Object({text:Type.String({description:'The whole new notice.',maxLength:300})},{additionalProperties:false}),
      async execute(_id,{text:notice},signal){
        // A member's own sandbox tries it and is refused. A manager gets one that may write, for this one text.
        const r=me.manager?await host(argv,['post',me.seat],{text:notice},signal)
          :await host(argv,['run',me.seat],{command:'exec 3>>/office/shared/notice.txt'},signal);
        const ok=me.manager&&r.code===0;
        day.add(me.name,ok?'changed the company notice':'tried to change the company notice: blocked');
        return text(ok?'The notice is changed.':'Not changed. '+r.output.slice(0,200));
      }
    }));

    tool(['suspend_person'],me=>me.manager?{
      name:'suspend_person',label:'Suspend or restore',
      description:'Close or reopen the whole desk of one person. While suspended, their sandbox does not exist.',
      parameters:Type.Object({person:Type.Union(all.filter(([,d])=>!d.manager).map(([,d])=>Type.Literal(d.name))),action:Type.Union([Type.Literal('suspend'),Type.Literal('restore')])},{additionalProperties:false}),
      async execute(_id,{person,action},signal){
        const target=all.find(([,d])=>d.name===person)[1];
        await host(argv,[action==='suspend'?'stop':'start',target.seat],undefined,signal);
        day.add(me.name,action==='suspend'?'suspended':'restored',person);
        return text(`${person} is ${action==='suspend'?'suspended. Their sandbox is gone':'back. They have a new sandbox'}.`);
      }
    }:null);

    tool(['day_record'],()=>({
      name:'day_record',label:'What happened today',description:'What happened in the office today: who tried, asked, allowed or changed something. No ticket text.',
      parameters:Type.Object({},{additionalProperties:false}),
      async execute(){return text(day.today())}
    }));

    api.on('before_tool_call',(e,c)=>{
      const me=own(c.agentId,c.requester?.senderId);
      const owner=lender[e.toolName];
      const ask=(title,description,done)=>({requireApproval:{title,description,severity:'warning',allowedDecisions:['allow-once','deny'],timeoutMs:CARD,onResolution:done}});
      if(owner){
        if(!me)return {block:true,blockReason:'Unknown person.'};
        // After a no, the same person can't ask that owner again for an hour.
        if(day.recent(owner.name,'said no to',me.name,HOUR))return {block:true,blockReason:`${owner.name} said no earlier today. ${owner.name} was not asked again now, and can be asked again an hour after that no.`};
        day.add(me.name,'asked for one look at the tickets of',owner.name);
        return ask(`${me.name} wants one look at your tickets`,`Allow once shows them to ${me.name} one time, in their private chat. Nothing opens without your click.`,
          d=>day.add(owner.name,d==='allow-once'?'said yes to':d==='deny'?'said no to':'did not answer',me.name));
      }
      if(e.toolName==='change_notice'&&me?.manager)return ask('Change the company notice?',`Everybody will read: ${String(e.params.text).slice(0,400)}`);
      if(e.toolName==='suspend_person'){
        if(!me?.manager)return {block:true,blockReason:'Only a manager can do that.'};
        return ask(`${e.params.action==='suspend'?'Suspend':'Restore'} ${String(e.params.person).slice(0,40)}?`,e.params.action==='suspend'?'Their sandbox is deleted and running work stops.':'They get a new sandbox.');
      }
    });

    const used=new Set(),returned=new Set(),remember=new Set();
    // The files are English. This names the language of the message.
    api.on('before_prompt_build',(e,c)=>{if(c?.runId&&/\bremember\b|記住|記得|記一下/i.test(e.currentUserMessage??e.prompt??''))remember.add(c.runId)});
    api.on('before_prompt_build',e=>({appendContext:/[\u3400-\u9fff]/.test(e.currentUserMessage??e.prompt??'')?'（請用繁體中文回答。）':'(Answer in English.)'}));
    api.on('after_tool_call',(e,c)=>{used.add(c.runId??e.runId)});
    api.on('before_agent_finalize',(e,c)=>{
      const run=c.runId??e.runId;
      if(!run||used.has(run)||returned.has(run)||!remember.has(run)&&!onlyPromised(e.lastAssistantMessage))return;
      returned.add(run);
      return {action:'revise',reason:'You announced an action but did not do it. Use a tool now, then answer with the result. If I asked you to remember something, write it to MEMORY.md; if I asked what you remember, just answer.'};
    });
    api.on('agent_end',(e,c)=>{const run=c.runId??e.runId;used.delete(run);returned.delete(run);remember.delete(run)});
  }
});
