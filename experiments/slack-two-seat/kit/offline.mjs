import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {office} from './lanes.mjs';
import {receiver,RECEIVED,RECEIVED_EN,check} from '../slack/receiver.mjs';
import {config,identity,envelope,receipt} from '../slack/fixtures.mjs';
import {confirmDelivery,PREFERENCES} from '../slack/workflow/index.mjs';

export function example(seat){
  check(['A','B'].includes(seat));
  const frame=envelope(seat,1),id=randomBytes(8).toString('hex').toUpperCase();
  const now=Math.floor(Date.now()/1000);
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
      if([RECEIVED,RECEIVED_EN].includes(message.text))observe({stage:'ack',seat});
      else{
        confirmDelivery(seat,'report',PREFERENCES[seat],message.text);
        observe({stage:'report',seat,body:message.text});
      }
      return receipt(message);
    }
  });
  return {...o,accept:inbox.accept,request:seat=>inbox.accept(example(seat)).result,
    async shutdown(){o.stop();await inbox.close();o.close()}};
}
