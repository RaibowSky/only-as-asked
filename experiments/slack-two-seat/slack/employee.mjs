// Explicitly provisioned, trusted Windows supervisor. No discovery or credentials.
import {randomUUID} from 'node:crypto';
import {check,hash} from './receiver.mjs';
import {confirmDelivery} from './workflow/index.mjs';
import {parseRequest} from './request.mjs';
const offices=new WeakMap();
export function principalOf(c,seat){
  const {user,dm}=c.members[seat];return hash([c.workspace,c.app,c.bot,user,dm]);
}
export function checkJob(job,seat,principal){
  check(job && ['A','B'].includes(seat) && job.seat===seat && job.principal===principal &&
    /^[a-f0-9]{64}$/.test(principal) && typeof job.eventId==='string' && /^Ev[A-Z0-9]{8,18}$/.test(job.eventId) &&
    typeof job.nonce==='string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(job.nonce));
  const parsed=parseRequest(job.text);
  check(parsed&&['report','preference','open'].includes(parsed.kind));return parsed;
}
// The supervisor, not a Slack event, owns both private transport capabilities.
// No transport or signing key is discovered from disk. A channel must independently
// cross-check receipts and return the inspected bytes, never assistant chat text.
export function createOfficeLanes(bindings,ports,observer){
  return buildLanes(bindings,ports,observer);
}
// Separate offline-only entry. Never infer suspension from a failed attestation.
// The supervisor owns the read/check callback and the external revision pin.
export async function rehearseSurvivor(bindings,ports,observer,{read,head,clock}){
  const anchor=structuredClone(head);
  const {roster,roles,proof}=structuredClone(read());
  const {disabled}=roster;
  check(['A','B'].includes(disabled) && !Object.hasOwn(ports,disabled));
  check(roster.schema==='synthetic-suspension-v1' && roster.revision===2 &&
    roster.epoch===anchor.epoch && typeof roster.epoch==='string' && roster.epoch.length===36 &&
    roster.bindings===hash(bindings) && roster.roles===hash(roles) && anchor.roster===hash(roster));
  check(proof.schema==='synthetic-revocation-v1' && anchor.proof===hash(proof) &&
    proof.roster===anchor.roster && proof.seat===disabled && proof.role===hash(roles[disabled]) &&
    proof.routingRemoved===true && proof.membershipWithdrawn===true && proof.sessionsClosed===true &&
    proof.pendingActions===0 && Number.isSafeInteger(proof.issuedAt) && Number.isSafeInteger(proof.expiresAt) &&
    proof.expiresAt-proof.issuedAt<=60000);
  for(const seat of ['A','B']){
    const role=roles[seat];
    check(role.seat===seat && role.principal===principalOf(bindings,seat) &&
      role.workspace==='desk-'+seat.toLowerCase() && role.gateway==='oaa-'+seat.toLowerCase() &&
      [role.uid,role.gid].every(id=>Number.isSafeInteger(id)&&id>=1000&&id<65534) &&
      typeof role.subjectHash==='string' && /^[a-f0-9]{64}$/.test(role.subjectHash));
  }
  distinct(roles.A,roles.B);
  let last=proof.issuedAt;
  function refresh(){
    const snapshot=read(),now=clock();
    check(hash(snapshot.roster)===anchor.roster && hash(snapshot.roles)===roster.roles &&
      hash(snapshot.proof)===anchor.proof && Number.isSafeInteger(now) && now>=last && now<proof.expiresAt);
    last=now;
  }
  const lanes=buildLanes(bindings,ports,observer,{disabled,roles,refresh});
  const state=offices.get(lanes);
  const current=await state.both[0]();
  refresh();
  state.pins[current.seat]=current;
  // Repeat immediately before the synthetic receipt sink, after recipient checks.
  return Object.freeze({lanes,refresh});
}
function buildLanes(bindings,ports,observer,suspension){
  check(ports.A!==ports.B && observer!==ports.A && observer!==ports.B && typeof observer?.inspect==='function');
  const c=structuredClone(bindings),lanes={},both=[],pins={};
  for(const seat of ['A','B']){
    if(seat===suspension?.disabled){
      lanes[seat]=Object.freeze({seat,async run(){throw Error('Seat suspended')}});
      continue;
    }
    const endpoint=ports[seat],principal=principalOf(c,seat);
    check(endpoint?.seat===seat && endpoint.principal===principal);
    const attest=endpoint.attest.bind(endpoint),dispatch=endpoint.dispatch.bind(endpoint),inspect=observer.inspect.bind(observer);
    async function ready(){
      suspension?.refresh();
      const challenge=randomUUID();
      const r=structuredClone(await attest(challenge));
      check(r?.challenge===challenge && r.seat===seat && r.principal===principal &&
        r.provider==='openshell' && r.workspace==='desk-'+seat.toLowerCase() &&
        r.gateway==='oaa-'+seat.toLowerCase() && r.version==='2026.12.16' && r.openshell==='0.1.12' &&
        [r.uid,r.gid].every(id=>Number.isSafeInteger(id)&&id>=1000&&id<65534) && r.platformAdmin===false && r.docker===false &&
        r.employeeSlackSecret===false && r.appCredentials===false && r.gatewayReady===true &&
        r.uniqueWorkspaceUser===true && /^[a-f0-9]{64}$/.test(r.subjectHash) &&
        r.runtimeVerified===true && r.crossAccessControlPassed===true);
      if(pins[seat])check(r.uid===pins[seat].uid && r.gid===pins[seat].gid && r.subjectHash===pins[seat].subjectHash);
      if(suspension){
        const role=suspension.roles[seat];
        check(r.uid===role.uid && r.gid===role.gid && r.subjectHash===role.subjectHash);
        suspension.refresh();
      }
      return r;
    }
    both.push(ready);
    lanes[seat]=Object.freeze({seat,async run(job){
      check(pins[seat]);
      job=Object.freeze(structuredClone(job));
      const request=checkJob(job,seat,principal);
      const current=await ready();
      suspension?.refresh();
      const {eventId,nonce}=job;
      const result=structuredClone(await dispatch(Object.freeze({seat,principal,eventId,nonce,text:job.text})));
      check(result?.eventId===eventId && result.principal===principal && result.seat===seat && result.nonce===nonce &&
        result.requestHash===hash(job.text) && result.kind===request.kind && result.verified===true);
      const proof=structuredClone(await inspect({seat,eventId,nonce,principal,kind:request.kind}));
      check(proof?.subjectHash===current.subjectHash && proof.source===hash([seat,principal,eventId,nonce,job.text]) && proof.output===hash(result.body) &&
        proof.kind===request.kind && proof.complete===true && typeof result.body==='string');
      if(request.kind==='preference')check(result.body==='偏好已儲存。' && proof.preference===request.canonical);
      else {
        check(proof.policyMatched===true && proof.sandboxMatched===true && proof.unchangedInputs===4 &&
          proof.writes===(request.kind==='report'?1:0) && proof.receiptsMatched===true);
        confirmDelivery(seat,request.kind,proof.preference,result.body);
      }
      // A disconnect, restriction or deprovision during execution prevents delivery.
      await ready();
      suspension?.refresh();
      return {seat,principal,eventId,nonce,body:result.body};
    }});
  }
  offices.set(lanes,{c,both,pins,suspension});return Object.freeze(lanes);
}
function distinct(a,b){
  check(a.uid!==b.uid && a.gid!==b.gid && a.subjectHash!==b.subjectHash && a.principal!==b.principal && a.workspace!==b.workspace && a.gateway!==b.gateway);
}
export async function assertOfficeReady(lanes,bindings){
  const state=offices.get(lanes);
  check(state && !state.suspension && hash(state.c)===hash(bindings));
  const [a,b]=await Promise.all(state.both.map(f=>f()));
  distinct(a,b);
  state.pins.A=a;state.pins.B=b;
  return true;
}

// No trusted live endpoint factory is installed in this offline build.
// Contract ports and simulated attest() answers can never unlock credentials.
const installed=new WeakSet();
export async function assertLiveLanes(lanes,bindings){
  check(installed.has(lanes));
  return assertOfficeReady(lanes,bindings);
}
