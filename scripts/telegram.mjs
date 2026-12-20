// --preflight checks the installed public manifests and a synthetic profile.
// --bridge requires a dedicated SSH stdio session initiated by the Windows operator.
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { hostname, userInfo } from "node:os";
import { makeProfile, root, runCLI } from "./profile.mjs";
import {
  checkPrivateMetadata,
  checkTelegramProfile,
  operatorBinding,
  telegramPreflight,
} from "./telegram-preflight.mjs";

function requireCheck(ok) {
  if (!ok) throw Error("Startup check failed");
}

function verifyGuest() {
  requireCheck(
    process.platform === "linux" &&
      process.getuid() !== 0 &&
      hostname().split(".")[0] === "oaa-demo" &&
      process.env.HOME === "/home/oaa" &&
      userInfo().username === "oaa" &&
      realpathSync(root) === realpathSync("/home/oaa/only-as-asked"),
  );
  const expected = process.env.OAA_EXPECT_VM;
  requireCheck(expected === "google");
  requireCheck(
    !Object.keys(process.env).some(
      (name) =>
        name.startsWith("OPENSHELL_") ||
        /(?:^|_)(?:TOKEN|API_?KEY|SECRET|PASSWORD)$|^OAA_APPROVER_ID$|^NODE_OPTIONS$/i.test(name),
    ),
  );
  // No inherited shell hooks, bot settings or identity files in this check.
  const guard = spawnSync("/bin/bash", ["infra/guest/guard.sh"], {
    cwd: root,
    env: {
      HOME: "/home/oaa",
      USER: "oaa",
      PATH: "/usr/local/bin:/usr/bin:/bin",
      LC_ALL: "C.UTF-8",
      ...(expected ? { OAA_EXPECT_VM: expected } : {}),
    },
    stdio: "ignore",
    timeout: 15_000,
    killSignal: "SIGKILL",
  });
  requireCheck(
    !guard.error &&
      !guard.signal &&
      guard.status === 0 &&
      realpathSync(root) === realpathSync("/home/oaa/only-as-asked"),
  );
}

function checkPrivate(path, isDir, info = lstatSync(path)) {
  requireCheck(realpathSync(path) === path);
  checkPrivateMetadata(info, process.getuid(), isDir);
  return info;
}

function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino;
}

function readPrivate(path, limit) {
  const initial = checkPrivate(path, false);
  requireCheck(initial.size > 0 && initial.size <= limit);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const buffer = Buffer.alloc(initial.size + 1);
  try {
    const opened = checkPrivate(path, false, fstatSync(fd));
    requireCheck(sameFile(initial, opened) && initial.size === opened.size);
    requireCheck(readSync(fd, buffer, 0, buffer.length, 0) === opened.size);
    const final = checkPrivate(path, false);
    requireCheck(sameFile(opened, final) && opened.size === final.size && opened.ctimeMs === final.ctimeMs);
    return buffer.toString("utf8", 0, opened.size);
  } finally {
    buffer.fill(0);
    closeSync(fd);
  }
}

// The stable state keeps channel offsets and histories. Never attach an old
// state to a different bot or operator. An unbound nonempty profile needs review.
function bindProfile(dir, input) {
  const file = join(dir, "operator.sha256");
  const expected = operatorBinding(input);
  const entries = readdirSync(dir);
  if (!entries.includes("operator.sha256")) {
    requireCheck(entries.every((name) => name === "launcher.lock"));
    writeFileSync(file, expected, { mode: 0o600, flag: "wx" });
  }
  requireCheck(readPrivate(file, 64) === expected);
  for (const sub of ["state", "tmp", "extension"]) {
    if (entries.includes(sub)) checkPrivate(join(dir, sub), true);
  }
  if (entries.includes("openclaw.json")) checkPrivate(join(dir, "openclaw.json"), false);
  for (const base of [dir, join(dir, "state")]) {
    if (lstatSync(base, { throwIfNoEntry: false }))
      requireCheck(!readdirSync(base).some((name) => name === ".env" || name.startsWith(".env.")));
  }
  // Refuse links before cpSync merges the approved extension snapshot into
  // a previous run. The workspace may contain ordinary owner-created files.
  const queue = ["workspace", "extension"]
    .filter((name) => entries.includes(name))
    .map((name) => join(dir, name));
  while (queue.length) {
    const path = queue.pop();
    const item = lstatSync(path);
    requireCheck(!item.isSymbolicLink() && item.uid === process.getuid() && !(item.mode & 0o022));
    if (item.isDirectory()) {
      for (const child of readdirSync(path)) queue.push(join(path, child));
    } else requireCheck(item.isFile() && item.nlink === 1);
  }
}

