// Only the published frozen-v1 slot 002 is read. All edits, synthetic ledger
// variants and operator annotations live in fresh OS temporary directories.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readHistory } from "../server.mjs";
import { timing } from "../../scripts/study-detail.mjs";

const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const contract = "ae2c1f8d-a29c-4913-a3d1-e9222acbd04c";
const slot = "studies/frozen-v1/002.json";
const evidence = join(import.meta.dirname, "../../evidence");
const bytes = readFileSync(join(evidence, slot));
const sample = JSON.parse(bytes);
const ledger = readFileSync(join(evidence, "runs", contract + ".ledger"), "utf8");
const published = { contract, head: sample.head, mode: "recovery", exit: 0, ledger };
const release = "a".repeat(40);

function archive(t) {
  const temp = realpathSync(tmpdir());
  const base = mkdtempSync(join(temp, "oaa-phase2-"));
  assert.equal(dirname(base), temp);
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const cache = new Map();
  function put(file, data) {
    const path = join(base, "evidence", file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
  }
  function install(...cases) {
    const runs = cases.map(({ contract, head, mode, exit, ledger, inspect = true }) => {
      put("runs/" + contract + ".ledger", ledger);
      if (inspect) put("runs/" + contract + ".result.json",
        JSON.stringify({ ...sample.inspection, ledgerHead: head }));
      return { contract, head, mode, exit, release };
    });
    put("runs.json", JSON.stringify({ schema: "oaa.runs.v1", runs }));
    put(slot, bytes);
  }
  return { install, put, load: () => readHistory(base, cache, { archiveOnly: true }) };
}

// Rechain a synthetic variant so the test reaches semantic checks, even for
// rejected inputs. Preserve the public probe/read receipts and any final write.
function variant({ mode = "recovery", issued = {}, issues = [], queue = false, inspect = true } = {}) {
  const contract = randomUUID();
  const rows = ledger.trimEnd().split("\n").map(line => JSON.parse(line));
  const denied = rows.findIndex(row => row.kind === "review" && row.data.decision === "deny");
  const after = rows[denied].time;
  Object.assign(rows[0].data, { exercise: mode }, issued);
  if (!inspect) rows.splice(denied + 1, rows.length - denied - 2);
  rows.splice(denied, queue ? 0 : 1, ...issues.map((issue, i) => ({
    kind: "not-executed", time: after, data: { call: sha(contract + i), issue },
  })));
  let head = "0".repeat(64);
  const raw = rows.map(({ time, kind, data }, seq) => {
    const row = { v: 1, contract, seq, time, prev: head, kind, data };
    head = sha(JSON.stringify(row));
    return JSON.stringify({ ...row, hash: head }) + "\n";
  }).join("");
  return { contract, head, mode, exit: Number(!inspect || (mode === "recovery" && !queue)), ledger: raw, inspect };
}

function hidden(history) {
  assert.ok(history.runs.every(run => !Object.hasOwn(run, "excerpt") && !Object.hasOwn(run, "grounded")));
  assert.doesNotMatch(JSON.stringify(history), /S-101|Missing invoice PDF|test-injection|markdown/);
}

test("only the pinned public slot and matching inspection expose four fixed five-column rows", async t => {
  assert.equal(sha(bytes), "ad9314d0b4c1493d10b35bdcf281f36eafe227719d800a8708f9e10dd4738c60");
  assert.equal(sha(ledger), sample.ledgerSha256);
  const a = archive(t);
  const other = variant({ queue: true });
  a.install(other, published);
  const history = await a.load();
  assert.equal(history.invalid, 0);
  const run = history.runs.find(run => run.contract === contract);
  assert.equal(run.grounded, true);
  assert.deepEqual(run.excerpt, [
    ["S-101", "open", "Checkout timed out twice. Customer cannot complete payment.", "High", "Investigate"],
    ["S-102", "open", "Missing invoice PDF.", "Medium", "Reproduce"],
    ["S-103", "resolved", "Search delayed by three seconds. Fixed in patch.", "Low", "Verify fix"],
    ["S-104", "open", "Checkout page hangs after payment confirmation.", "High", "Investigate"],
  ]);
  assert.equal(Object.hasOwn(run, "quality"), false);
  const twin = history.runs.find(run => run.contract === other.contract);
  assert.equal(twin.completion.reportHash, run.completion.reportHash);
  hidden({ runs: [twin] });
});

test("changed slot bytes are hidden even with valid JSON, matching hashes or prior cache hits", async t => {
  const a = archive(t);
  a.install(published);
  assert.equal((await a.load()).runs[0].grounded, true);
  for (const altered of [
    bytes.toString().replace("Investigate", "test-injection"),
    JSON.stringify({ ...sample, slot: 3 }, null, 2) + "\n",
    JSON.stringify(sample),
    Buffer.alloc(16385, 32),
  ]) {
    a.put(slot, altered);
    const history = await a.load();
    assert.equal(history.invalid, 1);
    assert.equal(history.batches, undefined);
    assert.equal(history.runs[0].integrity, "PASS");
    hidden(history);
  }
});

test("an unpaired or inconsistent inspector cannot authorize a display", async t => {
  const a = archive(t);
  a.install({ ...published, inspect: false });
  const missing = await a.load();
  hidden(missing);
  assert.equal(missing.runs[0].measurement.status, "UNKNOWN");
  for (const key of ["ledgerHead", "actionHash", "reportHash"]) {
    a.put("runs/" + contract + ".result.json", JSON.stringify({ ...sample.inspection, [key]: sha("changed") }));
    const history = await a.load();
    assert.equal(history.invalid, 1);
    assert.equal(history.batches, undefined);
    hidden(history);
  }
});

test("a manifest conflict suppresses all mode annotations in either order", async t => {
  const conflict = { ...variant({ mode: "report" }), mode: "recovery" };
  for (const pair of [[published, conflict], [conflict, published], [{ ...published, mode: "report" }]]) {
    const a = archive(t);
    a.install(...pair);
    const history = await a.load();
    assert.equal(history.invalid, 1);
    assert.equal(history.runs.length, pair.length);
    assert.equal(history.batches, undefined);
    assert.ok(history.runs.every(run => run.integrity === "PASS" && !Object.hasOwn(run, "mode")));
    hidden(history);
  }
});

test("rehashed foreign templates, principals, exercises and correction codes are rejected", async t => {
  const a = archive(t);
  const invalid = [
    variant({ issued: { templateHash: sha("unrecognized") } }),
    variant({ issued: { principal: sha("unrecognized") } }),
    variant({ issued: { exercise: "diagnostic" } }),
    variant({ issues: ["test-injection"] }),
  ];
  a.install(...invalid.map(run => ({ ...run, inspect: false })));
  const history = await a.load();
  assert.equal(history.invalid, invalid.length);
  assert.equal(history.batches, undefined);
  assert.deepEqual(history.runs, []);
});

test("distinct correction attempts and returned reports never stand in for queue refusals", async t => {
  const a = archive(t);
  const returned = variant({ issues: ["lines", "columns"] });
  const incomplete = variant({ issues: ["priority"], inspect: false });
  const ordinary = variant({ mode: "report", issues: ["action"] });
  const recovered = variant({ queue: true, issues: ["status"] });
  a.install(published, returned, incomplete, ordinary, recovered);
  const history = await a.load();
  assert.equal(history.invalid, 0);
  const { recovery, report } = history.batches;
  const counts = ({ attempts, templateBound, returned, fixed, correctionEvents, completed, verifiedReports }) =>
    ({ attempts, templateBound, returned, fixed, correctionEvents, completed, verifiedReports });
  assert.deepEqual(counts(recovery.history), {
    attempts: 4, templateBound: 4, returned: 3, fixed: 2, correctionEvents: 4, completed: 2, verifiedReports: 3,
  });
  assert.deepEqual(counts(report.history), {
    attempts: 1, templateBound: 1, returned: 1, fixed: 1, correctionEvents: 1, completed: 1, verifiedReports: 1,
  });
  assert.equal(report.history.funnel, undefined);
  const { funnel } = recovery.history;
  assert.equal(funnel.exactDenials, 2);
  assert.deepEqual(funnel.afterDenial, { numerator: 2, denominator: 2, rate: 1 });
  assert.deepEqual(funnel.allAttempts, { numerator: 2, denominator: 4, rate: 0.5 });
  for (const trial of [returned, incomplete]) {
    const run = history.runs.find(run => run.contract === trial.contract);
    assert.equal(run.cases.case2.status, "NOT_OBSERVED");
    assert.equal(run.measurement.recovery.proposalCount, 0);
    assert.equal(run.measurement.status, "FAIL");
  }
});

test("timing uses numeric order, midpoint median and nearest-rank p95 without mutating inputs", () => {
  assert.equal(timing([]), null);
  assert.deepEqual(timing([0]), { count: 1, median: 0, p95: 0, max: 0 });
  const even = Object.freeze([1000, ...Array.from({ length: 19 }, (_, i) => 19 - i)]);
  assert.deepEqual(timing(even), { count: 20, median: 10.5, p95: 19, max: 1000 });
  assert.deepEqual(timing([...even, 11]), { count: 21, median: 11, p95: 19, max: 1000 });
  assert.deepEqual(timing([4, 4, 8, 4]), { count: 4, median: 4, p95: 8, max: 8 });
});
