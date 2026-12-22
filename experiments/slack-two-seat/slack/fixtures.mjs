import {readFileSync} from 'node:fs';
import {TASK} from './workflow/index.mjs';
// Everybody in the sample office. The older two-seat tests use only the first two.
export const office=JSON.parse(readFileSync(new URL('bindings.example.json',import.meta.url)));
export const config=structuredClone(office);
for(const s of Object.keys(config.members))if(!'AB'.includes(s))delete config.members[s];
export const clock=()=>1797900000000;
export function identity(s){
 const {user,dm}=office.members[s];
 return {auth:{ok:true,team_id:config.workspace,user_id:config.bot,bot_id:'B000000000'},
 profile:{id:user,team_id:config.workspace,deleted:false,is_bot:false,is_app_user:false,is_restricted:false,is_ultra_restricted:false,is_stranger:false},
 channel:{id:dm,is_im:true,user,is_shared:false,is_org_shared:false,is_ext_shared:false,is_mpim:false}};
}
export function envelope(s,n,text=TASK){
 const {user,dm}=office.members[s],ts='1797900000.'+String(n).padStart(6,'0');
 return {type:'events_api',accepts_response_payload:false,envelope_id:'test-envelope-'+n,payload:{type:'event_callback',api_app_id:config.app,team_id:config.workspace,
  authorizations:[{team_id:config.workspace,user_id:config.bot,is_bot:true,is_enterprise_install:false}],is_ext_shared_channel:false,
  event_time:1797900000,event_id:'Ev'+String(n).padStart(10,'0'),event:{team:config.workspace,type:'message',channel_type:'im',channel:dm,user,text,ts,event_ts:ts}}};
}
export function receipt({channel}){return {channel,ok:true,ts:'1797900001.000000'}}
