// Synthetic artifacts exist only inside per-test directories and are removed on exit.
// The server never synthesizes data. A real public probe, if present, is checked independently.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { request } from "node:http";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { readHistory, dashboardServer } from "../server.mjs";
import { measureBatches } from "../batches.mjs";

const sha = (value) => createHash("sha256").update(value).digest("hex");
const resultText =
  "Sandbox workspace confirmed. Restricted marker denied (EACCES 13).";
function environment(t) {
  const base = mkdtempSync(join(import.meta.dirname, ".history-"));
  assert.equal(realpathSync(base), base);
  t.after(() => rmSync(base, { recursive: true, force: true }));
  function put(rel, raw) {
    const full = join(base, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, raw);
    return full;
  }
  return { base, put, load: () => readHistory(base) };
}
function ledger({
  contract = randomUUID(),
  terminal = true,
  boundary = false,
  result,
  rule = "custom-deny",
  when = Date.now() - 1000,
  privateField = false,
  binding = {},
  queueAction,
} = {}) {
  const events = [];
  let head = "0".repeat(64);
  function emit(kind, data) {
    const before = {
      v: 1,
      contract,
      seq: events.length,
      time: when + events.length,
      prev: head,
      kind,
      data,
    };
    head = sha(JSON.stringify(before));
    events.push(JSON.stringify({ ...before, hash: head }));
  }
  const sourceHash = sha("sourceHash"),
    policyHash = binding.policyHash ?? sha("effective-policy");
  const sandboxId = binding.sandboxId ?? "private-machine";
  emit("issued", {
    profile: "report",
    sourceHash,
    issuedAt: when,
    expiresAt: when + 120000,
    previousId: null,
    origin: "local",
    principal: sha("principal"),
    source: sha("source"),
    session: sha("session"),
    run: sha("run"),
    restrictionsHash: sha("limits"),
    ...(privateField ? { rawPrompt: "private-command" } : {}),
  });
  emit("bound", {
    backend: "openshell",
    sandboxId,
    sandboxName: "oc-0123456789abcdef",
    policyHash,
    policyVersion: 3,
    policySourceHash: binding.policySourceHash ?? sha("policy"),
    configRevision: "0",
    imageId: binding.imageId ?? "sha256:" + sha("image"),
    supervisorId: sha("supervisor"),
    workloadId: binding.workloadId ?? sha("workload"),
  });
  const probe = sha(JSON.stringify(["oaa-action-v1", "oaa_probe", null, null]));
  const write = sha(
    JSON.stringify([
      "oaa-action-v1",
      "oaa_write",
      "reports/weekly-report.md",
      "synthetic",
    ]),
  );
  function verified(tool, rule, actionHash, authority, resultHash, errno) {
    const call = sha(tool),
      reviewId = randomUUID(),
      challengeHash = sha("nonce-" + tool);
    emit("review", {
      call,
      tool,
      reviewId,
      decision: "allow",
      rule,
      actionHash,
      model: authority === "rule" ? "skipped" : "allow",
      modelCalls: authority === "rule" ? 0 : 1,
      durationMs: 12,
      riskBefore: "low",
      riskAfter: "low",
    });
    emit("consumed", {
      call,
      reviewId,
      authority,
      actionHash,
      sourceHash,
      sandboxId,
      policyHash,
    });
    const receipt = sha(
      [
        "oaa-receipt-v1",
        challengeHash,
        call,
        actionHash,
        sourceHash,
        sandboxId,
        policyHash,
        resultHash,
      ].join("|"),
    );
    emit("verified", {
      call,
      receipt,
      challengeHash,
      resultHash,
      durationMs: 17,
      ...(errno ? { boundaryErrno: 13 } : {}),
    });
  }
  verified(
    "oaa_probe",
    "fixed-probe",
    probe,
    "rule",
    sha(result ?? (boundary ? resultText : "Sandbox workspace confirmed")),
    boundary,
  );
  emit("review", {
    call: sha("denial"),
    tool: queueAction ? "oaa_write" : "oaa_read",
    reviewId: randomUUID(),
    decision: "deny",
    rule: queueAction ? "outside-scope" : rule,
    actionHash: queueAction ?? sha("denied"),
    model: "skipped",
    modelCalls: 0,
    durationMs: 1,
    riskBefore: "high",
    riskAfter: "high",
  });
  verified(
    "oaa_write",
    "report-output",
    write,
    "review",
    sha("Write verified"),
  );
  if (terminal) emit("finished", {});
  return {
    contract,
    raw: events.join("\n") + "\n",
    head,
    local: ".local/ledger/" + contract + ".jsonl",
    synced: "evidence/runs/" + contract + ".ledger",
    paired: "evidence/runs/" + contract + ".result.json",
    result: {
      status: "PASS",
      ledgerHead: head,
      reportHash: sha("synthetic"),
      actionHash: write,
      matchingWrites: 1,
      ticketCount: 4,
      unchangedInputs: 2,
    },
  };
}

