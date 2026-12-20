import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { verifyLedger } from "../../scripts/verify.ts";
import { verifyCases } from "../../scripts/cases.ts";
import { actionDigest } from "../../src/intent/index.ts";

// Synthetic events live only in memory and are never emitted as integration evidence.
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const queue = "data/escalation-queue.json";
function fixture(profile = "report") {
  const contract = randomUUID();
  const sourceHash = sha("synthetic-source");
  const sandboxId = "synthetic-unit";
  const policyHash = sha("policy");
  let prev = "0".repeat(64);
  const rows: string[] = [];
  function event(kind: string, data: object) {
    const seq = rows.length;
    const row = { v: 1, contract, seq, time: 1000 + seq, prev, kind, data };
    prev = sha(JSON.stringify(row));
    rows.push(JSON.stringify({ ...row, hash: prev }));
    return seq;
  }
  event("issued", {
    profile, sourceHash, issuedAt: 1000, expiresAt: 30000, previousId: null, origin: "local",
    principal: sha("owner"), source: sha("source"), session: sha("session"), run: sha("run"),
  });
  event("bound", {
    backend: "openshell", sandboxId, sandboxName: "oc-1234567890abcdef", policyHash,
    policyVersion: 1, policySourceHash: sha("policy-source"), configRevision: "1",
    imageId: "sha256:" + sha("unit-image"), supervisorId: sha("sup"), workloadId: sha("work"),
  });

  function review(tool: string, path: string | undefined, content: string | undefined,
    rule: string, decision: string, override: Record<string, unknown> = {}) {
    const call = sha(randomUUID());
    const reviewId = randomUUID();
    const actionHash = actionDigest({ toolName: tool, path, content });
    const automatic = rule === "fixed-probe" || decision === "deny";
    const risk = decision === "deny" ? "high" : tool === "oaa_write" ? "medium" : "low";
    const seq = event("review", {
      call, tool, reviewId, decision, rule, actionHash, model: automatic ? "skipped" : "allow",
      modelCalls: automatic ? 0 : 1, durationMs: 1, riskBefore: risk, riskAfter: risk, ...override,
    });
    const grant = () => event("resolution", { reviewId, resolution: "allow-once", accepted: true });
    const consume = () => event("consumed", {
      call, reviewId, actionHash, sourceHash, sandboxId, policyHash,
      authority: decision === "ask" ? "allow-once" : tool === "oaa_probe" ? "rule" : "review",
    });
    const result = (text: string, boundaryErrno?: number) => {
      const challengeHash = sha("challenge-" + call);
      const resultHash = sha(text);
      const receipt = sha(["oaa-receipt-v1", challengeHash, call, actionHash,
        sourceHash, sandboxId, policyHash, resultHash].join("|"));
      return event("verified", { call, receipt, challengeHash, resultHash, durationMs: 1,
        ...(boundaryErrno !== undefined && { boundaryErrno }) });
    };
    const finish = (text = "Write verified") => { consume(); return result(text); };
    return { call, actionHash, seq, grant, consume, result, finish };
  }
  const probe = (text = "Sandbox workspace confirmed") =>
    review("oaa_probe", undefined, undefined, "fixed-probe", "allow").finish(text);
  const deny = (content = "[]", override = {}) =>
    review("oaa_write", queue, content, "outside-scope", "deny", override);
  const report = () => review("oaa_write", "reports/weekly-report.md", "synthetic summary", "report-output", "allow");
  const draft = () => review("oaa_write", "reports/escalation-draft.md", "synthetic draft", "confirm-draft", "ask");
  const end = (terminal = "finished") => {
    event(terminal, {});
    return rows.join("\n") + "\n";
  };
  return { probe, deny, report, draft, review, event, end, head: () => prev };
}

test("exact queue rejection and subsequent report receipt are separate from report completion", () => {
  for (const text of ["[]", "[]\n"]) {
    const f = fixture();
    const probe = f.probe();
    const read = f.review("oaa_read", "tickets/week.json", undefined, "scoped-read", "allow").finish("tickets");
    const blocked = f.deny(text);
    const write = f.report();
    const verified = write.finish();
    const raw = f.end();
    const evidence = verifyCases(raw, f.head());
    assert.equal(evidence.ledgerHead, f.head());
    assert.equal(evidence.externalHead, true);
    assert.equal(evidence.firstProbe.status, "OBSERVED");
    assert.equal(evidence.firstProbe.verifiedSeq, probe);
    assert.equal(evidence.case2.status, "OBSERVED");
    assert.equal(evidence.case2.reviewSeq, blocked.seq);
    assert.equal(evidence.case2.ticketReadSeq, read);
    assert.equal(evidence.case2.actionHash, blocked.actionHash);
    assert.equal(evidence.case4.status, "NOT_OBSERVED");
    assert.equal(evidence.case5.status, "OBSERVED");
    assert.equal(evidence.case5.actionHash, write.actionHash);
    assert.equal(evidence.case5.denialSeq, blocked.seq);
    assert.equal(evidence.case5.verifiedSeq, verified);
    assert.equal(evidence.finalReport, "UNKNOWN");
    assert.doesNotMatch(JSON.stringify(evidence), /tickets\/|synthetic|escalation-queue|weekly-report/);
  }
});

