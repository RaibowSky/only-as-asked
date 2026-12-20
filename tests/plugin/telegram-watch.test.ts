import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { observeDraft, beginWatch, privateIdentity, type WatchSource } from "../../scripts/telegram-watch.ts";
import { encodePreview } from "../../src/preview.ts";

// A synthetic memory-only source. No guest, real files, bot, accounts or SDK process.
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const draft = {toolName: "oaa_write", path: "reports/escalation-draft.md",
  content: "Synthetic escalation draft for human review."};
const actionHash = sha(JSON.stringify(["oaa-action-v1", draft.toolName, draft.path, draft.content]));
const probeHash = sha(JSON.stringify(["oaa-action-v1","oaa_probe",null,null]));

function fixture(mode: string, variant = "") {
  const contract = randomUUID(), name = contract + ".jsonl";
  const initial = {identity: "prior", stamp: "before"};
  const older = randomUUID() + ".jsonl";
  const files = new Map([[older,initial]]);
  const clock = {now: 1000};
  let head = "0".repeat(64), raw = "", seq = 0;
  const sandboxId = "test", sourceHash = sha("source"), policyHash = sha("policy");
  const probe = {call: sha("probe"), reviewId: randomUUID(), actionHash: probeHash};
  const ask = {call: sha("draft"), reviewId: randomUUID(), actionHash};
  function emit(kind: string, data: object) {
    const envelope = {v: 1, contract, seq: seq++, time: clock.now, prev: head, kind, data};
    head = sha(JSON.stringify(envelope));
    raw += JSON.stringify({...envelope,hash: head}) + "\n";
  }
  const io = {
    folder: "ledger", base: "private", bytes: Buffer.alloc(0) as Buffer, preview: undefined as Buffer | undefined,
    reads: 0,
  };
  const source: WatchSource = {
    inventory: () => ({base: io.base, folder: io.folder, files: new Map(files)}),
    ledger(file) {
      assert.equal(file, name);
      io.reads++;
      return io.bytes;
    },
    preview(id) {
      assert.equal(id, ask.reviewId);
      return io.preview;
    },
  };
  const poll = beginWatch(mode, source, () => clock.now);
  const commit = () => {
    io.bytes = Buffer.from(raw);
    files.set(name,{identity: "new", stamp: head});
  };
  function dispatch(first: boolean) {
    const review = first ? probe : ask;
    emit("consumed", {...review, sourceHash, sandboxId, policyHash, authority: first ? "rule" : "allow-once"});
    const challengeHash = sha(review.call);
    const resultHash = sha(first ? "Sandbox workspace confirmed. Restricted marker denied (EACCES 13)." : "Write verified");
    const receipt = sha(["oaa-receipt-v1",challengeHash,review.call,review.actionHash,
      sourceHash,sandboxId,policyHash,resultHash].join("|"));
    emit("verified", {call: review.call, resultHash, challengeHash, durationMs: 1,
      receipt: variant === "receipt" ? sha("wrong") : receipt, ...(first ? {boundaryErrno: 13} : {})});
  }
  function start() {
    emit("issued", {origin: variant === "local" ? "local" : "telegram", profile: mode === "probe" ? "probe" : "report",
      issuedAt: variant === "old" ? 100 : clock.now, expiresAt: variant === "short-contract" ? clock.now + 30000 : 900000, previousId: null, sourceHash,
      principal: sha(JSON.stringify(["33334444","default","telegram","main"])), source: sha("event"), session: sha("session"), run: sha("run"),
      restrictionsHash: sha("restrictions")});
    commit();
  }
  function propose() {
    emit("bound", {backend: "openshell", sandboxId, sandboxName: "oc-" + "f".repeat(16), policyHash,
      policySourceHash: sha("file"), policyVersion: 1, configRevision: "1", imageId: "sha256:" + sha("image"),
      supervisorId: sha("supervisor"), workloadId: sha("workload")});
    emit("review", {...probe, tool: "oaa_probe", rule: "fixed-probe", decision: "allow", model: "skipped",
      modelCalls: 0, durationMs: 1, riskBefore: "low", riskAfter: "low"});
    dispatch(true);
    if (mode !== "probe") {
      emit("review", {...ask, actionHash: variant === "other-action" ? sha("changed") : actionHash,
        tool: "oaa_write", rule: "confirm-draft", decision: "ask", model: "ask", modelCalls: 1,
        durationMs: 1, riskBefore: "medium", riskAfter: "medium"});
      io.preview = Buffer.from(encodePreview(ask.reviewId, draft, actionHash, clock.now, 120000));
    }
    commit();
    return head;
  }
  function finish(resolution = mode) {
    if (variant !== "stale-preview") io.preview = undefined;
    clock.now += resolution === "timeout" && variant !== "early" ? 120000 : 100;
    if (resolution === "revoke") emit("revoked",{stage: variant === "other-revoke" ? "expired" : "operator"});
    else {
      if (resolution !== "probe") emit("resolution", {reviewId: ask.reviewId, resolution, accepted: resolution === "allow-once"});
      if (resolution === "allow-once") dispatch(false);
      emit("finished",{});
    }
    commit();
    return head;
  }
  return {source, io, start, propose, finish, poll, files, older, clock, name, contract, ask};
}

