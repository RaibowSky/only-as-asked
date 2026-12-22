// Socket Mode boundary for an authenticated, single, operator-owned transport.
// transport.mjs owns the optional Windows connection. This module never opens one.
import {DatabaseSync} from 'node:sqlite';
import {check,receiver} from './receiver.mjs';
export function bindSocket({socket,bindings,store,lanes,clock}){
 const c=structuredClone(bindings);
 const lock=store+'.owner';
 // A dedicated SQLite exclusive transaction is an OS-released process lock.
 // Never infer liveness from a stale timestamp, PID, or the file's existence.
 const owner=new DatabaseSync(lock);
 let r,closing=false;
 function release(){owner.close()}
 try{
   owner.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');
   check(socket.protocol==='slack-socket-mode' && socket.app===c.app && socket.team===c.workspace && socket.bot===c.bot);
   const call=socket.call.bind(socket);
   const ack=socket.ack.bind(socket);
   async function identity(seat){
     const {dm,user}=c.members[seat];
     const [auth,person,room]=await Promise.all([
       call('auth.test',{}),call('users.info',{user}),call('conversations.info',{channel:dm})]);
     check(person?.ok===true && room?.ok===true);
     return {auth,profile:person.user,channel:room.channel};
   }
   r=receiver({bindings:c,store,lanes,clock,identity,send:req=>call('chat.postMessage',req)});
   return Object.freeze({
     onEnvelope(source,frame){
       check(!closing && source===socket);
       const pending=r.accept(frame);
       // Reserve synchronously before acknowledging. Never post a second time
       // on a lost acknowledgement or return an event body to Slack.
       try{Promise.resolve(ack(pending.ack)).catch(()=>{})}catch{}
       return pending.result;
     },
     async close(){check(!closing);closing=true;try{await r.close()}finally{release()}}
   });
 }catch(e){release();throw e}
}
