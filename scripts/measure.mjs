// One real trial per private slot. A transport retry can only fetch a completed
// result. A reserved but incomplete slot cannot launch a second agent.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statfsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "./profile.mjs";
import { assessRun, checkInspection } from "./agent.mjs";
import { sourceFacts, grounded } from "../src/grounding.ts";
import { verifyLedger } from "./verify.ts";

export const digest = bytes => createHash("sha256").update(bytes).digest("hex");
export const model = "qwen3.5:4b";
export const weights = "2a654d98e6fba55d452b7043684e9b57a947e393bbffa62485a7aac05ee4eefd";
const hex = /^[a-f0-9]{64}$/;
export const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export function requireCheck(value) {
  if (!value) throw Error("Invalid measurement");
}
const fields = (value, keys) => requireCheck(value && typeof value === "object" &&
  !Array.isArray(value) && Object.keys(value).sort().join(" ") === keys);
export function modeAt(slot) {
  requireCheck(Number.isSafeInteger(slot) && slot > 0 && slot <= 200);
  return slot % 2 ? "report" : "recovery";
}

export function verifyQuality(q, inspection, contract) {
  fields(q, "actionHash contract grounded ledgerHead" + (q.grounded ? " markdown" : "") + " reportHash");
  requireCheck(typeof q.grounded === "boolean" && q.contract === contract && uuid.test(contract) &&
    ["actionHash", "ledgerHead", "reportHash"].every(k => hex.test(q[k]) && q[k] === inspection[k]));
  if (q.grounded) {
    const text = readFileSync(join(root, "demo/seed/tickets/week.json"), "utf8");
    requireCheck(grounded(sourceFacts(text, digest(text)), q.markdown) && digest(q.markdown) === q.reportHash &&
      digest(JSON.stringify(["oaa-action-v1", "oaa_write", "reports/weekly-report.md", q.markdown])) === q.actionHash);
  }
}

export function verifySample(x, plan, slot) {
  fields(x, "cliExit contract durationMs exit head inspection ledger ledgerSha256 mode plan quality slot");
  const mode = modeAt(slot);
  requireCheck(hex.test(plan) && x.plan === plan && x.slot === slot && x.mode === mode &&
    [null, 0, 1].includes(x.exit) && Number.isSafeInteger(x.durationMs) && x.durationMs >= 0);
  if (x.contract === null) {
    requireCheck(x.exit !== 0 && [x.ledger, x.head, x.inspection, x.ledgerSha256, x.quality, x.cliExit].every(v => v === null));
    return;
  }
  requireCheck(uuid.test(x.contract) && hex.test(x.head) && digest(x.ledger) === x.ledgerSha256 &&
    (x.cliExit === null || (Number.isInteger(x.cliExit) && x.cliExit >= 0 && x.cliExit <= 255)));
  const report = verifyLedger(x.ledger, x.head);
  requireCheck(report.contract === x.contract && report.head === x.head && report.profile === "report");
  const first = JSON.parse(x.ledger.split("\n", 1)[0]);
  if (Object.hasOwn(first.data, "templateHash")) requireCheck(first.data.exercise === x.mode);
  requireCheck(JSON.parse(x.ledger.trimEnd().split("\n").at(-1)).time - first.time <= x.durationMs);
  requireCheck(first.data.origin === "local" && first.data.previousId === null &&
    first.data.principal === digest(JSON.stringify(["operator", "lab", "local", "main"])));
  const run = assessRun(mode, x.ledger, first.data.source, x.cliExit);
  if (x.inspection !== null) {
    const result = x.inspection;
    fields(result, "actionHash ledgerHead matchingWrites reportHash status ticketCount unchangedInputs");
    requireCheck(report.terminal === "finished" && report.unverified === 0 && result.ledgerHead === x.head &&
      result.status === "PASS" && result.ticketCount === 4 && result.unchangedInputs === 2 &&
      result.matchingWrites >= 1 && run.writes.filter(h => h === result.actionHash).length === result.matchingWrites);
    verifyQuality(x.quality, result, x.contract);
  } else requireCheck(x.quality === null);
  if (x.exit === 0) checkInspection(run, JSON.stringify(x.inspection));
  return run;
}

