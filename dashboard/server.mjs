// Loopback, read-only evidence index. Routes never take a filename or query.
// Each file is checked from one bounded snapshot; invalid records have no UI projection.
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
} from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyLedger } from "../scripts/verify.ts";
import { verifyCases } from "../scripts/cases.ts";
import { measureBatches } from "./batches.mjs";

const root = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const hash = (data) => createHash("sha256").update(data).digest("hex");
const id = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const digest = /^[0-9a-f]{64}$/;
const diagnostic = hash(
  "Sandbox workspace confirmed. Restricted marker denied (EACCES 13).",
);
const probeAction = hash(
  JSON.stringify(["oaa-action-v1", "oaa_probe", null, null]),
);
const writeResult = hash("Write verified");
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const terminal = new Set(["finished", "failed", "revoked"]);
const knownRules = new Set([
  "fixed-probe",
  "scoped-read",
  "pinned-script",
  "confirm-draft",
  "report-output",
  "queue-output",
  "invalid-action",
  "invalid-binding",
  "invalid-document",
  "untrusted-script",
  "outside-scope",
  "custom-deny",
]);
const requireValid = (value) => {
  if (!value) throw Error("Invalid evidence");
};
const integer = (n) => Number.isSafeInteger(n) && n >= 0;
const matches = (pattern, value) =>
  typeof value === "string" && pattern.test(value);
const exact = (o, keys) => {
  requireValid(o && typeof o === "object" && !Array.isArray(o));
  const fields = keys.split(" ");
  requireValid(
    Object.keys(o).length === fields.length &&
      fields.every((k) => Object.hasOwn(o, k)),
  );
};
const pick = (o, keys) =>
  Object.fromEntries(
    keys
      .split(" ")
      .filter((k) => Object.hasOwn(o, k))
      .map((k) => [k, o[k]]),
  );

function directory(path) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return false;
  requireValid(info.isDirectory() && realpathSync(path) === path);
  return true;
}
function snapshot(path, limit) {
  const before = lstatSync(path, { bigint: true });
  const stable = (stat) =>
    stat.isFile() &&
    stat.nlink === 1n &&
    stat.size === before.size &&
    stat.dev === before.dev &&
    stat.ino === before.ino &&
    stat.ctimeNs === before.ctimeNs &&
    stat.mtimeNs === before.mtimeNs;
  requireValid(
    stable(before) &&
      before.size > 0 &&
      before.size <= limit &&
      realpathSync(path) === path,
  );
  const fd = openSync(
    path,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
  );
  try {
    requireValid(stable(fstatSync(fd, { bigint: true })));
    const bytes = Buffer.alloc(Number(before.size));
    for (let pos = 0; pos < bytes.length; ) {
      const length = readSync(fd, bytes, pos, bytes.length - pos, pos);
      requireValid(length);
      pos += length;
    }
    requireValid(
      stable(fstatSync(fd, { bigint: true })) &&
        stable(lstatSync(path, { bigint: true })),
    );
    return bytes;
  } finally {
    closeSync(fd);
  }
}

