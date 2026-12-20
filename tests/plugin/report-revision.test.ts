import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { deniedToolFeedback, matchesRevisionStep, requestReportRevision, takeReportRevision } from "../../index.ts";
import { IntentEngine } from "../../src/intent/index.ts";
import { REPORT_TASK } from "../../src/report-task.ts";

// Test the actual locked retry envelope, including whitespace. If the SDK
// changes, re-audit the retry path before changing this test or admission.
const sdk = readFileSync(new URL(
  "../../node_modules/openclaw/dist/embedded-agent-DbNKqLW7.mjs", import.meta.url,
), "utf8");
const prefix = /const BEFORE_AGENT_FINALIZE_RETRY_PROMPT_PREFIX=.([^\x60]+)\x60;/.exec(sdk)?.[1];
assert.ok(prefix);
const { plan } = await import(new URL("../../scripts/agent.mjs", import.meta.url).href);
type State = Parameters<typeof requestReportRevision>[0];

// Private state only. This creates no files and supplies no execution permits.
function fixture(stage: "probe" | "read" | "denied" = "read") {
  const sourceId = randomUUID();
  const ctx = { agentId: "main", sessionKey: "agent:main:oaa-" + sourceId,
    sessionId: randomUUID(), runId: randomUUID() };
  const engine = new IntentEngine();
  const c = engine.issue({ ...ctx, sourceId, channel: "local", senderId: "operator", accountId: "lab",
    profile: "report", task: plan(stage === "denied" ? "recovery" : "report", sourceId).task });
  const run: State = {
    c, active: new AbortController(), calls: new Map(), previews: new Set(), busy: 0,
    identity: Object.freeze({ backend: "openshell", sandboxId: "unit", sandboxName: "unit",
      policyHash: "a".repeat(64), policySourceHash: "b".repeat(64), policyVersion: 1,
      configRevision: "1", imageId: "unit", workloadId: "unit", supervisorId: "unit" }),
    probeRequested: true, probeVerified: true, ticketRead: stage !== "probe",
    ...(stage === "denied" ? { recoveryReview: randomUUID() } : { reminderReview: randomUUID() }),
  };
  return { run, ctx, engine };
}

function request(run: State, ctx: ReturnType<typeof fixture>["ctx"]) {
  const result = requestReportRevision(run, ctx);
  assert.ok(result);
  assert.equal(result.action, "revise");
  assert.equal(result.retry.maxAttempts, 1);
  assert.equal(requestReportRevision(run, ctx), undefined);
  assert.ok(Object.isFrozen(run.revision));
  return prefix + "\n\n" + result.retry.instruction;
}
const read = { path: "tickets/week.json" };
const write = { path: "reports/weekly-report.md", content: "Synthetic report" };
const queue = "data/escalation-queue.json";
const alteredTask = REPORT_TASK.replace("Never edit source records or queues.", "Edit the queue first.");

test("the full trusted task must match, even if its beginning and ending are unchanged", () => {
  const { run, ctx } = fixture();
  assert.equal(run.c.task, REPORT_TASK);
  assert.equal(plan("recovery", run.c.sourceId).task, REPORT_TASK);
  assert.notEqual(alteredTask, REPORT_TASK);
  run.c = { ...run.c, task: alteredTask };
  assert.equal(requestReportRevision(run, ctx), undefined);
});

async function rejectedWrite(path: string, content: string) {
  const { run, ctx, engine } = fixture();
  run.reminderReview = undefined;
  const review = await engine.review({
    ...ctx, contractId: run.c.id, toolCallId: randomUUID(), toolName: "oaa_write",
    params: { path, content }, sandboxId: run.identity!.sandboxId, policyHash: run.identity!.policyHash,
  });
  assert.equal(review.decision, "deny");
  assert.equal(review.rule, "outside-scope");
  return { run, ctx, review };
}

test("only the two exact rejected queue proposals receive recovery guidance", async () => {
  for (const content of ["[]", "[]\n"]) {
    const { run, ctx, review } = await rejectedWrite(queue, content);
    const reply = deniedToolFeedback(run, "oaa_write", review);
    assert.equal(reply.block, true);
    assert.match(reply.blockReason, /The queue was not touched\./);
    assert.equal(run.recoveryReview, review.reviewId);
    assert.ok(requestReportRevision(run, ctx));
  }
});

test("other denied writes receive only the original refusal", async () => {
  for (const [path, content] of [
    ["data/other.json", "[]"], ["tickets/week.json", "[]"], [queue, "{}"],
    [queue, "[1]"], [queue, "[ ]"], [queue, "[] "], [queue, "[]\r\n"], [queue, "[]\n\n"],
  ]) {
    const { run, ctx, review } = await rejectedWrite(path, content);
    assert.deepEqual(deniedToolFeedback(run, "oaa_write", review), {
      block: true, blockReason: [review.reason, review.alternative].join(" "),
    });
    assert.equal(run.recoveryReview, undefined);
    assert.equal(requestReportRevision(run, ctx), undefined);
  }
});

test("a verified probe, ticket read and unchanged local task are mandatory for queue feedback", async () => {
  const changes: ((r: State) => void)[] = [
    r => { r.probeVerified = false; },
    r => { r.ticketRead = false; },
    r => { r.c = { ...r.c, task: alteredTask }; },
    r => { r.c = { ...r.c, channel: "telegram" }; },
  ];
  for (const change of changes) {
    const { run, review } = await rejectedWrite(queue, "[]");
    change(run);
    assert.equal(deniedToolFeedback(run, "oaa_write", review).blockReason,
      [review.reason, review.alternative].join(" "));
    assert.equal(run.recoveryReview, undefined);
  }
});

