// Private, local-only operator commands for additional restrictions.
import { randomUUID } from "node:crypto";
import {
  closeSync, constants, fsyncSync, linkSync, mkdirSync, openSync, readdirSync,
  renameSync, rmdirSync, unlinkSync, writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  assertRestrictionsCurrent, loadRestrictions, parseRestrictions, policyDirectory, readPolicySource,
  type Restrictions,
} from "../src/restrictions.ts";

const active = fileURLToPath(new URL("../.local/policy/active.json", import.meta.url));
const usage = "Usage: policy.ts validate FILE | install FILE | show | list | export NEW_FILE [DIGEST] | reset";
const hashPattern = /^[a-f0-9]{64}$/;

function ensure(dir: string) {
  if (policyDirectory(dir, true)) return;
  if (!policyDirectory(dirname(dir), false)) throw Error("Missing trusted directory");
  mkdirSync(dir, { mode: 0o700 });
  if (!policyDirectory(dir, true)) throw Error("Private directory required");
}

function syncDirectory(dir: string) {
  if (process.platform === "win32") return;
  const fd = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

// Only the fixed active file may be replaced. Publish exports and history without overwriting.
function publish(file: string, text: string, replace?: Restrictions) {
  const dir = dirname(file);
  if (!policyDirectory(dir, !!replace)) throw Error("Missing destination");
  const temporary = join(dir, ".policy-" + randomUUID() + ".tmp");
  const fd = openSync(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY |
    (constants.O_NOFOLLOW ?? 0), 0o600);
  let moved = false;
  try {
    try {
      writeFileSync(fd, text, "utf8");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (replace) {
      assertRestrictionsCurrent(file, replace);
      renameSync(temporary, file);
      moved = true;
    } else {
      linkSync(temporary, file);
    }
  } finally {
    if (!moved) unlinkSync(temporary);
  }
  syncDirectory(dir);
}

function historyEntry(history: string, digest: string) {
  if (!hashPattern.test(digest)) throw Error("Invalid digest");
  const entry = readPolicySource(join(history, digest + ".json"));
  if (entry && entry.policy.digest !== digest) throw Error("Corrupt policy archive");
  return entry;
}

function archive(history: string, entry: NonNullable<ReturnType<typeof readPolicySource>>) {
  const { text, policy } = entry;
  if (!historyEntry(history, policy.digest)) publish(join(history, policy.digest + ".json"), text);
}

function summary(p: Restrictions) {
  return {
    digest: p.digest, version: p.version, disabledTools: p.disabledTools.length,
    denyPaths: p.denyPaths.length, confirmPaths: p.confirmPaths.length,
  };
}

export function runPolicy(args: string[], activeFile = active) {
  const [command, file, digest] = args;
  const target = resolve(activeFile);
  const dir = dirname(target);
  const history = join(dir, "history");
  const arity = args.length;
  if (command === "show" && arity === 1) return loadRestrictions(target);
  if (command === "list" && arity === 1) {
    const current = loadRestrictions(target);
    const revisions = policyDirectory(history, true)
      ? readdirSync(history).filter((s) => /^[0-9a-f]{64}\.json$/.test(s)).sort().map((name) => {
          const revision = historyEntry(history, name.slice(0, 64));
          if (!revision) throw Error("Missing archive");
          return summary(revision.policy);
        })
      : [];
    return { activeDigest: current.digest, installed: current.installed, revisions };
  }
  if (command === "export" && (arity === 2 || arity === 3) && file) {
    const entry = digest === undefined ? readPolicySource(target) : historyEntry(history, digest);
    if (digest !== undefined && !entry) throw Error("Unknown revision");
    const text = entry?.text ?? '{"version":1}\n';
    const destination = resolve(file);
    const relative = destination.slice(dir.length);
    if (destination.toLowerCase().startsWith(dir.toLowerCase()) && /^[\\/]/.test(relative))
      throw Error("Export outside policy state");
    publish(destination, text);
    return { exported: true, ...summary(parseRestrictions(text)) };
  }

  const input = command === "validate" || command === "install";
  if (input ? arity !== 2 || !file : command !== "reset" || arity !== 1) throw Error(usage);
  const next = input ? readPolicySource(file, false) : undefined;
  if (input && !next) throw Error("Missing candidate");
  if (command === "validate") return { valid: true, ...summary(next!.policy) };

  // Serialize operator updates. A stale lock blocks further edits until an operator checks it.
  if (!policyDirectory(dirname(dir), false)) ensure(dirname(dir));
  ensure(dir);
  const lock = join(dir, ".update.lock");
  mkdirSync(lock, { mode: 0o700 });
  try {
    const old = readPolicySource(target);
    const previous = old?.policy ?? loadRestrictions(target);
    if (next || old) ensure(history);
    if (old) archive(history, old);
    if (next) {
      archive(history, next);
      publish(target, next.text, previous);
    } else if (old) {
      assertRestrictionsCurrent(target, previous);
      unlinkSync(target);
      syncDirectory(dir);
    }
    const current = loadRestrictions(target);
    if (next ? current.digest !== next.policy.digest : current.installed)
      throw Error("Policy did not persist");
    return { installed: current.installed, ...summary(current) };
  } finally {
    rmdirSync(lock);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    console.log(JSON.stringify(runPolicy(process.argv.slice(2)), null, 2));
  } catch {
    console.error("Policy command failed. Check syntax, access, policy contents and update lock.\n" + usage);
    process.exitCode = 1;
  }
}
