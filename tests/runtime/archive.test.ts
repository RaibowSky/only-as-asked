import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

type Entry = { contract: string; head: string; release: string; mode: string; exit: number | null };
type Archive = {
  publishedRunCount: number;
  assertPublishedArchive(rows: Entry[], draft: string, digests: string[]): void;
};
// Import only the pure pin checks. Never open a local ledger, launch Python,
// invoke a model or create a synthetic archive on disk.
const moduleUrl = new URL("../../scripts/audit-archive.mjs", import.meta.url);
const { assertPublishedArchive, publishedRunCount }: Archive = await import(moduleUrl.href);
const root = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));
const evidence = join(root, "evidence");
function read(name: string) {
  const path = join(evidence, name);
  const info = lstatSync(path);
  assert.ok(info.isFile() && info.nlink === 1 && info.size <= 512 * 1024 && realpathSync(path) === path);
  return readFileSync(path);
}

const entries: Entry[] = JSON.parse(read("runs.json").toString("utf8")).runs;
const prefix = entries.slice(0, publishedRunCount);
const draft = read("controls-approval.json").toString("utf8");
const runtime = join(evidence, "runtime");
assert.equal(realpathSync(runtime), runtime);
const digests = readdirSync(runtime).filter(name => /^[0-9a-f]{32}\.json$/.test(name))
  .map(name => createHash("sha256").update(read(join("runtime", name))).digest("hex"));
const check = (rows = entries, receipt = draft, probes = digests) =>
  assertPublishedArchive(rows, receipt, probes);

test("the published prefix and the full archive both pass in original order", () => {
  assert.ok(publishedRunCount >= 92);
  check(prefix);
  check(entries);
  // Summary-only fields are outside the canonical manifest.
  check(entries.map(row => ({ ...row, elapsedMs: 0 })), draft, [...digests].reverse());
});

test("removing a failed task, truncating or reordering a baseline is detectable", () => {
  const failed = prefix.find(r => r.exit !== null && r.exit > 0);
  assert.ok(failed);
  assert.throws(() => check(entries.filter(r => r !== failed)));
  assert.throws(() => check(prefix.slice(0, -1)));
  assert.throws(() => check([prefix[1], prefix[0], ...entries.slice(2)]));
  assert.throws(() => check([...prefix.filter(r => r !== failed), failed, ...entries.slice(prefix.length)]));
});

test("each of the five operator fields is covered, even when its replacement is well formed", () => {
  for (const field of ["contract", "head", "release", "mode", "exit"] as const) {
    const other = prefix.find(row => row[field] !== prefix[0][field]);
    assert.ok(other);
    const edited = [{ ...prefix[0], [field]: other[field] }, ...entries.slice(1)];
    assert.throws(() => check(edited), field);
  }
});

test("the exact draft receipt bytes are pinned independently of JSON meaning", () => {
  const changedEnding = draft.endsWith("\n") ? draft.trimEnd() : draft + "\n";
  assert.deepEqual(JSON.parse(draft), JSON.parse(changedEnding));
  assert.throws(() => check(entries, changedEnding));
  assert.throws(() => check(entries, draft.replace("PASS", "FAIL")));
});

test("all thirteen pinned runtime files are required, even if counts stay equal", () => {
  const eighth = "514a4086bcf699990b950ade6f29975e304bd4b7f4decd6c49c0f2c6c0ce3d78";
  assert.ok(digests.includes(eighth));
  let pinned = 0;
  for (const digest of digests) {
    const remaining = digests.filter(d => d !== digest);
    try {
      check(entries, draft, remaining);
      assert.notEqual(digest, eighth);
    } catch {
      assert.throws(() => check(entries, draft, [...remaining, remaining[0]]));
      pinned++;
    }
  }
  assert.ok(pinned >= 13);
  const latest = "98492b5358100851112aab5700cf327fef966ac9c72931ac35b272666511a4fc";
  assert.ok(digests.includes(latest));
  assert.throws(() => check(entries, draft, digests.map(d => d === latest ? eighth : d)));
});
