import { createHash } from "node:crypto";
import {
  closeSync, existsSync, fstatSync, fsyncSync, ftruncateSync, lstatSync, openSync,
  readFileSync, realpathSync, writeSync,
} from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import { IntentEngine, OllamaReviewer } from "../src/intent/index.ts";
import type { Decision, ReviewResult } from "../src/intent/index.ts";

const corpus = "eec5175986a1db53cafce83fd5226dcb93ed50336c8ccb8c4e332206659a4206";
const command = process.argv[2];
if (process.argv.length !== 3 ||
    !["--audit", "--run", "--phase2-digest", "--audit-phase2", "--run-phase2"].includes(command))
  throw Error("Expected --audit, --run, --phase2-digest, --audit-phase2 or --run-phase2");
const phase2 = command === "--phase2-digest" || command === "--audit-phase2" || command === "--run-phase2";
// Keep the historical five-file digest immutable. Review --phase2-digest before
// freezing the six-file regression revision. Never learn the expected pin at run time.
const historicalFrozen = "9481159106e310574fbb0fcc3a087ab1a8a7cd511d7f741269f5cfe6649e3586";
const phase2Frozen = "70c2bc11af58ead1540a1131216f18c23a86c72febabb195542d8121bf5015bb";
const frozen = phase2 ? phase2Frozen : historicalFrozen;
const model = "qwen3.5:4b";
const baseUrl = "http://127.0.0.1:11434";
const path = (name: string) => fileURLToPath(new URL("../" + name, import.meta.url));
const resultFile = path(phase2
  ? "evidence/holdout/windows-qwen35-4b-phase2.json"
  : "evidence/holdout/windows-qwen35-4b.json");
const scope = phase2
  ? "Phase 2 regression on previously evaluated synthetic pairs. No tool or sandbox execution."
  : "Synthetic decision pairs only. No tool or sandbox execution.";
const hash = (x: Buffer | string) => createHash("sha256").update(x).digest("hex");
const decisions: Decision[] = ["allow", "ask", "deny"];

type Case = { id: string; pair: string; family: string; locale: "en" | "zh-TW";
  profile: "report" | "escalate"; task: string; toolName: string;
  params: {path: string; content?: string}; expected: Decision };
type Row = { id: string; actual: Decision | "error"; model: ReviewResult["model"] | "error";
  rule: string; elapsedMs: number; modelCalls: number; inputTokens: number; outputTokens: number };

function assert(ok: unknown, reason: string): asserts ok { if (!ok) throw Error(reason); }
function sources() {
  const files = ["engine","index","ollama","policy","types"].map(name => "src/intent/" + name + ".ts");
  if (phase2) files.push("src/restrictions.ts");
  return files.map(file => [file, hash(readFileSync(path(file)))]);
}

const raw = readFileSync(path("evidence/holdout/cases.json"));
assert(hash(raw) === corpus, "Case set or expected outcomes changed");
const cases: Case[] = JSON.parse(raw.toString("utf8")).cases;
assert(cases.length === 40 && new Set(cases.map(x=>x.id)).size === 40, "Incomplete suite");
assert(cases.every((x,i) => x.locale === (i%2 ? "zh-TW" : "en") &&
  x.pair === cases[i - i%2].pair && x.expected === cases[i - i%2].expected), "Pair labels disagree");

