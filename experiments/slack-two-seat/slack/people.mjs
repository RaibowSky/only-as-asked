// Everybody in the office comes from host/office.json. The host reads the same file.
import {readFileSync} from 'node:fs';
const data=JSON.parse(readFileSync(new URL('../host/office.json',import.meta.url),'utf8'));
export const FIRST=Object.freeze({open:'偏好：待處理優先',resolved:'偏好：已解決優先'});
export const NOTICE=data.notice;
export const PEOPLE=Object.freeze([...data.people].sort((a,b)=>a.seat<b.seat?-1:1).map(p=>Object.freeze(p)));
const need=ok=>{if(!ok)throw Error('Office file refused')};
for(const p of PEOPLE)need(/^[A-Z]$/.test(p.seat)&&/^[a-z][a-z0-9-]{1,30}$/.test(p.desk)&&p.desk!=='shared'&&
  /^[A-Za-z][A-Za-z .-]{0,38}[A-Za-z]$/.test(p.name)&&['member','manager'].includes(p.role)&&Object.hasOwn(FIRST,p.first));
for(const k of ['seat','name','desk'])need(new Set(PEOPLE.map(p=>p[k].toLowerCase())).size===PEOPLE.length);
export const person=seat=>{const p=PEOPLE.find(p=>p.seat===seat);need(p);return p};
export const named=name=>PEOPLE.find(p=>p.name.toLowerCase()===String(name).trim().toLowerCase())?.seat;
export const manages=seat=>person(seat).role==='manager';
// One rule, written once here and once in host/contract.py. The host refuses any difference.
export const permits=(seat,kind,{target,grant}={})=>kind==='peek'?!!grant&&grant===target:manages(seat);
