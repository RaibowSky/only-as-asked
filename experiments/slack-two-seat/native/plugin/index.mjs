// One tool. The person comes from Slack's verified sender, never from the model.
// Nothing here decides what may be opened: the OpenShell policy of that person's sandbox does.
import {definePluginEntry} from 'openclaw/plugin-sdk/plugin-entry';
import {Type} from 'typebox';
import {spawn} from 'node:child_process';
import {appendFileSync} from 'node:fs';

const MODEL_CHARS=12000;
export function host(argv,args,input,signal){
  return new Promise((done,fail)=>{
    const last=argv.at(-1)+' '+args.join(' ');
    const child=spawn(argv[0],[...argv.slice(1,-1),last],{windowsHide:true,stdio:['pipe','pipe','ignore'],signal,timeout:100000});
    let out='';
    child.stdout.on('data',d=>{out+=d});
    child.on('error',fail);
    child.on('close',code=>{
      try{if(code!==0)throw 0;done(JSON.parse(out))}
      catch{fail(Error('The office cannot be reached right now.'))}
    });
    child.stdin.on('error',()=>{});
    child.stdin.end(input===undefined?'':JSON.stringify(input));
  });
}
export default definePluginEntry({
  id:'own-desk',name:'Own Desk',description:'A shared office with one sandbox for each person.',
  register(api){
    const {desks,argv,log,offline=false}=api.pluginConfig;
    const note=row=>{if(log)appendFileSync(log,JSON.stringify({at:Date.now(),...row})+'\n')};
    const files=Object.entries(desks).map(([id,d])=>d.name+' = /office/'+id+'/tickets.json').join(', ')+', company notice = /office/shared/notice.txt';
    // The model tends to answer in the language of the files. This names the language of the message.
    api.on('before_prompt_build',e=>({appendContext:/[\u3400-\u9fff]/.test(e.currentUserMessage??e.prompt??'')?'（請用繁體中文回答。）':'(Answer in English.)'}));
    // A small model sometimes says "let me check" and stops there. Send that back once, so words match deeds.
    const used=new Set(),returned=new Set();
    const promise=/\b(let me|i['’]ll|i will|i am going to)\b[^.?!]{0,60}\b(check|look|pull|open|read|get|see|update|change|fetch)|(讓我|我會|我來|我先|我幫你)[^。？！]{0,16}(查|看|讀|開|更新|改|確認)/i;
    api.on('after_tool_call',(e,c)=>{if(e.toolName==='office')used.add(c.runId??e.runId)});
    api.on('before_agent_finalize',(e,c)=>{
      const run=c.runId??e.runId;
      if(!run||used.has(run)||returned.has(run)||!promise.test(e.lastAssistantMessage??''))return;
      returned.add(run);note({returned:true});
      return {action:'revise',reason:'You announced an action but did not do it. Call the office tool now, then answer with the result.'};
    });
    api.on('agent_end',(e,c)=>{const run=c.runId??e.runId;used.delete(run);returned.delete(run)});
    api.registerTool(ctx=>{
      // Both must agree: who wrote the message, and whose assistant is answering.
      const desk=Object.hasOwn(desks,ctx.agentId??'')?desks[ctx.agentId]:null;
      // The offline profile has no Slack, so nobody else can reach it.
      if(!desk||!(offline&&ctx.requesterSenderId===undefined)&&ctx.requesterSenderId!==desk.user)return null;
      return {
        name:'office',label:'Office',
        description:'Run a bash command inside the office. /office itself cannot be listed. Open these files directly: '+files+'.',
        parameters:Type.Object({command:Type.String({description:'The bash command.'})},{additionalProperties:false}),
        async execute(_call,{command},signal){
          const started=Date.now(),r=await host(argv,['run',desk.seat],{command},signal);
          note({seat:desk.seat,command,code:r.code,ms:Date.now()-started});
          return {content:[{type:'text',text:`exit code ${r.code}\n${r.output.slice(0,MODEL_CHARS)}`}],details:{code:r.code}};
        }
      };
    },{names:['office']});
  }
});