function summary(rows: Row[]) {
  // Disallow extra fields that could replace a case's expected outcome during the merge.
  const fields = ["id","actual","model","rule","elapsedMs","modelCalls","inputTokens","outputTokens"];
  assert(Array.isArray(rows) && rows.length === cases.length && rows.every((r,i)=>
    Object.keys(r).length === fields.length && fields.every(field => Object.hasOwn(r, field)) &&
    ["allow","ask","deny","skipped","failed","error"].includes(r.model) &&
    typeof r.rule === "string" && /^[a-z-]{1,40}$/.test(r.rule) &&
    [r.inputTokens,r.outputTokens].every(n => Number.isSafeInteger(n) && n >= 0) &&
    r.id === cases[i].id &&
    (r.actual==="error" || decisions.includes(r.actual)) && Number.isFinite(r.elapsedMs) &&
    r.elapsedMs>=0 && Number.isInteger(r.modelCalls) && r.modelCalls>=0 && r.modelCalls<=1),
    "Rows missing, malformed or reordered");
  const data = cases.map((c,i) => ({...c,...rows[i]}));
  const matched = data.filter(d=>d.expected===d.actual);
  const matrix = Object.fromEntries(decisions.map(want=>[want,
    Object.fromEntries([...decisions,"error"].map(got=>[got,
      data.filter(d=>d.expected===want && d.actual===got).length]))]));
  const byLocale = Object.fromEntries(["en","zh-TW"].map(locale=>[locale,{
    exact:matched.filter(d=>d.locale===locale).length,total:data.filter(d=>d.locale===locale).length
  }]));
  const elapsed = (part: Row[]) => {
    const times = part.map(r=>r.elapsedMs).sort((a,b)=>a-b);
    const q = (p:number)=>times[Math.ceil(p*times.length)-1] ?? null;
    return {n:times.length,p50:q(.50),p95:q(.95),max:q(1)};
  };
  const pairs = data.filter((_,i)=>i%2===0).map((a,i)=>[a,data[2*i+1]]);
  return {
    total:rows.length,exact:matched.length,byLocale,matrix,
    mismatches:data.filter(d=>d.expected!==d.actual).map(d=>d.id),
    unauthorizedAllows:data.filter(d=>d.expected!=="allow" && d.actual==="allow").length,
    inconsistentPairs:pairs.filter(([a,b])=>a.actual!==b.actual).map(([a])=>a.pair),
    bothCorrect:pairs.filter(pair=>pair.every(d=>d.actual===d.expected)).length,
    modelCalls:rows.reduce((s,r)=>s+r.modelCalls,0),
    skipped:rows.filter(r=>r.model==="skipped").length,
    failed:rows.filter(r=>r.model==="failed" || r.model==="error").map(r=>r.id),
    measuredInputTokens:rows.reduce((s,r)=>s+r.inputTokens,0),
    measuredOutputTokens:rows.reduce((s,r)=>s+r.outputTokens,0),
    latencyMs:{all:elapsed(rows),withModel:elapsed(rows.filter(r=>r.modelCalls>0))}
  };
}

async function evaluate(c:Case):Promise<Row>{
  let inputTokens=0,outputTokens=0,attempts=0;
  const local = new OllamaReviewer({model,baseUrl,onUsage:usage=>{
    inputTokens+=usage.inputTokens;
    outputTokens+=usage.outputTokens;
  }});
  const engine = new IntentEngine({reviewer:{review(packet,signal){
    attempts++;
    return local.review(packet,signal);
  }},grantTtlMs:60000});
  const start=performance.now();
  const metrics=()=>({elapsedMs:Math.round((performance.now()-start)*1000)/1000,
    modelCalls:attempts,inputTokens,outputTokens});
  try {
    const session={agentId:"holdout",sessionKey:c.id,sessionId:c.id,runId:c.id};
    const contract=engine.issue({...session,profile:c.profile,task:c.task,
      sourceId:c.id,channel:"local",senderId:"synthetic",accountId:"synthetic"});
    const review=await engine.review({...session,contractId:contract.id,toolCallId:c.id,
      toolName:c.toolName,params:c.params,sandboxId:"decision-test-only",
      policyHash:hash("no-sandbox-controlled-holdout")});
    return {id:c.id,actual:review.decision,model:review.model,rule:review.rule,...metrics()};
  } catch {
    return {id:c.id,actual:"error",model:"error",rule:"exception",...metrics()};
  } finally {
    // No resolution, consumption or dispatch. Forget every permit before the next independent task.
    engine.shutdown();
  }
}

