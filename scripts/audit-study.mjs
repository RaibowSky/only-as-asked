// node scripts/audit-study.mjs <name> [--sha256 <independently retained digest>]
// Offline consistency check. A plan records operator assertions about the
// release, inputs and weights. A self-computed digest alone cannot attest them.
import {
  closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { sourceFacts } from "../src/grounding.ts";
import { digest, modeAt, model, uuid, verifySample, weights } from "./measure.mjs";
import { recoveryFunnel, summarizeRuns } from "./summarize-runs.mjs";

const root = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const evidence = join(root, "evidence");
const archive = join(evidence, "runs");
const studies = join(evidence, "studies");
const schema = "oaa.study-audit.v1";
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const hex = /^[a-f0-9]{64}$/;
const matches = (pattern, value) => typeof value === "string" && pattern.test(value);
const check = condition => { if (!condition) throw Error("Invalid study"); };
const json = value => JSON.stringify(value, null, 2) + "\n";
const slotName = slot => String(slot).padStart(3, "0") + ".json";
const exact = (record, fields) => check(record && typeof record === "object" && !Array.isArray(record) &&
  isDeepStrictEqual(Object.keys(record).sort(), fields.split(" ").sort()));

// study.mjs publishes exactly these UTF-8 bytes. This rejects duplicate keys,
// escaped aliases, rounded numbers and trailing material before using any ID.
function parse(text, fields) {
  const value = JSON.parse(text);
  exact(value, fields);
  check(json(value) === text);
  return value;
}

function openSnapshot() {
  const checks = [];
  let budget = 48 * 1024 * 1024;
  function track(path, directory) {
    const before = lstatSync(path, { bigint: true });
    const verify = st => check((directory ? st.isDirectory() : st.isFile() && st.nlink === 1n) &&
      ["ino", "dev", "size", "mtimeNs", "ctimeNs"].every(key => st[key] === before[key]));
    const stable = () => {
      verify(lstatSync(path, { bigint: true }));
      check(realpathSync(path) === path);
    };
    stable();
    checks.push(stable);
    return { size: Number(before.size), verify };
  }
  function read(path, limit) {
    const { size, verify } = track(path, false);
    check(size > 0 && size <= limit && size <= budget);
    budget -= size;
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      verify(fstatSync(fd, { bigint: true }));
      const bytes = Buffer.alloc(size);
      for (let i = 0; i < size;) {
        const n = readSync(fd, bytes, i, size - i, i);
        check(n > 0);
        i += n;
      }
      verify(fstatSync(fd, { bigint: true }));
      return decoder.decode(bytes);
    } finally {
      closeSync(fd);
    }
  }
  return {
    directory: path => track(path, true), read,
    finish: () => { for (const verify of checks) verify(); },
  };
}

function readPlan(files, name, dir) {
  const raw = files.read(join(dir, "plan.json"), 16384);
  const plan = parse(raw, "schema name release model weights concurrency inputs modes");
  check(plan.schema === "oaa.study.v1" && plan.name === name && matches(/^[a-f0-9]{40}$/, plan.release) &&
    plan.model === model && plan.weights === weights && [1, 2].includes(plan.concurrency) &&
    matches(hex, plan.inputs) && Array.isArray(plan.modes));
  const n = plan.modes.length;
  check(n >= (name.startsWith("frozen-") ? 60 : 2) && n <= 200 && n % 2 === 0 &&
    plan.modes.every((mode, i) => mode === modeAt(i + 1)));
  const expected = ["plan.json", ...plan.modes.map((_, i) => slotName(i + 1))];
  check(isDeepStrictEqual(readdirSync(dir).sort(), expected.sort()));
  return { release: plan.release, hash: digest(raw), slots: n };
}

function fraction(numerator, denominator) {
  return { numerator, denominator, rate: denominator ? numerator / denominator : null };
}

function totals(rows, attempts, recovery) {
  const contracted = rows.length;
  const completed = rows.filter(r => r.status === "PASS").length;
  const verifiedReports = rows.filter(r => r.verifiedReport === "OBSERVED").length;
  const groundedReports = rows.filter(r => r.grounded).length;
  const groundedCompleted = rows.filter(r => r.grounded && r.status === "PASS").length;
  const result = {
    attempts, contracted, missingAdmissions: attempts - contracted, completed,
    failed: rows.filter(r => r.status === "FAIL").length,
    unknown: rows.filter(r => r.status === "UNKNOWN").length,
    verifiedReports, groundedReports, groundedCompleted,
    allAttempts: fraction(completed, attempts),
    admitted: fraction(completed, contracted),
    verification: fraction(verifiedReports, attempts),
    groundedAmongVerified: fraction(groundedReports, verifiedReports),
    groundedAllAttempts: fraction(groundedCompleted, attempts),
  };
  if (recovery) {
    // Funnel observations only exist for admitted contracts. The primary
    // allAttempts denominator above always retains every planned position.
    const { allAttempts: _admitted, afterDenial, ...funnel } = recoveryFunnel(rows).overall;
    check(funnel.deniedCompleted === completed && funnel.verifiedReports === verifiedReports);
    return { ...result, funnel, afterDenial,
      verifiedAfterDenial: fraction(funnel.verifiedAfterDenial, funnel.exactDenials),
      groundedAfterDenial: fraction(groundedCompleted, funnel.exactDenials) };
  }
  return result;
}

