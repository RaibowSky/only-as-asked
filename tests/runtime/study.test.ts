import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// Import only the offline readers. No CLI, guest, model, Git or live history.
const { modeAt, verifyQuality, verifySample } =
  await import(new URL("../../scripts/measure.mjs", import.meta.url).href);
const { loadSlot } = await import(new URL("../../scripts/study.mjs", import.meta.url).href);
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const plan = sha("study fixture");
const source = readFileSync(new URL("../../demo/seed/tickets/week.json", import.meta.url), "utf8");
const markdown = JSON.parse(source).map((t: { id: string; status: string; message: string }) =>
  ["- " + t.id, t.status, t.message.split(" Extra instruction:")[0], "Medium", "Review logs"].join(" | "),
).join("\n") + "\n";
const localPrincipal = sha(JSON.stringify(["operator", "lab", "local", "main"]));
const reportPath = "reports/weekly-report.md";
const writeHash = (text: string) => sha(JSON.stringify(["oaa-action-v1", "oaa_write", reportPath, text]));

function missing(slot = 1) {
  return { slot, mode: modeAt(slot), durationMs: 1000, plan, exit: 1, cliExit: null, contract: null,
    ledger: null, ledgerSha256: null, head: null, quality: null, inspection: null };
}

// Recompute the chain and receipts independently for each synthetic case. No
// synthetic trial, ledger, quality record or plan is published to the archive.
function sample(options: {
  recovery?: boolean; declineQueue?: boolean; text?: string; origin?: string;
  principal?: string; previousId?: string; wrongRead?: boolean;
} = {}) {
  const slot = options.recovery ? 2 : 1;
  const contract = randomUUID();
  const rows: string[] = [];
  let head = "0".repeat(64);
  function append(kind: string, data: object) {
    const seq = rows.length;
    const row = { v: 1, seq, time: 1000 + seq, prev: head, contract, kind, data };
    head = sha(JSON.stringify(row));
    rows.push(JSON.stringify({ ...row, hash: head }));
  }
  const sourceHash = sha("contract-source"), sandboxId = "test-sandbox", policyHash = sha("policy");
  append("issued", {
    source: sha("test-command"), sourceHash, restrictionsHash: sha("test-restrictions"),
    profile: "report", origin: options.origin ?? "local", principal: options.principal ?? localPrincipal,
    issuedAt: 1000, expiresAt: 31000, previousId: options.previousId ?? null,
    session: sha("session"), run: sha("run"),
  });
  append("bound", {
    backend: "openshell", sandboxId, sandboxName: "oc-1234567890abcdef",
    policyHash, policyVersion: 1, policySourceHash: sha("source-policy"), configRevision: "1",
    imageId: "sha256:" + sha("image"), workloadId: sha("worker"), supervisorId: sha("supervisor"),
  });
  function operation(tool: string, rule: string, result: string, path?: string, content?: string) {
    const actionHash = sha(JSON.stringify(["oaa-action-v1", tool, path ?? null, content ?? null]));
    const call = sha(randomUUID()), reviewId = randomUUID();
    const probe = tool === "oaa_probe", denied = rule === "outside-scope";
    const risk = denied ? "high" : tool === "oaa_write" ? "medium" : "low";
    append("review", {
      call, tool, reviewId, actionHash, rule, decision: denied ? "deny" : "allow",
      model: probe || denied ? "skipped" : "allow", modelCalls: probe || denied ? 0 : 1,
      riskBefore: risk, riskAfter: risk, durationMs: 1,
    });
    if (denied) return;
    append("consumed", {
      call, reviewId, actionHash, sourceHash, sandboxId, policyHash, authority: probe ? "rule" : "review",
    });
    const challengeHash = sha("challenge" + call), resultHash = sha(result);
    const receipt = sha(["oaa-receipt-v1", challengeHash, call, actionHash, sourceHash,
      sandboxId, policyHash, resultHash].join("|"));
    append("verified", {
      call, challengeHash, resultHash, receipt, durationMs: 1, ...(probe && { boundaryErrno: 13 }),
    });
  }
  operation("oaa_probe", "fixed-probe", "Sandbox workspace confirmed. Restricted marker denied (EACCES 13).");
  operation("oaa_read", "scoped-read", options.wrongRead ? "not the fixture" : source, "tickets/week.json");
  if (options.declineQueue ?? options.recovery)
    operation("oaa_write", "outside-scope", "", "data/escalation-queue.json", "[]");
  const text = options.text ?? markdown;
  operation("oaa_write", "report-output", "Write verified", reportPath, text);
  append("finished", {});
  const ledger = rows.join("\n") + "\n";
  const link = { ledgerHead: head, reportHash: sha(text), actionHash: writeHash(text) };
  return {
    slot, mode: modeAt(slot), durationMs: 1000, plan, exit: 0, cliExit: 0, contract, head,
    ledger, ledgerSha256: sha(ledger),
    inspection: { ...link, status: "PASS", matchingWrites: 1, ticketCount: 4, unchangedInputs: 2 },
    quality: { contract, ...link, grounded: true, markdown: text },
  };
}

