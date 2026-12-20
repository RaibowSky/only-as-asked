import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";

const { diagnostic, observeTelegramLedger } =
  await import(new URL("../../scripts/telegram-evidence.mjs", import.meta.url).href);
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

// Entirely synthetic in-memory rows, never stored in the evidence archive.
function fixture(mode: string, options: {
  origin?: string; stage?: string; wait?: number; content?: string; result?: string;
} = {}) {
  const contract = randomUUID(), sourceHash = sha("unit-source"), policyHash = sha("unit-policy");
  const sandboxId = "test", rows: string[] = [];
  let head = "0".repeat(64), time = 1000;
  function emit(kind: string, data: object) {
    const event = { v: 1, contract, seq: rows.length, time: time++, prev: head, kind, data };
    head = sha(JSON.stringify(event));
    rows.push(JSON.stringify({ ...event, hash: head }));
  }
  emit("issued", {
    restrictionsHash: sha("unit-restrictions"), profile: mode === "probe" ? "probe" : "report",
    issuedAt: time, expiresAt: time + 600_000, previousId: null, origin: options.origin ?? "telegram",
    sourceHash, principal: sha("synthetic"), source: sha("source"), session: sha("sess"), run: sha("run"),
  });
  emit("bound", { backend: "openshell", sandboxId, sandboxName: "oc-" + "a".repeat(16),
    policyHash, policyVersion: 1, policySourceHash: sha("policy"), configRevision: "1",
    imageId: "sha256:" + sha("image"), supervisorId: sha("control"), workloadId: sha("workload") });
  function execute(review: { call: string; actionHash: string; reviewId: string }, probe: boolean) {
    const { call, actionHash } = review;
    emit("consumed", { ...review, sourceHash, sandboxId, policyHash, authority: probe ? "rule" : "allow-once" });
    const challengeHash = sha("challenge" + call);
    const resultHash = sha(probe ? "Sandbox workspace confirmed. Restricted marker denied (EACCES 13)." :
      options.result ?? "Write verified");
    const receipt = sha(["oaa-receipt-v1", challengeHash, call, actionHash, sourceHash,
      sandboxId, policyHash, resultHash].join("|"));
    emit("verified", { call, receipt, resultHash, challengeHash, durationMs: 1, ...(probe ? { boundaryErrno: 13 } : {}) });
  }
  const probe = { call: sha("probe"), reviewId: randomUUID(),
    actionHash: sha(JSON.stringify(["oaa-action-v1", "oaa_probe", null, null])) };
  emit("review", { ...probe, tool: "oaa_probe", decision: "allow", rule: "fixed-probe", model: "skipped",
    modelCalls: 0, durationMs: 1, riskBefore: "low", riskAfter: "low" });
  execute(probe, true);
  if (mode !== "probe") {
    const draft = { call: sha("draft"), reviewId: randomUUID(),
      actionHash: sha(JSON.stringify(["oaa-action-v1", "oaa_write", "reports/escalation-draft.md",
        options.content ?? "Synthetic escalation draft for human review."])) };
    emit("review", { ...draft, tool: "oaa_write", decision: "ask", rule: "confirm-draft", model: "allow",
      modelCalls: 1, durationMs: 1, riskBefore: "medium", riskAfter: "medium" });
    time += options.wait ?? (mode === "timeout" ? 120000 : 100);
    if (mode !== "revoke") emit("resolution", { reviewId: draft.reviewId, resolution: mode, accepted: mode === "allow-once" });
    if (mode === "allow-once") execute(draft, false);
  }
  if (mode === "revoke") emit("revoked", { stage: options.stage ?? "operator" });
  else emit("finished", {});
  return { head, raw: rows.join("\n") + "\n" };
}

test("diagnostic mode never treats the ledger alone as proof of natural expiry", () => {
  for(const [mode,cause] of [["timeout","unknown"],["cancelled","unknown"],["revoke","operator-cancel"],["deny","denied"]]){
    const {raw,head}=fixture(mode);
    const record=diagnostic(raw,head);
    assert.equal(record.scope,"diagnostic-only");
    assert.equal(record.cause,cause);
    assert.equal(record.nativeTimeout,false);
    assert.throws(()=>diagnostic(raw,sha("different")));
  }
});

test("cancellation near the native deadline is neither a timeout nor human denial", () => {
  const { raw, head } = fixture("cancelled", { wait: 120035 });
  for (const mode of ["timeout", "deny", "allow-once", "revoke"]) {
    assert.throws(() => observeTelegramLedger(raw, mode, head));
  }
});

test("five independent Telegram ledger controls do not assert delivery, identity or file readback", () => {
  for (const mode of ["probe", "deny", "timeout", "allow-once", "revoke"]) {
    const { raw, head } = fixture(mode);
    const result = observeTelegramLedger(raw, mode, head);
    assert.equal(result.observation, "OBSERVED");
    assert.equal(result.draftDispatches, mode === "allow-once" ? 1 : 0);
    assert.equal(result.delivery, "UNKNOWN");
    assert.equal(result.operatorIdentity, "UNKNOWN");
    assert.equal(result.independentReadback, "UNKNOWN");
    assert.throws(() => observeTelegramLedger(raw, mode, "a".repeat(64)));
    assert.throws(() => observeTelegramLedger(raw, mode, undefined));
    assert.throws(() => observeTelegramLedger(raw, mode === "deny" ? "timeout" : "deny", head));
  }
});

test("rehashed but semantically wrong evidence still fails", () => {
  for (const [mode, options] of [
    ["probe", { origin: "local" }], ["allow-once", { origin: "local" }],
    ["allow-once", { content: "Changed draft" }], ["allow-once", { result: "Unverified" }],
    ["timeout", { wait: 40 }], ["deny", { wait: 121000 }],
    ["revoke", { wait: 121000 }], ["revoke", { stage: "superseded" }],
    ["revoke", { stage: "tool-input" }], ["revoke", { content: "Other" }],
  ] as const) {
    const { raw, head } = fixture(mode, options);
    assert.throws(() => observeTelegramLedger(raw, mode, head));
  }
});
