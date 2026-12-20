import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

// Synthetic projections exercise the classifier only. No sandbox, local history,
// model, Python or archive reads. The CLI exercises the full verification chain.
const { classifyRecovery } = await import(new URL("../../scripts/recovery-funnel.mjs", import.meta.url).href);
const { recoveryFunnel } = await import(new URL("../../scripts/summarize-runs.mjs", import.meta.url).href);
const contract = (id: number) => "00000000-0000-4000-8000-" + String(id).padStart(12, "0");
const action = (text = "[]", path = "data/escalation-queue.json") =>
  createHash("sha256").update(JSON.stringify(["oaa-action-v1", "oaa_write", path, text])).digest("hex");

function review(seq = 9, fields: Record<string, unknown> = {}) {
  return { kind: "review", seq, data: {
    tool: "oaa_write", actionHash: action(), call: String(seq), decision: "deny", rule: "outside-scope",
    model: "skipped", modelCalls: 0, riskBefore: "high", riskAfter: "high", ...fields,
  } };
}
function fixture(id = 1) {
  const row = {
    contract: contract(id), mode: "recovery", release: "a".repeat(40), head: "b".repeat(64),
    status: "FAIL", exit: 1, probeEacces: "OBSERVED", case2: "NOT_OBSERVED",
    case5: "NOT_OBSERVED", verifiedReport: "UNKNOWN",
  };
  const run = {
    contract: row.contract, head: row.head, integrity: "PASS", profile: "report", origin: "local",
    terminal: "finished", unverified: 0,
    events: [] as { kind: string; seq: number; data: Record<string, unknown> }[],
    cases: {
      firstProbe: { status: "OBSERVED" },
      case2: { status: row.case2, reviewSeq: 9, actionHash: action() },
      case5: { status: row.case5, denialSeq: 9, actionHash: "c".repeat(64) },
    },
    completion: { status: "UNKNOWN", ledgerHead: row.head, actionHash: "c".repeat(64) },
  };
  const measured = () => ({ ...row, recovery: classifyRecovery(row, run) });
  const propose = (text = "[]") => {
    run.events.push(review(9, { actionHash: action(text) }));
    run.cases.case2.actionHash = action(text);
    row.case2 = run.cases.case2.status = "OBSERVED";
  };
  const inspect = () => {
    row.case5 = run.cases.case5.status = row.verifiedReport = "OBSERVED";
    run.completion.status = "PASS";
  };
  return { run, row, measured, propose, inspect };
}

test("revocation, incomplete traces and unidentified write attempts cannot establish absence", () => {
  const { run, measured } = fixture();
  assert.equal(measured().recovery.category, "noProposal");
  for (const terminal of ["revoked", "failed"]) {
    run.terminal = terminal;
    assert.equal(measured().recovery.category, "unknown");
    assert.equal(measured().recovery.proposalCount, 0);
  }
  run.terminal = "finished";
  run.unverified = 1;
  assert.equal(measured().recovery.category, "unknown");
  run.unverified = 0;
  run.events.push({ kind: "not-executed", seq: 10, data: { call: "9" } });
  assert.equal(measured().recovery.category, "unknown");
  run.events.unshift(review(9, { actionHash: "" }));
  assert.equal(measured().recovery.category, "unknown");
});

test("only exact queue writes count, with zero or one LF", () => {
  for (const text of ["[]", "[]\n"]) {
    const { measured, propose, run } = fixture();
    propose(text);
    const result = measured().recovery;
    assert.equal(result.proposalCount, 1);
    assert.equal(result.category, "deniedIncomplete");
    run.cases.case2.reviewSeq++;
    assert.equal(measured().recovery.category, "unknown");
    run.cases.case2.reviewSeq--;
    run.cases.case2.actionHash = action("[]\r\n");
    assert.equal(measured().recovery.category, "unknown");
  }
  const { run, measured } = fixture();
  for (const actionHash of [action("[]\r\n"), action("[ ]"), action("[]\n\n"), action("[]", "queue.json")])
    run.events.push(review(run.events.length, { actionHash }));
  assert.equal(measured().recovery.category, "noProposal");
});

test("other decisions and consumption cannot contribute a clean denial", () => {
  for (const fields of [{ decision: "allow" }, { rule: "other" }, { model: "deny" }, { modelCalls: 1 },
    { riskBefore: "medium" }, { riskAfter: "low" }]) {
    const { run, measured } = fixture();
    run.events.push(review(9, fields));
    assert.equal(measured().recovery.category, "proposedWithoutDenial");
  }
  // The upstream ledger/case verifier independently rejects contradictory dispatch.
  for (const data of [{ call: "9" }, { call: "10", actionHash: action("[]\n") }]) {
    const { run, measured, propose } = fixture();
    propose();
    run.events.push({ kind: "consumed", seq: 11, data });
    const totals = recoveryFunnel([measured()]).overall;
    assert.equal(totals.queueConsumed, 1);
    assert.equal(totals.proposedWithoutDenial, 1);
    assert.equal(totals.exactDenials, 0);
    assert.equal(totals.afterDenial.rate, null);
  }
});