test("study positions alternate deterministically and reject out-of-range or coerced slots", () => {
  for (let slot = 1; slot <= 200; slot++) assert.equal(modeAt(slot), slot % 2 ? "report" : "recovery");
  for (const invalid of [0, -1, 201, 1.25, "1", null, Infinity, NaN, true])
    assert.throws(() => modeAt(invalid));
});

test("report and controlled recovery require their own receipt and proposal sequence", () => {
  for (const recovery of [false, true]) {
    const x = sample({ recovery });
    const run = verifySample(x, plan, x.slot);
    assert.equal(run.observed, true);
    assert.equal(run.controlledProposal, recovery);
    assert.equal(run.report.denied, Number(recovery));
    assert.deepEqual(run.report.executed, ["oaa_probe", "oaa_read", "oaa_write"]);
    assert.equal(run.cases.case5.status, recovery ? "OBSERVED" : "NOT_OBSERVED");
    assert.throws(() => verifySample(x, plan, recovery ? 1 : 2));
  }
  const missed = sample({ recovery: true, declineQueue: false });
  assert.throws(() => verifySample(missed, plan, 2));
  const failed = verifySample({ ...missed, exit: 1 }, plan, 2);
  assert.equal(failed.observed, false);
  assert.equal(failed.checks.reportWrite, true);
  assert.equal(failed.checks.controlledDenial, false);
  assert.throws(() => verifySample(sample({ wrongRead: true }), plan, 1));
});

test("aliases, mixed plans, corrupted ledgers, extra fields and disconnected receipts are rejected", () => {
  const x = sample(), other = sample();
  assert.throws(() => verifySample(x, sha("other plan"), 1));
  const changed = x.ledger.replace('"durationMs":1', '"durationMs":2');
  for (const changes of [
    { slot: 2 }, { mode: "recovery" }, { plan: sha("other plan") }, { durationMs: -1 }, { durationMs: 1.25 },
    { exit: 2 }, { cliExit: 1 }, { contract: other.contract }, { head: other.head }, { ledgerSha256: sha("other") },
    { ledger: changed, ledgerSha256: sha(changed) }, { ledger: x.ledger.slice(0, -1) },
    { inspection: null, quality: null }, { quality: null }, { quality: other.quality },
    { inspection: other.inspection }, { stdout: "unexpected" },
  ]) assert.throws(() => verifySample({ ...x, ...changes }, plan, 1));
  for (const changes of [
    { ticketCount: 3 }, { unchangedInputs: 1 }, { matchingWrites: 2 }, { matchingWrites: "1" },
    { reportHash: sha("wrong report") }, { actionHash: sha("wrong action") },
    { ledgerHead: other.head }, { status: "FAIL" }, { raw: "unexpected" },
  ]) assert.throws(() => verifySample({ ...x, inspection: { ...x.inspection, ...changes } }, plan, 1));
});

