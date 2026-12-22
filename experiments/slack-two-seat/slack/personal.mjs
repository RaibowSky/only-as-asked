// Trusted employee host only. The authenticated caller serializes the entire
// operation through dispatch and readback. No Slack or sandbox API lives here.
import { createHash } from "node:crypto";
import { closeSync, constants, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync,
  renameSync, rmdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { policyDirectory } from "../src/restrictions.ts";
import { FIRST, PEOPLE } from "./people.mjs";
import { createDesk, TASK, readPrivate, saveNew } from "./workflow/index.mjs";

function check(ok) {
  if (!ok) throw Error("Personal desk refused");
}
const exists = file => !!lstatSync(file, { throwIfNoEntry: false });
const make = dir => mkdirSync(dir, { mode: 0o700 });
const digest = values => createHash("sha256").update(JSON.stringify(values)).digest("hex");

// Pure check for Linux metadata. provisionDesk never accepts UID/GID claims
// from a caller. Its real stat comparisons always use the current process.
export function checkDeskOwner(stat, directory, uid, gid) {
  check(typeof directory === "boolean" && Number.isSafeInteger(uid) && Number.isSafeInteger(gid) &&
    uid >= 1000 && gid >= 1000 && uid < 0xffffffff && gid < 0xffffffff &&
    stat.uid === uid && stat.gid === gid &&
    stat.mode === (directory ? 0o40700 : 0o100600));
}
function checkOwnership(path, directory) {
  if (process.platform === "win32") return; // Local file exercises only.
  const uid = process.getuid(), gid = process.getgid();
  check(uid === process.geteuid() && gid === process.getegid());
  checkDeskOwner(lstatSync(path), directory, uid, gid);
}
function privateDirectory(dir) {
  check(policyDirectory(dir, true));
  checkOwnership(dir, true);
}
function readOwned(file) {
  checkOwnership(file, false);
  const text = readPrivate(file); // also checks type, link count and inode stability
  checkOwnership(file, false);
  return text;
}
function flush(dir) {
  if (process.platform === "win32") return; // Windows offline tests only.
  const fd = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
function inventory(dir, names) {
  privateDirectory(dir);
  const actual = readdirSync(dir);
  check(actual.length === names.length && names.every(name => actual.includes(name)));
}

// The read-only notice is mounted separately. The only host-side workspace
// changes after initialization are validated updates to the sort preference.
const directories = { data: ["escalation-queue.json"], tickets: ["week.json", "preference.txt"], reports: [] };
const paths = ["data/escalation-queue.json", "tickets/week.json", "tickets/preference.txt"];

function inspect(workspace) {
  inventory(workspace, Object.keys(directories));
  for (const [sub, files] of Object.entries(directories)) inventory(join(workspace, sub), files);
  return paths.map(path => readOwned(join(workspace, path)));
}
function stage(workspace, memory, plan) {
  const stamp = join(memory, "seed.sha256");
  const expected = paths.map(path => plan.inputs[path]);
  const fingerprint = values => digest([plan.seat, plan.principal, ...values]);
  const next = fingerprint(expected);
  if (!exists(stamp)) {
    make(workspace);
    for (const name of Object.keys(directories)) make(join(workspace, name));
    paths.forEach((path, i) => saveNew(join(workspace, path), expected[i]));
    for (const name of Object.keys(directories)) flush(join(workspace, name));
    flush(workspace);
    saveNew(stamp, next);
  } else {
    const previous = inspect(workspace);
    check(readOwned(stamp) === fingerprint(previous) &&
      previous[0] === expected[0] && previous[1] === expected[1]);
    if (previous[2] !== expected[2]) {
      const preference = join(workspace, paths[2]);
      // Keep temporary files out of the remote seed.
      const pending = join(memory, "pending.txt");
      saveNew(pending, expected[2]);
      renameSync(pending, preference);
      flush(join(workspace, "tickets"));
      saveNew(stamp + ".new", next);
      renameSync(stamp + ".new", stamp);
    }
  }
  check(readOwned(stamp) === next && fingerprint(inspect(workspace)) === next);
}

export function provisionDesk({ seat, principal, root }) {
  check(PEOPLE.some(p => p.seat === seat) && typeof principal === "string" &&
    /^[a-f0-9]{64}$/.test(principal) && typeof root === "string" && resolve(root) === root);
  privateDirectory(root);
  const memory = join(root, "memory");
  const events = join(memory, "events");
  const workspace = join(root, "workspace");
  const lock = join(root, ".desk-busy");
  const owner = join(memory, "seat");
  const preference = join(memory, "preference.json");
  const marker = join(memory, "seed.sha256");

  function validate() {
    privateDirectory(root);
    privateDirectory(memory);
    const seeded = exists(marker), configured = exists(preference);
    inventory(memory, ["events", "seat", ...(configured ? ["preference.json"] : []),
      ...(seeded ? ["seed.sha256"] : [])]);
    privateDirectory(events);
    check(readOwned(owner) === JSON.stringify(["personal-v2", seat, principal]));
    check(exists(workspace) === seeded && (!seeded || configured));
    if (configured) {
      const raw = readOwned(preference);
      let eventId, text;
      try { ({ eventId, text } = JSON.parse(raw)); }
      catch { throw Error("Personal desk refused"); }
      check(typeof eventId === "string" && /^Ev[A-Z0-9]{8,18}$/.test(eventId) &&
        Object.values(FIRST).includes(text) &&
        raw === JSON.stringify({ version: 2, seat, principal, eventId, text }) &&
        readOwned(join(events, eventId)) === digest([seat, principal, eventId, text]));
    }
    if (seeded) check(readOwned(marker) === digest([seat, principal, ...inspect(workspace)]));
  }
  function release() {
    flush(memory);
    flush(root);
    rmdirSync(lock);
    flush(root);
  }
  check(!exists(lock));
  if (!exists(memory)) {
    check(!exists(workspace));
    make(lock);
    flush(root);
    make(memory);
    make(events);
    createDesk({ seat, principal, directory: memory, persistent: true });
    validate();
    release();
  }
  validate();
  const desk = createDesk({ seat, principal, directory: memory, persistent: true });

  function run({ seat: actor, principal: subject, eventId, text, notice }, save) {
    check(actor === seat && subject === principal && typeof eventId === "string" &&
      /^Ev[A-Z0-9]{8,18}$/.test(eventId) &&
      (save ? Object.values(FIRST).includes(text) : text === TASK));
    const job = { seat, principal, eventId, text, ...(notice === undefined ? {} : { notice }) };
    validate();
    make(lock);
    flush(root);
    validate();
    const event = join(events, eventId);
    if (exists(event) || (!save && !exists(preference))) {
      release();
      throw Error("Repeated event or missing preference");
    }
    // An interrupted mutation leaves the lock in place. Never recover by
    // silently rerunning a reserved event or replacing a damaged workspace.
    const reservation = digest([seat, principal, eventId, text]);
    saveNew(event, reservation);
    check(readOwned(event) === reservation);
    flush(events);
    const result = save ? desk.savePreference(job) : desk.prepare(job);
    if (!save) stage(workspace, memory, result);
    validate();
    release();
    return result;
  }
  return Object.freeze({
    savePreference: job => run(job, true),
    prepare: job => run(job, false),
  });
}