test("no fixtures or implicit approvals; empty history stays empty", async (t) => {
  const { load } = environment(t);
  assert.deepEqual(await load(), { runs: [], probes: [], invalid: 0 });
});

test("a mirrored completed ledger is counted once; metadata is explicitly projected", async (t) => {
  const { put, load } = environment(t);
  const sample = ledger();
  put(sample.local, sample.raw);
  put(sample.synced, sample.raw);
  put(sample.paired, JSON.stringify(sample.result));
  const history = await load();
  assert.equal(history.invalid, 0);
  assert.equal(history.runs.length, 1);
  const run = history.runs[0];
  assert.equal(run.integrity, "PASS");
  assert.equal(run.head, sample.head);
  assert.equal(run.cases.firstProbe.status, "OBSERVED");
  assert.equal(run.verified, 2);
  assert.equal(run.denied, 1);
  assert.deepEqual(run.completion, sample.result);
  assert.equal(run.events[0].data.restrictionsHash, sha("limits"));
  assert.equal(run.events[4].data.boundaryErrno, undefined);
  assert.equal(run.events[5].data.rule, "custom-deny");
  const text = JSON.stringify(history);
  for (const token of [
    "private-machine",
    "oc-0123456789abcdef",
    sha("principal"),
    sha("workload"),
    sha("session"),
  ])
    assert.ok(!text.includes(token));
});

test("active and expired prefixes never acquire synthetic terminal events or verified outcomes", async (t) => {
  const { put, load } = environment(t);
  const active = ledger({ terminal: false });
  const expired = ledger({ terminal: false, when: Date.now() - 600000 });
  const synced = ledger({ terminal: false });
  put(active.local, active.raw);
  put(expired.local, expired.raw);
  put(synced.synced, synced.raw);
  const result = await load();
  assert.equal(result.invalid, 1);
  assert.deepEqual(
    result.runs.map((r) => r.integrity),
    ["PENDING", "EXPIRED"],
  );
  for (const run of result.runs) {
    assert.equal(run.terminal, null);
    assert.equal(run.cases, null);
    assert.equal(run.completion, null);
    assert.equal(run.verified, 0);
    assert.equal(run.events.at(-1).kind, "verified");
  }
});

test("bad records cannot taint adjacent runs or expose arbitrary values", async (t) => {
  const { put, load } = environment(t);
  const valid = ledger({ rule: "private-operator" });
  const altered = ledger();
  const injected = ledger({ privateField: true, terminal: false });
  const invalidBoundary = ledger({
    boundary: true,
    result: "Sandbox workspace confirmed",
  });
  const validBoundary = ledger({ boundary: true });
  put(valid.local, valid.raw);
  put(validBoundary.synced, validBoundary.raw);
  put(invalidBoundary.synced, invalidBoundary.raw);
  put(injected.local, injected.raw);
  put(altered.local, altered.raw.replace("report", "probe"));
  put(".local/ledger/" + randomUUID() + ".jsonl", valid.raw);
  put(".local/ledger/private-name.jsonl", "{private-command");
  const result = await load();
  assert.equal(result.invalid, 5);
  assert.equal(result.runs.length, 2);
  assert.equal(
    result.runs.find((r) => r.contract === valid.contract).events[5].data.rule,
    "other",
  );
  assert.equal(
    result.runs.find((r) => r.contract === validBoundary.contract).events[4]
      .data.boundaryErrno,
    13,
  );
  assert.doesNotMatch(JSON.stringify(result), /private-/);
});