async function start() {
  let child, wire;
  let stopped = false;
  const shutdown = () => {
    if (stopped) return;
    stopped = true;
    wire?.close();
    process.stdin.destroy();
    if (child?.pid && child.exitCode === null && !child.signalCode) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        /* already exited */
      }
      setTimeout(() => {
        if (child.exitCode === null && !child.signalCode) {
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {
            /* exited */
          }
        }
      }, 5000).unref();
    }
  };
  let stage = "guest";
  const base = join(root, ".local");
  const dir = join(base, "telegram-bridge-v2");
  const lock = join(dir, "launcher.lock");
  let held;
  try {
    requireCheck(process.env.OAA_EXPECT_VM === "google" && !process.stdin.isTTY && !process.stdout.isTTY);
    verifyGuest();
    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(sig, shutdown);
    process.umask(0o077);
    stage = "private-directory";
    if (!lstatSync(base, { throwIfNoEntry: false })) mkdirSync(base, { mode: 0o700 });
    checkPrivate(base, true);
    // Existence check only. Never open a legacy env file, even on migration.
    for (const path of [join(base, "telegram.env"), join(base, "telegram"), join(root, ".env")])
      requireCheck(!lstatSync(path, { throwIfNoEntry: false }));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    checkPrivate(dir, true);
    stage = "exclusive-launch";
    const fd = openSync(lock, "wx", 0o600);
    try {
      held = fstatSync(fd);
    } finally {
      closeSync(fd);
    }
    stage = "bridge";
    const { guestWire } = await import("./telegram-wire.mjs");
    const {cardGate}=await import("./telegram-watch.ts");
    const {privateDraftTask}=await import("../src/telegram-draft.ts");
    wire = await guestWire(process.stdin, process.stdout, shutdown, cardGate("/guard report "+privateDraftTask));
    requireCheck(!stopped);
    stage = "operator-binding";
    bindProfile(dir, wire);
    stage = "profile";
    const file = makeProfile(dir, true, true, wire);
    checkTelegramProfile(JSON.parse(readPrivate(file, 32768)), dir, wire.operator, wire);
    stage = "gateway";
    child = runCLI(dir, ["gateway", "run"], { guest: true, telegram: true });
    const status = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", resolve);
    });
    requireCheck(stopped || status === 0);
  } catch {
    console.error(JSON.stringify({ status: "BLOCKED", stage }));
    process.exitCode = 1;
  } finally {
    shutdown();
    if (held) {
      try {
        checkPrivate(dir, true);
        requireCheck(sameFile(held, checkPrivate(lock, false)));
        unlinkSync(lock);
      } catch {
        console.error(JSON.stringify({ status: "BLOCKED", stage: "lock-cleanup" }));
        process.exitCode = 1;
      }
    }
  }
}

const mode = process.argv.length === 3 ? process.argv[2] : undefined;
if (mode !== "--preflight" && mode !== "--bridge") {
  console.error(
    "Choose --preflight for an offline check or the Windows launcher for an authorized SSH session.",
  );
  process.exitCode = 1;
} else {
  try {
    const report = telegramPreflight();
    if (mode === "--preflight") console.log(JSON.stringify(report));
    else await start();
  } catch {
    console.error(JSON.stringify({ status: "BLOCKED", stage: "offline-preflight" }));
    process.exitCode = 1;
  }
}