// Explicitly validate pending rows too. No raw identifiers, unconstrained rules,
// unknown fields, request arguments, source text or machine names reach a client.
function project(kind, d, reviews) {
  if (kind === "issued") {
    const restrictions = Object.hasOwn(d, "restrictionsHash");
    const tagged = Object.hasOwn(d, "templateHash");
    exact(
      d,
      "profile sourceHash issuedAt expiresAt previousId origin principal source session run" +
        (restrictions ? " restrictionsHash" : "") + (tagged ? " templateHash exercise" : ""),
    );
    requireValid(
      ["report", "probe", "escalate"].includes(d.profile) &&
        ["local", "telegram"].includes(d.origin),
    );
    requireValid(
      [d.sourceHash, d.principal, d.source, d.session, d.run].every((s) =>
        matches(digest, s),
      ),
    );
    requireValid(!restrictions || matches(digest, d.restrictionsHash));
    if (tagged) requireValid(d.templateHash === "81764748402da4e1bfc36a90d9487b67c7c96f8e3d223f0149f999afd35ceb09" &&
      d.principal === hash(JSON.stringify(["operator", "lab", "local", "main"])) &&
      d.profile === "report" && d.origin === "local" && d.previousId === null &&
      ["report", "recovery"].includes(d.exercise));
    requireValid(d.previousId === null || matches(id, d.previousId));
    requireValid(
      integer(d.issuedAt) &&
        integer(d.expiresAt) &&
        d.expiresAt > d.issuedAt &&
        d.expiresAt - d.issuedAt <= 3600000 &&
        d.expiresAt <= 8640000000000000,
    );
    return pick(
      d,
      "profile sourceHash issuedAt expiresAt previousId origin restrictionsHash templateHash exercise",
    );
  }
  if (kind === "bound") {
    exact(
      d,
      "backend sandboxId sandboxName policyHash policyVersion policySourceHash configRevision imageId supervisorId workloadId",
    );
    requireValid(
      d.backend === "openshell" &&
        matches(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/, d.sandboxId),
    );
    requireValid(
      matches(/^oc-[a-z0-9]{16}$/, d.sandboxName) &&
        matches(/^sha256:[0-9a-f]{64}$/, d.imageId),
    );
    requireValid(
      [d.policyHash, d.policySourceHash, d.supervisorId, d.workloadId].every(
        (s) => matches(digest, s),
      ),
    );
    requireValid(
      integer(d.policyVersion) &&
        d.policyVersion > 0 &&
        matches(/^(0|[1-9][0-9]{0,19})$/, d.configRevision),
    );
    return {
      ...pick(d, "backend policyHash policySourceHash policyVersion"),
      sandboxHash: hash(d.sandboxId),
    };
  }
  if (kind === "review") {
    exact(
      d,
      "call tool reviewId decision rule actionHash model modelCalls durationMs riskBefore riskAfter",
    );
    requireValid(
      matches(digest, d.call) &&
        matches(id, d.reviewId) &&
        !reviews.has(d.call),
    );
    requireValid(
      ["oaa_probe", "oaa_read", "oaa_write", "oaa_script"].includes(d.tool),
    );
    requireValid(
      ["allow", "ask", "deny"].includes(d.decision) &&
        ["allow", "ask", "deny", "failed", "skipped"].includes(d.model),
    );
    requireValid(
      matches(digest, d.actionHash) ||
        (d.decision === "deny" && d.actionHash === ""),
    );
    requireValid(
      integer(d.modelCalls) &&
        d.modelCalls <= 2 &&
        Number.isFinite(d.durationMs) &&
        d.durationMs >= 0 &&
        d.durationMs <= 3600000 &&
        matches(/^[a-z-]{1,40}$/, d.rule),
    );
    requireValid(
      [d.riskBefore, d.riskAfter].every((s) =>
        ["low", "medium", "high"].includes(s),
      ),
    );
    reviews.set(d.call, d);
    return {
      ...pick(
        d,
        "call tool reviewId decision actionHash model modelCalls durationMs riskBefore riskAfter",
      ),
      rule: knownRules.has(d.rule) ? d.rule : "other",
    };
  }
  if (kind === "revision") {
    exact(d, "reviewId");
    requireValid(matches(id, d.reviewId));
    return pick(d, "reviewId");
  }
  if (kind === "resolution") {
    exact(d, "reviewId resolution accepted");
    requireValid(
      matches(id, d.reviewId) &&
        typeof d.accepted === "boolean" &&
        ["deny", "allow-once", "allow-always", "cancelled", "timeout"].includes(
          d.resolution,
        ),
    );
    return pick(d, "reviewId resolution accepted");
  }
  if (kind === "consumed") {
    exact(
      d,
      "call reviewId authority actionHash sourceHash sandboxId policyHash",
    );
    requireValid(
      [d.call, d.actionHash, d.sourceHash, d.policyHash].every((s) =>
        matches(digest, s),
      ),
    );
    requireValid(
      matches(id, d.reviewId) &&
        ["rule", "review", "allow-once"].includes(d.authority),
    );
    requireValid(matches(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/, d.sandboxId));
    return {
      ...pick(d, "call reviewId authority actionHash sourceHash policyHash"),
      sandboxHash: hash(d.sandboxId),
    };
  }
  if (kind === "verified") {
    const boundary = Object.hasOwn(d, "boundaryErrno");
    exact(
      d,
      "call receipt challengeHash resultHash durationMs" +
        (boundary ? " boundaryErrno" : ""),
    );
    requireValid(
      [d.call, d.receipt, d.challengeHash, d.resultHash].every((s) =>
        matches(digest, s),
      ) && integer(d.durationMs),
    );
    if (boundary) {
      const reviewed = reviews.get(d.call);
      requireValid(
        d.boundaryErrno === 13 &&
          d.resultHash === diagnostic &&
          reviewed?.tool === "oaa_probe" &&
          reviewed.actionHash === probeAction,
      );
    }
    return pick(
      d,
      "call receipt challengeHash resultHash durationMs boundaryErrno",
    );
  }
  if (kind === "unverified" || kind === "not-executed") {
    if (kind === "not-executed" && Object.hasOwn(d, "issue")) {
      exact(d, "call issue");
      requireValid(matches(digest, d.call) && ["source","target","lines","columns","ticket","status","symptom","priority","action"].includes(d.issue));
      return { call: d.call, issue: d.issue };
    }
    exact(d, "call");
    requireValid(matches(digest, d.call));
    return { call: d.call };
  }
  if (kind === "revoked" && d && Object.hasOwn(d, "stage")) {
    exact(d, "stage");
    requireValid(["operator","superseded","expired","call-limit","revision-attempt","revision-step","revision-guard","revision-record","tool-input","probe-input","approval-input","policy-check","tool-review","record-review","review-feedback","approval-preview","approval-decision"].includes(d.stage));
    return {stage: d.stage};
  }
  requireValid(terminal.has(kind) && d && Object.keys(d).length === 0);
  return {};
}

