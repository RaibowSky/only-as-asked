// Windows operator. The guest executes one isolated OpenClaw CLI per slot.
// Neither command output nor profile files are copied into the evidence tree.
import { execFile, execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { digest, modeAt, model, weights, requireCheck, uuid, verifySample } from "./measure.mjs";
import { root } from "./profile.mjs";

const repo = realpathSync(root);
const evidence = join(repo, "evidence"), runs = join(evidence, "runs");
const studies = join(evidence, "studies");
const manifest = join(evidence, "runs.json");
const json = value => JSON.stringify(value, null, 2) + "\n";
function directory(dir) {
  if (!existsSync(dir)) mkdirSync(dir, { mode: 0o700 });
  requireCheck(lstatSync(dir).isDirectory() && realpathSync(dir) === dir);
}
function read(file) {
  const info = lstatSync(file);
  requireCheck(info.isFile() && info.nlink === 1 && info.size < 1048576 && realpathSync(file) === file);
  return readFileSync(file, "utf8");
}
function save(file, text) {
  if (!existsSync(file)) writeFileSync(file, text, { flag: "wx", mode: 0o600 });
  requireCheck(read(file) === text);
}
function git(...args) {
  return execFileSync("git.exe", args, { cwd: repo, windowsHide: true, encoding: "utf8" }).trim();
}
const inputs = ["index.ts", "src", "infra/guest", "infra/hyperv/ollama-relay.mjs", "scripts/measure.mjs",
  "scripts/profile.mjs", "scripts/agent.mjs", "scripts/verify.ts", "scripts/cases.ts", "scripts/inspect-result.py",
  "scripts/report_quality.py", "scripts/study.mjs", "policies", "demo/seed", "openclaw.plugin.json", "package.json", "package-lock.json"];

export function trial(plan, hash, slot) {
  requireCheck(typeof plan.release === "string" && /^[0-9a-f]{40}$/.test(plan.release) &&
    typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash));
  modeAt(slot);
  const identity = read(join(repo, "infra/guest/identity.sh"));
  const cmd = ["export OAA_EXPECT_VM=google", identity, "cd /home/oaa/only-as-asked",
    '[[ $(pwd -P) == /home/oaa/releases/' + plan.release + ' ]] || exit 1',
    "source infra/guest/guard.sh", "node scripts/measure.mjs " + plan.release + " " + hash + " " + slot,
    "# end"].join("\n").replaceAll("\r", "");
  return new Promise((resolve, reject) => {
    const child = execFile("C:\\Windows\\System32\\OpenSSH\\ssh.exe",
      ["-F", "E:\\OAA-Example-IAP\\ssh_config", "-o", "BatchMode=yes", "-o", "ServerAliveInterval=30",
        "-o", "ConnectTimeout=30", "-o", "ServerAliveCountMax=4",
        "-T", "oaa-example", "bash -se"], { windowsHide: true, encoding: "utf8", maxBuffer: 1048576, timeout: 1450000 },
      (error, output) => {
        if (error) return reject(Error("transport"));
        try { resolve(JSON.parse(output)); } catch { reject(Error("frame")); }
      });
    child.stdin.on("error", () => {});
    child.stdin.end(cmd);
  });
}

function publish(plan, dir, x) {
  const slotFile = join(dir, String(x.slot).padStart(3, "0") + ".json");
  const { ledger, ...details } = x;
  if (x.contract) {
    const { contract, head, mode, exit } = x;
    const row = { contract, head, release: plan.release, mode, exit };
    save(join(runs, contract + ".ledger"), ledger);
    if (x.inspection) save(join(runs, contract + ".result.json"), json(x.inspection));
    const before = read(manifest);
    const index = JSON.parse(before);
    requireCheck(index.schema === "oaa.runs.v1" && Array.isArray(index.runs));
    const found = index.runs.find(r => r.contract === contract);
    if (found) requireCheck(isDeepStrictEqual(found, row));
    else {
      index.runs.push(row);
      const temp = join(evidence, "study-" + randomUUID() + ".tmp");
      save(temp, json(index));
      requireCheck(read(manifest) === before);
      renameSync(temp, manifest);
    }
  }
  save(slotFile, json(details));
}

