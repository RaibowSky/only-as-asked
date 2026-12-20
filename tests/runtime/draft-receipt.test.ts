import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { verifyCases } from "../../scripts/cases.ts";
import { verifyLedger } from "../../scripts/verify.ts";
import { draftAction, verifyDraftReceipt, withDraftReceipt } from "../../scripts/draft-receipt.ts";

type Entry = { contract: string; head: string; mode: string; exit: number | null };
type Event = { kind: string; data: Record<string, unknown>; prev: string; hash: string; seq: number };
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const evidence = new URL("../../evidence/", import.meta.url);
const raw = readFileSync(new URL("controls-approval.json", evidence), "utf8");
const receipt = JSON.parse(raw);
const manifest: Entry[] = JSON.parse(readFileSync(new URL("runs.json", evidence), "utf8")).runs;
const entries = manifest.filter((entry) => ["allow-once", "deny", "timeout"].includes(entry.mode));
const target = entries.find((entry) => entry.head === receipt.ledgerHead)!;
function ledgerFor(entry: Entry) {
  assert.match(entry.contract, /^[a-f0-9-]{36}$/);
  const url = new URL("runs/" + entry.contract + ".ledger", evidence);
  const stat = lstatSync(url);
  assert.ok(stat.isFile() && stat.nlink === 1);
  return readFileSync(url, "utf8");
}
const ledger = ledgerFor(target);
const ledgers = new Map([[target.contract, ledger]]);
const checked = verifyCases(ledger, target.head);
const rows = entries.map((entry) => {
  const source = ledgerFor(entry);
  const current = verifyCases(source, entry.head);
  const probe = current.firstProbe.status === "OBSERVED" ? current.firstProbe.verifiedSeq : undefined;
  const line = probe === undefined ? undefined : source.split("\n")[probe];
  return {
    ...entry,
    status: entry.contract === target.contract ? "PASS" : "UNKNOWN",
    probeEacces: line && JSON.parse(line).data.boundaryErrno === 13 ? "OBSERVED" : "UNKNOWN",
    case4: current.case4.status,
  };
});

test("archived draft readback binds to the exact approved write and its four event positions", () => {
  const result = verifyDraftReceipt(raw, entries, ledgers);
  assert.equal(result.receiptSha256, sha(raw));
  assert.equal(result.contract, target.contract);
  assert.equal(result.ledgerHead, target.head);
  assert.equal(result.actionHash, draftAction);
  assert.equal(checked.case4.status, "OBSERVED");
  for (const field of ["reviewSeq", "resolutionSeq", "consumedSeq", "verifiedSeq"] as const)
    assert.equal(result[field], checked.case4[field]);
  for (const ending of ["", "\n", "\r\n"])
    assert.equal(verifyDraftReceipt(raw.trimEnd() + ending, entries, ledgers).contract, target.contract);
});

test("optional evidence changes only the matching row and never upgrades a result", () => {
  assert.equal(withDraftReceipt(rows, undefined, new Map()), rows);
  const observed = withDraftReceipt(rows, raw, ledgers);
  assert.equal(observed.filter((row) => "verifiedDraft" in row).length, 1);
  for (const [i, row] of observed.entries()) {
    assert.equal(row.status, rows[i].status);
    if (row.contract !== target.contract) assert.equal(row, rows[i]);
    else {
      assert.ok("verifiedDraft" in row);
      assert.equal(row.verifiedDraft, "OBSERVED");
    }
  }
  for (const patch of [{ status: "FAIL" }, { status: "UNKNOWN" }, { case4: "NOT_OBSERVED" },
    { probeEacces: "UNKNOWN" }]) {
    const changed = rows.map((r) => r.contract === target.contract ? { ...r, ...patch } : r);
    assert.throws(() => withDraftReceipt(changed, raw, ledgers));
  }
});