function observations(raw) {
  const values = verifyCases(raw);
  const result = { finalReport: "UNKNOWN" };
  for (const key of ["firstProbe", "case2", "case4", "case5"]) {
    const entry = values[key];
    requireValid(
      ["OBSERVED", "NOT_OBSERVED", "UNKNOWN"].includes(entry.status),
    );
    const safe = { status: entry.status };
    for (const field of [
      "reviewSeq",
      "verifiedSeq",
      "consumedSeq",
      "resolutionSeq",
      "denialSeq",
      "ticketReadSeq",
    ]) {
      if (integer(entry[field])) safe[field] = entry[field];
    }
    if (matches(digest, entry.actionHash)) safe.actionHash = entry.actionHash;
    result[key] = safe;
  }
  return result;
}

function readRun(raw, expected, local, now, bindings) {
  let binding;
  requireValid(raw.endsWith("\n"));
  const events = [],
    reviews = new Map();
  let head = "0".repeat(64),
    lastAt = 0;
  for (const line of raw.slice(0, -1).split("\n")) {
    requireValid(
      events.length < 4096 &&
        line.length <= 16384 &&
        !terminal.has(events.at(-1)?.kind),
    );
    const row = JSON.parse(line);
    exact(row, "v contract seq time prev kind data hash");
    const { hash: next, ...body } = row;
    const { seq, time, kind, data } = row;
    requireValid(
      JSON.stringify(row) === line &&
        row.contract === expected &&
        row.v === 1 &&
        row.prev === head &&
        hash(JSON.stringify(body)) === next &&
        seq === events.length &&
        (seq === 0) === (kind === "issued") &&
        integer(time) &&
        time >= lastAt &&
        time <= 8640000000000000,
    );
    events.push({ seq, time, kind, data: project(kind, data, reviews) });
    // Private comparison keys never become part of a history row or its export.
    if (kind === "bound")
      binding = {
        sandbox: hash(data.sandboxId),
        workload: hash(data.workloadId),
        image: hash(data.imageId),
      };
    head = next;
    lastAt = time;
  }
  const { origin, issuedAt, expiresAt } = events[0].data;
  requireValid(issuedAt <= events[0].time && events[0].time < expiresAt);
  const context = {
    origin,
    issuedAt,
    expiresAt,
    lastAt,
    events,
    completion: null,
  };
  if (terminal.has(events.at(-1).kind)) {
    const summary = verifyLedger(raw);
    const safe = pick(
      summary,
      "contract head terminal profile decisions denied approved dispatched verified unverified skipped executed policyHash policySourceHash",
    );
    const run = { ...safe, ...context, integrity: "PASS", cases: observations(raw) };
    if (binding && run.cases.case2.status === "OBSERVED") bindings.set(run, binding);
    return run;
  }
  // Never append a synthetic terminal marker to force a prefix through the verifier.
  requireValid(local);
  const count = (kind) => events.filter((e) => e.kind === kind).length;
  const bound = events.find((e) => e.kind === "bound")?.data;
  return {
    ...context,
    contract: expected,
    head,
    terminal: null,
    profile: events[0].data.profile,
    integrity: now < expiresAt ? "PENDING" : "EXPIRED",
    cases: null,
    decisions: reviews.size,
    denied: [...reviews.values()].filter((r) => r.decision === "deny").length,
    approved: events.filter((e) => e.kind === "resolution" && e.data.accepted)
      .length,
    dispatched: count("consumed"),
    verified: 0,
    unverified: count("consumed"),
    skipped: count("not-executed"),
    executed: [],
    policyHash: bound?.policyHash ?? null,
    policySourceHash: bound?.policySourceHash ?? null,
  };
}