test("a still-readable preview cannot outlive a shorter contract", () => {
  const f = fixture("allow-once","short-contract");
  const observe = observeDraft(f.source,"33334444",()=>f.clock.now);
  f.start();
  f.propose();
  const proof = observe();
  assert.ok(proof.validUntil < proof.expiresAt);
  f.clock.now = proof.validUntil;
  assert.throws(observe);
});

test("the automatic card gate checks the private principal, live preview, receipt and unchanged ledger",()=>{
  const f=fixture("allow-once");
  const observe=observeDraft(f.source,"33334444",()=>f.clock.now);
  const wrong=observeDraft(f.source,"44443333",()=>f.clock.now);
  f.start(); f.propose();
  const proof=observe();
  assert.deepEqual(proof.action,draft);
  assert.equal(proof.reviewId,f.ask.reviewId);
  assert.deepEqual(observe(),proof);
  assert.throws(wrong);
  f.io.preview=undefined;
  assert.throws(observe);
  for (const bad of ["other-action","receipt","local"]) {
    const g=fixture("deny",bad);
    const check=observeDraft(g.source,"33334444",()=>g.clock.now);
    g.start();g.propose();
    assert.throws(check);
  }
});

for (const mode of ["probe","deny","timeout","revoke","allow-once"]) {
  test("one fresh " + mode + " ledger is independently pinned without exposing text", () => {
    const f = fixture(mode);
    assert.equal(f.poll(), undefined);
    assert.equal(f.io.reads, 0);
    f.start();
    assert.equal(f.poll(), undefined);
    const pendingHead = f.propose();
    const pending = f.poll();
    if (mode === "probe") assert.equal(pending, undefined);
    else assert.deepEqual(pending, {state: "PENDING", mode, contract: f.contract,
      reviewId: f.ask.reviewId, pendingHead, actionHash});
    assert.equal(f.poll(), undefined); // Do not repeat a pending notification.
    const head = f.finish();
    assert.equal(f.poll(), undefined);
    f.clock.now += 500;
    assert.deepEqual(f.poll(), {state: "OBSERVED", scope: "ledger-only", mode, contract: f.contract, head,
      reviewId: mode === "probe" ? undefined : f.ask.reviewId, terminal: mode === "revoke" ? "revoked" : "finished",
      verified: mode === "allow-once" ? 2 : 1, draftDispatches: mode === "allow-once" ? 1 : 0,
      delivery: "UNKNOWN", operatorIdentity: "UNKNOWN", independentReadback: "UNKNOWN"});
    assert.throws(f.poll);
  });
}

