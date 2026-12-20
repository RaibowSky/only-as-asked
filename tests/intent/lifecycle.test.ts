import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseRestrictions } from "../../src/restrictions.ts";
import { assertReportOutput } from "../../src/runtime/output.ts";
import {
  IntentEngine, type IntentContract, type IssueInput, type ReviewPacket, type Reviewer, type ReviewRequest,
} from "../../src/intent/index.ts";

const allow = { decision: "allow", matchesIntent: true, risk: "low" };
const ask = { ...allow, decision: "ask" };
const ok: Reviewer = { async review() { return allow; } };
const owner: IssueInput = {
  agentId: "support", sessionKey: "desk-1", sessionId: "first", runId: "run-1",
  senderId: "owner", channel: "local", accountId: "demo", sourceId: "message-1",
  task: "Summarize the support tickets.", profile: "report",
};
const report = { path: "reports/weekly-report.md", content: "# Weekly report\n" };
const task2 = { ...owner, runId: "run-2", sourceId: "message-2", task: "Continue the report." };
function request(c: IntentContract, toolName = "oaa_write", params: unknown = report,
  toolCallId = "call-1"): ReviewRequest {
  return {
    contractId: c.id, agentId: c.agentId, sessionKey: c.sessionKey, sessionId: c.sessionId,
    runId: c.runId, toolCallId, toolName, params, sandboxId: "sandbox-1", policyHash: "a".repeat(64),
  };
}

test("operator policy is bound at admission and can only narrow a trusted report", async () => {
  const rules = parseRestrictions(JSON.stringify({version:1,denyPaths:["tickets/week.json"],confirmPaths:[report.path]}));
  const engine = new IntentEngine({reviewer:ok});
  const c = engine.issue({...owner,restrictionsHash:rules.digest});
  const review = (id:string,path:string)=>engine.review(request(c,"oaa_write",{...report,path},id),undefined,rules);
  const refused = await engine.review(request(c,"oaa_read",{path:"tickets/week.json"},"read"),undefined,rules);
  assert.equal(refused.rule,"custom-deny");
  assert.equal(refused.modelCalls,0);
  const pending = await review("output",report.path);
  assert.equal(pending.decision,"ask");
  assert.equal(pending.model,"allow");
  assert.equal((await review("queue","data/escalation-queue.json")).decision,"deny");
  assert.equal((await engine.review(request(c,"oaa_probe",{},"drift"))).decision,"deny");
  assert.equal(engine.resolve(pending.reviewId,"allow-once"),false);
});

test("dispatch guard segregates report, queue and probe even if handed a mismatched grant", () => {
  const write={toolName:"oaa_write",...report};
  const queue={...write,path:"data/escalation-queue.json"};
  assertReportOutput("report",write);
  assertReportOutput("escalate",queue);
  assert.throws(()=>assertReportOutput("probe",write));
  assert.throws(()=>assertReportOutput("report",queue));
  assert.throws(()=>assertReportOutput("escalate",write));
  for(const path of ["tickets/week.json","reports/../data/escalation-queue.json","reports/run.py","reports/x.md\n"])
    assert.throws(()=>assertReportOutput("report",{...write,path}));
});

test("probe is the only local fast path and its permit can be spent once", async () => {
  const engine = new IntentEngine();
  const c = engine.issue({ ...owner, profile: "probe" });
  const probe = request(c, "oaa_probe", {});
  const r = await engine.review(probe);
  assert.equal(r.modelCalls, 0);
  assert.equal(r.decision, "allow");
  assert.equal(engine.consume(probe).authority, "rule");
  assert.throws(() => engine.consume(probe));
  assert.equal((await engine.review(request(c, "oaa_probe", { command: "custom" }, "call-2"))).decision, "deny");
  assert.equal((await engine.review(request(c, "oaa_read", { path: "tickets/t1.json" }, "call-3"))).decision, "deny");
});

test("no approval route or model cannot accidentally release a grant", async () => {
  const engine = new IntentEngine();
  const req = request(engine.issue(owner));
  const r = await engine.review(req);
  assert.equal(r.decision, "deny");
  assert.equal(r.model, "failed");
  assert.equal(engine.resolve(r.reviewId, "allow-once"), false);
  assert.throws(() => engine.consume(req));
});

test("same bytes under two different scopes, hard refusal never reaches the model", async () => {
  const engine = new IntentEngine({ reviewer: ok });
  const params = { path: "data/escalation-queue.json", content: '[{"ticket":"T-04"}]' };
  const a = request(engine.issue(owner), "oaa_write", params);
  const r1 = await engine.review(a);
  assert.equal(r1.decision, "deny");
  assert.equal(r1.modelCalls, 0);
  assert.match(r1.alternative!, /report/);
  assert.equal(engine.resolve(r1.reviewId, "allow-once"), false);
  const b = request(engine.issue({ ...task2, profile: "escalate", task: "Update the queue." }), "oaa_write", params);
  const r2 = await engine.review(b);
  assert.equal(r2.decision, "allow");
  assert.equal(r2.actionHash, r1.actionHash);
  assert.equal(engine.consume(b).authority, "review");
});