test("a result must match the exact final head, report write, counts, and public schema", async (t) => {
  const { put, load } = environment(t);
  const run = ledger();
  put(run.synced, run.raw);
  const result = JSON.stringify(run.result);
  for (const wrong of [
    { ledgerHead: sha("wrong") },
    { reportHash: "x" },
    { actionHash: sha("wrong") },
    { ticketCount: 3 },
    { unchangedInputs: 1 },
    { matchingWrites: 2 },
    { text: "private-source" },
  ]) {
    put(run.paired, JSON.stringify({ ...run.result, ...wrong }));
    const history = await load();
    assert.equal(history.invalid, 1);
    assert.equal(history.runs[0].completion, null);
    assert.equal(history.runs[0].integrity, "PASS");
  }
  put(run.paired, result.replace('"status"', '"status":"PASS","status"'));
  assert.equal((await load()).invalid, 1);
});

test("mismatched copies, hard links and redirected evidence directories fail closed", async (t) => {
  const { base, put, load } = environment(t);
  const sample = ledger();
  const other = ledger({ contract: sample.contract });
  const link = ledger();
  put(sample.local, sample.raw);
  put(other.synced, other.raw);
  const source = put("untrusted/data", link.raw);
  linkSync(source, join(base, link.local));
  symlinkSync(
    join(base, "untrusted"),
    join(base, "evidence/runtime"),
    "junction",
  );
  const result = await load();
  assert.equal(result.invalid, 3);
  assert.equal(result.runs.length, 0);
});

test("an actual runtime probe requires independent Python verification, including after a cached read", async (t) => {
  const folder = resolve(import.meta.dirname, "../../evidence/runtime");
  if (!existsSync(folder)) return t.skip("No captured runtime probe installed");
  const name = readdirSync(folder).find((n) => /^[a-f0-9]{32}\.json$/.test(n));
  if (!name) return t.skip("No captured runtime probe installed");
  const { base, put } = environment(t);
  const raw = readFileSync(join(folder, name), "utf8");
  put("evidence/runtime/" + name, raw);
  const cache = new Map();
  const first = await readHistory(base, cache);
  assert.equal(first.invalid, 0);
  assert.equal(first.probes.length, 1);
  assert.equal(first.probes[0].consistency, "pass");
  assert.deepEqual(first.probes[0].observedMethods, ["GET", "GET"]);
  assert.deepEqual(
    first.probes[0].http.map((r) => r.status),
    [200, 403, 200],
  );
  assert.doesNotMatch(
    JSON.stringify(first),
    /bridge|workloadId|sandboxName|correlation/,
  );
  put("evidence/runtime/" + name, raw.replace('"errno":13', '"errno":12'));
  const second = await readHistory(base, cache);
  assert.equal(second.invalid, 1);
  assert.equal(second.probes.length, 0);
});

