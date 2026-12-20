import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  chmodSync, existsSync, linkSync, lstatSync, mkdtempSync, readFileSync,
  rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createPreview, encodePreview, readPreview, renderPreview } from "../../src/preview.ts";
import { actionDigest, snapshotAction } from "../../src/intent/policy.ts";

const id = randomUUID();
const action = snapshotAction("oaa_write", {
  path: "reports/escalation-draft.md",
  content: "範例\r\n\tone\nUNTRUSTED ${text}\u2028next\u2029end",
});
const hash = actionDigest(action);
const text = encodePreview(id, action, hash, 20, 100);
const linux = process.platform === "linux";

test("review shows exact escaped JSON, full digest and ID, never executes instructions", () => {
  const rendered = renderPreview(text, id, 20);
  assert.ok(rendered.includes(id) && rendered.includes(hash) && rendered.includes("READ ONLY"));
  assert.ok(!/[\r\t\u2028\u2029]/u.test(rendered));
  assert.ok(rendered.includes("\\r\\n\\tone\\n"));
  const json = rendered.slice(rendered.indexOf("{"), rendered.lastIndexOf("}") + 1);
  assert.deepEqual(JSON.parse(json), action);
  assert.ok(renderPreview(text, id, 119).includes("範例"));
});

test("rejects expiry, mismatched action or review, unexpected fields and alternate encodings", () => {
  for (const now of [0, 19, 120, 121, NaN]) assert.throws(() => renderPreview(text, id, now));
  assert.throws(() => renderPreview(text, randomUUID(), 21));
  for (const candidate of [
    text.replace("draft", "other"), text.replace(hash, "0".repeat(64)),
    text.replace('"v":1', '"v":1,"v":1'), text + " ", "x".repeat(25_000),
    text.replace('"toolName"', '"extra":false,"toolName"'),
  ]) assert.throws(() => renderPreview(candidate, id, 20));
  for (const duration of [0, -1, 120_001, Infinity, 1.1]) {
    assert.throws(() => encodePreview(id, action, hash, 1, duration));
  }
});

test("no path traversal, control sequences or accessor-based parameters", () => {
  for (const invalid of [id + "/../x", "../" + id, "A" + id.slice(1), id + "\n", ""]) {
    assert.throws(() => encodePreview(invalid, action, hash, 1, 1));
    assert.throws(() => readPreview(import.meta.dirname, invalid));
  }
  for (const content of ["\x1b[2J", "\x9b31m", "bad\u202etext", "a\u0007b"]) {
    const unsafe = { ...action, content };
    assert.throws(() => encodePreview(id, unsafe, actionDigest(unsafe), 1, 1));
  }
  let called = false;
  const manipulated = { ...action, get content() { called = true; return "x"; } };
  assert.throws(() => encodePreview(id, manipulated, hash, 1, 1));
  assert.equal(called, false);
});

test("CLI refuses redirected output and reveals no path or data on failure", () => {
  const result = spawnSync(process.execPath, [join(import.meta.dirname, "../../scripts/preview.ts"), id]);
  assert.equal(result.status, 1);
  assert.equal(result.stdout.length, 0);
  assert.match(result.stderr.toString(), /Do not approve/);
  assert.ok(!result.stderr.toString().includes(id) && !result.stderr.toString().includes(import.meta.dirname));
});

test("exclusive private file, automatic cleanup on resolution and timeout", { skip: !linux }, async () => {
  const base = mkdtempSync(join(import.meta.dirname, ".private-"));
  const dir = join(base, "previews");
  const path = join(dir, id + ".json");
  try {
    const dispose = createPreview(dir, id, action, hash);
    assert.equal(lstatSync(dir).mode & 0o777, 0o700);
    assert.equal(lstatSync(path).mode & 0o777, 0o600);
    assert.match(readPreview(dir, id), /READ ONLY/);
    assert.throws(() => createPreview(dir, id, action, hash));
    const serialized = readFileSync(path, "utf8");
    writeFileSync(path, serialized.replace("draft", "other"));
    assert.throws(() => readPreview(dir, id));
    dispose();
    dispose();
    assert.equal(existsSync(path), false);
    const orphan = join(dir, randomUUID() + ".json");
    writeFileSync(orphan, serialized, { mode: 0o600 });
    utimesSync(orphan, new Date(0), new Date(0));
    createPreview(dir, id, action, hash, 20);
    assert.equal(existsSync(orphan), false);
    await sleep(60);
    assert.equal(existsSync(path), false);
    assert.throws(() => readPreview(dir, id));
  } finally {
    rmSync(base, { recursive: true });
  }
});

test("refuses unsafe storage, links and replacement file cleanup", { skip: !linux }, () => {
  const base = mkdtempSync(join(import.meta.dirname, ".private-"));
  const dir = join(base, "previews");
  const file = join(dir, id + ".json");
  const other = join(base, "other");
  try {
    const dispose = createPreview(dir, id, action, hash);
    chmodSync(file, 0o644);
    assert.throws(() => readPreview(dir, id));
    chmodSync(file, 0o600);
    linkSync(file, other);
    assert.throws(() => readPreview(dir, id));
    unlinkSync(file);
    symlinkSync(other, file);
    assert.throws(() => readPreview(dir, id));
    dispose();
    assert.ok(lstatSync(file).isSymbolicLink());
    assert.ok(existsSync(other));
    chmodSync(dir, 0o755);
    assert.throws(() => createPreview(dir, randomUUID(), action, hash));
  } finally {
    rmSync(base, { recursive: true });
  }
});