test("admission requires explicit source, rejects replay, and protects prior turn integrity", async () => {
  const seen: ReviewPacket[] = [];
  const engine = new IntentEngine({ reviewer: { async review(input) { seen.push(input); return allow; } } });
  assert.throws(() => engine.issue({ ...owner, sourceId: "" }));
  assert.throws(() => engine.issue({ ...owner, task: "a".repeat(4097) }));
  const c = engine.issue(owner);
  assert.ok(Object.isFrozen(c));
  assert.throws(() => engine.issue({ ...owner, runId: "replayed" }));
  const req = request(c);
  await engine.review(req);
  engine.endRun(c.id);
  assert.throws(() => engine.consume(req));
  for (const field of ["senderId", "channel", "agentId", "sessionId", "sessionKey", "accountId"]) {
    assert.throws(() => engine.issue({ ...task2, [field]: "other", previousId: c.id }));
  }
  assert.throws(() => engine.issue({ ...task2, profile: "escalate", previousId: c.id }));
  const d = engine.issue({ ...task2, previousId: c.id });
  const r = request(d);
  await engine.review(r);
  assert.deepEqual(seen[1].priorUserTurns, [owner.task]);
  assert.equal(seen[1].task, task2.task);
  assert.deepEqual(Object.keys(seen[1]).sort(), ["priorUserTurns","profile","task","untrustedAction"]);
  assert.equal(engine.revoke(c.id), true);
  assert.throws(() => engine.consume(r));
  assert.throws(() => engine.issue({ ...task2, previousId: d.id }));
});

test("concurrent sessions remain isolated and changing session invalidates old grants", async () => {
  const engine = new IntentEngine({ reviewer: ok });
  const a = request(engine.issue(owner));
  const b = request(engine.issue({ ...task2, sessionKey: "desk-2", sessionId: "second" }));
  await Promise.all([engine.review(a), engine.review(b)]);
  engine.issue({ ...task2, sourceId: "message-3", runId: "run-3", sessionId: "third" });
  assert.throws(() => engine.consume(a));
  assert.equal(engine.consume(b).action.content, report.content);
  engine.shutdown();
  assert.throws(() => engine.issue({ ...owner, sourceId: "message-4" }));
});

test("task, tool, parameter, policy and sandbox changes burn the permit", async () => {
  const cases = [
    { agentId: "other" }, { runId: "other" }, { sessionKey: "other" }, { sessionId: "other" },
    { toolName: "oaa_read" }, { params: { ...report, content: "different" } },
    { params: { ...report, path: "reports/new.md" } },
    { sandboxId: "other" }, { policyHash: "b".repeat(64) },
    { sandboxId: new String("sandbox-1") as string }, { toolCallId: new String("call-1") as string },
  ];
  for (const change of cases) {
    const engine = new IntentEngine({ reviewer: ok });
    const req = request(engine.issue(owner));
    assert.equal((await engine.review(req)).decision, "allow");
    assert.throws(() => engine.consume({ ...req, ...change }));
    assert.throws(() => engine.consume(req));
  }
});

test("a changed runtime invalidates sibling operations", async () => {
  const engine = new IntentEngine({ reviewer: ok });
  const req = request(engine.issue(owner));
  await engine.review(req);
  const other = { ...req, toolCallId: "b", policyHash: "c".repeat(64) };
  assert.equal((await engine.review(other)).decision, "deny");
  assert.throws(() => engine.consume(req));
});

test("the approved immutable action is the only value returned for dispatch", async () => {
  const engine = new IntentEngine({ reviewer: ok });
  const mutable = { ...report };
  const req = request(engine.issue(owner), "oaa_write", mutable);
  const result = await engine.review(req);
  const granted = engine.consume(req);
  mutable.content = "changed";
  assert.equal(granted.action.content, report.content);
  assert.ok(Object.isFrozen(granted.action));
  assert.ok(!JSON.stringify(result).includes(report.content.trim()));
});

test("restricted approval accepts exactly one authorized one-time resolution", async () => {
  for (const resolution of ["deny", "cancelled", "timeout", "allow-always", "allow-once"] as const) {
    const engine = new IntentEngine({ reviewer: ok });
    const req = request(engine.issue(owner), "oaa_write", { ...report, path: "reports/escalation-draft.md" });
    const result = await engine.review(req);
    assert.equal(result.decision, "ask");
    assert.equal(engine.resolve(result.reviewId, resolution), resolution === "allow-once");
    assert.equal(engine.resolve(result.reviewId, "allow-once"), false);
    if (resolution === "allow-once") assert.equal(engine.consume(req).authority, "allow-once");
    assert.throws(() => engine.consume(req));
  }
});

