import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createHash } from "node:crypto";
import {
  chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync,
  rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  assertRestrictionsCurrent, loadRestrictions, parseRestrictions, restrictAction,
} from "../../src/restrictions.ts";
import { runPolicy } from "../../scripts/policy.ts";

const read = { toolName: "oaa_read", path: "tickets/week.json" };
const report = { toolName: "oaa_write", path: "reports/weekly-report.md", content: "summary" };
const script = { toolName: "oaa_script", path: "scripts/report_summary.py", content: "synthetic" };
const denyRead = JSON.stringify({ version: 1, denyPaths: [read.path] });
const askWrite = JSON.stringify({ version: 1, confirmPaths: [report.path] });
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

function temp(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "oaa-policy-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const active = join(root, ".local", "policy", "active.json");
  const source = join(root, "source.json");
  const run = (...args: string[]) => runPolicy(args, active);
  return { root, active, source, run };
}

test("missing policy adds no restrictions, and read-only commands never create state", (t) => {
  const { active, run } = temp(t);
  const defaults = loadRestrictions(active);
  assert.equal(defaults.installed, false);
  assert.deepEqual(run("show"), defaults);
  assert.deepEqual(run("list"), { activeDigest: defaults.digest, installed: false, revisions: [] });
  for (const action of [read, report, script, { toolName: "oaa_probe" }])
    assert.equal(restrictAction(defaults, action), "allow");
  assertRestrictionsCurrent(active, defaults);
  assert.equal(existsSync(dirname(active)), false);
});

test("the closed schema refuses overrides, duplicates, aliases, invalid versions and oversized input", () => {
  const invalid = [
    "", "null", "[]", "{}", '{"version":1,"version":1}', '{"version":1.0}',
    '{"version":1,"disabledTools":["oaa_write"],"disabledTools":[]}',
    '{"version":1,"denyPaths":["tickets\\u002fweek.json"]}', '{"version":1,"__proto__":{}}',
    '{"version":1,"confirmPaths":null}', '{"version":"1"}', '{"version":2}',
    " ".repeat(16384) + '{"version":1}',
    ...[
      { allow: true }, { allowPaths: [] }, { model: "other" }, { disabledTools: ["oaa_probe"] },
      { disabledTools: ["unknown"] }, { disabledTools: ["oaa_read", "oaa_read"] },
      { denyPaths: [read.path, read.path] }, { denyPaths: [read.path], confirmPaths: [read.path] },
      { denyPaths: [null] }, { denyPaths: Array.from({ length: 65 }, (_, i) => "tickets/" + i + ".txt") },
      { confirmPaths: [1] }, { confirmPaths: "all" },
    ].map((config) => JSON.stringify({ version: 1, ...config })),
  ];
  for (const text of invalid) assert.throws(() => parseRestrictions(text));
  for (const bad of ["../week.json", "/tickets/x.md", "reports/*.md", "reports/foo/weekly.md",
    "reports//a.txt", "tickets/a%2Fb.json", "tickets\\a.json", "tickets/a.json\n", "scripts/unknown.py",
    "data/private.json", "reports/draft.py", "tickets/a\u202eb.txt", "reports/.hidden.md"])
    assert.throws(() => parseRestrictions(JSON.stringify({ version: 1, denyPaths: [bad] })));
});

test("exact restrictions apply to indirect script reads, with deny stronger than confirmation", () => {
  const p = parseRestrictions(JSON.stringify({
    version: 1, denyPaths: [read.path], confirmPaths: [script.path, report.path],
  }));
  assert.equal(restrictAction(p, read), "deny");
  assert.equal(restrictAction(p, script), "deny");
  assert.equal(restrictAction(p, report), "ask");
  assert.equal(restrictAction(p, { ...report, path: "reports/other.md" }), "allow");
  assert.equal(restrictAction(p, { toolName: "unknown" }), "deny");
  assert.equal(restrictAction(p, { ...read, path: "../week.json" }), "deny");
  assert.ok(Object.isFrozen(p) && Object.isFrozen(p.confirmPaths) && Object.isFrozen(p.denyPaths));
  const disabled = parseRestrictions('{"version":1,"disabledTools":["oaa_read","oaa_write"]}');
  for (const a of [read, report, script]) assert.equal(restrictAction(disabled, a), "deny");
  const ask = parseRestrictions(JSON.stringify({ version: 1, confirmPaths: [read.path] }));
  assert.equal(restrictAction(ask, script), "ask");
  assert.equal(restrictAction(ask, read), "ask");
});