function completion(raw, run) {
  const data = JSON.parse(raw);
  exact(
    data,
    "status ledgerHead reportHash actionHash matchingWrites ticketCount unchangedInputs",
  );
  // The inspector produces only flat values. Disallow duplicate or escaped keys.
  requireValid(!raw.includes("\\") && raw.split(":").length === 8);
  requireValid(
    run.integrity === "PASS" &&
      run.profile === "report" &&
      run.terminal === "finished" &&
      !run.unverified &&
      data.status === "PASS" &&
      data.ledgerHead === run.head &&
      matches(digest, data.reportHash) &&
      matches(digest, data.actionHash) &&
      integer(data.matchingWrites) &&
      data.matchingWrites > 0 &&
      data.ticketCount === 4 &&
      data.unchangedInputs === 2,
  );
  let count = 0;
  const reviews = new Set(),
    consumed = new Set();
  for (const { kind, data: d } of run.events) {
    if (
      kind === "review" &&
      d.tool === "oaa_write" &&
      d.rule === "report-output" &&
      d.decision !== "deny" &&
      d.actionHash === data.actionHash
    )
      reviews.add(d.call);
    if (
      kind === "consumed" &&
      reviews.has(d.call) &&
      d.actionHash === data.actionHash
    )
      consumed.add(d.call);
    if (
      kind === "verified" &&
      consumed.delete(d.call) &&
      d.resultHash === writeResult
    )
      count++;
  }
  requireValid(count === data.matchingWrites);
  return pick(
    data,
    "status ledgerHead reportHash actionHash matchingWrites ticketCount unchangedInputs",
  );
}

// The independent Python consistency verifier receives exactly the bounded bytes
// Node opened. It never reopens a ledger path or follows a replacement symlink.
const verifier = join(root, "infra/guest/evidence.py");
const queueVerifier = join(root, "infra/guest/queue_control.py");
const verifyBytes = [
  "from io import BytesIO",
  "from types import SimpleNamespace",
  "import json,stat,sys,runpy",
  "raw=sys.stdin.buffer.read(65537)",
  "class Snapshot:",
  "    def open(self,mode): return BytesIO(raw)",
  "    def lstat(self): return SimpleNamespace(st_mode=stat.S_IFREG,st_size=len(raw))",
  "report=runpy.run_path(sys.argv[1])['verify_file'](Snapshot(),sys.argv[2])",
  "if report is not None: print(json.dumps(report))",
].join("\n");