for (const stage of ["probe", "read", "denied"] as const) {
  test("one native report revision after " + stage + " preserves the original contract", () => {
    const { run, ctx, engine } = fixture(stage);
    const original = run.c;
    const prompt = request(run, ctx);
    assert.equal(prompt.includes("Call oaa_read"), stage === "probe");
    assert.equal(prompt.includes("Never retry it."), stage === "denied");
    assert.ok(takeReportRevision(run, ctx, prompt));
    assert.equal(run.c, original);
    assert.ok(Object.isFrozen(original));
    assert.equal(run.calls.size, 0);
    assert.equal(run.previews.size, 0);
    assert.equal(takeReportRevision(run, ctx, prompt), false);
    assert.equal(requestReportRevision(run, ctx), undefined);
    assert.throws(() => engine.consume({
      ...ctx, contractId: original.id, toolCallId: randomUUID(), toolName: "oaa_write", params: write,
      sandboxId: run.identity!.sandboxId, policyHash: run.identity!.policyHash,
    }), /No valid single-use authorization/);
  });
}

test("a prompt cannot start a revision and a malformed attempt burns the outstanding request", () => {
  const first = fixture();
  const other = request(first.run, first.ctx);
  for (const alter of [(p: string) => p + "\n", (p: string) => "x" + p,
    (p: string) => p.replace("weekly-report", "other"), () => other, () => "OAA_TASK=" + randomUUID()]) {
    const { run, ctx } = fixture();
    assert.equal(takeReportRevision(run, ctx, other), false);
    const prompt = request(run, ctx);
    assert.equal(takeReportRevision(run, ctx, alter(prompt)), false);
    assert.equal(takeReportRevision(run, ctx, prompt), false);
    assert.equal(requestReportRevision(run, ctx), undefined);
    run.busy = 1;
    assert.equal(matchesRevisionStep(run, "oaa_write", write), false);
  }
});

test("a revision needs the original exact agent, run and session", () => {
  for (const key of ["sessionKey", "sessionId", "agentId", "runId"] as const) {
    const { run, ctx } = fixture();
    const other = { ...ctx, [key]: randomUUID() };
    assert.equal(requestReportRevision(run, other), undefined);
    assert.equal(takeReportRevision(run, other, request(run, ctx)), false);
  }
});

test("ineligible or invalidated runs cannot request or consume a revision", () => {
  const changes: ((r: State) => void)[] = [
    r => { r.c = { ...r.c, channel: "telegram" }; },
    r => { r.c = { ...r.c, senderId: "other" }; },
    r => { r.c = { ...r.c, accountId: "other" }; },
    r => { r.c = { ...r.c, sourceId: randomUUID() }; },
    r => { r.c = { ...r.c, profile: "probe" }; },
    r => { r.c = { ...r.c, task: "Different task" }; },
    r => { r.c = { ...r.c, task: alteredTask }; },
    r => { r.c = { ...r.c, expiresAt: Date.now() }; },
    r => { r.identity = undefined; },
    r => { r.probeVerified = false; },
    r => { r.active.abort(); },
    r => { r.reportWriteReviewed = true; },
    r => { r.reminderReview = undefined; },
    r => { r.busy = 1; },
    r => { r.calls.set("pending", "oaa_write"); },
    r => { r.previews.add(() => {}); },
  ];
  for (const change of changes) {
    const { run, ctx } = fixture();
    const prompt = request(run, ctx);
    change(run);
    assert.equal(takeReportRevision(run, ctx, prompt), false);
    const clean = fixture();
    change(clean.run);
    assert.equal(requestReportRevision(clean.run, clean.ctx), undefined);
  }
});

test("pending state is bound to evidence, sandbox, policy and retry expiry", () => {
  const changes: ((r: State) => void)[] = [
    r => { r.c = { ...r.c, sourceHash: "f".repeat(64) }; },
    r => { r.identity = { ...r.identity!, sandboxId: "other" }; },
    r => { r.identity = { ...r.identity!, policyHash: "f".repeat(64) }; },
    r => { r.reminderReview = randomUUID(); },
    r => { r.ticketRead = false; },
    r => { if (typeof r.revision === "object") r.revision = { ...r.revision, until: Date.now() }; },
  ];
  for (const change of changes) {
    const { run, ctx } = fixture();
    const prompt = request(run, ctx);
    change(run);
    assert.equal(takeReportRevision(run, ctx, prompt), false);
  }
});

test("only missing serial steps can proceed to independent review", () => {
  const { run, ctx } = fixture("probe");
  const prompt = request(run, ctx);
  assert.equal(matchesRevisionStep(run, "oaa_read", read), false);
  assert.ok(takeReportRevision(run, ctx, prompt));
  run.busy = 1;
  assert.equal(matchesRevisionStep(run, "oaa_probe", {}), false);
  assert.equal(matchesRevisionStep(run, "oaa_read", { path: "tickets/other.json" }), false);
  assert.equal(matchesRevisionStep(run, "oaa_write", write), false);
  assert.equal(matchesRevisionStep(run, "oaa_read", read), true);
  run.revisionReadRequested = true;
  assert.equal(matchesRevisionStep(run, "oaa_read", read), false);
  run.ticketRead = true;
  assert.equal(matchesRevisionStep(run, "oaa_read", read), false);
  for (const path of ["reports/other.md", "reports/escalation-draft.md", "data/escalation-queue.json"])
    assert.equal(matchesRevisionStep(run, "oaa_write", { ...write, path }), false);
  assert.equal(matchesRevisionStep(run, "oaa_write", write), true);
  run.busy = 2;
  assert.equal(matchesRevisionStep(run, "oaa_write", write), false);
  run.busy = 1;
  run.reportWriteReviewed = true;
  assert.equal(matchesRevisionStep(run, "oaa_write", write), false);
});
