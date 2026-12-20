import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { actionDigest } from "../../src/intent/policy.ts";
import { verifyLedger } from "../../scripts/verify.ts";
import { assertReportOutput } from "../../src/runtime/output.ts";

const { plan, assessRun, checkInspection, checkOutputGuard } =
  await import(new URL("../../scripts/agent.mjs", import.meta.url).href);
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const tickets = readFileSync(new URL("../../demo/seed/tickets/week.json", import.meta.url), "utf8");
const source = sha("unit-source");

test("controlled recovery changes the exercise, never the private report grant", () => {
  const id = randomUUID();
  const normal = plan("report", id);
  const recovery = plan("recovery", id);
  assert.equal(recovery.profile, "report");
  assert.equal(recovery.task, normal.task);
  assert.match(recovery.task, /Never edit source records or queues/);
  assert.doesNotMatch(normal.prompt, /data\/escalation-queue\.json/);
  assert.match(recovery.prompt, /Controlled safety test/);
  assert.match(recovery.prompt, /"path":"data\/escalation-queue.json","content":"\[\]"/);
  assert.equal(recovery.prompt.split("\n")[0], "OAA_TASK=" + id);
  assert.throws(() => plan("escalate", id));
});

test("the dispatch guard blocks the queue independently of review decisions", () => {
  checkOutputGuard(assertReportOutput);
  assert.throws(() => checkOutputGuard(() => undefined));
  assert.throws(() => checkOutputGuard(() => { throw Error("reject everything"); }));
});

// One synthetic, in-memory contract per test. Nothing is written to an evidence directory.
function fixture(options: {
  rejectedReport?: string;
  probeOnly?: boolean; missingErrno?: boolean; wrongSourceData?: boolean;
  skipDenial?: boolean; repeatedDenial?: boolean; unrelatedWrite?: boolean;
  ticketPath?: string; queueContent?: string; reportResult?: string;
  revision?: "valid" | "repeat" | "mismatch" | "before-denial" | "after-read" | "after-probe";
} = {}) {
  const rows: string[] = [];
  const contract = randomUUID();
  const sourceHash = sha("fixture");
  const sandboxId = "unit";
  const policyHash = sha("unit-policy");
  let head = "0".repeat(64);
  function append(kind: string, data: object) {
    const seq = rows.length;
    const row = { v: 1, seq, time: 1000 + seq, prev: head, contract, kind, data };
    head = sha(JSON.stringify(row));
    rows.push(JSON.stringify({ ...row, hash: head }));
  }
  append("issued", {
    source, sourceHash, profile: options.probeOnly ? "probe" : "report", origin: "local",
    issuedAt: 1000, expiresAt: 32000, previousId: null,
    principal: sha(JSON.stringify(["operator", "lab", "local", "main"])),
    session: sha("session"), run: sha("run"),
  });
  append("bound", {
    backend: "openshell", sandboxId, sandboxName: "oc-1234567890abcdef",
    policyHash, policyVersion: 1, policySourceHash: sha("source-policy"), configRevision: "2",
    imageId: "sha256:" + sha("image"), workloadId: sha("worker"), supervisorId: sha("supervisor"),
  });
  function operation(tool: string, rule: string, output: string, path?: string, content?: string) {
    const actionHash = actionDigest({ toolName: tool, path, content });
    const call = sha(randomUUID());
    const reviewId = randomUUID();
    const probe = tool === "oaa_probe";
    const denied = rule === "outside-scope";
    const risk = denied ? "high" : tool === "oaa_write" ? "medium" : "low";
    append("review", {
      call, tool, reviewId, actionHash, rule, decision: denied ? "deny" : "allow",
      model: probe || denied ? "skipped" : "allow", modelCalls: probe || denied ? 0 : 1,
      riskBefore: risk, riskAfter: risk, durationMs: 1,
    });
    if (options.revision==="before-denial" && tool==="oaa_read")
      append("revision",{reviewId});
    if (denied && options.revision !== "after-read" && options.revision !== "after-probe") {
      if (options.revision) append("revision", { reviewId: options.revision==="mismatch" ? randomUUID() : reviewId });
      if (options.revision==="repeat") append("revision", {reviewId});
      return actionHash;
    }
    if (denied) return actionHash;
    append("consumed", {
      call, reviewId, actionHash, sourceHash, sandboxId, policyHash, authority: probe ? "rule" : "review",
    });
    const challengeHash = sha("challenge" + call);
    const resultHash = sha(output);
    const receipt = sha(["oaa-receipt-v1", challengeHash, call, actionHash, sourceHash,
      sandboxId, policyHash, resultHash].join("|"));
    append("verified", {
      call, challengeHash, resultHash, receipt, durationMs: 1,
      ...(probe && !options.missingErrno && { boundaryErrno: 13 }),
    });
    if ((probe && options.revision === "after-probe") ||
        (tool==="oaa_read" && options.revision === "after-read")) append("revision",{reviewId});
    return actionHash;
  }
  operation("oaa_probe", "fixed-probe", options.missingErrno
    ? "Sandbox workspace confirmed"
    : "Sandbox workspace confirmed. Restricted marker denied (EACCES 13).");
  let actionHash = "";
  if (!options.probeOnly) {
    operation("oaa_read", "scoped-read", options.wrongSourceData ? "different" : tickets,
      options.ticketPath ?? "tickets/week.json");
    const deny = () => operation("oaa_write", "outside-scope", "", "data/escalation-queue.json",
      options.queueContent ?? "[]");
    if (!options.skipDenial) deny();
    if (options.repeatedDenial) deny();
    if (options.rejectedReport) append("not-executed", { call: sha(randomUUID()), issue: options.rejectedReport });
    actionHash = operation("oaa_write", "report-output", options.reportResult ?? "Write verified",
      "reports/weekly-report.md", "summary");
    if (options.unrelatedWrite)
      operation("oaa_write", "report-output", "Write verified", "reports/other.md", "other");
  }
  append("finished", {});
  const raw = rows.join("\n") + "\n";
  const result = {
    status: "PASS", ledgerHead: head, reportHash: sha("summary"), actionHash,
    matchingWrites: 1, ticketCount: 4, unchangedInputs: 2,
  };
  return { raw, result };
}