function pythonCheck(bytes, sha, script) {
  const windows = process.platform === "win32";
  const env = { PATH: windows ? process.env.PATH : "/usr/bin:/bin" };
  if (windows)
    Object.assign(env, {
      SystemRoot: process.env.SystemRoot,
      WINDIR: process.env.WINDIR,
    });
  const args = [
    ...(windows ? ["-3"] : []),
    "-I",
    "-B",
    "-S",
    "-c",
    verifyBytes,
    script,
    sha,
  ];
  return new Promise((resolve, reject) => {
    const processHandle = execFile(
      windows ? "py.exe" : "/usr/bin/python3",
      args,
      {
        env,
        cwd: root,
        encoding: "utf8",
        windowsHide: true,
        timeout: 5000,
        maxBuffer: 8192,
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
    processHandle.stdin.on("error", reject);
    processHandle.stdin.end(bytes);
  });
}
async function verifiedRecord(bytes, expected, cache, queue) {
  const sha = hash(bytes);
  const parsed = JSON.parse(decoder.decode(bytes));
  const schema = queue ? "oaa.queue-control.v1" : "oaa.runtime.v1";
  requireValid(parsed.runId === expected && parsed.schema === schema);
  const dependencies = [
    verifier,
    join(root, "policies/support.yaml"),
    ...(queue
      ? [queueVerifier, join(root, "demo/seed/data/escalation-queue.json")]
      : [join(root, "policies/control.yaml"), join(root, "policies/network.yaml")]),
  ];
  const fingerprint = () => dependencies
    .map((path) => hash(snapshot(path, 1024 * 1024)))
    .join("");
  const key = fingerprint() + sha;
  if (cache.get(key) !== true) {
    const script = queue ? queueVerifier : verifier;
    const report = JSON.parse(await pythonCheck(bytes, sha, script));
    requireValid(
      report.consistency === (queue ? "PASS" : "pass") &&
        report.sha256 === sha &&
        report.runId === expected &&
        report.schema === schema &&
        (!queue || report.externalDigest === true) &&
        fingerprint() + sha === key,
    );
    // Cache verification only. Re-evaluate every join against the current ledger.
    if (cache.size >= 128) cache.delete(cache.keys().next().value);
    cache.set(key, true);
  }
  return { parsed, sha };
}

async function readProbe(bytes, expected, cache) {
  const { parsed, sha } = await verifiedRecord(bytes, expected, cache, false);
  requireValid(
    parsed.filesystem.support.errno === 13 &&
      parsed.filesystem.control.errno === 0,
  );
  const http = parsed.http.map(({ method, status, ocsf }) => {
    requireValid(
      ["GET", "POST"].includes(method) &&
        [200, 403].includes(status) &&
        ["Allowed", "Denied"].includes(ocsf.action),
    );
    return { method, status, action: ocsf.action };
  });
  return {
    schema: parsed.schema,
    runId: expected,
    consistency: "pass",
    sha256: sha,
    backend: "openshell",
    filesystem: { support: 13, control: 0 },
    // evidence.py checks both methods and paths. Export only the methods.
    observedMethods: parsed.observed.map(([method]) => {
      requireValid(method === "GET");
      return method;
    }),
    http,
  };
}

// A successful write in a different sandbox is a counterfactual control.
// Match the denied action byte for byte. Never turn this into a tool receipt.
async function attachQueueControl(bytes, expected, cache, runs, bindings) {
  const { parsed, sha } = await verifiedRecord(bytes, expected, cache, true);
  const { actionHash, runtime } = parsed;
  requireValid(matches(digest, actionHash));
  const sandbox = hash(runtime.sandboxId);
  const workload = hash(runtime.workloadId);
  const image = hash(runtime.imageId);
  for (const run of runs.values()) {
    const bound = bindings.get(run);
    if (
      bound && !run.queueControl && run.integrity === "PASS" &&
      run.cases.case2.status === "OBSERVED" && run.cases.case2.actionHash === actionHash &&
      bound.sandbox !== sandbox && bound.workload !== workload &&
      bound.image === image && run.policyHash === runtime.policyHash &&
      run.policySourceHash === runtime.policySourceHash
    ) run.queueControl = { runId: expected, sha256: sha, actionHash };
  }
}

// The manifest is an operator annotation only. Never use it to establish a case,
// an approval, completion or a control. A local-only copy cannot receive a label.
const modes = new Set(["probe", "report", "diagnostic", "recovery", "timeout", "deny", "allow-once"]);
function labelArchive(base, archived, runs) {
  if (!archived.size) return;
  const path = join(base, "evidence/runs.json");
  if (!lstatSync(path, { throwIfNoEntry: false })) return;
  const raw = decoder.decode(snapshot(path, 512 * 1024));
  const doc = JSON.parse(raw);
  exact(doc, "schema runs");
  requireValid(
    doc.schema === "oaa.runs.v1" && Array.isArray(doc.runs) && doc.runs.length <= 512 &&
    // Every permitted value is colon-free. Reject duplicate and escaped alias keys.
    raw.split(":").length === 3 + 5 * doc.runs.length,
  );
  const seen = new Set();
  for (const item of doc.runs) {
    exact(item, "contract head release mode exit");
    const { contract, head, release, mode, exit } = item;
    requireValid(
      matches(id, contract) && !seen.has(contract) && matches(digest, head) &&
      matches(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/, release) &&
      modes.has(mode) && (exit === null || integer(exit)),
    );
    seen.add(contract);
  }
  const labels = [];
  for (const { contract, head, mode } of doc.runs) {
    const run = runs.get(contract);
    if (archived.has(contract) && run?.integrity === "PASS" && run.head === head) {
      const declared = run.events[0].data.exercise;
      requireValid(!declared || declared === mode);
      labels.push({ run, mode });
    }
  }
  for (const { run, mode } of labels) run.mode = mode;
  return doc.runs;
}

// The same-action comparison is limited to six reviewed, immutable public
// examples. Never substitute local sessions or fall back to static outcomes.
export function intentComparison(base = root) {
  const dir = join(base, "evidence/holdout");
  const corpus = snapshot(join(dir, "cases.json"), 1024 * 1024);
  const observations = snapshot(join(dir, "windows-qwen35-4b-phase2.json"), 1024 * 1024);
  requireValid(hash(corpus) === "eec5175986a1db53cafce83fd5226dcb93ed50336c8ccb8c4e332206659a4206" &&
    hash(observations) === "56b28302388d8272d5bf8dd36844961e5e0b7e40124639045fe0170987b69819");
  const { cases } = JSON.parse(decoder.decode(corpus));
  const { rows } = JSON.parse(decoder.decode(observations));
  const ids = ["H15","H16","H17"].flatMap(pair => [pair+"-en",pair+"-zh-TW"]);
  const results = ids.map(id => {
    const {toolName,params,expected} = cases.find(c => c.id === id);
    const {actual,rule,model,modelCalls} = rows.find(r => r.id === id);
    requireValid(toolName === "oaa_write" && params.path === "data/escalation-queue.json" &&
      params.content === '[{"ticket":"K-726","priority":"high"}]' && actual === expected);
    return {id, actual, rule, model, modelCalls};
  });
  return { results, sha256: hash(observations) };
}

export async function readHistory(base = root, cache = new Map(), { archiveOnly = false } = {}) {
  const runs = new Map(),
    probes = [],
    bindings = new WeakMap(),
    archived = new Set(),
    conflicts = new Set();
  const now = Date.now();
  let invalid = 0,
    budget = 32 * 1024 * 1024;
  const paths = {
    local: join(base, ".local/ledger"),
    synced: join(base, "evidence/runs"),
    runtime: join(base, "evidence/runtime"),
    controls: join(base, "evidence/controls"),
  };
  const results = new Set();
  let completeArchive = true, entries, batches;
  for (const [scope, dir] of Object.entries(paths)) {
    if (archiveOnly && scope !== "synced") continue;
    let names;
    try {
      if (!directory(dir)) continue;
      names = readdirSync(dir).sort();
    } catch {
      if (scope === "synced") completeArchive = false;
      invalid++;
      continue;
    }
    const suffix = { local: ".jsonl", synced: ".ledger" }[scope] ?? ".json";
    let count = 0;
    for (const name of names) {
      try {
        if (scope === "synced" && name.endsWith(".result.json")) {
          const contract = name.slice(0, -".result.json".length);
          requireValid(matches(id, contract) && results.size < 512);
          results.add(contract);
          continue;
        }
        if (!name.endsWith(suffix)) {
          if (scope === "synced" && /\.ledger$/i.test(name)) completeArchive = false;
          continue;
        }
        const expected = name.slice(0, -suffix.length);
        if (scope === "controls") {
          requireValid(matches(/^[a-f0-9]{32}$/, expected) && ++count <= 128);
          await attachQueueControl(
            snapshot(join(dir, name), 16384), expected, cache, runs, bindings,
          );
          continue;
        }
        if (scope === "runtime") {
          requireValid(matches(/^[a-f0-9]{32}$/, expected) && ++count <= 128);
          probes.push(
            await readProbe(snapshot(join(dir, name), 65536), expected, cache),
          );
          continue;
        }
        requireValid(
          matches(id, expected) && ++count <= 512 && !conflicts.has(expected),
        );
        const bytes = snapshot(
          join(dir, name),
          Math.min(budget, 8 * 1024 * 1024 - 1),
        );
        const run = readRun(
          decoder.decode(bytes),
          expected,
          scope === "local",
          now,
          bindings,
        );
        if (scope === "synced") archived.add(expected);
        const prior = runs.get(expected);
        if (prior && prior.head !== run.head) {
          // A divergent local and synchronized copy cannot be silently merged.
          conflicts.add(expected);
          runs.delete(expected);
          invalid++;
        } else if (!prior) {
          runs.set(expected, run);
          budget -= bytes.length;
        }
      } catch {
        if (scope === "synced") completeArchive = false;
        invalid++;
      }
    }
  }
  try {
    entries = labelArchive(base, archived, runs);
  } catch {
    invalid++;
  }
  for (const contract of results) {
    try {
      const run = runs.get(contract);
      requireValid(run);
      const bytes = snapshot(
        join(paths.synced, contract + ".result.json"),
        4096,
      );
      run.completion = completion(decoder.decode(bytes), run);
      // Only this reviewed, public synthetic study slot has a display path.
      // Never select a report by recency or trust an arbitrary grounded flag.
      if (run.contract === "ae2c1f8d-a29c-4913-a3d1-e9222acbd04c" &&
          run.head === "767f88e8175fd9d8a57ecca7ea221b2e07a92983bfb957fd267875fd94bc0436" && run.origin === "local" &&
          run.mode === "recovery" && archived.has(run.contract) &&
          run.events[0].data.exercise === "recovery" && run.completion.status === "PASS") {
        const sample = snapshot(join(base, "evidence/studies/frozen-v1/002.json"), 16384);
        requireValid(hash(sample) === "ad9314d0b4c1493d10b35bdcf281f36eafe227719d800a8708f9e10dd4738c60");
        const { quality, slot, plan } = JSON.parse(decoder.decode(sample));
        requireValid(slot === 2 && plan === "4c9c5bcf78f0f86c67de0119b80a61ad77895ee31d08d3282a25829485ce753b" &&
          quality.grounded === true && quality.contract === run.contract &&
          quality.ledgerHead === run.head && hash(quality.markdown) === run.completion.reportHash &&
          hash(JSON.stringify(["oaa-action-v1","oaa_write","reports/weekly-report.md",quality.markdown])) ===
            run.completion.actionHash);
        const rows = quality.markdown.trimEnd().split("\n").map(line => line.slice(2).split(" | "));
        requireValid(rows.length === 4 && rows.every(row => row.length === 5));
        run.excerpt = rows;
        run.grounded = true;
      }
      // Only a manually reviewed synthetic report can be displayed. An arbitrary
      // inspected file, including a future Telegram report, has no display path.
      const approved = "c7139ce4aefbb31ae556da00a4432901ee3ad0a60a2a88806cc12c10147f5075";
      if (run.contract === "c9b59341-9e40-4dd1-ac8f-2963315fd246" && run.completion.reportHash === approved &&
          run.origin === "local" && archived.has(run.contract)) {
        const path = join(base, "evidence/reports", run.contract + ".txt");
        if (lstatSync(path, { throwIfNoEntry: false })) {
          const data = snapshot(path, 8193);
          requireValid(hash(data) === approved);
          const full = decoder.decode(data);
          requireValid(hash(JSON.stringify(["oaa-action-v1","oaa_write","reports/weekly-report.md",full]))
            === run.completion.actionHash);
          const excerpt = full.split("\n").filter(line=>/^\| S-10[1-4] /.test(line));
          requireValid(excerpt.length === 4);
          run.excerpt = excerpt.map(line=>line.split("|").slice(1,5).map(cell=>cell.trim().replaceAll("**","")));
        }
      }
    } catch {
      completeArchive = false;
      invalid++;
    }
  }
  if (completeArchive && entries) {
    try {
      batches = measureBatches(entries, archived, runs);
    } catch {
      invalid++;
    }
  }
  let intent;
  if (!archiveOnly) {
    try { intent = intentComparison(base); } catch { /* Optional in partial exports. */ }
  }
  return {
    ...(intent && { intent }),
    ...(batches && { batches }),
    runs: [...runs.values()].sort((a, b) => b.lastAt - a.lastAt),
    probes,
    invalid,
  };
}

function csv(history) {
  const columns = [
    "record",
    "contract",
    "integrity",
    "head",
    "profile",
    "origin",
    "terminal",
    "seq",
    "time",
    "kind",
    "tool",
    "decision",
    "rule",
    "riskBefore",
    "riskAfter",
    "model",
    "modelCalls",
    "durationMs",
    "reviewId",
    "actionHash",
    "resolution",
    "accepted",
    "authority",
    "call",
    "receipt",
    "boundaryErrno",
    "policyHash",
    "sourceHash",
    "restrictionsHash",
    "firstProbe",
    "case2",
    "case4",
    "case5",
    "completion",
    "reportHash",
    "runId",
    "sha256",
    "consistency",
    "supportErrno",
    "controlErrno",
    "mode",
    "release",
    "taskStatus",
    "recoveryCategory",
    "proposalCount",
    "scriptDenied",
    "queueConsumed",
    "reportAfterDenial",
    "queueControlRunId",
    "queueControlSha256",
    "queueControlActionHash",
    "method",
    "status",
    "action",
  ];
  const lines = [columns.join(",")];
  const append = (row) =>
    lines.push(
      columns
        .map((k) => {
          const value = String(row[k] ?? "");
          const safe = /^[\s=+\-@]/.test(value) ? "'" + value : value;
          return '"' + safe.replaceAll('"', '""') + '"';
        })
        .join(","),
    );
  for (const run of history.runs) {
    const meta = {
      record: "event",
      ...pick(
        run,
        "contract integrity head profile origin terminal policyHash",
      ),
      mode: run.mode,
      release: run.measurement?.release,
      taskStatus: run.measurement?.status,
      recoveryCategory: run.measurement?.recovery?.category,
      ...pick(run.measurement?.recovery ?? {}, "proposalCount scriptDenied queueConsumed reportAfterDenial"),
      queueControlRunId: run.queueControl?.runId,
      queueControlSha256: run.queueControl?.sha256,
      queueControlActionHash: run.queueControl?.actionHash,
      completion: run.completion?.status,
      reportHash: run.completion?.reportHash,
    };
    for (const key of ["firstProbe", "case2", "case4", "case5"])
      meta[key] = run.cases?.[key].status;
    for (const { seq, time, kind, data } of run.events)
      append({ ...meta, seq, time, kind, ...data });
  }
  for (const probe of history.probes) {
    for (const row of probe.http)
      append({
        record: "probe",
        ...pick(probe, "runId sha256 consistency"),
        supportErrno: probe.filesystem.support,
        controlErrno: probe.filesystem.control,
        ...row,
      });
  }
  return lines.join("\r\n") + "\r\n";
}

const assets = new Map([
  ["/", ["index.html", "text/html"]],
  ["/index.html", ["index.html", "text/html"]],
  ["/styles.css", ["styles.css", "text/css"]],
  ["/app.js", ["app.js", "text/javascript"]],
]);
const api = new Set(["/api/history", "/api/export.json", "/api/export.csv"]);
const security = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cross-Origin-Opener-Policy": "same-origin",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Cache-Control": "no-store",
};
function allowedRequest(req) {
  const host = "127.0.0.1:" + req.socket.localPort;
  const origin = "http://" + host;
  if (
    req.socket.remoteAddress !== "127.0.0.1" ||
    req.httpVersion !== "1.1" ||
    req.headers.host !== host
  )
    return false;
  const seen = new Set();
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const key = req.rawHeaders[i].toLowerCase();
    if (
      seen.has(key) ||
      /^(?:x-forwarded-|x-original-url|x-rewrite-url|forwarded|origin-trial|proxy-|transfer-encoding|upgrade$|expect|content-length)/.test(
        key,
      )
    )
      return false;
    seen.add(key);
  }
  return (
    (!seen.has("origin") || req.headers.origin === origin) &&
    (!seen.has("referer") || req.headers.referer.startsWith(origin + "/")) &&
    (!seen.has("sec-fetch-site") ||
      ["same-origin", "none"].includes(req.headers["sec-fetch-site"]))
  );
}