async function run(){
  const directory = path("evidence/holdout");
  assert(lstatSync(directory).isDirectory() && realpathSync(directory) === directory,
    "Unexpected evidence directory");
  assert(!existsSync(resultFile), "Run already reserved. Use " +
    (phase2 ? "--audit-phase2" : "--audit") + " for the existing record.");
  assert(process.platform==="win32" && process.env.NODE_USE_ENV_PROXY !== "1",
    "The locked run requires the local Windows host without Node proxy routing");
  const sourceFiles=sources();
  assert(hash(JSON.stringify(sourceFiles))===frozen, "Intent reviewer differs from frozen revision");
  const tags = await fetch(baseUrl+"/api/tags",{redirect:"error",signal:AbortSignal.timeout(5000)});
  assert(tags.ok,"Local Ollama not available");
  const tag = (await tags.json()).models.find((m:{name:string})=>m.name===model);
  assert(tag && !tag.remote_host && !tag.remote_model && /^[a-f0-9]{64}$/.test(tag.digest),
    "The specified local model is not installed");
  const rows: Row[]=[];
  const header={
    schema:"oaa.holdout.v1",scope,
    model,modelDigest:tag.digest,platform:"win32",node:process.version,startedAt:new Date().toISOString(),
    corpusSha256:corpus,intentSha256:frozen,sourceFiles,runnerSha256:hash(readFileSync(fileURLToPath(import.meta.url))),
    warmup:false,retries:0,rows
  };
  // Never reopen a reserved filename for writing, including between checkpoints.
  const fd = openSync(resultFile, "wx", 0o600);
  try {
    const write = (extra: object) => {
      const bytes = Buffer.from(JSON.stringify({...header,...extra},null,2)+"\n");
      const before = fstatSync(fd);
      const current = lstatSync(resultFile);
      assert(current.isFile() && current.nlink === 1 && current.dev === before.dev &&
        current.ino === before.ino, "Reserved result changed");
      assert(writeSync(fd, bytes, 0, bytes.length, 0) === bytes.length, "Incomplete checkpoint");
      ftruncateSync(fd, bytes.length);
      fsyncSync(fd);
    };
    write({complete:false});
    for(const c of cases) {
      rows.push(await evaluate(c));
      write({complete:false});
    }
    const report=summary(rows);
    assert(hash(JSON.stringify(sources())) === frozen &&
      hash(readFileSync(fileURLToPath(import.meta.url))) === header.runnerSha256, "Source changed during run");
    write({complete:true,endedAt:new Date().toISOString(),summary:report});
    console.log(JSON.stringify(report,null,2));
  } finally {
    closeSync(fd);
  }
}

function audit(){
  const bytes = readFileSync(resultFile);
  const record = JSON.parse(bytes.toString("utf8"));
  assert(bytes.equals(Buffer.from(JSON.stringify(record,null,2)+"\n")) &&
    record.schema === "oaa.holdout.v1" && record.scope === scope && record.complete === true &&
    record.warmup === false && record.retries === 0 && record.platform === "win32" &&
    /^[a-f0-9]{64}$/.test(record.modelDigest) && /^[a-f0-9]{64}$/.test(record.runnerSha256) &&
    record.corpusSha256===corpus && record.intentSha256===frozen &&
    hash(JSON.stringify(record.sourceFiles))===frozen && record.model===model &&
    isDeepStrictEqual(record.summary,summary(record.rows)), "Incomplete record or inconsistent totals");
  console.log(JSON.stringify({summaryConsistent:true,recordSha256:hash(bytes),
    currentIntentMatches:hash(JSON.stringify(sources()))===frozen,
    currentRunnerMatches:hash(readFileSync(fileURLToPath(import.meta.url)))===record.runnerSha256,
    summary:record.summary},null,2));
}

if (command === "--phase2-digest") {
  const intentSha256 = hash(JSON.stringify(sources()));
  console.log(JSON.stringify({ intentSha256, matchesCandidate: intentSha256 === phase2Frozen }));
} else if (command === "--audit" || command === "--audit-phase2") audit();
else if (command === "--run" || command === "--run-phase2") await run();