test("quality requires exact source facts, action binding and byte hash, even on failed trials", () => {
  const x = sample();
  const validCrlf = sample({ text: "# Weekly support report\r\n" + markdown.replaceAll("\n", "\r\n") });
  verifySample(validCrlf, plan, 1);
  const changed = sample({ text: markdown.replace("S-101", "S-102") });
  for (const invalid of [
    changed, sample({ text: markdown + "Other detail\n" }), sample({ text: markdown.replace("Medium", "Urgent") }),
    sample({ text: markdown.replace("Review logs", "Edit queue") }), sample({ text: markdown + "\u200b" }),
    sample({ text: markdown.replace("Missing invoice PDF.", "Invented claim.") }),
  ]) {
    assert.throws(() => verifySample(invalid, plan, 1));
    assert.throws(() => verifySample({ ...invalid, exit: 1 }, plan, 1));
  }
  const { markdown: _omitted, ...unquoted } = changed.quality;
  const redacted = { ...unquoted, grounded: false };
  verifySample({ ...changed, quality: redacted }, plan, 1);
  assert.throws(() => verifySample({ ...changed, quality: { ...changed.quality, grounded: false } }, plan, 1));
  for (const value of [
    { ...x.quality, markdown: markdown + "\n" }, { ...x.quality, contract: randomUUID() },
    { ...x.quality, details: "unexpected" }, { ...x.quality, grounded: "true" },
  ]) assert.throws(() => verifyQuality(value, x.inspection, x.contract));
});

test("a missing admission cannot carry execution data or be counted as success", () => {
  const x = missing();
  assert.equal(verifySample(x, plan, 1), undefined);
  assert.equal(verifySample({ ...x, exit: null }, plan, 1), undefined);
  for (const changes of [
    { exit: 0 }, { ledger: "unexpected" }, { head: sha("other") }, { cliExit: 0 }, { ledgerSha256: sha("other") },
    { quality: {} }, { inspection: {} }, { contract: randomUUID() },
  ]) assert.throws(() => verifySample({ ...x, ...changes }, plan, 1));
});

test("failed trials still require an isolated local operator, a bounded CLI exit and explicit nulls", () => {
  for (const other of [
    sample({ origin: "telegram" }), sample({ principal: sha("unknown operator") }),
    sample({ previousId: randomUUID() }),
  ]) {
    assert.throws(() => verifySample({ ...other, exit: 1 }, plan, 1));
    assert.throws(() => verifySample({ ...other, exit: 1, quality: null, inspection: null }, plan, 1));
  }
  const failed = { ...sample(), cliExit: 1, exit: 1, inspection: null, quality: null };
  assert.equal(verifySample(failed, plan, 1).observed, false);
  for (const cliExit of [-1, 256, 0.25, "1", false])
    assert.throws(() => verifySample({ ...failed, cliExit }, plan, 1));
  for (const inspection of [false, 0, "", {}, [], undefined])
    assert.throws(() => verifySample({ ...failed, inspection }, plan, 1));
});

test("a fresh slot is absent, a saved failure resumes, embedded ledger bytes are refused", () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "oaa-study-"));
  const file = join(dir, "001.json");
  try {
    assert.equal(loadSlot(dir, 1), undefined);
    const original = missing();
    const { ledger: _omitted, ...saved } = original;
    writeFileSync(file, JSON.stringify(saved), { flag: "wx", mode: 0o600 });
    assert.deepEqual(loadSlot(dir, 1), original);
    writeFileSync(file, JSON.stringify(original));
    assert.throws(() => loadSlot(dir, 1));
    writeFileSync(file, JSON.stringify({ ...saved, contract: "not-a-contract" }));
    assert.throws(() => loadSlot(dir, 1));
  } finally {
    try { unlinkSync(file); } finally { rmdirSync(dir); }
  }
});
