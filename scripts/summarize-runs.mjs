// node scripts/summarize-runs.mjs <manifest.json> [--draft <controls-approval.json>]
// The operator supplies mode, release and process exit. The ledger independently
// binds contract, head and events. No VM connection or model request is needed.
import { createHash } from "node:crypto";
import {
  closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync, realpathSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readHistory } from "../dashboard/server.mjs";
import { verifyLedger } from "./verify.ts";
import { withDraftReceipt } from "./draft-receipt.ts";
import { recoveryFunnel } from "./recovery-funnel.mjs";
import { measureEntry } from "../dashboard/measure.mjs";
export { recoveryFunnel };

const root = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const archive = join(root, "evidence/runs");
const modes = ["probe", "report", "diagnostic", "recovery", "timeout", "deny", "allow-once"];
const id = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const digest = /^[a-f0-9]{64}$/;
const revision = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const sha = value => createHash("sha256").update(value).digest("hex");
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const check = ok => { if (!ok) throw Error("Incomplete or inconsistent run evidence"); };
const exact = (value, keys) => check(
  value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)),
);
const matches = (re, text) => typeof text === "string" && re.test(text);

// Bound inputs and reject aliases or changes while reading. Never let a local
// .jsonl substitute for a missing, malformed or different synchronized ledger.
function snapshot(path, limit) {
  const before = lstatSync(path, { bigint: true });
  const same = value => value.isFile() && value.nlink === 1n &&
    ["ino", "dev", "size", "mtimeNs", "ctimeNs"].every(k => value[k] === before[k]);
  check(same(before) && before.size > 0n && before.size <= limit && realpathSync(path) === path);
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    check(same(fstatSync(fd, { bigint: true })));
    const bytes = Buffer.alloc(Number(before.size));
    for (let pos = 0; pos < bytes.length;) {
      const n = readSync(fd, bytes, pos, bytes.length - pos, pos);
      check(n > 0);
      pos += n;
    }
    check(same(fstatSync(fd, { bigint: true })) && same(lstatSync(path, { bigint: true })));
    return bytes;
  } finally {
    closeSync(fd);
  }
}

function parse(raw) {
  const doc = JSON.parse(raw);
  exact(doc, ["schema", "runs"]);
  check(doc.schema === "oaa.runs.v1" && Array.isArray(doc.runs) && doc.runs.length <= 512);
  // All approved keys and string values are colon-free. Counting field separators
  // also catches duplicate keys, including escaped aliases lost by JSON.parse.
  check(raw.split(":").length === 3 + 5 * doc.runs.length);
  const ids = new Set();
  for (const row of doc.runs) {
    exact(row, ["contract", "head", "release", "mode", "exit"]);
    const { contract, head, release, mode, exit } = row;
    check(matches(id, contract) && !ids.has(contract) && matches(digest, head) &&
      matches(revision, release) && modes.includes(mode) &&
      (exit === null || (Number.isSafeInteger(exit) && exit >= 0)));
    ids.add(contract);
  }
  return doc.runs;
}

function inventory(entries) {
  check(lstatSync(archive).isDirectory() && realpathSync(archive) === archive);
  const files = new Set(readdirSync(archive).filter(name => /\.ledger$/i.test(name)));
  check(files.size === entries.length && entries.every(e => files.has(e.contract + ".ledger")));
}

function latency(values) {
  const n = values.length;
  if (!n) return { count: 0, median: null, p95: null };
  values.sort((a, b) => a - b);
  const middle = Math.floor(n / 2);
  return {
    count: n,
    median: n % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2,
    p95: values[Math.ceil(0.95 * n) - 1],
  };
}

function totals(rows) {
  const count = status => rows.filter(r => r.status === status).length;
  return {
    attempts: rows.length, completed: count("PASS"), failed: count("FAIL"), unknown: count("UNKNOWN"),
    elapsedMs: latency(rows.map(r => r.elapsedMs)),
    reviewMs: latency(rows.flatMap(r => r.reviewMs)),
    modelReviewMs: latency(rows.flatMap(r => r.modelReviewMs)),
    modelCalls: rows.reduce((sum, r) => sum + r.modelCalls, 0),
  };
}

export async function summarizeRuns(raw, draftRaw = undefined, { archiveOnly = false } = {}) {
  const entries = parse(raw);
  inventory(entries);
  const tickets = sha(snapshot(join(root, "demo/seed/tickets/week.json"), 1024 * 1024));
  // History may also contain local-only sessions and unrelated runtime checks.
  // Neither their count nor their observations are part of this denominator.
  const history = await readHistory(undefined, undefined, { archiveOnly });
  const index = new Map(history.runs.map(r => [r.contract, r]));
  let budget = 32 * 1024 * 1024;
  const approvalLedgers = new Map();
  const measured = entries.map(entry => {
    const run = index.get(entry.contract);
    check(run?.integrity === "PASS" && run.head === entry.head);
    const bytes = snapshot(join(archive, entry.contract + ".ledger"), Math.min(budget, 8 * 1024 * 1024 - 1));
    budget -= bytes.length;
    const ledger = decoder.decode(bytes);
    const verified = verifyLedger(ledger, entry.head);
    if (draftRaw !== undefined && entry.mode === "allow-once" && entry.exit === 0)
      approvalLedgers.set(entry.contract, ledger);
    check(verified.contract === entry.contract && verified.head === run.head);
    return measureEntry(entry, run, tickets);
  });
  inventory(entries);
  const runs = withDraftReceipt(measured, draftRaw, approvalLedgers);
  const byMode = Object.fromEntries(modes.map(mode => [mode, totals(runs.filter(r => r.mode === mode))]));
  return { schema: "oaa.run-summary.v1", integrity: "PASS", byMode, runs, recoveryFunnel: recoveryFunnel(runs) };
}

if (import.meta.main) {
  try {
    check(process.argv.length === 3 || (process.argv.length === 5 && process.argv[3] === "--draft"));
    const raw = decoder.decode(snapshot(resolve(process.argv[2]), 512 * 1024));
    const draftRaw = process.argv.length === 5 ? decoder.decode(snapshot(resolve(process.argv[4]), 2048)) : undefined;
    console.log(JSON.stringify(await summarizeRuns(raw, draftRaw), null, 2));
  } catch {
    console.error(JSON.stringify({ integrity: "FAIL", observations: "UNKNOWN" }));
    process.exitCode = 1;
  }
}
