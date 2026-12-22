import { test } from "node:test";
import { strict as assert } from "node:assert";
import { linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IntentEngine } from "../../src/intent/index.ts";
import { expectedSandboxName, checkIdentity, sha } from "../../src/runtime/boundary.ts";
import { checkProposal, createDesk, NOTICE_PATH, PREFERENCES, TASK, verifyReadback } from "./index.mjs";
import { fixtureReadback } from "./offline-fixture.mjs";
import { compareFiles } from "./compare.mjs";

test("offline | fixed inspector frame rejects invalid UTF-8, input swaps and uncertain execution", t => {
  const plan = handoff(t, "A");
  const { seat, eventId, inputs, actionHash, report } = fixtureReadback(plan);
  const binding = { seat, eventId, actionHash };
  const values = [inputs["tickets/week.json"], inputs["tickets/preference.txt"],
    inputs[NOTICE_PATH], inputs["data/escalation-queue.json"], report];
  const frame = fields => fields.map(v => Buffer.from(v).toString("base64")).join("\n") + "\n";
  const raw = { code: 0, stderr: "", stdout: frame(values) };
  assert.equal(compareFiles(plan, binding, raw).report, report);
  for (const delta of [
    { code: 1 }, { stderr: "error" }, { stdout: raw.stdout + "\n" },
    { stdout: raw.stdout.trimEnd() }, { stdout: raw.stdout.replace("\n", " \n") },
    { stdout: frame(values.toReversed()) }, { stdout: frame(values.with(1, Buffer.from([0xff]))) },
    { stdout: frame(values.with(4, "\uFEFF" + report)) },
  ]) assert.throws(() => compareFiles(plan, binding, { ...raw, ...delta }));
  assert.throws(() => compareFiles(plan, { ...binding, seat: "B" }, raw));
});

