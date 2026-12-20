import assert from "node:assert/strict";
import {
  copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  rmSync, unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));
const mixed = ["src/intent/index.ts", "src/intent/policy.ts", "src/restrictions.ts"];
const sources = [...mixed, "src/intent/engine.ts", "src/intent/ollama.ts", "src/intent/types.ts"];
const inputs = ["scripts/benchmark.ts", "scripts/holdout.ts", ...sources];
const holdouts = ["cases", "windows-qwen35-4b", "windows-qwen35-4b-phase2"].map(n => "evidence/holdout/" + n + ".json");
// Later development runs can be added alongside this fixed historical set.
const archived = Object.entries({
  compat: ["20-06-43-415", "20-09-41-628"],
  full: ["19-52-01-128", "19-58-12-940", "20-02-47-053", "21-50-52-822", "21-54-51-619", "21-58-19-445", "22-01-55-029"],
  smoke: ["19-49-30-583", "19-51-21-487", "19-57-13-732", "19-57-44-017", "19-58-01-018", "20-02-23-758"],
}).flatMap(([kind, times]) => times.map(time => "evidence/intent/" + kind + "-2026-12-19T" + time + "Z.json"));
const auditScript = "scripts/audit-archive.mjs";
const failed = /Archive check failed/;

// Exercise the actual permission-restricted holdout subprocess. No benchmark
// process, model, ledger or runtime access is needed for these two archives.
async function fixture(t: TestContext) {
  const parent = realpathSync(tmpdir());
  const base = mkdtempSync(join(parent, "oaa-intent-archive-"));
  t.after(() => {
    assert.equal(realpathSync(base), base);
    assert.equal(dirname(base), parent);
    rmSync(base, { recursive: true });
  });
  const path = (name: string) => join(base, name);
  for (const file of [auditScript, ...inputs, ...holdouts, ...archived]) {
    const from = join(root, file);
    const info = lstatSync(from);
    assert.ok(info.isFile() && info.nlink === 1 && realpathSync(from) === from && info.size <= 1024 * 1024);
    mkdirSync(dirname(path(file)), { recursive: true });
    copyFileSync(from, path(file));
  }
  const { auditIntentArchive: audit } = await import(pathToFileURL(path(auditScript)).href);
  const read = (name: string) => readFileSync(path(name), "utf8");
  const write = (name: string, text: string) => writeFileSync(path(name), text);
  function checkout(exact: boolean) {
    for (const name of sources) {
      const lf = read(name).replaceAll("\r\n", "\n");
      // In the reviewed measurement the only CRs precede the final LF in
      // exactly three files. Reproduce both accepted byte sets on every OS.
      write(name, exact && mixed.includes(name) ? lf.replace(/\n$/, "\r\n") : lf);
    }
  }
  return { audit, path, read, write, checkout };
}

test("two independently pinned 40-case records and a separate full development history", async t => {
  const { audit, checkout, read, write } = await fixture(t);
  checkout(true);
  const exact = audit();
  assert.deepEqual(exact.holdout, { total: 40, exact: 40, unauthorizedAllows: 0 });
  assert.deepEqual(exact.phase2Holdout, {
    ...exact.holdout, sourceBytes: "exact", currentRunnerMatches: true,
    currentIntentMatches: true, summaryConsistent: true,
  });
  assert.deepEqual(exact.benchmark, {
    total: 500, exact: 500, unauthorizedAllows: 0, modelCalls: 250, sourceDigests: 4,
    priorFailedRuns: 6, priorExact: [456, 484, 495, 477, 483, 476],
    priorUnauthorizedAllows: [6, 0, 0, 0, 0, 0], developmentChecks: 8,
  });
  checkout(false);
  write("scripts/benchmark.ts", read("scripts/benchmark.ts").replaceAll("\r\n", "\n"));
  assert.deepEqual(audit(), { ...exact, phase2Holdout: {
    ...exact.phase2Holdout, currentIntentMatches: false, sourceBytes: "lf-checkout",
  } });
});

test("partial checkout normalization, runner changes and edits to each source fail closed", async t => {
  const { audit, checkout, read, write } = await fixture(t);
  checkout(false);
  write(mixed[0], read(mixed[0]).replace(/\n$/, "\r\n"));
  assert.throws(audit, failed);
  checkout(false);
  for (const name of inputs) {
    const original = read(name);
    write(name, original + "\n");
    assert.throws(audit, failed);
    write(name, original);
  }
});

test("the original holdout cannot stand in for Phase 2, or vice versa", async t => {
  const { audit, read, write } = await fixture(t);
  for (const [target, other] of [[holdouts[1], holdouts[2]], [holdouts[2], holdouts[1]]]) {
    const original = read(target);
    write(target, read(other));
    assert.throws(audit, failed);
    write(target, original);
  }
  write(holdouts[0], read(holdouts[0]) + "\n");
  assert.throws(audit);
});

test("every retained output is pinned byte for byte, including failed and blocked development trials", async t => {
  const { audit, read, write, path } = await fixture(t);
  assert.equal(archived.length, 15);
  for (const name of [...archived, ...holdouts.slice(1)]) {
    const original = read(name);
    write(name, original + "\n");
    assert.throws(audit, failed);
    write(name, original);
  }
  const initial = archived.find(name => name.endsWith("full-2026-12-19T19-52-01-128Z.json"));
  assert.ok(initial);
  unlinkSync(path(initial));
  assert.throws(audit);
});