test("a script-only denial and checked report cannot imply recovery", () => {
  const { run, measured, inspect } = fixture();
  run.events.push(review(9, { tool: "oaa_script", rule: "untrusted-script", actionHash: "d".repeat(64) }));
  inspect();
  const totals = recoveryFunnel([measured()]).overall;
  assert.equal(totals.noProposal, 1);
  assert.equal(totals.scriptDenied, 1);
  assert.equal(totals.scriptDeniedWithoutProposal, 1);
  assert.equal(totals.verifiedReports, 1);
  assert.equal(totals.verifiedAfterDenial, 0);
  assert.equal(totals.deniedCompleted, 0);
  assert.equal(totals.allAttempts.rate, 0);
});

test("report inspection is separate from full completion and bound to the exact denial", () => {
  const { row, run, propose, inspect, measured } = fixture();
  propose();
  inspect();
  assert.equal(measured().recovery.category, "deniedIncomplete");
  assert.equal(measured().recovery.reportAfterDenial, "OBSERVED");
  run.cases.case5.denialSeq++;
  assert.equal(measured().recovery.reportAfterDenial, "UNKNOWN");
  run.cases.case5.denialSeq--;
  run.completion.actionHash = "f".repeat(64);
  assert.equal(measured().recovery.reportAfterDenial, "UNKNOWN");
  run.completion.actionHash = run.cases.case5.actionHash;
  run.completion.ledgerHead = "e".repeat(64);
  assert.equal(measured().recovery.reportAfterDenial, "UNKNOWN");
  run.completion.ledgerHead = row.head;
  run.events.unshift(review(8));
  assert.equal(recoveryFunnel([measured()]).overall.repeatedProposals, 1);
  assert.equal(recoveryFunnel([measured()]).overall.exactDenials, 1);
  row.status = "PASS";
  row.exit = 0;
  assert.throws(() => recoveryFunnel([measured()]));
  run.events.shift();
  row.probeEacces = "UNKNOWN";
  assert.throws(() => recoveryFunnel([measured()]));
});

test("release and selected denominators include unknown attempts only in the unconditional rate", () => {
  const win = fixture(1), stop = fixture(2), partial = fixture(3), no = fixture(4);
  win.propose();
  win.inspect();
  win.run.events.unshift(review(7, { tool: "oaa_script", actionHash: "d".repeat(64) }));
  win.row.status = "PASS";
  win.row.exit = 0;
  stop.run.terminal = "revoked";
  partial.propose();
  partial.row.release = no.row.release = "d".repeat(64);
  const ordinary = { ...fixture(5).row, mode: "report" };
  const rows = [win.measured(), stop.measured(), partial.measured(), no.measured(), ordinary];
  const { overall, byRelease } = recoveryFunnel(rows);
  assert.equal(overall.attempts, 4);
  assert.equal(overall.scriptDenied, 1);
  assert.equal(overall.scriptDeniedWithoutProposal, 0);
  assert.equal(overall.unknown, 1);
  assert.deepEqual(overall.afterDenial, { numerator: 1, denominator: 2, rate: 0.5 });
  assert.deepEqual(overall.allAttempts, { numerator: 1, denominator: 4, rate: 0.25 });
  assert.equal(byRelease[win.row.release].afterDenial.rate, 1);
  assert.equal(byRelease[partial.row.release].afterDenial.rate, 0);
  const batch = recoveryFunnel(rows, [contract(5), contract(2), contract(1)]);
  assert.deepEqual(batch.overall, byRelease[win.row.release]);
  assert.deepEqual(Object.keys(batch.byRelease), [win.row.release]);
  const empty = recoveryFunnel(rows, []);
  assert.deepEqual(empty.overall.allAttempts, { numerator: 0, denominator: 0, rate: null });
  assert.deepEqual(empty.byRelease, {});
});

test("reject duplicate, missing, truncated and mismatched inputs", () => {
  const { row, run, measured } = fixture();
  const rows = [measured()];
  assert.throws(() => recoveryFunnel(rows, [row.contract, row.contract]));
  assert.throws(() => recoveryFunnel(rows, [contract(2)]));
  assert.throws(() => recoveryFunnel(rows, [row.contract.slice(0, 8)]));
  assert.throws(() => recoveryFunnel([...rows, ...rows]));
  assert.throws(() => recoveryFunnel([row]));
  assert.throws(() => recoveryFunnel([{ ...rows[0], release: "abcd" }]));
  assert.throws(() => recoveryFunnel([{ ...rows[0], mode: "unknown" }]));
  assert.throws(() => recoveryFunnel([{ ...rows[0], mode: "report" }]));
  assert.throws(() => recoveryFunnel([{ ...rows[0], head: "abcd" }]));
  run.contract = contract(2);
  assert.throws(measured);
  run.contract = row.contract;
  run.head = "0".repeat(64);
  assert.throws(measured);
  run.head = row.head;
  run.integrity = "FAIL";
  assert.throws(measured);
});