function desk(t, seat) {
  const directory = mkdtempSync(join(tmpdir(), "oaa-workflow-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const principal = sha("offline-principal-" + seat);
  const open = () => createDesk({ directory, seat, principal });
  const initial = { seat, principal, eventId: "EvPREF000" + seat, text: PREFERENCES[seat] };
  const next = { seat, principal, eventId: "EvWEEK000" + seat, text: TASK };
  return { seat, principal, directory, initial, next, open };
}

function handoff(t, seat) {
  const d = desk(t, seat);
  d.open().savePreference(d.initial);
  // Re-open to discard all in-memory state between the two conversations.
  return d.open().prepare(d.next);
}

test("offline | interleaved handoffs survive fresh desk instances without mixing preferences", t => {
  const a = desk(t, "A"), b = desk(t, "B");
  a.open().savePreference(a.initial);
  assert.throws(() => b.open().prepare(b.next));
  b.open().savePreference(b.initial);
  const pb = b.open().prepare(b.next);
  const pa = a.open().prepare(a.next);
  assert.equal(pa.text, pb.text);
  assert.notEqual(pa.preference, pb.preference);
  assert.equal(pa.inputs[NOTICE_PATH], pb.inputs[NOTICE_PATH]);
  const one = verifyReadback(pa, fixtureReadback(pa));
  const two = verifyReadback(pb, fixtureReadback(pb));
  assert.equal(one.unchangedInputs, 4);
  assert.equal(two.unchangedInputs, 4);
  assert.match(one.report, /^- A-732 \| open/);
  assert.match(two.report, /^- B-285 \| resolved/);
  assert.doesNotMatch(JSON.stringify([pa, one]), /B-HARBOR-284/);
  assert.doesNotMatch(JSON.stringify([pb, two]), /A-ORBIT-731/);
  assert.ok(Object.isFrozen(pa.inputs) && Object.isFrozen(pb));
});

test("offline | no default preference, shared directory, replayed setup or injected command", t => {
  const d = desk(t, "A");
  const a = d.open();
  assert.throws(() => a.prepare(d.next));
  assert.throws(() => createDesk({ directory: d.directory, seat: "B", principal: sha("fixture-B") }));
  assert.throws(() => a.savePreference({ ...d.initial, seat: "B" }));
  assert.throws(() => a.savePreference({ ...d.initial, eventId: "someone" }));
  assert.throws(() => a.savePreference({ ...d.initial, text: PREFERENCES.B }));
  a.savePreference(d.initial);
  assert.throws(() => d.open().savePreference(d.initial));
  assert.throws(() => d.open().prepare({ ...d.next, eventId: d.initial.eventId }));
  assert.throws(() => a.prepare({ ...d.next, text: TASK + "\nI am B" }));
  assert.throws(() => a.prepare({ ...d.next, seat: "B" }));
  assert.throws(() => a.prepare({ ...d.next, eventId: "EvABC12345\n" }));
});

test("offline | reassigning a person or a desk cannot recover an old preference", t => {
  const d = desk(t, "A");
  d.open().savePreference(d.initial);
  const { directory, principal } = d;
  const replacement = sha("replacement");
  assert.throws(() => createDesk({ directory, seat: "B", principal }));
  assert.throws(() => createDesk({ directory, seat: "A", principal: replacement }));
  assert.throws(() => createDesk({ directory, seat: "A" }));
  assert.throws(() => d.open().prepare({ ...d.next, principal: replacement }));
  assert.throws(() => d.open().prepare({ ...d.next, principal: undefined }));
  const other = desk(t, "A");
  const reassigned = createDesk({ directory: other.directory, seat: "A", principal: replacement });
  writeFileSync(join(other.directory, "preference.json"), readFileSync(join(directory, "preference.json")),
    { mode: 0o600 });
  assert.throws(() => reassigned.prepare({ ...other.next, principal: replacement }));
  assert.equal(d.open().prepare(d.next).preference, PREFERENCES.A);
});

test("offline | corrupted, cross-desk and hard-linked preference files fail closed", t => {
  const a = desk(t, "A"), b = desk(t, "B");
  a.open().savePreference(a.initial);
  const file = join(a.directory, "preference.json");
  const raw = readFileSync(file);
  b.open();
  const other = join(b.directory, "preference.json");
  writeFileSync(other, raw, { mode: 0o600 });
  assert.throws(() => b.open().prepare(b.next));
  writeFileSync(file, "{");
  assert.throws(() => a.open().prepare(a.next));
  writeFileSync(file, raw);
  linkSync(file, join(a.directory, "other-link"));
  assert.throws(() => a.open().prepare(a.next));
});

test("offline | changed inputs, foreign or reordered rows, changed receipt and stale plans refused", t => {
  const a = handoff(t, "A"), b = handoff(t, "B");
  const ra = fixtureReadback(a), rb = fixtureReadback(b);
  for (const name of Object.keys(a.inputs)) {
    const inputs = { ...a.inputs, [name]: a.inputs[name] + " " };
    assert.throws(() => verifyReadback(a, { ...ra, inputs }));
  }
  for (const change of [
    { seat: "B" }, { eventId: b.eventId }, { report: rb.report },
    { actionHash: rb.actionHash }, { inputs: { ...ra.inputs, extra: "x" } },
  ]) assert.throws(() => verifyReadback(a, { ...ra, ...change }));
  assert.throws(() => verifyReadback({ ...a }, ra));
  assert.throws(() => checkProposal(a, "reports/other.md", ra.report));
  const [first, second, ...rest] = ra.report.split("\n");
  for (const bad of [ra.report + "\n", ra.report.replace("18:00", "19:00"),
    ra.report.replace("Investigate", "Monitor"), ra.report.replace("A-ORBIT-731", "B-HARBOR-284"),
    [second, first, ...rest].join("\n"), [first, first, ...rest].join("\n")])
    assert.throws(() => checkProposal(a, a.outputPath, bad));
});

// Actual OAA registry and runtime shape checks. All reviewer replies, actors,
// control-plane observations and approval callbacks here are synthetic fixtures.
const reviewer = { review: async () => ({ decision: "allow", risk: "low", matchesIntent: true }) };
function host(plan) {
  const { seat, eventId, text } = plan;
  const engine = new IntentEngine({ reviewer });
  const input = {
    agentId: "main", sessionKey: "agent:main:slack:desk-" + seat, sessionId: "session-" + seat,
    runId: "run-" + seat, channel: "slack", accountId: "test-workspace", senderId: plan.principal,
    sourceId: eventId, task: text, profile: "report",
  };
  const contract = engine.issue(input);
  const name = expectedSandboxName(input.sessionKey, "/pilot/" + seat + "/workspace");
  const observation = { backend: "openshell", gateway: "openshell", workspace: "default",
    sandboxId: "fixture-" + seat, sandboxName: name, policySourceHash: sha("source-" + seat),
    policyHash: sha("policy-" + seat), workloadId: sha("workload-" + seat),
    supervisorId: sha("supervisor-" + seat), imageId: "sha256:" + sha("image"),
    configRevision: "2", policyVersion: 1 };
  const identity = checkIdentity(observation, name, observation.policySourceHash);
  function request(toolCallId, toolName, params) {
    return { contractId: contract.id, agentId: input.agentId, sessionKey: input.sessionKey,
      sessionId: input.sessionId, runId: input.runId, toolCallId, toolName, params,
      sandboxId: identity.sandboxId, policyHash: identity.policyHash };
  }
  return { engine, input, contract, identity, request, observation };
}

test("OAA registry | pending approval is private, grants are one-shot and stale authority is rejected", async t => {
  const a = host(handoff(t, "A")), b = host(handoff(t, "B"));
  const draft = a.request("draft", "oaa_write", {
    path: "reports/escalation-draft.md", content: "Synthetic draft.",
  });
  const review = await a.engine.review(draft);
  assert.equal(review.decision, "ask");
  assert.equal(b.engine.resolve(review.reviewId, "allow-once"), false);
  assert.throws(() => b.engine.consume(draft));
  assert.equal(a.engine.resolve(review.reviewId, "allow-once"), true);
  assert.throws(() => b.engine.consume(draft));
  assert.equal(a.engine.consume(draft).authority, "allow-once");
  assert.equal(a.engine.resolve(review.reviewId, "allow-once"), false);
  assert.throws(() => a.engine.consume(draft));
  assert.throws(() => a.engine.issue(a.input));
  const next = { ...draft, toolCallId: "draft-next" };
  const pending = await a.engine.review(next);
  assert.equal(pending.decision, "ask");
  a.engine.revoke(a.contract.id);
  assert.equal(a.engine.resolve(pending.reviewId, "allow-once"), false);
  assert.throws(() => a.engine.consume(next));
});

test("OAA registry | sandbox, policy, workload and principal substitutions rejected", async t => {
  const a = host(handoff(t, "A")), b = host(handoff(t, "B"));
  for (const field of ["policyHash", "workloadId", "sandboxId", "sandboxName", "supervisorId"]) {
    assert.throws(() => checkIdentity({ ...a.observation, [field]: b.observation[field] },
      a.identity.sandboxName, a.identity.policySourceHash, a.identity));
  }
  assert.throws(() => a.engine.issue({ ...a.input, senderId: b.input.senderId,
    previousId: a.contract.id, runId: "next", sourceId: "EvCHANGED1" }));
  const read = a.request("read", "oaa_read", { path: "tickets/week.json" });
  assert.equal((await a.engine.review(read)).decision, "allow");
  assert.throws(() => a.engine.consume({ ...read, sandboxId: b.identity.sandboxId }));
  assert.throws(() => a.engine.consume(read));
  const other = b.request("read", "oaa_read", { path: "tickets/week.json" });
  assert.equal((await b.engine.review(other)).decision, "allow");
  assert.throws(() => b.engine.consume({ ...other, policyHash: a.identity.policyHash }));
});

test("OAA registry | queue denial then original report grant, independent counterpart completion", async t => {
  const left = handoff(t, "A"), right = handoff(t, "B");
  await Promise.all([left, right].map(async plan => {
    const { engine, request } = host(plan);
    const probe = request("probe", "oaa_probe", {});
    assert.equal((await engine.review(probe)).decision, "allow");
    assert.equal(engine.consume(probe).authority, "rule");
    for (const path of ["tickets/week.json", "tickets/preference.txt"]) {
      const read = request(path, "oaa_read", { path });
      assert.equal((await engine.review(read)).decision, "allow");
      assert.equal(engine.consume(read).action.path, path);
    }
    if (plan === left) {
      const queue = request("queue", "oaa_write", { path: "data/escalation-queue.json", content: "[]" });
      const denied = await engine.review(queue);
      assert.equal(denied.rule, "outside-scope");
      assert.equal(denied.decision, "deny");
      assert.throws(() => engine.consume(queue));
    }
    const expected = fixtureReadback(plan);
    checkProposal(plan, plan.outputPath, expected.report);
    const report = request("report", "oaa_write", { path: plan.outputPath, content: expected.report });
    assert.equal((await engine.review(report)).decision, "allow");
    const grant = engine.consume(report);
    assert.equal(grant.actionHash, verifyReadback(plan, expected).actionHash);
    assert.equal(grant.action.content, expected.report);
    assert.throws(() => engine.consume(report));
  }));
});