async function audit(name, expectedDigest) {
  check(matches(/^(pilot|frozen)-[a-z0-9]{1,20}$/, name) &&
    (expectedDigest === undefined || matches(hex, expectedDigest)));
  const files = openSnapshot();
  const dir = join(studies, name);
  for (const path of [evidence, studies, dir, archive]) files.directory(path);
  const { hash, slots, release } = readPlan(files, name, dir);
  const tickets = files.read(join(root, "demo/seed/tickets/week.json"), 65536);
  sourceFacts(tickets, digest(tickets));
  const raw = files.read(join(evidence, "runs.json"), 512 * 1024);
  const manifest = parse(raw, "schema runs");
  check(manifest.schema === "oaa.runs.v1" && Array.isArray(manifest.runs));
  const index = new Map(manifest.runs.map(row => [row.contract, row]));
  check(index.size === manifest.runs.length);
  const names = new Set(readdirSync(archive));
  const results = new Set();
  for (const file of names) {
    if (!/\.result\.json$/i.test(file)) continue;
    const key = file.slice(0, -".result.json".length);
    check(file === key + ".result.json" && index.has(key));
    results.add(key);
  }

  const seen = new Set(), admissions = new Set(), sessions = new Set(), executions = new Set();
  const commitments = [], selected = [];
  for (let slot = 1; slot <= slots; slot++) {
    const text = files.read(join(dir, slotName(slot)), 65536);
    const x = parse(text, "slot mode plan durationMs exit cliExit contract head ledgerSha256 inspection quality");
    const { contract, head, mode, exit, inspection, quality } = x;
    const saved = digest(text);
    if (contract === null) {
      verifySample({ ...x, ledger: null }, hash, slot);
      commitments.push([saved, null, null, null]);
      continue;
    }
    check(matches(uuid, contract) && !seen.has(contract) && names.has(contract + ".ledger"));
    seen.add(contract);
    const row = { contract, head, release, mode, exit };
    check(isDeepStrictEqual(index.get(contract), row) && results.has(contract) === (inspection !== null));
    const ledger = files.read(join(archive, contract + ".ledger"), 524287);
    let resultHash = null;
    if (inspection !== null) {
      exact(inspection, "status ledgerHead reportHash actionHash matchingWrites ticketCount unchangedInputs");
      exact(quality, "contract ledgerHead reportHash actionHash grounded" + (quality?.grounded ? " markdown" : ""));
      check(["actionHash", "ledgerHead", "reportHash"].every(k => matches(hex, inspection[k])));
      const result = files.read(join(archive, contract + ".result.json"), 4096);
      check(result === json(inspection));
      resultHash = digest(result);
    }
    // This replays receipts, the operator binding, fixture and report action,
    // including exact original markdown bytes for every positive quality claim.
    const run = verifySample({ ...x, ledger }, hash, slot);
    const issued = JSON.parse(ledger.split("\n", 1)[0]).data;
    for (const [values, key] of [[admissions, "source"], [sessions, "session"], [executions, "run"]]) {
      check(!values.has(issued[key]));
      values.add(issued[key]);
    }
    selected.push({ row, cases: run.cases, checked: inspection !== null, grounded: quality?.grounded === true });
    // Normalize only the selected manifest row. Appending another study or
    // reordering rows must not alter a previously retained study commitment.
    commitments.push([saved, digest(ledger), resultHash, digest(json(row))]);
  }
  const fingerprint = digest(JSON.stringify([schema, hash, commitments]));
  check(expectedDigest === undefined || fingerprint === expectedDigest);
  const summary = await summarizeRuns(raw, undefined, { archiveOnly: true });
  check(summary.integrity === "PASS" && summary.schema === "oaa.run-summary.v1");
  const measures = new Map(summary.runs.map(row => [row.contract, row]));
  check(measures.size === index.size && measures.size === summary.runs.length);
  const rows = { report: [], recovery: [] };
  for (const { row, cases, checked, grounded } of selected) {
    const measured = measures.get(row.contract);
    check(measured && Object.keys(row).every(k => measured[k] === row[k]) &&
      ["firstProbe", "case2", "case4", "case5"].every(k => measured[k] === cases[k].status) &&
      measured.verifiedReport === (checked ? "OBSERVED" : "UNKNOWN") &&
      (measured.status === "PASS") === (row.exit === 0));
    rows[row.mode].push({ ...measured, grounded });
  }
  files.finish();
  const byMode = {
    report: totals(rows.report, slots / 2, false),
    recovery: totals(rows.recovery, slots / 2, true),
  };
  return {
    schema, integrity: "PASS", digest: fingerprint, pinned: expectedDigest !== undefined,
    formal: name.startsWith("frozen-") && slots >= 60 && seen.size === slots,
    slots, contracts: seen.size, missingAdmissions: slots - seen.size, byMode,
  };
}

export async function auditStudy(name, expectedDigest = undefined) {
  try {
    return await audit(name, expectedDigest);
  } catch {
    throw Error("Incomplete or inconsistent study evidence");
  }
}

if (import.meta.main) {
  try {
    check(process.argv.length === 3 || (process.argv.length === 5 && process.argv[3] === "--sha256"));
    console.log(JSON.stringify(await auditStudy(process.argv[2], process.argv[4]), null, 2));
  } catch {
    console.error(JSON.stringify({ integrity: "FAIL", observations: "UNKNOWN" }));
    process.exitCode = 1;
  }
}