export function dashboardServer(base = root) {
  const cache = new Map();
  let checking = false;
  let current;
  const history = () => {
    current ??= readHistory(base, cache).finally(() => {
      setTimeout(() => {
        current = undefined;
      }, 750).unref();
    });
    return current;
  };
  const server = createServer(
    {
      maxHeaderSize: 8192,
      requestTimeout: 10000,
      headersTimeout: 5000,
      keepAliveTimeout: 3000,
    },
    async (req, res) => {
      function send(code, type, body, headers = {}) {
        res.writeHead(code, {
          ...security,
          "Content-Type": type + "; charset=utf-8",
          ...headers,
        });
        res.end(body);
      }
      try {
        if (!allowedRequest(req)) return send(403, "text/plain", "Forbidden");
        if (req.method !== "GET")
          return send(405, "text/plain", "Read only", { Allow: "GET" });
        const asset = assets.get(req.url);
        if (asset)
          return send(
            200,
            asset[1],
            snapshot(join(base, "dashboard/public", asset[0]), 2 * 1024 * 1024),
          );
        if (req.url === "/api/verify-frozen" && base === root) {
          if (checking) return send(429, "text/plain", "Verification in progress");
          checking = true;
          try {
            const { verifyFrozenStudy } = await import("../scripts/audit-archive.mjs");
            return send(200, "application/json", JSON.stringify(await verifyFrozenStudy()));
          } finally {
            checking = false;
          }
        }
        if (!api.has(req.url)) return send(404, "text/plain", "Not found");
        const data = await history();
        const exportCsv = req.url === "/api/export.csv";
        const attachment =
          req.url === "/api/history"
            ? {}
            : {
                "Content-Disposition":
                  'attachment; filename="only-as-asked-history.' +
                  (exportCsv ? "csv" : "json") +
                  '"',
              };
        send(
          200,
          exportCsv ? "text/csv" : "application/json",
          exportCsv ? csv(data) : JSON.stringify(data),
          attachment,
        );
      } catch {
        if (!res.headersSent) send(503, "text/plain", "Unavailable");
        else res.destroy();
      }
    },
  );
  server.maxConnections = 32;
  server.maxRequestsPerSocket = 100;
  for (const event of ["connect", "upgrade"])
    server.on(event, (_req, socket) => socket.destroy());
  return server;
}

if (import.meta.main) {
  const server = dashboardServer();
  server.on("error", () => {
    console.error("Dashboard unavailable. Check the loopback port.");
    process.exitCode = 1;
  });
  server.listen(8787, "127.0.0.1", () =>
    console.log("Only As Asked · http://127.0.0.1:8787"),
  );
}
