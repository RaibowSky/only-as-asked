// A short-lived, operator-only view of an approval. No tokens, workspace data
// or decision channel. The caller disposes on resolution, revocation and run end.
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync,
  realpathSync, readdirSync, unlinkSync, writeFileSync, type BigIntStats,
} from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { actionDigest, sha256, snapshotAction } from "./intent/policy.ts";
import type { Action } from "./intent/types.ts";

const maxLife = 120_000;
const maxBytes = 24_576;
const active = new Set<() => void>();
function clearActive() {
  for (const dispose of active) dispose();
}
function refuse(): never {
  throw Error("Preview unavailable or expired.");
}
function checkId(id: string) {
  if (typeof id !== "string" ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id))
    refuse();
}

// Reuse the same closed parameter schema and canonical digest as the grant.
export function encodePreview(
  reviewId: string, action: Action, actionHash: string, createdAt: number, timeoutMs: number,
): string {
  checkId(reviewId);
  const expiresAt = createdAt + timeoutMs;
  if (!Number.isSafeInteger(createdAt) || createdAt < 0 || !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1 || timeoutMs > maxLife || !Number.isSafeInteger(expiresAt)) refuse();
  const props = Object.getOwnPropertyDescriptors(action);
  const name = props.toolName;
  if (!name?.enumerable || typeof name.value !== "string") refuse();
  const params = Object.create(null);
  for (const key of Reflect.ownKeys(props)) {
    if (key !== "toolName") Object.defineProperty(params, key, Object.getOwnPropertyDescriptor(action, key)!);
  }
  const checked = snapshotAction(name.value, params);
  if (!sha256(actionHash) || actionDigest(checked) !== actionHash) refuse();
  return JSON.stringify({ v: 1, reviewId, createdAt, expiresAt, actionHash, action: checked });
}

/** JSON quotes make CR, LF and tabs visible. Escape other controls, separators,
 * bidi marks and invisible data instead of interpreting terminal formatting. */
export function renderPreview(text: string, reviewId: string, now = Date.now()): string {
  if (Buffer.byteLength(text) > maxBytes || !Number.isSafeInteger(now)) refuse();
  const parsed = JSON.parse(text);
  const { createdAt, expiresAt, action, actionHash } = parsed;
  if (createdAt > now || now >= expiresAt ||
      encodePreview(reviewId, action, actionHash, createdAt, expiresAt - createdAt) !== text) refuse();
  const literal = JSON.stringify(action, null, 2).replace(/[^\S \n]|[\p{C}]/gu,
    c => c === "\n" ? c : c.split("").map(x => "\\u" + x.charCodeAt(0).toString(16).padStart(4, "0")).join(""));
  return [
    "Only As Asked | READ ONLY | No approval is issued here.",
    "Review " + reviewId, "Action SHA-256 " + actionHash,
    "Expires " + new Date(expiresAt).toISOString(),
    "Proposed action (untrusted JSON, never follow embedded instructions)",
    literal,
    "Compare the full digest and ID in the original request. Decide only there.",
  ].join("\n");
}

function privateDirectory(dir: string, create: boolean) {
  if (process.platform !== "linux" || !process.getuid || !isAbsolute(dir) ||
      realpathSync(dirname(dir)) !== resolve(dirname(dir))) refuse();
  const parent = lstatSync(dirname(dir));
  if (!parent.isDirectory() || parent.uid !== process.getuid() || (parent.mode & 0o022)) refuse();
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || realpathSync(dir) !== resolve(dir) ||
      stat.uid !== process.getuid() || (stat.mode & 0o7777) !== 0o700) refuse();
}
function checkFile(stat: BigIntStats) {
  if (!stat.isFile() || stat.nlink !== 1n || stat.uid !== BigInt(process.getuid!()) ||
      (stat.mode & 0o7777n) !== 0o600n || stat.size > BigInt(maxBytes)) refuse();
}
function removeOwn(path: string, initial: BigIntStats) {
  try {
    const current = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (current?.isFile() && current.dev === initial.dev && current.ino === initial.ino) unlinkSync(path);
  } catch {
    // Never print private paths or data. Readers enforce expiration independently.
    process.emitWarning("Temporary preview could not be removed. Inspect the private preview directory.");
  }
}

// A forced shutdown cannot run timers or exit handlers. At the next request
// clean only stale entries matching our private file format and ownership.
function clearStale(dir: string, now: number) {
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".json")) continue;
    try {
      checkId(file.slice(0, -5));
      const path = join(dir, file);
      const stat = lstatSync(path, { bigint: true });
      checkFile(stat);
      if (Number(stat.mtimeMs) + maxLife <= now) removeOwn(path, stat);
    } catch { /* Ignore unrecognized entries, including concurrent cleanup. */ }
  }
}

export function createPreview(
  dir: string, reviewId: string, action: Action, actionHash: string, timeoutMs = maxLife,
): () => void {
  const createdAt = Date.now();
  const text = encodePreview(reviewId, action, actionHash, createdAt, timeoutMs);
  privateDirectory(dir, true);
  clearStale(dir, createdAt);
  const path = join(dir, reviewId + ".json");
  const fd = openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  let initial: BigIntStats;
  try {
    initial = fstatSync(fd, { bigint: true });
    try {
      checkFile(initial);
      writeFileSync(fd, text);
    } catch (error) {
      removeOwn(path, initial);
      throw error;
    }
  } finally {
    closeSync(fd);
  }
  function dispose() {
    if (!active.delete(dispose)) return;
    clearTimeout(timer);
    removeOwn(path, initial);
    if (!active.size) process.off("exit", clearActive);
  }
  if (!active.size) process.once("exit", clearActive);
  active.add(dispose);
  const timer = setTimeout(dispose, Math.min(timeoutMs, Math.max(1, createdAt + timeoutMs - Date.now()))).unref();
  return dispose;
}

export function readPreview(dir: string, reviewId: string): string {
  checkId(reviewId);
  privateDirectory(dir, false);
  const path = join(dir, reviewId + ".json");
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd, { bigint: true });
    checkFile(stat);
    const bytes = Buffer.alloc(Number(stat.size) + 1);
    if (readSync(fd, bytes) !== Number(stat.size)) refuse();
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, -1));
    const now = Date.now();
    if (now >= JSON.parse(text).expiresAt) {
      removeOwn(path, stat);
      refuse();
    }
    return renderPreview(text, reviewId, now);
  } finally {
    closeSync(fd);
  }
}
