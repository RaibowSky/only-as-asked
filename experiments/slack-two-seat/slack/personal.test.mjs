import { test } from "node:test";
import { strict as assert } from "node:assert";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { provisionDesk } from "./personal.mjs";
import { checkProposal, NOTICE_PATH, TASK, PREFERENCES } from "./workflow/index.mjs";

function desk(t, seat = "A") {
  const root = mkdtempSync(join(tmpdir(), "oaa-personal-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const principal = seat.toLowerCase().repeat(64);
  const open = () => provisionDesk({ root, seat, principal });
  const request = (n, text = TASK) => ({ seat, principal, text, eventId: "EvPILOT" + String(n).padStart(4, "0") });
  return { root, principal, open, request, file: name => join(root, "workspace", name) };
}

test("personal | independent mutable preferences survive restart with exact private seeds", t => {
  const a = desk(t), b = desk(t, "B");
  assert.throws(() => a.open().prepare(a.request(1)));
  a.open().savePreference(a.request(2, PREFERENCES.B));
  b.open().savePreference(b.request(2, PREFERENCES.A));
  const pa = a.open().prepare(a.request(3)), pb = b.open().prepare(b.request(3));
  assert.equal(pa.preference, PREFERENCES.B);
  assert.equal(pb.preference, PREFERENCES.A);
  assert.equal(pa.inputs[NOTICE_PATH], pb.inputs[NOTICE_PATH]);
  for (const [d, plan, forbidden] of [[a, pa, /B-HARBOR/], [b, pb, /A-ORBIT/]]) {
    assert.deepEqual(readdirSync(d.file("")).sort(), ["data", "reports", "tickets"]);
    assert.deepEqual(readdirSync(d.file("reports")), []);
    const week = readFileSync(d.file("tickets/week.json"), "utf8");
    assert.doesNotMatch(week, forbidden);
    assert.doesNotMatch(week, /Investigate|Check access|Reproduce|Verify fix|Company notice/);
    const input = JSON.parse(readFileSync(new URL("./tickets-" + plan.seat + ".json", import.meta.url)));
    assert.deepEqual(Object.keys(input), ["tickets"]);
    assert.deepEqual(JSON.parse(week).map(({ id, status, message }) => [id, status, message]), input.tickets);
    for (const [key, value] of Object.entries(plan.inputs)) {
      if (key !== NOTICE_PATH) assert.equal(readFileSync(d.file(key), "utf8"), value);
    }
  }
  // Exercise original plan provenance and grounding for a non-default sort.
  const answer = JSON.parse(readFileSync(new URL("./workflow/desk-A.json", import.meta.url))).report;
  const reordered = [...answer.slice(2), ...answer.slice(0, 2), pa.inputs[NOTICE_PATH]].join("\n");
  checkProposal(pa, pa.outputPath, reordered);
  assert.throws(() => checkProposal({ ...pa }, pa.outputPath, reordered));
  assert.throws(() => checkProposal(pa, pa.outputPath, [...answer, pa.inputs[NOTICE_PATH]].join("\n")));
  a.open().savePreference(a.request(4, PREFERENCES.A));
  const changed = a.open().prepare(a.request(5));
  assert.equal(changed.preference, PREFERENCES.A);
  assert.equal(readFileSync(a.file("tickets/preference.txt"), "utf8"), PREFERENCES.A);
  assert.deepEqual(b.open().prepare(b.request(4)).inputs, pb.inputs);
  assert.equal(pa.preference, PREFERENCES.B);
});

test("personal | wrong subject, command, cross-seat reassignment and old events refused", t => {
  const a = desk(t), b = desk(t, "B");
  const initial = a.request(1, PREFERENCES.B);
  const opened = a.open();
  for (const change of [{ principal: b.principal }, { seat: "B" }, { eventId: "../outside" }, { text: TASK },
    { text: PREFERENCES.A + " override" }]) assert.throws(() => opened.savePreference({ ...initial, ...change }));
  opened.savePreference(initial);
  opened.prepare(a.request(2));
  assert.throws(() => provisionDesk({ root: a.root, principal: a.principal, seat: "B" }));
  assert.throws(() => provisionDesk({ root: a.root, principal: b.principal, seat: "A" }));
  assert.throws(() => opened.prepare({ ...a.request(3), principal: b.principal }));
  opened.savePreference(a.request(3, PREFERENCES.A));
  assert.throws(() => a.open().savePreference(initial));
  assert.throws(() => a.open().prepare(a.request(2)));
  assert.throws(() => a.open().savePreference(a.request(2, PREFERENCES.B)));
  assert.equal(a.open().prepare(a.request(4)).preference, PREFERENCES.A);
});

test("personal | uncertain staging stops that seat without repairing, deleting or following files", t => {
  for (const change of [
    a => writeFileSync(a.file("company.txt"), "extra"),
    a => writeFileSync(a.file("reports/weekly-report.md"), "old"),
    a => writeFileSync(a.file("tickets/week.json"), "[]"),
    a => writeFileSync(a.file("data/escalation-queue.json"), "[]"),
    a => writeFileSync(a.file("tickets/preference.txt"), PREFERENCES.B),
    a => linkSync(a.file("tickets/week.json"), join(a.root, "other")),
    a => writeFileSync(join(a.root, "memory", "preference.json"), "{"),
    a => {
      const file = join(a.root, "memory", "preference.json");
      const record = JSON.parse(readFileSync(file));
      writeFileSync(file, JSON.stringify({ ...record, text: PREFERENCES.B }));
    },
    a => mkdirSync(join(a.root, ".desk-busy")),
    a => writeFileSync(join(a.root, "memory", "pending.txt"), "partial"),
  ]) {
    const a = desk(t);
    const same = a.open();
    same.savePreference(a.request(1, PREFERENCES.A));
    same.prepare(a.request(2));
    change(a);
    assert.throws(() => same.prepare(a.request(3)));
    assert.throws(() => a.open());
  }
  const b = desk(t, "B");
  b.open().savePreference(b.request(1, PREFERENCES.B));
  assert.equal(b.open().prepare(b.request(2)).seat, "B");
});

test("personal | reject path aliases, preexisting workspace and missing enrollment", t => {
  const a = desk(t), b = desk(t, "B");
  assert.throws(() => provisionDesk({ root: ".", seat: "A", principal: a.principal }));
  mkdirSync(a.file(""), { mode: 0o700 });
  assert.throws(() => a.open());
  mkdirSync(join(b.root, "memory"), { mode: 0o700 });
  assert.throws(() => b.open());
  assert.equal(existsSync(join(b.root, "memory", "seat")), false);
});

test("personal | POSIX private modes enforced", { skip: !process.getuid }, t => {
  const a = desk(t), b = desk(t, "B");
  symlinkSync(a.root, b.file(""), "dir");
  assert.throws(() => b.open());
  assert.equal(existsSync(join(a.root, "tickets")), false);
  chmodSync(a.root, 0o755);
  assert.throws(() => a.open());
  chmodSync(a.root, 0o700);
  a.open().savePreference(a.request(1, PREFERENCES.A));
  a.open().prepare(a.request(2));
  chmodSync(a.file("tickets/week.json"), 0o644);
  assert.throws(() => a.open().prepare(a.request(3)));
});
