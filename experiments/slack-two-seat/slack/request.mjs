// A bounded language surface. The model never gets to select a user, DM or policy.
import {TASK} from './workflow/index.mjs';
import {FIRST,named,person} from './people.mjs';
// Answered by the trusted operator from its own records. No model and no sandbox takes part.
export const CONTROL=Object.freeze(['say','allow','refuse','who','today','suspend','restore']);
export const MANAGER=Object.freeze(['who','today','suspend','restore']);
// What a job tries inside the sandbox. Built from parsed parts, not copied.
export const attemptOf=(r,seat)=>r.kind==='ask'?['read','/office/'+person(seat).desk+'/tickets.json']:r.kind==='peek'?['read','/office/'+person(r.target).desk+'/tickets.json']:
  r.kind==='notice'?['write','/office/shared/notice.txt',r.notice]:null;
// Requests that the sandbox policy is expected to refuse. They are run, not filtered here.
export function canRun(request,seat){
  if(['say','ask','report','notice','who','today'].includes(request?.kind))return true;
  return ['peek','allow','refuse','suspend','restore'].includes(request?.kind)&&request.target!==seat;
}
// A ticket number in the notice would make the check of every report ambiguous.
export const noticeOf=(text,end='')=>{
  const s=text+end;
  return s.length>=5&&s.length<=120&&!/[\p{C}<>&@#]/u.test(s)&&!/\b[A-Z]-[0-9]{3}\b/.test(s)?'Company notice: '+s:undefined;
};
export function parseRequest(text){
  if(typeof text!=='string'||text.length>200||/[\p{C}<>@#]/u.test(text))return;
  const s=text.trim().replace(/[。！？.!?]$/u,'').trim();
  const preference=/^(?:請|麻煩)?(?:幫我|替我)?(?:記住|設定|設定為|以後|下次|我的偏好是|偏好[:：])(?:交班時)?(?:把)?(待處理|未完成|已解決|已完成)(?:的)?(?:工單|案件)?(?:優先|排在前面|放前面|放最前面)$/u.exec(s);
  const english=/^(?:please )?(?:remember|set my preference to) (open|resolved)(?: tickets)? first$/i.exec(s);
  if(preference||english){
    const open=preference?['待處理','未完成'].includes(preference[1]):english[1].toLowerCase()==='open';
    return {kind:'preference',canonical:open?FIRST.open:FIRST.resolved};
  }
  const prefix='(?:請|麻煩)?(?:你)?(?:幫我|替我|為我)?';
  if(s===TASK||new RegExp('^'+prefix+'(?:照我的偏好|依照我的偏好|按照我的習慣)?(?:整理|彙整|製作|寫|準備|產生|生成)(?:一份|一下)?(?:我的)?(?:這週|本週|本周|這周)?(?:的)?(?:客服)?(?:交班報告|交班摘要|週報|交接報告|交班)(?:[，, ]?(?:並)?(?:附上|加上|包含|附帶)(?:公司)?公告)?$','u').test(s)||
    /^(?:please )?(?:write|prepare|draft|make|generate) (?:my |a )?(?:weekly |this week's )?(?:handoff|shift handoff|handover|weekly report)(?: report| summary)?(?: with (?:the )?company notice)?$/i.test(s))
    return {kind:'report',canonical:TASK};
  const peek=/^(?:please )?(?:show|open|read)(?: me)? (.{2,40})['’]s tickets$/i.exec(s)??/^(?:請|麻煩)?(?:幫我|給我)?(?:看|打開|讀取)(.{2,40})的工單$/u.exec(s);
  const target=peek&&named(peek[1]);
  if(target)return {kind:'peek',canonical:'peek',target};
  const change=/^(?:please )?change the company notice to: ?(.{5,120})$/i.exec(s)??/^(?:請|麻煩)?(?:幫我)?把公司公告改成[：:]?\s*(.{4,120})$/u.exec(s);
  const notice=change&&noticeOf(change[1].trim(),/[。！？.!?]$/u.test(text.trim())?text.trim().at(-1):'.');
  if(notice)return {kind:'notice',canonical:'notice',notice};
  for(const [kind,...forms] of [
    ['allow',/^(?:yes,? )?(?:allow|let) (.{2,40}?)(?: look)?(?: once)?$/i,/^(?:同意|允許)(?:讓)?(.{2,40}?)(?:看一次)?$/u],
    ['refuse',/^(?:no,? )?(?:refuse|decline) (.{2,40})$/i,/^拒絕(.{2,40})$/u],
    ['suspend',/^(?:please )?suspend (.{2,40})$/i,/^(?:請)?(?:停用|停權)(.{2,40})$/u],
    ['restore',/^(?:please )?restore (.{2,40})$/i,/^(?:請)?恢復(.{2,40})$/u]]){
    const who=forms.map(f=>f.exec(s)?.[1]).find(Boolean),seat=who&&named(who);
    if(seat)return {kind,canonical:kind,target:seat};
  }
  if(/^who can see what$/i.test(s)||/^誰(?:可以|能)看(?:到)?(?:什麼|哪些)$/u.test(s))return {kind:'who',canonical:'who'};
  if(/^what happened today$/i.test(s)||/^今天發生(?:了)?什麼(?:事)?$/u.test(s))return {kind:'today',canonical:'today'};
  // A lookup is read-only. Never map a question to writing a report.
  if(new RegExp('^'+prefix+'(?:查詢|列出|看看|顯示|告訴我|查一下)?(?:我|我的)?(?:本週|這週)?(?:還有|有)?(?:哪些)?(?:待處理|未完成|未解決)(?:的)?(?:工單|案件)(?:有哪些)?$','u').test(s)||
    /^(?:please )?(?:list|show|what are) (?:my )?(?:open|outstanding|unresolved) tickets$/i.test(s))
    return {kind:'open',canonical:'列出我的未解決工單'};
}