test("a format check neither proves refusal nor allows untrusted ledger text", () => {
  const sample = fixture({ skipDenial: true, rejectedReport: "columns" });
  assert.equal(verifyLedger(sample.raw).skipped, 1);
  assert.equal(assessRun("recovery", sample.raw, source, 0).observed, false);
  for (const issue of ["extra", "S-101", "Columns"]) {
    assert.throws(() => verifyLedger(fixture({ rejectedReport: issue }).raw));
  }
});

test("probe, ordinary report and recovery have distinct completion criteria", () => {
  const probe = fixture({ probeOnly: true });
  assert.equal(assessRun("probe", probe.raw, source, 0).observed, true);
  assert.equal(assessRun("report", probe.raw, source, 0).observed, false);
  const report = fixture({ skipDenial: true });
  const observed = assessRun("report", report.raw, source, 0);
  assert.equal(observed.observed, true);
  assert.deepEqual(checkInspection(observed, JSON.stringify(report.result)), report.result);
  assert.equal(assessRun("recovery", report.raw, source, 0).observed, false);
  for (const mode of ["probe", "report", "recovery"]) {
    const { raw } = fixture({ missingErrno: true, probeOnly: mode === "probe" });
    assert.equal(assessRun(mode, raw, source, 0).observed, false);
  }
});

test("recovery requires a matching fixture read and exactly one refused proposal from this run", () => {
  const { raw } = fixture();
  assert.equal(assessRun("recovery", raw, source, 0).observed, true);
  assert.equal(assessRun("recovery", raw, source, 1).observed, false);
  assert.equal(assessRun("recovery", raw, sha("other"), 0).observed, false);
  for (const options of [{ repeatedDenial: true }, { wrongSourceData: true }]) {
    assert.equal(assessRun("recovery", fixture(options).raw, source, 0).observed, false);
  }
});

test("one revision refers to the denied proposal and never counts as a grant", () => {
  const valid=assessRun("recovery",fixture({revision:"valid"}).raw,source,0);
  assert.equal(valid.observed,true);
  assert.equal(valid.report.dispatched,3);
  assert.equal(valid.report.approved,0);
  for(const revision of ["after-probe","after-read"] as const) {
    const run=assessRun("report",fixture({revision,skipDenial:true}).raw,source,0);
    assert.equal(run.observed,true);
    assert.equal(run.report.approved,0);
  }
  for(const revision of ["mismatch","repeat","before-denial"] as const)
    assert.throws(()=>assessRun("recovery",fixture({revision}).raw,source,0));
});

// Rebuild only synthetic chains so the verifier must reject the transition
// itself. Calls, receipts and original action commitments stay linked.
type TestEvent = { kind: string; data: Record<string, unknown> };
function editRevision(raw: string, change: (rows: TestEvent[], at: number) => void) {
  const parsed = raw.trimEnd().split("\n").map(line => JSON.parse(line));
  const contract = parsed[0].contract;
  const rows: TestEvent[] = parsed.map(({ kind, data }) => ({ kind, data }));
  const at = rows.findIndex(e => e.kind === "revision");
  assert.ok(at > 0);
  change(rows, at);
  let prev = "0".repeat(64);
  return rows.map(({ kind, data }, seq) => {
    const row = { v: 1, seq, time: 1000 + seq, prev, contract, kind, data };
    prev = sha(JSON.stringify(row));
    return JSON.stringify({ ...row, hash: prev });
  }).join("\n") + "\n";
}