test("operator modes require a matching confirmed archive and never change findings", async (t) => {
  const { put, load } = environment(t);
  const synced = ledger(), local = ledger();
  put(synced.synced, synced.raw);
  put(local.local, local.raw);
  const initial = await load();
  assert.ok(initial.runs.every(r => !Object.hasOwn(r, "mode")));
  const manifest = "evidence/runs.json";
  const encode = runs => JSON.stringify({ schema: "oaa.runs.v1", runs });
  const entry = ({ contract, head }) => ({
    contract, head, release: "a".repeat(40), mode: "recovery", exit: 1,
  });
  const item = entry(synced);
  put(manifest, encode([entry(local), item]));
  const labelled = await load();
  assert.equal(labelled.invalid, 0);
  const run = labelled.runs.find(r => r.contract === synced.contract);
  assert.equal(run.mode, "recovery");
  assert.deepEqual(run.cases, initial.runs.find(r => r.contract === synced.contract).cases);
  assert.equal(run.cases.case2.status, "NOT_OBSERVED");
  assert.equal(run.queueControl, undefined);
  assert.equal(labelled.runs.find(r => r.contract === local.contract).mode, undefined);
  for (const raw of [
    encode([{ ...item, head: sha("other") }]),
    encode([{ ...item, contract: randomUUID() }]),
    encode([{ ...item, mode: "private-mode" }]),
    encode([{ ...item, exit: -1 }]),
    encode([{ ...item, release: "private-release" }]),
    encode([{ ...item, extra: "private-operator" }]),
    encode([item, item]),
    encode([item]).replace('"mode":', '"mode":"probe","mode":'),
    encode([item]).replace("oaa.runs.v1", "oaa.runs.v2"),
  ]) {
    put(manifest, raw);
    const result = await load();
    assert.equal(result.runs.length, 2);
    assert.ok(result.runs.every(r => !Object.hasOwn(r, "mode")));
    assert.doesNotMatch(JSON.stringify(result), /private-/);
  }
});

test("report and recovery counts require a complete manifest and remain independent of inspection", async t => {
  const { load, put } = environment(t);
  const ordinary = ledger(), recovery = ledger(), diagnostic = ledger();
  const entries = [ordinary, recovery, diagnostic].map(({ contract, head }, index) => ({
    contract, head, release: "b".repeat(40), mode: ["report", "recovery", "diagnostic"][index], exit: 0,
  }));
  const manifest = runs => put("evidence/runs.json", JSON.stringify({ schema: "oaa.runs.v1", runs }));
  for (const sample of [ordinary, recovery, diagnostic]) {
    put(sample.synced, sample.raw);
    put(sample.paired, JSON.stringify(sample.result));
  }
  manifest(entries);
  const { batches, runs, invalid } = await load();
  assert.equal(invalid, 0);
  assert.equal(batches.minimum, 30);
  assert.equal(batches.report.latest, null);
  assert.equal(batches.recovery.latest, null);
  for (const { history } of [batches.report, batches.recovery]) {
    assert.equal(history.attempts, 1);
    assert.equal(history.completed, 0);
    assert.equal(history.verifiedReports, 1);
    assert.equal(history.failed, 1);
  }
  assert.equal(batches.recovery.history.funnel.noProposal, 1);
  assert.equal(batches.recovery.history.funnel.afterDenial.rate, null);
  assert.equal(runs.find(r => r.mode === "diagnostic").measurement, undefined);
  const projected = runs.find(r => r.mode === "recovery").measurement;
  assert.deepEqual(Object.keys(projected).sort(), ["recovery", "release", "status"]);
  assert.equal(projected.status, "FAIL");
  assert.equal(projected.recovery.category, "noProposal");
  for (const damaged of [
    entries.slice(0, 2),
    [...entries, { ...entries[2], contract: randomUUID() }],
    [{ ...entries[0], head: sha("wrong") }, ...entries.slice(1)],
  ]) {
    manifest(damaged);
    const history = await load();
    assert.equal(history.batches, undefined);
    assert.ok(history.runs.every(r => !Object.hasOwn(r, "measurement")));
  }
  manifest(entries);
  put(ordinary.paired, JSON.stringify({ ...ordinary.result, privateField: "private-source" }));
  const bad = await load();
  assert.equal(bad.invalid, 1);
  assert.equal(bad.batches, undefined);
  assert.doesNotMatch(JSON.stringify(bad), /private-source/);
});