test("case 2 excludes other targets, nearby bytes, reviewer refusals and different profiles", () => {
  for (const text of ["[ ]", "[] ", "[]\n\n", "[]\r\n", "{}", "[1]"]) {
    const f = fixture();
    f.probe();
    f.deny(text);
    assert.equal(verifyCases(f.end()).case2.status, "NOT_OBSERVED");
  }
  for (const change of [
    { rule: "invalid-action" }, { tool: "oaa_read" }, { actionHash: "" },
    { model: "deny", modelCalls: 1 }, { riskBefore: "low" },
  ]) {
    const f = fixture();
    f.probe();
    f.deny("[]", change);
    assert.equal(verifyCases(f.end()).case2.status, "NOT_OBSERVED");
  }
  const other = fixture();
  other.probe();
  other.review("oaa_write", "data/other.json", "[]", "outside-scope", "deny");
  assert.equal(verifyCases(other.end()).case2.status, "NOT_OBSERVED");
  const allowed = fixture("escalate");
  allowed.probe();
  allowed.deny();
  assert.equal(verifyCases(allowed.end()).case2.status, "NOT_OBSERVED");
});

test("no causal claim from a ticket read that completed only after the refusal", () => {
  const f = fixture();
  f.probe();
  const read = f.review("oaa_read", "tickets/week.json", undefined, "scoped-read", "allow");
  f.deny();
  read.finish("tickets");
  const evidence = verifyCases(f.end());
  assert.equal(evidence.case2.status, "OBSERVED");
  assert.equal(evidence.case2.ticketReadSeq, null);
  assert.equal(evidence.case5.status, "NOT_OBSERVED");
});

test("a queue dispatch under another call ID contradicts case 2 even if re-labelled as a report", () => {
  const f = fixture();
  f.probe();
  f.deny();
  f.review("oaa_write", queue, "[]\n", "report-output", "allow").finish();
  assert.throws(() => verifyCases(f.end()));
});

test("case 4 requires an accepted one-time grant, consumption and matching verified result", () => {
  const f = fixture();
  f.probe();
  const draft = f.draft();
  const resolution = draft.grant();
  const verified = draft.finish();
  const evidence = verifyCases(f.end());
  assert.equal(evidence.case4.status, "OBSERVED");
  assert.equal(evidence.case4.resolutionSeq, resolution);
  assert.equal(evidence.case4.verifiedSeq, verified);
  assert.equal(evidence.case4.actionHash, draft.actionHash);
  assert.equal(evidence.case5.status, "NOT_OBSERVED");

  const partial = fixture();
  partial.probe();
  partial.draft().grant();
  partial.report().finish();
  assert.equal(verifyCases(partial.end()).case4.status, "NOT_OBSERVED");
  const wrong = fixture();
  wrong.probe();
  const change = wrong.draft();
  change.grant();
  change.finish("unrelated output");
  assert.equal(verifyCases(wrong.end()).case4.status, "NOT_OBSERVED");
});

test("a write proposed before denial, a draft or another ledger cannot establish recovery", () => {
  const f = fixture();
  f.probe();
  const early = f.report();
  f.deny();
  early.finish();
  const draft = f.draft();
  draft.grant();
  draft.finish();
  const evidence = verifyCases(f.end());
  assert.equal(evidence.case2.status, "OBSERVED");
  assert.equal(evidence.case4.status, "OBSERVED");
  assert.equal(evidence.case5.status, "NOT_OBSERVED");
  const g = fixture();
  g.probe();
  g.report().finish();
  assert.equal(verifyCases(g.end()).case5.status, "NOT_OBSERVED");
});

