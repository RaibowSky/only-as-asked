import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {office} from './lanes.mjs';
import {receiver,RECEIVED,RECEIVED_EN,TRYING,TRYING_EN,check} from '../slack/receiver.mjs';
import {config,identity,envelope,receipt} from '../slack/fixtures.mjs';
import {parseRequest} from '../slack/request.mjs';
import {confirmDelivery,refusal,PREFERENCES} from '../slack/workflow/index.mjs';

export function example(seat,text){
  check(['A','B'].includes(seat));
  const frame=envelope(seat,1),id=randomBytes(8).toString('hex').toUpperCase();
  const now=Math.floor(Date.now()/1000);
  if(text){check(parseRequest(text));frame.payload.event.text=text}
  frame.envelope_id='offline-'+id;
  frame.payload.event_id='Ev'+id;
  frame.payload.event_time=now;
  frame.payload.event.ts=frame.payload.event.event_ts=now+'.'+String(randomBytes(4).readUInt32LE()%1000000).padStart(6,'0');
  return frame;
}
export function offline({namespace,observe=()=>{},pause}={}){
  const o=office({mode:'offline',namespace,bindings:config,observe,pause});
  const inbox=receiver({bindings:config,identity,store:join(o.folder,'inbox.sqlite'),lanes:o.lanes,
    send(message){
      const seat=['A','B'].find(s=>config.members[s].dm===message.channel);
      check(seat);
      if([RECEIVED,RECEIVED_EN,TRYING,TRYING_EN].includes(message.text))observe({stage:'ack',seat,text:message.text});
      else{
        const kind=['peek','notice'].find(k=>refusal(seat,k)===message.text)??'report';
        confirmDelivery(seat,kind,PREFERENCES[seat],message.text);
        observe({stage:kind==='report'?'report':'refusal',seat,body:message.text});
      }
      return receipt(message);
    }
  });
  return {...o,accept:inbox.accept,request:(seat,text)=>inbox.accept(example(seat,text)).result,
    async shutdown(){o.stop();await inbox.close();o.close()}};
}