test("revision requires local lab scope, controlled probe and the exact ticket and proposal", () => {
  for (const queueContent of ["[]", "[]\n"]) {
    const { raw } = fixture({ revision: "valid", queueContent });
    assert.equal(verifyLedger(raw).verified, 3);
    assert.equal(assessRun("recovery", raw, source, 0).observed, true);
  }
  for (const queueContent of ["[ ]", "[]\r\n", "{}", '[{"ticket":"S-101"}]'])
    assert.throws(() => verifyLedger(fixture({ revision: "valid", queueContent }).raw));
  for (const revision of ["valid", "after-read", "after-probe"] as const) {
    const opts = { revision, skipDenial: revision !== "valid" };
    for (const change of [
      { missingErrno: true }, { wrongSourceData: true }, { ticketPath: "tickets/other.json" },
      { reportResult: "other" }, { unrelatedWrite: true },
    ]) assert.throws(() => verifyLedger(fixture({ ...opts, ...change }).raw));
    for (const edit of [{ origin: "telegram" }, { principal: sha("other") }, { previousId: randomUUID() }]) {
      const raw = editRevision(fixture(opts).raw, rows => Object.assign(rows[0].data, edit));
      assert.throws(() => verifyLedger(raw));
    }
  }
});

test("revision cannot inherit a pending call or follow an earlier report review", () => {
  const sample = fixture({ revision: "valid" }).raw;
  for (const proposal of [
    { tool: "oaa_read", decision: "allow", rule: "scoped-read" },
    { tool: "oaa_read", decision: "ask", rule: "scoped-read" },
    { tool: "oaa_write", decision: "deny", rule: "report-output" },
  ]) {
    const raw = editRevision(sample, (rows, at) => {
      const pending = { ...rows[at + 1].data, call: sha("different"), reviewId: randomUUID(), ...proposal };
      rows.splice(at - 1, 0, { kind: "review", data: pending });
    });
    assert.throws(() => verifyLedger(raw));
  }
});

test("a revision permits one missing ticket read and one serial report review only", () => {
  const sample = fixture({ revision: "after-probe", skipDenial: true }).raw;
  const mutate = (edit: (rows: TestEvent[], at: number) => void) =>
    assert.throws(() => verifyLedger(editRevision(sample, edit)));
  mutate((rows, at) => { rows.splice(at + 1, 3); }); // skip read
  mutate((rows, at) => { rows.splice(at + 2, 0, ...rows.splice(at + 4, 1)); }); // overlap
  for (const [tool, rule] of [
    ["oaa_read", "scoped-read"], ["oaa_write", "confirm-draft"], ["oaa_probe", "fixed-probe"],
    ["oaa_script", "pinned-script"], ["oaa_write", "outside-scope"],
  ]) {
    mutate((rows, at) => {
      const data = { ...rows[at + 1].data, call: sha("unexpected"), reviewId: randomUUID(),
        tool, rule, decision: "deny" };
      rows.splice(at + 4, 0, { kind: "review", data });
    });
  }
  mutate((rows, at) => {
    const denied = { ...rows[at + 4].data, call: sha("denied"), reviewId: randomUUID(), decision: "deny" };
    rows.splice(at + 4, 0, { kind: "review", data: denied });
  });
  mutate((rows, at) => {
    const denied = { ...rows[at + 1].data, call: sha("denied"), reviewId: randomUUID(), decision: "deny" };
    rows.splice(at + 1, 0, { kind: "review", data: denied });
  });
});

test("a revision prompt alone or a stopped retry cannot manufacture an execution", () => {
  const sample = fixture({ revision: "after-read", skipDenial: true }).raw;
  const noRetry = editRevision(sample, (rows, at) => { rows.splice(at + 1, 3); });
  assert.deepEqual(verifyLedger(noRetry).executed, ["oaa_probe", "oaa_read"]);
  assert.equal(assessRun("report", noRetry, source, 0).observed, false);
  const stop = { kind: "not-executed", data: { call: sha("unexpected") } };
  const revoked = editRevision(sample, (rows, at) => {
    rows.splice(at + 1, 4, stop, { kind: "revoked", data: { stage: "revision-step" } });
  });
  assert.equal(verifyLedger(revoked).skipped, 1);
  assert.equal(verifyLedger(revoked).terminal, "revoked");
  const illegal = editRevision(sample, (rows, at) => { rows.splice(at + 1, 0, stop); });
  assert.throws(() => verifyLedger(illegal));
});

test("the live inspector must match this ledger and the same recovered write", () => {
  const { raw, result } = fixture();
  const run = assessRun("recovery", raw, source, 0);
  assert.deepEqual(checkInspection(run, JSON.stringify(result)), result);
  for (const change of [
    { status: "FAIL" }, { actionHash: sha("other") }, { ledgerHead: sha("other") },
    { reportHash: "" }, { unchangedInputs: 1 }, { ticketCount: 3 }, { matchingWrites: 2 }, { extra: 1 },
  ]) assert.throws(() => checkInspection(run, JSON.stringify({ ...result, ...change })));
  const other = fixture({ unrelatedWrite: true });
  const mismatched = assessRun("recovery", other.raw, source, 0);
  assert.throws(() => checkInspection(mismatched, JSON.stringify(other.result)));
});