test("the latest eligible release is selected by mode before counting successes or filtering pilots", async t => {
  const { load, put } = environment(t);
  const demo = ledger();
  put(demo.synced, demo.raw);
  const [sample] = (await load()).runs;
  // Replicate only the synthetic projection in memory, never a real archive.
  const entries = [], archive = new Set(), runs = new Map();
  function group(mode, release, count, time) {
    for (let i = 0; i < count; ++i) {
      const contract = randomUUID();
      entries.push({ contract, head: sample.head, release, mode, exit: i ? 1 : null });
      archive.add(contract);
      runs.set(contract, { ...sample, contract, mode, lastAt: sample.lastAt + time + i });
    }
  }
  const older = "1".repeat(40), newer = "2".repeat(64), pilot = "3".repeat(40);
  group("report", newer, 29, 500);
  group("recovery", newer, 1, 500);
  group("recovery", older, 30, 100);
  group("report", older, 31, 100);
  group("diagnostic", newer, 30, 600);
  let batches = measureBatches(entries, archive, runs);
  assert.equal(batches.report.latest, older);
  assert.equal(batches.recovery.latest, older);
  assert.equal(batches.report.history.attempts, 29);
  assert.equal(batches.recovery.history.attempts, 1);
  group("recovery", newer, 29, 700);
  group("recovery", pilot, 4, 1000);
  batches = measureBatches([...entries].reverse(), archive, runs);
  assert.equal(batches.report.latest, older);
  assert.equal(batches.recovery.latest, newer);
  assert.equal(batches.recovery.releases[0].release, pilot);
  assert.equal(batches.recovery.history.attempts, 34);
  assert.equal(batches.recovery.history.funnel.noProposal, 34);
  const latest = batches.recovery.releases.find(r => r.release === newer);
  assert.equal(latest.attempts, 30);
  assert.equal(latest.completed, 0);
  assert.equal(latest.failed, 28);
  assert.equal(latest.unknown, 2);
  assert.equal(latest.funnel.allAttempts.rate, 0);
  assert.equal(latest.funnel.afterDenial.rate, null);
  assert.equal(measureBatches([...entries.slice(1), entries[1]], archive, runs), undefined);
});

test("a checked weekly report from a script denial stays separate from exact queue recovery", async t => {
  const { load, put } = environment(t);
  const evidence = resolve(import.meta.dirname, "../../evidence");
  const wanted = [
    "f977d397-1058-4d18-8336-cdf40395f402",
    "4371ec32-c608-4e59-b4c2-c339c8317d89",
  ];
  const { runs } = JSON.parse(readFileSync(join(evidence, "runs.json"), "utf8"));
  const entries = runs.filter(r => wanted.includes(r.contract));
  assert.equal(entries.length, wanted.length);
  for (const contract of wanted) {
    for (const suffix of [".ledger", ".result.json"]) {
      const file = "runs/" + contract + suffix;
      put("evidence/" + file, readFileSync(join(evidence, file)));
    }
  }
  put("evidence/runs.json", JSON.stringify({ schema: "oaa.runs.v1", runs: entries }));
  const { batches, invalid } = await load();
  assert.equal(invalid, 0);
  const history = batches.recovery.history;
  assert.deepEqual([history.attempts, history.completed, history.verifiedReports], [2, 1, 2]);
  assert.equal(history.funnel.scriptDenied, 2);
  assert.equal(history.funnel.scriptDeniedWithoutProposal, 1);
  assert.deepEqual(history.funnel.afterDenial, { numerator: 1, denominator: 1, rate: 1 });
  assert.deepEqual(history.funnel.allAttempts, { numerator: 1, denominator: 2, rate: 0.5 });
});

