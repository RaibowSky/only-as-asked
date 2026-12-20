// Copy only the fixed synthetic study and the minimal offline verifier into
// a fresh directory. Do not recurse into a workspace or pack an entire profile.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, lstatSync, realpathSync, mkdirSync, mkdtempSync } from "node:fs";
import { join, dirname } from "node:path";
import assert from "node:assert/strict";
import { root } from "./profile.mjs";
const repo = realpathSync(root);
const name = process.argv[2];
assert.ok(process.argv.length === 3 && ["frozen-v1", "frozen-p3"].includes(name));
const rehearsal = name === "frozen-v1";
const from = rehearsal ? repo : join(repo, ".local", name);
const digest = (s) => createHash("sha256").update(s).digest("hex");
const pinned = rehearsal ? "a0ce44b7d1f2a94a413dcf8f7ca407e2a06c0c4a743bb8bcb43eb8156b4f1755" : undefined;
const planPin = rehearsal
  ? "4c9c5bcf78f0f86c67de0119b80a61ad77895ee31d08d3282a25829485ce753b"
  : "a73ce7ca80b73b2eb3a178c74ced9660725ae5ddb2fe0ece226459edfab9c1b1";
const study = "evidence/studies/" + name + "/";
function read(rel) {
  const file = join(from, rel);
  const st = lstatSync(file);
  assert.ok(st.isFile() && st.nlink === 1 && realpathSync(file) === file && st.size > 0 && st.size < 1048576);
  return readFileSync(file);
}
const plan = read(study + "plan.json");
assert.equal(digest(plan), planPin);
const release = JSON.parse(plan).release;
assert.match(release, /^[a-f0-9]{40}$/);
const verifier = "1694a0169ce6ff32d8e0979446715fa5adb9b748";
const artifacts = join(repo, "artifacts");
mkdirSync(artifacts, { recursive: true });
assert.equal(realpathSync(artifacts), artifacts);
const dir = mkdtempSync(join(artifacts, name + "-review-"));
const files = [];
function save(rel, data) {
  const path = join(dir, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data, { flag: "wx" });
  files.push([rel, digest(readFileSync(path))]);
}
const scripts = [
  "audit-study.mjs",
  "study-detail.mjs",
  "measure.mjs",
  "study.mjs",
  "agent.mjs",
  "profile.mjs",
  "verify.ts",
  "cases.ts",
  "draft-receipt.ts",
  "summarize-runs.mjs",
  "recovery-funnel.mjs",
];
const sources = [
  "restrictions.ts",
  "grounding.ts",
  "report-task.ts",
  ...["policy", "engine", "index", "types", "ollama"].map((n) => "intent/" + n + ".ts"),
];
for (const path of [
  "LICENSE",
  "demo/seed/tickets/week.json",
  ...scripts.map((x) => "scripts/" + x),
  ...sources.map((x) => "src/" + x),
  "dashboard/batches.mjs",
  "dashboard/measure.mjs",
  "dashboard/server.mjs",
]) {
  save(path, execFileSync("git", ["show", verifier + ":" + path], { cwd: repo, windowsHide: true }));
}
save("package.json", JSON.stringify({ private: true, type: "module" }) + "\n");
const all = JSON.parse(read("evidence/runs.json"));
assert.equal(all.schema, "oaa.runs.v1");
const runs = [];
save(study + "plan.json", plan);
for (let i = 1; i <= 60; i++) {
  const filename = study + String(i).padStart(3, "0") + ".json";
  const sample = read(filename);
  const { contract, inspection, slot } = JSON.parse(sample);
  assert.equal(slot, i);
  save(filename, sample);
  if (contract === null) continue;
  assert.match(contract, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
  const rows = all.runs.filter((r) => r.contract === contract);
  assert.equal(rows.length, 1);
  const entry = rows[0];
  assert.deepEqual(Object.keys(entry).sort(), ["contract", "exit", "head", "mode", "release"]);
  assert.equal(entry.release, release);
  runs.push(entry);
  const stem = "evidence/runs/" + contract;
  for (const suffix of [".ledger", ...(inspection ? [".result.json"] : [])])
    save(stem + suffix, read(stem + suffix));
}
save("evidence/runs.json", JSON.stringify({ schema: all.schema, runs }, null, 2) + "\n");
const verify = (script, ...args) =>
  JSON.parse(
    execFileSync(
      process.execPath,
      ["--permission", "--allow-fs-read=.", "scripts/" + script + ".mjs", name, ...args],
      { cwd: dir, encoding: "utf8", env: {}, windowsHide: true },
    ),
  );
const pin = pinned ?? verify("audit-study").digest;
assert.match(pin, /^[a-f0-9]{64}$/);
const audit = verify("audit-study", "--sha256", pin);
const details = verify("study-detail", pin);
assert.equal(details.digest, pin);
assert.ok(audit.integrity === "PASS" && audit.slots === 60 && audit.pinned);
save("summary.json", JSON.stringify({ release, planPin, verifier, audit, details }, null, 2) + "\n");
save(
  "README.md",
  [
    "# Only As Asked · offline study review",
    "",
    "Use Node 24.16 or later in the extracted folder. No installation, network, gateway, model or account is needed. Keep the read-only Node permissions below. The package includes only the selected synthetic plan, slots, matching receipts, inspected results, input fixture and verification dependencies.",
    "",
    "    node --permission --allow-fs-read=. scripts/audit-study.mjs " + name + " --sha256 " + pin,
    "    node --permission --allow-fs-read=. scripts/study-detail.mjs " + name + " " + pin,
    "",
    "Compare this digest with the separately retained project record. A bundled digest alone cannot authenticate the collection environment. Hashes check internal consistency. The runner and input identifiers in the plan remain operator assertions. Missing results count against the planned denominator.",
    "",
    "Release " + release + "  ",
    "Verifier snapshot " + verifier + "  ",
    "Plan SHA-256 " + planPin,
    "",
  ].join("\n"),
);
save("SHA256SUMS", files.map(([path, sha]) => sha + "  " + path).join("\n") + "\n");
console.log(
  JSON.stringify({
    folder: dir.slice(artifacts.length + 1),
    files: files.length,
    digest: pin,
    integrity: audit.integrity,
  }),
);
