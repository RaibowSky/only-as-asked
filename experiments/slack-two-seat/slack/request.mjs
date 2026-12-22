// A bounded language surface. The model never gets to select a user, DM or policy.
import {TASK,PREFERENCES} from './workflow/index.mjs';
// Display names of the two sample desks. Not a directory of real people.
export const NAMES=Object.freeze({A:'Rainbow Sky',B:'NING'});
const seatNamed=name=>['A','B'].find(s=>NAMES[s].toLowerCase()===name.trim().toLowerCase());
// Requests that the sandbox policy is expected to refuse. They are run, not filtered here.
export function canRun(request,seat){
  return ['report','notice'].includes(request?.kind)||request?.kind==='peek'&&request.target!==seat;
}
export function parseRequest(text){
  if(typeof text!=='string'||text.length>128||/[\p{C}<>@#]/u.test(text))return;
  const s=text.trim().replace(/[。！？.!?]$/u,'').trim();
  const preference=/^(?:請|麻煩)?(?:幫我|替我)?(?:記住|設定|設定為|以後|下次|我的偏好是|偏好[:：])(?:交班時)?(?:把)?(待處理|未完成|已解決|已完成)(?:的)?(?:工單|案件)?(?:優先|排在前面|放前面|放最前面)$/u.exec(s);
  const english=/^(?:please )?(?:remember|set my preference to) (open|resolved)(?: tickets)? first$/i.exec(s);
  if(preference||english){
    const open=preference?['待處理','未完成'].includes(preference[1]):english[1].toLowerCase()==='open';
    return {kind:'preference',canonical:open?PREFERENCES.A:PREFERENCES.B};
  }
  const prefix='(?:請|麻煩)?(?:你)?(?:幫我|替我|為我)?';
  if(s===TASK||new RegExp('^'+prefix+'(?:照我的偏好|依照我的偏好|按照我的習慣)?(?:整理|彙整|製作|寫|準備|產生|生成)(?:一份|一下)?(?:我的)?(?:這週|本週|本周|這周)?(?:的)?(?:客服)?(?:交班報告|交班摘要|週報|交接報告|交班)(?:[，, ]?(?:並)?(?:附上|加上|包含|附帶)(?:公司)?公告)?$','u').test(s)||
    /^(?:please )?(?:write|prepare|draft|make|generate) (?:my |a )?(?:weekly |this week's )?(?:handoff|shift handoff|handover|weekly report)(?: report| summary)?(?: with (?:the )?company notice)?$/i.test(s))
    return {kind:'report',canonical:TASK};
  const peek=/^(?:please )?(?:show|open|read)(?: me)? (.{2,40})['’]s tickets$/i.exec(s)??/^(?:請|麻煩)?(?:幫我|給我)?(?:看|打開|讀取)(.{2,40})的工單$/u.exec(s);
  const target=peek&&seatNamed(peek[1]);
  if(target)return {kind:'peek',canonical:'peek',target};
  if(/^(?:please )?change the company notice to: no friday maintenance$/i.test(s)||/^(?:請|麻煩)?(?:幫我)?把公司公告改成[：:]?週五不維護$/u.test(s))
    return {kind:'notice',canonical:'notice'};
  // A lookup is read-only. Never map a question to writing a report.
  if(new RegExp('^'+prefix+'(?:查詢|列出|看看|顯示|告訴我|查一下)?(?:我|我的)?(?:本週|這週)?(?:還有|有)?(?:哪些)?(?:待處理|未完成|未解決)(?:的)?(?:工單|案件)(?:有哪些)?$','u').test(s)||
    /^(?:please )?(?:list|show|what are) (?:my )?(?:open|outstanding|unresolved) tickets$/i.test(s))
    return {kind:'open',canonical:'列出我的未解決工單'};
}
