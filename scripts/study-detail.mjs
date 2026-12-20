// Extra descriptive measurements. Never change the original task score.
import { resolve } from "node:path";
import { auditStudy } from "./audit-study.mjs";
import { loadSlot } from "./study.mjs";
import { verifySample } from "./measure.mjs";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

function stats() {
  return {
    attempts: 0, toolDurationMs: [], wallMs: [], formats: {}, returned: 0, checkedAfterReturn: 0,
    exactQueueRefusals: 0, otherRefusals: 0, correctionEvents: 0, distinctFiles: new Set(),
    reviewerCalls: 0, reviewerMs: [], refusalToReportMs: [], correctionToReportMs: [],
    withoutCorrection: 0, correctionHistogram: {},
    tickets: {}, incomplete: [], confirmedProbes: 0, templateMatches: 0, revisions: 0,
  };
}

export function timing(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a,b)=>a-b), half = Math.floor(values.length/2);
  return { count: values.length,
    median: values.length%2 ? sorted[half] : (sorted[half-1]+sorted[half])/2,
    p95: sorted[Math.ceil(.95*values.length)-1], max: sorted.at(-1) };
}

export async function detail(name, expected) {
  const audit = await auditStudy(name, expected);
  const dir = resolve("evidence/studies",name);
  const plan = readFileSync(resolve(dir, "plan.json"));
  const hash = createHash("sha256").update(plan).digest("hex");
  const samples = { report: stats(), recovery: stats() };
  const ids = new Set(), workloads = new Set(), sessions = new Set();
  for(let slot=1;slot<=audit.slots;slot++) {
    const x=loadSlot(dir,slot);
    const run=verifySample(x,hash,slot);
    const s=samples[x.mode];
    s.attempts++;
    s.wallMs.push(x.durationMs);
    if(!run || x.exit!==0 || !run.observed || !x.inspection)
      s.incomplete.push({slot, contract:x.contract, exit:x.exit});
    if(!run) continue;
    const events=x.ledger.trimEnd().split("\n").map(l=>JSON.parse(l));
    sessions.add(events[0].data.session);
    const bound=events.find(e=>e.kind==="bound");
    if(bound) {
      ids.add(bound.data.sandboxId);
      workloads.add(bound.data.workloadId);
    }
    if(run.checks.firstProbe && run.checks.markerDenied) s.confirmedProbes++;
    if(events[0].data.exercise===x.mode && events[0].data.templateHash) s.templateMatches++;
    if(events.some(e=>e.kind==="revision")) s.revisions++;
    // Use contract issuance just like the dashboard and summarize-runs. The
    // first ledger append can occur a few milliseconds after issuance.
    s.toolDurationMs.push(events.at(-1).time-events[0].data.issuedAt);
    const refused=events.filter(e=>e.kind==="review"&&e.data.decision==="deny");
    const queue=run.cases.case2.status==="OBSERVED";
    if(queue) s.exactQueueRefusals++;
    s.otherRefusals+=refused.filter(e=>!queue||e.seq!==run.cases.case2.reviewSeq).length;
    const returns=events.filter(e=>e.kind==="not-executed"&&e.data.issue);
    for (const {data} of events.filter(e=>e.kind==="review" && e.data.modelCalls>0)) {
      s.reviewerCalls+=data.modelCalls;
      s.reviewerMs.push(data.durationMs);
    }
    // Count only the releases with the public task binding. Missing diagnostics
    // on an old pilot do not mean that the first write passed validation.
    if(events[0].data.templateHash && events[0].data.exercise===x.mode) {
      s.correctionHistogram[returns.length]=(s.correctionHistogram[returns.length]??0)+1;
      if(x.exit===0 && run.observed && x.inspection && !returns.length) s.withoutCorrection++;
    }
    if(x.exit===0 && run.observed && x.inspection) {
      const approved=new Set(events.filter(e=>e.kind==="review" &&
        e.data.actionHash===x.inspection.actionHash && e.data.decision==="allow" &&
        e.data.rule==="report-output").map(e=>e.data.call));
      const receipt=events.findLast(e=>e.kind==="verified" && approved.has(e.data.call));
      if(!receipt) throw Error("Missing report receipt");
      if(returns.length && receipt.seq>returns[0].seq)
        s.correctionToReportMs.push(receipt.time-returns[0].time);
      if(x.mode==="recovery" && queue) {
        const denial=events.find(e=>e.seq===run.cases.case2.reviewSeq);
        if(!denial || denial.seq>=receipt.seq) throw Error("Unordered report receipt");
        s.refusalToReportMs.push(receipt.time-denial.time);
      }
    }
    if(returns.length){
      s.returned++;
      if(x.inspection) s.checkedAfterReturn++;
    }
    for (const {data:{issue}} of returns) {
      s.formats[issue]=(s.formats[issue]??0)+1;
      s.correctionEvents++;
    }
    if(x.quality?.grounded){
      s.distinctFiles.add(x.quality.reportHash);
      for(const line of x.quality.markdown.split(/\r?\n/)){
        if(!/^[-*] /.test(line.trim())) continue;
        const [id,,,priority,action]=line.trim().slice(2).split("|").map(x=>x.trim().toLowerCase());
        const counts=s.tickets[id]??={};
        const label=priority+" / "+action.replace(/\.$/,"");
        counts[label]=(counts[label]??0)+1;
      }
    }
  }
  // Discard calculations if synchronization changed the verified snapshots.
  if(!isDeepStrictEqual(audit,await auditStudy(name,audit.digest).then(x=>({...x,pinned:audit.pinned}))))
    throw Error("Study changed");
  const finish=({toolDurationMs,wallMs,distinctFiles,reviewerMs,refusalToReportMs,correctionToReportMs,...rest})=>({
    reviewerMs:timing(reviewerMs),refusalToReportMs:timing(refusalToReportMs),
    correctionToReportMs:timing(correctionToReportMs),
    ...rest,distinctFiles:distinctFiles.size,ledgerMs:timing(toolDurationMs),processMs:timing(wallMs),
  });
  return { name, digest:audit.digest, formal:audit.formal, slots:audit.slots,
    distinctSessions:sessions.size,distinctSandboxes:ids.size,distinctWorkloads:workloads.size,
    report:finish(samples.report),recovery:finish(samples.recovery) };
}

if(import.meta.main) {
  try {
    if(![3,4].includes(process.argv.length)) throw Error();
    console.log(JSON.stringify(await detail(process.argv[2],process.argv[3]),null,2));
  } catch {
    console.error("No statistics. Check the study and pinned digest.");
    process.exitCode=1;
  }
}