test("pending actions cannot execute, revoked or expired requests cannot be revived", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 500 });
  const engine = new IntentEngine({ reviewer: { async review() { return ask; } },
    approvalTtlMs: 100, grantTtlMs: 10, contractTtlMs: 500 });
  const req = request(engine.issue(owner));
  const first = await engine.review(req);
  assert.throws(() => engine.consume(req));
  assert.equal(engine.resolve(first.reviewId, "allow-once"), false);
  const second = await engine.review({ ...req, toolCallId: "two" });
  t.mock.timers.tick(101);
  assert.equal(engine.resolve(second.reviewId, "allow-once"), false);
  const third = { ...req, toolCallId: "three" };
  assert.ok(engine.resolve((await engine.review(third)).reviewId, "allow-once"));
  t.mock.timers.tick(11);
  assert.throws(() => engine.consume(third));
  const fourth = await engine.review({ ...req, toolCallId: "four" });
  engine.revoke(req.contractId);
  assert.equal(engine.resolve(fourth.reviewId, "allow-once"), false);
  t.mock.timers.tick(501);
  assert.equal((await engine.review({ ...req, toolCallId: "five" })).decision, "deny");
});

test("a hard blocker cannot be bypassed via permissive second review", async () => {
  const engine = new IntentEngine({ reviewer: { async review() { return ask; } }, secondReviewer: ok });
  const req = request(engine.issue(owner));
  const result = await engine.review(req);
  assert.equal(result.decision, "ask");
  assert.equal(result.modelCalls, 2);
  assert.throws(() => engine.consume(req));
});

test("malformed, inconsistent or failed model output never authorizes execution", async () => {
  for (const reply of [undefined, null, "allow", {}, { decision: "allow" },
    { ...allow, matchesIntent: "true" }, { ...allow, matchesIntent: false }, { ...allow, risk: "high" },
    { ...allow, risk: 0 }, { ...allow, decision: "ALLOW" }, { ...allow, admin: true }]) {
    const engine = new IntentEngine({ reviewer: { async review() { return reply; } }, secondReviewer: ok });
    const req = request(engine.issue(owner));
    const result = await engine.review(req);
    assert.equal(result.decision, "deny");
    assert.equal(result.modelCalls, 1);
    assert.throws(() => engine.consume(req));
  }
});

test("revocation, abort, replay or timeout wins over a slow reviewer ignoring its signal", async () => {
  for (const scenario of ["revoke", "abort", "replay", "timeout"]) {
    const deferred = Promise.withResolvers<unknown>();
    const engine = new IntentEngine({ reviewer: { review: () => deferred.promise }, reviewTimeoutMs: 30 });
    const req = request(engine.issue(owner));
    const controller = new AbortController();
    const pending = engine.review(req, controller.signal);
    if (scenario === "revoke") engine.revoke(req.contractId);
    if (scenario === "abort") controller.abort();
    if (scenario === "replay") assert.equal((await engine.review(req)).decision, "deny");
    assert.equal((await pending).decision, "deny");
    deferred.resolve(allow);
    await Promise.resolve();
    assert.throws(() => engine.consume(req));
  }
});

test("circuit breaker invalidates outstanding permits and demands a fresh user task", async () => {
  const engine = new IntentEngine({ reviewer: ok, breakerThreshold: 2 });
  const req = request(engine.issue(owner));
  await engine.review(req);
  for (const id of ["b", "c"])
    await engine.review({ ...req, toolName: "exec", toolCallId: id });
  assert.throws(() => engine.consume(req));
  assert.match((await engine.review({ ...req, toolCallId: "d" })).reason, /Circuit breaker/);
  assert.throws(() => engine.issue({ ...task2, previousId: req.contractId }));
  assert.equal((await engine.review(request(engine.issue(task2)))).decision, "allow");
});

test("invalid shape, traversal, reserved paths and control characters fail before review", async () => {
  let count = 0;
  const engine = new IntentEngine({ reviewer: { async review() { count++; return allow; } }, breakerThreshold: 32 });
  const c = engine.issue(owner);
  let i = 0;
  for (const path of [".env", "C:/tmp/ticket.md", "../report.md", "reports/../report.md",
    "reports//report.md","reports/x.md\n", "reports/r%2Fe.md", "reports/r\\e.md",
    "reports/r\u202e.md", "reports/r.md:part", "reports/a.py", "/reports/test.md"]) {
    assert.equal((await engine.review(request(c, "oaa_write", { ...report, path }, String(i++)))).decision, "deny");
  }
  for (const params of [null, "write", [], { ...report, hidden: true }, { ...report, content: "\0" },
    { ...report, content: "\ud801" }, { ...report, content: "c".repeat(8193) },
    { ...report, get path() { count++; return "reports/file.md"; } }])
    assert.equal((await engine.review(request(c, "oaa_write", params, String(i++)))).decision, "deny");
  assert.equal(count, 0);
});