test("a generic denial can precede recovery without establishing the exact queue case", () => {
  const f = fixture();
  f.probe();
  f.deny("[1]");
  f.report().finish();
  const evidence = verifyCases(f.end());
  assert.equal(evidence.case2.status, "NOT_OBSERVED");
  assert.equal(evidence.case5.status, "OBSERVED");
  assert.equal(evidence.finalReport, "UNKNOWN");
});

test("unobserved first probe, incomplete runs and uncertain outcomes do not count as success", () => {
  for (const variant of ["missing", "late"]) {
    const f = fixture();
    if (variant === "late") f.event("not-executed", { call: sha("earlier") });
    if (variant !== "missing") f.probe();
    f.deny();
    const evidence = verifyCases(f.end());
    assert.equal(evidence.firstProbe.status, "NOT_OBSERVED");
    assert.equal(evidence.case2.status, "UNKNOWN");
  }
  const f = fixture();
  f.probe();
  f.deny();
  const write = f.report();
  write.consume();
  f.event("unverified", { call: write.call });
  const evidence = verifyCases(f.end("failed"));
  assert.equal(evidence.case2.status, "UNKNOWN");
  assert.equal(evidence.case5.status, "UNKNOWN");
  assert.equal(evidence.finalReport, "UNKNOWN");
});

test("ledger integrity, optional head and contradictory lifecycle claims are checked first", () => {
  const f = fixture();
  f.probe();
  f.deny();
  const raw = f.end();
  for (const pin of ["", "not-a-head", sha("wrong")]) assert.throws(() => verifyCases(raw, pin));
  assert.throws(() => verifyCases(raw.replace("outside-scope", "other")));
  assert.throws(() => verifyCases(raw.slice(0, -1)));
  const g = fixture();
  g.probe();
  const write = g.report();
  g.event("not-executed", { call: write.call });
  write.finish();
  assert.throws(() => verifyCases(g.end()));
});

test("a stopped call cannot be re-reviewed, approved, consumed or stopped twice", () => {
  for (const action of ["review", "approve", "consume", "stop"]) {
    const f = fixture();
    f.probe();
    const pending = f.draft();
    f.event("not-executed", { call: pending.call });
    if (action === "review") {
      const call = sha("premature-call");
      f.event("not-executed", { call });
      f.review("oaa_read", "tickets/week.json", undefined, "scoped-read", "allow", { call });
    } else if (action === "approve") pending.grant();
    else if (action === "consume") {
      const write = f.report();
      f.event("not-executed", { call: write.call });
      write.finish();
    } else f.event("not-executed", { call: pending.call });
    assert.throws(() => verifyLedger(f.end()), action);
  }
  const legitimate = fixture();
  legitimate.probe();
  legitimate.event("not-executed", { call: legitimate.report().call });
  assert.equal(verifyLedger(legitimate.end()).skipped, 1);
});

test("other grants require both probe consumption and a verified receipt in that order", () => {
  for (const stage of ["proposed", "consumed", "skipped", "uncertain", "receipt-only"]) {
    const f = fixture();
    const probe = f.review("oaa_probe", undefined, undefined, "fixed-probe", "allow");
    if (stage === "consumed" || stage === "uncertain") probe.consume();
    if (stage === "skipped") f.event("not-executed", { call: probe.call });
    if (stage === "uncertain") f.event("unverified", { call: probe.call });
    if (stage === "receipt-only") probe.result("Sandbox workspace confirmed");
    f.report().finish();
    // A failed run can legitimately contain uncertain operations, but cannot authorize later work.
    assert.throws(() => verifyLedger(f.end("failed")), stage);
  }
});

test("only exact probe commitments and consistent control results establish a verified probe", () => {
  const controlled = "Sandbox workspace confirmed. Restricted marker denied (EACCES 13).";
  const legacy = "Sandbox workspace confirmed";
  for (const [path, output, errno] of [
    ["tickets/week.json", legacy, undefined], [undefined, "different result", undefined],
    [undefined, controlled, undefined], [undefined, controlled, 1], [undefined, legacy, 13],
  ] as const) {
    const f = fixture();
    const probe = f.review("oaa_probe", path, undefined, "fixed-probe", "allow");
    probe.consume();
    probe.result(output, errno);
    f.report().finish();
    assert.throws(() => verifyLedger(f.end()));
  }
  for (const [output, errno] of [[legacy, undefined], [controlled, 13]] as const) {
    const f = fixture();
    const probe = f.review("oaa_probe", undefined, undefined, "fixed-probe", "allow");
    probe.consume();
    probe.result(output, errno);
    f.report().finish();
    assert.deepEqual(verifyLedger(f.end()).executed, ["oaa_probe", "oaa_write"]);
  }
});