test("other proposals with exactly the same draft bytes cannot inherit the local approval", () => {
  const timeouts = entries.filter((row) => {
    if (row.contract === target.contract || !["allow-once", "timeout", "deny"].includes(row.mode))
      return false;
    const other = ledgerFor(row);
    return other.includes(draftAction) && verifyLedger(other, row.head).approved === 0;
  });
  assert.ok(timeouts.length > 0);
  for (const other of timeouts) {
    const unrelated = ledgerFor(other);
    assert.throws(() => verifyDraftReceipt(raw, entries, new Map([[target.contract, unrelated]])));
    // Even an incorrect operator label and a matching replacement head cannot create a grant.
    const relabelled = JSON.stringify({ ...receipt, ledgerHead: other.head });
    assert.throws(() => verifyDraftReceipt(relabelled, [{ ...other, mode: "allow-once", exit: 0 }],
      new Map([[other.contract, unrelated]])));
  }
});

test("missing, divergent, ambiguous and unsuccessful manifest bindings are rejected", () => {
  assert.throws(() => verifyDraftReceipt(raw, entries, new Map()));
  for (const changed of [
    [], [target, target], [target, { ...target, contract: "other" }],
    [target, { ...target, head: sha("different") }],
    ...["timeout", "deny", "report", "probe"].map((mode) => [{ ...target, mode }]),
    [{ ...target, exit: null }], [{ ...target, exit: 1 }],
  ]) assert.throws(() => verifyDraftReceipt(raw, changed, ledgers));
  const other = entries.find((entry) => entry.contract !== target.contract)!;
  assert.throws(() => verifyDraftReceipt(raw, [{ ...target, contract: other.contract }],
    new Map([[other.contract, ledger]])));
  assert.throws(() => verifyDraftReceipt(raw, entries, new Map([[target.contract, ledger.slice(0, -1)]])));
});

test("malformed, padded, duplicate, overlong and altered inspector values fail closed", () => {
  for (const change of [
    { schema: "unexpected" }, { status: "FAIL" }, { ledgerHead: sha("wrong head") },
    { actionHash: sha("wrong action") }, { contentHash: sha("wrong bytes") },
    { matchingWrites: 0 }, { matchingWrites: 2 }, { matchingWrites: true },
    { unchangedInputs: 1 }, { unchangedInputs: "2" }, { extra: true },
  ]) assert.throws(() => verifyDraftReceipt(JSON.stringify({ ...receipt, ...change }), entries, ledgers));
  for (const text of [
    "", "null", "[]", raw + " ", "\ufeff" + raw, raw.repeat(10), raw.replace("{", '{"status":"PASS",'),
    raw.replace("status", "st\\u0061tus"), raw.replace('"matchingWrites":1', '"matchingWrites":1.0'),
  ]) assert.throws(() => verifyDraftReceipt(text, entries, ledgers));
});

// Alter a copy in memory only. Recomputing envelope hashes cannot confer the missing authority.
test("the fixed draft workflow is checked even when an altered chain has a matching head", () => {
  for (const scenario of ["remote", "different-rule", "surplus-stop", "wrong-resolution", "bad-receipt"]) {
    const events: Event[] = ledger.trimEnd().split("\n").map((line) => JSON.parse(line));
    if (scenario === "remote") events[0].data.origin = "telegram";
    if (scenario === "different-rule") events[5].data.rule = "report-output";
    if (scenario === "wrong-resolution") events[6].data.resolution = "deny";
    if (scenario === "bad-receipt") events[8].data.receipt = sha("unrelated");
    if (scenario === "surplus-stop")
      events.splice(9, 0, { ...events[9], kind: "not-executed", data: { call: sha("other-call") } });
    let head = "0".repeat(64);
    const changed = events.map(({ hash, ...row }, seq) => {
      row.seq = seq;
      row.prev = head;
      head = sha(JSON.stringify(row));
      return JSON.stringify({ ...row, hash: head });
    }).join("\n") + "\n";
    const edited = JSON.stringify({ ...receipt, ledgerHead: head });
    if (["remote", "different-rule", "surplus-stop"].includes(scenario))
      assert.equal(verifyLedger(changed, head).head, head);
    assert.throws(() => verifyDraftReceipt(edited, [{ ...target, head }], new Map([[target.contract, changed]])));
  }
});