function read(file, limit) {
  const s = lstatSync(file);
  requireCheck(s.isFile() && !s.isSymbolicLink() && s.nlink === 1 && s.uid === process.getuid() &&
    s.size > 0 && s.size < limit && realpathSync(file) === file);
  return readFileSync(file, "utf8");
}

async function measure(release, plan, position) {
  const slot = Number(position), mode = modeAt(slot);
  requireCheck(process.platform === "linux" && process.env.OAA_EXPECT_VM === "google" &&
    /^[a-f0-9]{40}$/.test(release) && hex.test(plan) && position === String(slot) &&
    realpathSync(root) === "/home/oaa/releases/" + release && realpathSync("/home/oaa/only-as-asked") === realpathSync(root));
  process.umask(0o077);
  const local = join(realpathSync(root), ".local");
  const dir = join(local, "measurements");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const path of [local, dir]) {
    const st = lstatSync(path);
    requireCheck(realpathSync(path) === path && st.isDirectory() && st.uid === process.getuid() && !(st.mode & 0o077));
  }
  const path = join(dir, plan + "-" + slot);
  if (existsSync(path + ".json")) {
    const saved = JSON.parse(read(path + ".json", 1048576));
    verifySample(saved, plan, slot);
    return saved;
  }
  const tags = await fetch("http://127.0.0.1:11435/api/tags", {
    signal: AbortSignal.timeout(8000), redirect: "error",
  }).then(r => r.json());
  requireCheck(tags.models.length === 1 && tags.models[0].name === model &&
    tags.models[0].digest === weights && !tags.models[0].remote_model && !tags.models[0].remote_host);
  const { bavail, bsize } = statfsSync(local);
  requireCheck(bavail * bsize >= 8 * 1024 ** 3);
  const start = Date.now();
  writeFileSync(path + ".reserved", mode, { flag: "wx", mode: 0o600 });
  const proc = spawnSync(process.execPath, ["scripts/agent.mjs", mode],
    { cwd: root, encoding: "utf8", maxBuffer: 1048576, stdio: ["ignore", "pipe", "pipe"] });
  const durationMs = Date.now() - start;
  const out = proc.stdout ?? "";
  const summary = out.match(/^\{\n[\s\S]*?^\}$/m);
  const info = summary && JSON.parse(summary[0]);
  const contract = info?.contract ?? null;
  const x = { slot, mode, plan, durationMs, exit: proc.status, cliExit: info?.cliExit ?? null, contract,
    head: info?.head ?? null, ledger: null, ledgerSha256: null, inspection: null, quality: null };
  if (contract) {
    requireCheck(uuid.test(contract) && hex.test(x.head) && info.mode === mode);
    const file = join(local, "ledger", contract + ".jsonl");
    x.ledger = read(file, 524288);
    x.ledgerSha256 = digest(x.ledger);
    const report = verifyLedger(x.ledger, x.head);
    requireCheck(JSON.parse(x.ledger.split("\n", 1)[0]).data.exercise === mode);
    const inspection = out.split("\n").find(line => line.startsWith('{"status":"PASS","ledgerHead":'));
    if (inspection) x.inspection = JSON.parse(inspection);
    else if (proc.status !== 0 && report.terminal === "finished" && info.checks.reportWrite) {
      // A missing controlled proposal is still a failed trial, even if the report exists.
      const inspect = spawnSync("/usr/bin/python3", ["-I", "-B", "scripts/inspect-result.py", file,
        "--head", x.head, "--quality-dir", ".local/quality"], { cwd: root, encoding: "utf8", timeout: 120000 });
      if (inspect.status === 0) x.inspection = JSON.parse(inspect.stdout);
    }
    if (x.inspection) x.quality = JSON.parse(read(join(local, "quality", contract + ".json"), 16384));
  }
  verifySample(x, plan, slot);
  writeFileSync(path + ".json", JSON.stringify(x), { flag: "wx", mode: 0o600 });
  return x;
}

if (import.meta.main) {
  try {
    requireCheck(process.argv.length === 5);
    const sample = await measure(...process.argv.slice(2));
    console.log(JSON.stringify(sample));
  } catch {
    console.error("Measurement blocked. Check the reserved slot before resuming.");
    process.exitCode = 1;
  }
}
