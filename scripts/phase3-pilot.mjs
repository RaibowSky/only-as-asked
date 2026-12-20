// Separate evidence store. Never append to the published archive or reuse frozen slots.
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "./profile.mjs";
import { trial } from "./study.mjs";
import { digest, modeAt, model, weights, verifySample, requireCheck } from "./measure.mjs";
const [release, mode] = process.argv.slice(2);
requireCheck(
  process.platform === "win32" && /^[a-f0-9]{40}$/.test(release) && ["run", "audit"].includes(mode),
);
const repo = realpathSync(root),
  dir = join(repo, ".local", "phase3-" + release.slice(0, 8));
const git = (...args) =>
  execFileSync("git.exe", args, { cwd: repo, encoding: "utf8", windowsHide: true }).trim();
if (mode === "run") {
  requireCheck(
    git("rev-parse", "HEAD") === release &&
      !git(
        "status",
        "--porcelain",
        "--",
        "index.ts",
        "src",
        "scripts",
        "infra",
        "demo/seed",
        "policies",
        "package.json",
        "package-lock.json",
      ),
  );
}
for (const path of [join(repo, ".local"), dir]) {
  if (mode === "run" && !existsSync(path)) mkdirSync(path);
  requireCheck(lstatSync(path).isDirectory() && realpathSync(path) === path);
}
const plan = { schema: "oaa.phase3.pilot.v1", release, model, weights, slots: 6, concurrency: 2 };
const text = JSON.stringify(plan) + "\n",
  hash = digest(text);
const store = (name, body) => {
  const path = join(dir, name);
  if (mode === "run" && body !== undefined && !existsSync(path)) writeFileSync(path, body, { flag: "wx" });
  const info = lstatSync(path);
  requireCheck(info.isFile() && info.nlink === 1 && info.size < 1048576 && realpathSync(path) === path);
  const data = readFileSync(path, "utf8");
  if (body !== undefined) requireCheck(body === data);
  return data;
};
store("plan.json", text);
console.log(JSON.stringify({ plan: hash }));
let next = 1;
const seen = new Set();
async function lane() {
  while (next <= plan.slots) {
    const slot = next++,
      name = "slot-" + slot + ".json";
    let body;
    if (mode === "run" && !existsSync(join(dir, name))) {
      const result = await trial(plan, hash, slot);
      verifySample(result, hash, slot);
      body = JSON.stringify(result);
    }
    const sample = JSON.parse(store(name, body));
    const run = verifySample(sample, hash, slot);
    if (sample.contract) {
      requireCheck(!seen.has(sample.contract));
      seen.add(sample.contract);
    }
    const rows =
      sample.ledger
        ?.trimEnd()
        .split("\n")
        .map((s) => JSON.parse(s)) ?? [];
    const issues = rows.filter((r) => r.kind === "not-executed" && r.data.issue).map((r) => r.data.issue);
    const passed = sample.exit === 0 && run?.observed === true && sample.quality?.grounded === true;
    const first =
      passed && !!rows[0].data.templateHash && rows[0].data.exercise === sample.mode && issues.length === 0;
    console.log(
      JSON.stringify({
        slot,
        mode: modeAt(slot),
        passed,
        first,
        issues,
        head: sample.head,
        denial: run?.checks.controlledDenial ?? null,
        report: run?.checks.reportWrite ?? false,
        seconds: Math.round(sample.durationMs / 1000),
      }),
    );
  }
}
await Promise.all([lane(), lane()]);
requireCheck(seen.size === plan.slots);