test("install, list, export and reset retain validated private revisions without overwriting exports", (t) => {
  const { root, source, active, run } = temp(t);
  writeFileSync(source, denyRead);
  assert.deepEqual(run("validate", source), {
    valid: true, digest: sha(denyRead), version: 1, denyPaths: 1, confirmPaths: 0, disabledTools: 0,
  });
  assert.equal(existsSync(active), false);
  run("install", source);
  const before = loadRestrictions(active);
  assert.equal(before.digest, sha(denyRead));
  assert.equal(before.installed, true);
  assert.equal(readFileSync(active, "utf8"), denyRead);
  if (process.getuid) {
    assert.equal(statSync(active).mode & 0o777, 0o600);
    assert.equal(statSync(dirname(active)).mode & 0o777, 0o700);
  }
  writeFileSync(source, askWrite);
  run("install", source);
  assert.equal(loadRestrictions(active).digest, sha(askWrite));
  const history = run("list");
  assert.ok("revisions" in history && history.revisions);
  assert.deepEqual(history.revisions.map((v) => v.digest), [sha(denyRead), sha(askWrite)].sort());
  const destination = join(root, "export.json");
  run("export", destination, before.digest);
  assert.equal(readFileSync(destination, "utf8"), denyRead);
  if (process.getuid) assert.equal(statSync(destination).mode & 0o777, 0o600);
  assert.throws(() => run("export", destination));
  assert.equal(readFileSync(destination, "utf8"), denyRead);
  assert.throws(() => run("export", join(root, "other.json"), "a".repeat(64)));
  assert.throws(() => run("export", join(dirname(active), "copy.json")));
  run("reset");
  assert.equal(existsSync(active), false);
  assert.equal(loadRestrictions(active).installed, false);
  run("install", destination);
  assert.equal(loadRestrictions(active).digest, before.digest);
});

test("policy installation, edits, replacement, corruption and deletion invalidate live snapshots", (t) => {
  const { source, active, run } = temp(t);
  const initial = loadRestrictions(active);
  writeFileSync(source, denyRead);
  run("install", source);
  assert.throws(() => assertRestrictionsCurrent(active, initial));
  const first = loadRestrictions(active);
  assertRestrictionsCurrent(active, first);
  run("install", source);
  assert.throws(() => assertRestrictionsCurrent(active, first));
  const again = loadRestrictions(active);
  writeFileSync(active, denyRead + "\n");
  assert.throws(() => assertRestrictionsCurrent(active, again));
  const last = loadRestrictions(active);
  writeFileSync(active, "{");
  assert.throws(() => loadRestrictions(active));
  assert.throws(() => assertRestrictionsCurrent(active, last));
  unlinkSync(active);
  assert.throws(() => assertRestrictionsCurrent(active, last));
});

test("invalid candidates, conflicting updates and corrupted archives leave current policy untouched", (t) => {
  const { root, source, active, run } = temp(t);
  writeFileSync(source, denyRead);
  run("install", source);
  const prior = loadRestrictions(active);
  writeFileSync(source, "invalid");
  assert.throws(() => run("install", source));
  assert.throws(() => run("reset", "unexpected"));
  assert.throws(() => run("unknown"));
  assert.throws(() => run("validate", join(root, "missing.json")));
  writeFileSync(source, askWrite);
  const lock = join(dirname(active), ".update.lock");
  mkdirSync(lock);
  assert.throws(() => run("install", source));
  rmSync(lock, { recursive: true });
  writeFileSync(join(dirname(active), "history", prior.digest + ".json"), askWrite);
  assert.throws(() => run("list"));
  assert.throws(() => run("reset"));
  assertRestrictionsCurrent(active, prior);
});

test("hardlinks, oversized and invalid UTF-8 active files are never treated as absent", (t) => {
  const { root, source, active, run } = temp(t);
  writeFileSync(source, askWrite);
  run("install", source);
  const alias = join(root, "copy.json");
  linkSync(active, alias);
  assert.throws(() => loadRestrictions(active));
  unlinkSync(alias);
  for (const content of [Buffer.from([0xff]), Buffer.alloc(16_385), Buffer.alloc(0)]) {
    writeFileSync(active, content);
    assert.throws(() => loadRestrictions(active));
  }
});

test("on POSIX, symlinks and shared active state are rejected", { skip: !process.getuid }, (t) => {
  const { root, source, active, run } = temp(t);
  writeFileSync(source, askWrite, { mode: 0o600 });
  run("install", source);
  chmodSync(active, 0o644);
  assert.throws(() => loadRestrictions(active));
  chmodSync(active, 0o600);
  chmodSync(dirname(active), 0o755);
  assert.throws(() => loadRestrictions(active));
  chmodSync(dirname(active), 0o700);
  unlinkSync(active);
  symlinkSync(source, active);
  assert.throws(() => loadRestrictions(active));
  unlinkSync(active);
  symlinkSync(join(root, "missing.json"), active);
  assert.throws(() => loadRestrictions(active));
});