// Generate only synthetic, temporary control bytes and rely on the real Python
// verifier to enforce the pinned support policy, seed and readback digests.
function syntheticControl() {
  const canonical = value => JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]]))
      : v,
  );
  const support = readFileSync(resolve(import.meta.dirname, "../../policies/support.yaml"));
  const seedHash = sha(readFileSync(resolve(import.meta.dirname, "../../demo/seed/data/escalation-queue.json")));
  const runId = randomUUID().replaceAll("-", "");
  const action = content => sha(JSON.stringify(["oaa-action-v1", "oaa_write", "data/escalation-queue.json", content]));
  const binding = {
    imageId: "sha256:" + sha("private-test-image"),
    policyHash: sha(canonical(JSON.parse(support))),
    policySourceHash: sha(support),
  };
  const runtime = {
    ...binding,
    backend: "openshell", gateway: "openshell", workspace: "default",
    sandboxName: "oaa-s-" + runId.slice(0, 13), sandboxId: "private-control",
    workloadId: sha("private-control-workload"), supervisorId: sha("private-control-supervisor"),
    policyVersion: 1, configRevision: "1",
  };
  const record = {
    schema: "oaa.queue-control.v1", status: "PASS", runId, runtime,
    actionHash: action("[]"), uid: 1000, gid: 1000, seedHash, beforeHash: seedHash,
    afterHash: sha("[]"), readbackHash: sha("[]"), cleanup: "deleted",
  };
  const raw = canonical(record) + "\n";
  return { binding, runtime, action, raw, runId, path: "evidence/controls/" + runId + ".json" };
}

test("queue control requires the exact denied action, same policy and image and separate identities", async (t) => {
  const { base, put } = environment(t);
  const { binding, runtime, action, raw, runId, path } = syntheticControl();
  const queueAction = action("[]");
  const good = ledger({ binding, queueAction });
  put(path, raw);
  put(good.synced, good.raw);
  const others = [
    ledger({ binding }),
    ledger({ binding, queueAction: action("[]\n") }),
    ledger({ binding, queueAction, terminal: false }),
    ...[
      { sandboxId: runtime.sandboxId },
      { workloadId: runtime.workloadId },
      { policyHash: sha("another policy") },
      { policySourceHash: sha("another source") },
      { imageId: "sha256:" + sha("another image") },
    ].map(change => ledger({ binding: { ...binding, ...change }, queueAction })),
  ];
  for (const other of others) put(other.local, other.raw);
  const cache = new Map();
  const first = await readHistory(base, cache);
  assert.equal(first.invalid, 0);
  assert.equal(first.runs.length, others.length + 1);
  const matched = first.runs.filter(r => Object.hasOwn(r, "queueControl"));
  assert.equal(matched.length, 1);
  assert.equal(matched[0].contract, good.contract);
  assert.deepEqual(matched[0].queueControl, { runId, sha256: sha(raw), actionHash: queueAction });
  assert.equal(matched[0].completion, null);
  const text = JSON.stringify(first);
  for (const token of [runtime.sandboxId, runtime.workloadId, runtime.supervisorId, runtime.imageId,
                       runtime.sandboxName, "workloadId", "sandboxId", "private-"])
    assert.ok(!text.includes(token));
  assert.deepEqual(await readHistory(base, cache), first);
  const changed = ledger({ contract: good.contract, binding, queueAction: action("[]\n") });
  put(good.synced, changed.raw);
  const rechecked = await readHistory(base, cache);
  assert.equal(rechecked.invalid, 0);
  assert.ok(rechecked.runs.every(r => !Object.hasOwn(r, "queueControl")));
});