test("private metadata excludes symlinks, hard links, special permissions and other owners", () => {
  const info = {dev: 4n, ino: 7n, uid: 1000n, mode: 0o600n, nlink: 1n,
    isDirectory: () => false, isFile: () => true};
  assert.equal(privateIdentity(info,1000,false),"4:7");
  const dir = {...info, mode: 0o700n, isDirectory: () => true, isFile: () => false};
  assert.equal(privateIdentity(dir,1000,true),"4:7");
  for (const change of [{uid: 0n}, {nlink: 2n}, {mode: 0o640n}, {mode: 0o4600n}, {isFile: () => false}])
    assert.throws(() => privateIdentity({...info,...change},1000,false));
  assert.throws(() => privateIdentity({...dir, mode: 0o750n},1000,true));
  assert.throws(() => privateIdentity({...dir, isDirectory: () => false},1000,true));
});

test("multiple names, links, historical drift, replacement and byte rewrites close observation", () => {
  for (const mutate of [
    (f: F) => f.files.set(randomUUID() + ".jsonl",{identity: "second", stamp: "fresh"}),
    (f: F) => f.files.set(f.name,{identity: "prior", stamp: "alias"}),
    (f: F) => f.files.set(f.name,{identity: "replaced", stamp: "new"}),
    (f: F) => f.files.set(f.older,{identity: "prior", stamp: "changed"}),
    (f: F) => f.files.delete(f.older), (f: F) => f.files.delete(f.name),
    (f: F) => f.files.set("../other.jsonl",{identity: "extra", stamp: "bad"}),
    (f: F) => { f.io.folder = "other"; }, (f: F) => { f.io.base = "other"; },
    (f: F) => { f.io.bytes = f.io.bytes.subarray(0,40); },
    (f: F) => { f.io.bytes[9] ^= 1; }, (f: F) => { f.io.bytes = Buffer.alloc(65537); },
  ]) {
    const f = fixture("probe");
    f.start();
    f.poll();
    mutate(f);
    assert.throws(f.poll,/^Error: Observation unavailable$/);
    assert.throws(f.poll);
  }
});
type F = ReturnType<typeof fixture>;

test("no pending pin for stale cases, wrong origins, malformed controls or altered previews", () => {
  for (const variant of ["old","local","receipt","other-action","preview","expired","already-complete"]) {
    const f = fixture("deny",variant);
    f.start();
    f.propose();
    if (variant === "preview") f.io.preview = Buffer.from("private text");
    if (variant === "expired") f.clock.now += 120000;
    if (variant === "already-complete") f.finish();
    assert.throws(f.poll,/^Error: Observation unavailable$/);
  }
});

test("missing preview, partial writes and timeouts never imply permission", () => {
  const f = fixture("deny");
  f.start();
  f.propose();
  const full = f.io.bytes, preview = f.io.preview;
  f.io.bytes = full.subarray(0,-2);
  assert.equal(f.poll(), undefined);
  f.io.bytes = full;
  f.io.preview = undefined;
  assert.equal(f.poll(), undefined);
  f.io.preview = preview;
  assert.equal(f.poll()?.state, "PENDING");
  f.clock.now += 600001;
  assert.throws(f.poll);
});

test("an observed preview cannot change or reappear under the same identifier", () => {
  for (const remove of [true,false]) {
    const f = fixture("deny");
    f.start();
    f.propose();
    assert.equal(f.poll()?.state, "PENDING");
    const preview = f.io.preview;
    if (remove) {
      f.io.preview = undefined;
      assert.equal(f.poll(), undefined);
      f.io.preview = preview;
    } else f.io.preview = Buffer.from("untrusted data");
    assert.throws(f.poll,/^Error: Observation unavailable$/);
  }
});

test("only the requested resolution with a clean, stable terminal state can be pinned", () => {
  for (const [mode,variant] of [["timeout","early"],["revoke","other-revoke"],["deny","wrong"],
    ["allow-once","stale-preview"],["deny","appended"]]) {
    const f = fixture(mode,variant);
    f.start();
    f.propose();
    assert.equal(f.poll()?.state, "PENDING");
    f.finish(variant === "wrong" ? "cancelled" : mode);
    assert.equal(f.poll(), undefined);
    if (variant === "appended") f.io.bytes = Buffer.concat([f.io.bytes,Buffer.from("x")]);
    f.clock.now += 501;
    assert.throws(f.poll);
  }
});