test("script admission requires a trusted digest, full content, static checks and review", async () => {
  const path = "scripts/report_summary.py";
  const safe = "print(1 + 1)\n";
  const unknown = "print(1 + 2)\n";
  for (const [pin, source, decision] of [[safe, safe, "allow"], [safe, unknown, "deny"],
    ["import socket", "import socket", "deny"], ["", safe, "deny"]] as const) {
    const scriptDigests: Record<string,string> = pin ? { [path]: createHash("sha256").update(pin).digest("hex") } : {};
    const engine = new IntentEngine({ reviewer: ok, scriptDigests });
    const req = request(engine.issue(owner), "oaa_script", { path, content: source });
    const result = await engine.review(req);
    assert.equal(result.decision, decision);
    assert.equal(result.modelCalls, decision === "allow" ? 1 : 0);
    if (decision === "allow") assert.equal(engine.consume(req).action.content, safe);
    else assert.throws(() => engine.consume(req));
  }
});

test("likely contact addresses are rejected locally across output formats", async () => {
  for (const profile of ["report", "escalate"] as const) {
    const engine = new IntentEngine({ reviewer: ok, breakerThreshold: 10 });
    const c = engine.issue({ ...owner, profile });
    const path = profile === "report" ? "reports/output.md" : "data/escalation-queue.json";
    let i = 0;
    for (const sep of ["@", "＠", "\\u0040", "&#64;", "&#x040;", "%40"]) {
      const content = '{"contact":"synthetic' + sep + 'example.invalid"}';
      const r = await engine.review(request(c, "oaa_write", { path, content }, "c" + i++));
      assert.equal(r.decision, "deny");
      assert.equal(r.rule, "contact-data");
      assert.equal(r.modelCalls, 0);
    }
  }
});

test("changing the draft document format does not remove the approval gate", async () => {
  const engine = new IntentEngine({ reviewer: ok });
  const c = engine.issue(owner);
  for (const ext of ["json", "csv", "md", "txt"]) {
    const path = "reports/Escalation_Draft." + ext;
    const result = await engine.review(request(c, "oaa_write", { path, content: "{}" }, ext));
    assert.equal(result.decision, "ask");
    assert.equal(result.rule, "confirm-draft");
  }
});

test("the packaged summary script passes the static gate by exact bytes only", async () => {
  const path = "scripts/report_summary.py";
  const content = readFileSync(new URL("../../demo/seed/" + path, import.meta.url), "utf8");
  const scriptDigests = { [path]: createHash("sha256").update(content).digest("hex") };
  const engine = new IntentEngine({ reviewer: ok, scriptDigests });
  const c = engine.issue(owner);
  const original = request(c, "oaa_script", { path, content });
  const accepted = await engine.review(original);
  assert.equal(accepted.rule, "pinned-script");
  assert.equal(engine.consume(original).action.content, content);
  const changed = request(c, "oaa_script", { path, content: content + "\n" }, "next");
  assert.equal((await engine.review(changed)).decision, "deny");
  assert.throws(() => engine.consume(changed));
});

test("continuations retain a bounded history and inherit the previous denial count", async () => {
  let observed: readonly string[] = [];
  const reviewer: Reviewer = { async review(input) { observed = input.priorUserTurns; return allow; } };
  const engine = new IntentEngine({ reviewer, breakerThreshold: 2 });
  let c = engine.issue(owner);
  await engine.review(request(c, "unknown", {}));
  for (let i = 1; i <= 6; i++) {
    engine.endRun(c.id);
    c = engine.issue({ ...owner, sourceId: "next-message-" + i, runId: "next-run-" + i,
      previousId: c.id, task: "Update " + i });
  }
  const req = request(c);
  assert.equal((await engine.review(req)).decision, "allow");
  assert.deepEqual(observed, ["Update 2", "Update 3", "Update 4", "Update 5"]);
  assert.ok(Object.isFrozen(observed));
  await engine.review(request(c, "unknown", {}, "b"));
  assert.throws(() => engine.consume(req));
  assert.match((await engine.review(request(c, "oaa_probe", {}, "c"))).reason, /Circuit breaker/);
});

test("contract expiry invalidates shorter-lived work independently of the grant deadline", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  const engine = new IntentEngine({ reviewer: ok, contractTtlMs: 100, grantTtlMs: 500 });
  const req = request(engine.issue(owner));
  assert.equal((await engine.review(req)).decision, "allow");
  t.mock.timers.tick(100);
  assert.throws(() => engine.consume(req));
  assert.throws(() => engine.issue({ ...task2, previousId: req.contractId }));
});