export function loadSlot(dir, slot) {
  modeAt(slot);
  const file = join(dir, String(slot).padStart(3, "0") + ".json");
  if (!existsSync(file)) return;
  const x = JSON.parse(read(file));
  requireCheck(!Object.hasOwn(x, "ledger"));
  if (x.contract !== null) requireCheck(uuid.test(x.contract));
  return { ...x, ledger: x.contract ? read(join(runs, x.contract + ".ledger")) : null };
}

async function run(name, release, pairs, concurrency) {
  requireCheck(process.platform === "win32" && /^(pilot|frozen)-[a-z0-9]{1,20}$/.test(name) &&
    /^[0-9a-f]{40}$/.test(release) && git("rev-parse", "HEAD") === release &&
    Number.isInteger(pairs) && pairs >= (name.startsWith("pilot-") ? 1 : 30) &&
    pairs <= 100 && [1, 2].includes(concurrency));
  for (const path of [evidence, runs, studies]) directory(path);
  const dir = join(studies, name);
  directory(dir);
  const plan = { schema: "oaa.study.v1", name, release, model, weights, concurrency,
    inputs: digest(git("ls-tree", "-r", release, "--", ...inputs)),
    modes: Array.from({ length: pairs * 2 }, (_, i) => modeAt(i + 1)) };
  const hash = digest(json(plan));
  const clean = () => requireCheck(!git("status", "--porcelain", "--", ...inputs));
  clean();
  save(join(dir, "plan.json"), json(plan));
  console.log(JSON.stringify({ name, release, planned: pairs * 2, hash }));
  const contracts = new Set();
  let next = 1, halted = false;
  async function lane() {
    while (!halted && next <= pairs * 2) {
      const slot = next++;
      let stage = "local";
      try {
        const previous = loadSlot(dir, slot);
        if (!previous) clean();
        stage = "transport";
        const x = previous ?? await trial(plan, hash, slot);
        stage = "verification";
        const result = verifySample(x, hash, slot);
        if (x.contract) {
          requireCheck(!contracts.has(x.contract));
          contracts.add(x.contract);
        }
        stage = "publication";
        publish(plan, dir, x);
        if (!previous) console.log(JSON.stringify({ slot, mode: x.mode, contract: x.contract, exit: x.exit,
          seconds: Math.ceil(x.durationMs / 1000), terminal: result?.report.terminal,
          steps: result?.report.executed, denied: result?.report.denied,
          exact: result?.checks.controlledDenial, grounded: x.quality?.grounded }));
        if (!previous && !x.contract) throw Error("No admission");
      } catch {
        halted = true;
        console.error(JSON.stringify({ stopped: slot, stage }));
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, lane));
  requireCheck(!halted);
  const missingAdmissions = pairs * 2 - contracts.size;
  console.log(JSON.stringify({ name, slots: pairs * 2, contracts: contracts.size, missingAdmissions }));
  requireCheck(missingAdmissions === 0);
}

if (import.meta.main) {
  try {
    requireCheck(process.argv.length === 6);
    directory(join(repo, ".local"));
    const lock = join(repo, ".local", "study.lock");
    const owner = randomUUID();
    writeFileSync(lock, owner, { flag: "wx", mode: 0o600 });
    try {
      await run(process.argv[2], process.argv[3], Number(process.argv[4]), Number(process.argv[5]));
    } finally {
      if (read(lock) === owner) unlinkSync(lock);
    }
  } catch {
    console.error("Study halted. Preserve the original plan and inspect the last slot before resuming.");
    process.exitCode = 1;
  }
}
