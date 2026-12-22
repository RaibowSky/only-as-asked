// Supplemental host restrictions. "allow" means no additional restriction.
import { createHash } from "node:crypto";
import {
  closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, type BigIntStats,
} from "node:fs";
import { dirname, resolve } from "node:path";
import type { Action, Decision } from "./intent/types.ts";

export type Restrictions = Readonly<{
  digest: string;
  installed: boolean;
  version: 1;
  denyPaths: readonly string[];
  disabledTools: readonly string[];
  confirmPaths: readonly string[];
}>;

const tools = ["oaa_read", "oaa_write", "oaa_script"];
const fields = ["version", "denyPaths", "disabledTools", "confirmPaths"];
const script = "scripts/report_summary.py";
const tickets = "tickets/week.json";
const limit = 16 * 1024;
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const snapshots = new WeakMap<Restrictions, string>();

function check(condition: unknown): asserts condition {
  if (!condition) throw Error("Invalid or unsafe restriction policy");
}

function pathAllowed(path: string): boolean {
  return path === script || path === "data/escalation-queue.json" ||
    /^(?:tickets|reports)\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}\.(?:txt|json|md|csv)$/.test(path) ||
    /^tickets\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}\.jsonl$/.test(path);
}

function entries(value: unknown, valid: (item: string) => boolean, max: number): readonly string[] {
  if (value === undefined) return Object.freeze([]);
  check(Array.isArray(value) && value.length <= max);
  check(value.every((item) => typeof item === "string" && valid(item)));
  check(new Set(value).size === value.length);
  return Object.freeze(value);
}

export function parseRestrictions(text: string): Restrictions {
  // This closed, flat format admits no escaped strings and no colons inside valid values.
  // Each object key must therefore account for exactly one colon, including before JSON.parse
  // collapses repeated keys. Require the integer version literally, without rounding.
  check(typeof text === "string" && Buffer.byteLength(text) <= limit && !text.includes("\\"));
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw Error("Malformed restriction policy");
  }
  check(value && typeof value === "object" && !Array.isArray(value));
  const keys = Object.keys(value);
  check(keys.every((key) => fields.includes(key)) && keys.length === text.split(":").length - 1);
  check(value.version === 1 && /"version"\s*:\s*1\s*[,}]/.test(text));
  const denyPaths = entries(value.denyPaths, pathAllowed, 64);
  const confirmPaths = entries(value.confirmPaths, pathAllowed, 64);
  const disabledTools = entries(value.disabledTools, (tool) => tools.includes(tool), tools.length);
  check(!confirmPaths.some((path) => denyPaths.includes(path)));
  return Object.freeze({ digest: sha(text), installed: true, version: 1, denyPaths, disabledTools, confirmPaths });
}

const defaults: Restrictions = Object.freeze({
  ...parseRestrictions('{"version":1}'),
  installed: false,
  digest: sha("oaa-restrictions-v1:missing"),
});

/** Check existing directories before reading a policy or creating private state.
 * Reject indirect paths, including dangling links. Windows inherits the operator's ACL. */
export function policyDirectory(dir: string, privateMode: boolean): boolean {
  const path = resolve(dir);
  check(!path.startsWith("\\\\"));
  let existing = path;
  while (!lstatSync(existing, { throwIfNoEntry: false })) {
    const parent = dirname(existing);
    check(parent !== existing);
    existing = parent;
  }
  const actual = realpathSync.native(existing);
  check(process.platform === "win32" ? actual.toLowerCase() === existing.toLowerCase() : actual === existing);
  const stat = lstatSync(existing);
  check(stat.isDirectory());
  if (process.getuid) {
    const mask = privateMode && existing === path ? 0o077 : 0o022;
    check(stat.uid === process.getuid() && !(stat.mode & mask));
    if (privateMode && existing === path) {
      // Even private state can be replaced if another account controls its parent directory.
      const parent = lstatSync(dirname(path));
      const sharedTemporary = (parent.mode & 0o1000) && parent.uid === 0;
      check(sharedTemporary || (parent.uid === process.getuid() && !(parent.mode & 0o022)));
    }
  }
  return existing === path;
}

function fileSafe(stat: BigIntStats, privateMode: boolean) {
  check(stat.isFile() && stat.nlink === 1n && stat.size > 0n && stat.size <= BigInt(limit));
  if (process.getuid) {
    check(stat.uid === BigInt(process.getuid()) && !(stat.mode & (privateMode ? 0o7177n : 0o7133n)));
  }
}

function stamp(stat: BigIntStats) {
  return [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join(":");
}

/** Editors may supply ordinary owner-controlled input. Active and archived state must be private. */
export function readPolicySource(file: string, privateMode = true) {
  const path = resolve(file);
  if (!policyDirectory(dirname(path), privateMode)) return;
  const before = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!before) return;
  fileSafe(before, privateMode);
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = fstatSync(fd, { bigint: true });
    fileSafe(stat, privateMode);
    check(stamp(stat) === stamp(before));
    const bytes = Buffer.alloc(Number(stat.size) + 1);
    check(readSync(fd, bytes) === Number(stat.size));
    const after = lstatSync(path, { bigint: true });
    fileSafe(after, privateMode);
    check(stamp(after) === stamp(stat) && stamp(fstatSync(fd, { bigint: true })) === stamp(stat));
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, -1));
    const policy = parseRestrictions(text);
    snapshots.set(policy, stamp(stat));
    return { text, policy };
  } finally {
    closeSync(fd);
  }
}

export function loadRestrictions(file: string): Restrictions {
  return readPolicySource(file)?.policy ?? defaults;
}

/** Call before granting and immediately before spending authority. Revoke the run on any error. */
export function assertRestrictionsCurrent(file: string, policy: Restrictions): void {
  const current = loadRestrictions(file);
  if (policy.digest !== current.digest || snapshots.get(policy) !== snapshots.get(current))
    throw Error("Restriction policy changed. Revoke this task.");
}

/** Input is the host's canonical managed action. All built-in gates still apply. */
export function restrictAction(policy: Restrictions, action: Action): Decision {
  const { toolName, path } = action;
  if (toolName === "oaa_probe") return path === undefined && action.content === undefined ? "allow" : "deny";
  if (!tools.includes(toolName) || policy.disabledTools.includes(toolName) ||
      typeof path !== "string" || !pathAllowed(path)) return "deny";
  // The worker also opens tickets/week.json for the pinned summary script.
  const paths = [path];
  if (toolName === "oaa_script") {
    if (path !== script || policy.disabledTools.includes("oaa_read")) return "deny";
    paths.push(tickets);
  }
  if (paths.some((item) => policy.denyPaths.includes(item))) return "deny";
  return paths.some((item) => policy.confirmPaths.includes(item)) ? "ask" : "allow";
}