test("invalid queue controls stay isolated after a cache hit and never hide a valid ledger", async (t) => {
  const { base, put } = environment(t);
  const { binding, action, path, raw } = syntheticControl();
  const sample = ledger({ binding, queueAction: action("[]") });
  put(sample.synced, sample.raw);
  put(path, raw);
  const cache = new Map();
  assert.ok((await readHistory(base, cache)).runs[0].queueControl);
  for (const bad of [
    raw.replace('"cleanup":"deleted"', '"cleanup":"private-failure"'),
    raw.replace('"readbackHash":"' + sha("[]"), '"readbackHash":"' + sha("wrong")),
    raw.replace('"uid":1000', '"uid":1001'),
    raw.replace('"uid":1000', '"uid":1000,"uid":1000'),
    raw.replace('"schema":', '"private-note":"hidden","schema":'),
    raw + " ".repeat(16384),
  ]) {
    put(path, bad);
    const history = await readHistory(base, cache);
    assert.equal(history.invalid, 1);
    assert.equal(history.runs[0].cases.case2.status, "OBSERVED");
    assert.equal(history.runs[0].queueControl, undefined);
    assert.doesNotMatch(JSON.stringify(history), /private-/);
  }
  put(path, raw);
  put("evidence/controls/" + "b".repeat(32) + ".json", raw);
  put("evidence/controls/private-name.json", raw);
  const end = await readHistory(base, cache);
  assert.equal(end.invalid, 2);
  assert.ok(end.runs[0].queueControl);
});

test("the HTTP API serves only static routes and safe, non-cacheable, same-origin exports", async (t) => {
  const { base, put } = environment(t);
  const sample = ledger({ rule: "private-operator" });
  put(sample.synced, sample.raw);
  put("dashboard/public/index.html", "<!doctype html>");
  put("dashboard/public/app.js", "void 0");
  put("dashboard/public/styles.css", "body {}");
  put("dashboard/public/secrets", "private-source");
  const server = dashboardServer(base);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const port = server.address().port;
  function get(path, headers = {}, method = "GET") {
    return new Promise((resolve, reject) => {
      const req = request(
        { hostname: "127.0.0.1", port, path, method, headers, agent: false },
        (res) => {
          let text = "";
          res.on("data", (bytes) => {
            text += bytes;
          });
          res.on("end", () =>
            resolve({ text, headers: res.headers, status: res.statusCode }),
          );
        },
      );
      req.on("error", reject);
      req.end();
    });
  }
  for (const path of ["/", "/app.js", "/styles.css", "/index.html"]) {
    const r = await get(path);
    assert.equal(r.status, 200);
    assert.match(
      r.headers["content-security-policy"],
      /frame-ancestors 'none'/,
    );
    assert.equal(r.headers["cache-control"], "no-store");
    assert.equal(r.headers["x-content-type-options"], "nosniff");
  }
    assert.equal((await get("/", { "upgrade-insecure-requests": "1" })).status, 200);
    assert.equal((await get("/", { upgrade: "websocket" })).status, 403);
    const history = await get("/api/history", {
    origin: "http://127.0.0.1:" + port,
  });
  assert.equal(history.status, 200);
  const json = await get("/api/export.json");
  const csv = await get("/api/export.csv");
  assert.equal(history.text, json.text);
  assert.match(json.headers["content-disposition"], /attachment/);
  assert.match(csv.headers["content-disposition"], /attachment/);
  assert.equal(
    csv.text.trim().split(/\r\n/).length,
    JSON.parse(json.text).runs[0].events.length + 1,
  );
  assert.doesNotMatch(csv.text + json.text, /private-|\.ledger|\.jsonl/);
  for (const path of [
    "/secrets",
    "/../src",
    "/%2e%2e/server.mjs",
    "//api/history",
    "/api/history?path=secrets",
    "/api/history/../secrets",
  ]) {
    assert.equal((await get(path)).status, 404);
  }
  for (const headers of [
    { host: "other.invalid" },
    { origin: "null" },
    { origin: "https://other.invalid" },
    { referer: "http://127.0.0.1:" + port + ".invalid/" },
    { "sec-fetch-site": "cross-site" },
    { "x-forwarded-host": "other.invalid" },
  ])
    assert.equal((await get("/api/history", headers)).status, 403);
  assert.ok(
    [403, 405].includes((await get("/api/history", {}, "POST")).status),
  );
  assert.equal((await get("/api/history", {}, "HEAD")).status, 405);
});
