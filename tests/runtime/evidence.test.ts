import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, mkdtempSync, unlinkSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Ledger, digest } from "../../src/ledger.ts";
import { IntentEngine, type ReviewRequest } from "../../src/intent/index.ts";
import { checkIdentity, checkBackend, expectedSandboxName } from "../../src/runtime/boundary.ts";
import { verifyLedger } from "../../scripts/verify.ts";
import { marker } from "../../src/admission.ts";
import { REPORT_TASK } from "../../src/report-task.ts";

test("only the fixed synthetic task carries a template digest, independent of the exercise", () => {
  const engine = new IntentEngine({});
  const dir = mkdtempSync(join(tmpdir(), "oaa-template-"));
  try {
    for (const [channel, task, controlled] of [
      ["local", REPORT_TASK, false], ["local", REPORT_TASK, true],
      ["local", "Another task", true], ["telegram", REPORT_TASK, false],
    ] as const) {
      const sourceId = randomUUID();
      const c = engine.issue({ agentId: "main", senderId: "operator", channel, accountId: "lab",
        sessionId: randomUUID(), runId: randomUUID(), sessionKey: "agent:main:oaa-" + sourceId,
        profile: "report", sourceId, task });
      const file = join(dir, c.id + ".jsonl");
      new Ledger(dir, c, undefined, controlled).end("failed");
      try {
        const raw = readFileSync(file, "utf8");
        const entry = JSON.parse(raw.split("\n")[0]).data;
        const tagged = channel === "local" && task === REPORT_TASK;
        assert.equal(entry.templateHash, tagged ? digest(REPORT_TASK) : undefined);
        assert.equal(entry.exercise, tagged ? controlled ? "recovery" : "report" : undefined);
        assert.equal(raw.includes(task), false);
        assert.equal(verifyLedger(raw).terminal, "failed");
      } finally { unlinkSync(file); }
    }
  } finally {
    engine.shutdown();
    rmdirSync(dir);
  }
});

// Synthetic unit fixtures never enter the operator's evidence directory.
const name = "oc-0123456789abcdef";
const sample = {
  backend: "openshell",
  sandboxId: "unit-run",
  sandboxName: name,
  gateway: "openshell",
  workspace: "default",
  policyHash: digest("policy"),
  policySourceHash: digest("source"),
  policyVersion: 1,
  configRevision: "18446744073709551615",
  imageId: "sha256:" + digest("image"),
  workloadId: digest("workload"),
  supervisorId: digest("supervisor"),
};
const identity = checkIdentity(sample, name, sample.policySourceHash);
test("A session and its local workspace select exactly one OpenShell runtime", () => {
  const key = "agent:main:example";
  const path = "/srv/workspace";
  const target = expectedSandboxName(key,path);
  assert.equal(target,"oc-2gkxik3r3m247d6p");
  assert.notEqual(target,expectedSandboxName(key+"/next",path));
  assert.notEqual(target,expectedSandboxName(key,path+"-new"));
  for(const bad of ["main",key+" ", "agent:other:example"])
    assert.throws(()=>expectedSandboxName(bad,path));
  for(const bad of ["relative","/srv/../workspace","/srv//workspace"])
    assert.throws(()=>expectedSandboxName(key,bad));
});
test("A sandbox bridge alone is never a backend attestation", () => {
  assert.throws(() =>
    checkBackend({
      sandboxed: true,
      assertInvocationCurrent() {},
      sandbox: {
        workspaceDir: "/sandbox/work",
        installedSkillRoots: {},
        run() {
          throw Error("must not be invoked");
        },
      },
    }),
  );
  for (const edit of [
    { backend: "other" },
    { sandboxId: "changed" },
    { gateway: "other" },
    { workspace: "other" },
    { policyVersion: 2 },
    { policyHash: digest("policy 2") },
    { configRevision: 1 },
    { configRevision: "18446744073709551616" },
    { policySourceHash: digest("other") },
    { workloadId: sample.supervisorId },
    { imageId: "latest" },
    { sandboxName: "invalid" },
  ])
    assert.throws(() => checkIdentity({ ...sample, ...edit }, name, sample.policySourceHash, identity));
});
test("Command admission requires one opaque marker", () => {
  const id = randomUUID(),
    value = "OAA_TASK=" + id;
  assert.equal(marker("metadata\n" + value + "\ntask"), id);
  for (const text of ["", value + " trailing", value + "\n" + value, "echo " + value])
    assert.throws(() => marker(text));
});
async function fixture(revocation?: "operator" | "tool-review" | "unknown") {
  const dir = mkdtempSync(join(tmpdir(), "oaa-unit-"));
  const engine = new IntentEngine({
    reviewer: {
      async review() {
        return { decision: "allow", risk: "low", matchesIntent: true };
      },
    },
  });
  const c = engine.issue({
    agentId: "main",
    sessionId: "private-session",
    sessionKey: "private-session-key",
    runId: "private-run",
    profile: "report",
    sourceId: "private-input",
    senderId: "private-sender",
    channel: "local",
    accountId: "private-account",
    task: "private-task",
  });
  const log = new Ledger(dir, c);
  const file = join(dir, c.id + ".jsonl");
  try {
    log.bound(identity);
    for (const [toolName, params] of [
      ["oaa_probe", {}],
      ["oaa_write", { path: "reports/escalation-draft.md", content: "private-draft" }],
      ["oaa_write", { path: "data/escalation-queue.json", content: "[]" }],
    ] as const) {
      const call = randomUUID();
      const req: ReviewRequest = {
        ...c,
        contractId: c.id,
        toolName,
        params,
        toolCallId: call,
        sandboxId: identity.sandboxId,
        policyHash: identity.policyHash,
      };
      const result = await engine.review(req);
      log.review(toolName, call, result);
      if (result.decision === "deny") continue;
      if (result.decision === "ask")
        log.approved(result.reviewId, "allow-once", engine.resolve(result.reviewId, "allow-once"));
      const cap = engine.consume(req);
      log.consume(call, cap, identity);
      const challenge = digest(call + "challenge"),
        output = digest(toolName === "oaa_probe" ? "Sandbox workspace confirmed" : "private-result");
      const receipt = digest(
        [
          "oaa-receipt-v1",
          challenge,
          digest(call),
          cap.actionHash,
          c.sourceHash,
          identity.sandboxId,
          identity.policyHash,
          output,
        ].join("|"),
      );
      log.result(call, receipt, challenge, output, 1);
    }
    if (revocation) log.end("revoked", revocation as "operator" | "tool-review");
    else log.end("finished");
    return readFileSync(file, "utf8");
  } finally {
    unlinkSync(file);
    rmdirSync(dir);
  }
}
test("revocation can identify the last check without logging user-controlled diagnostics", async () => {
  for (const stage of ["operator", "tool-review", "unknown"] as const) {
    const raw = await fixture(stage);
    assert.equal(verifyLedger(raw).terminal, "revoked");
    const lines = raw.trimEnd().split("\n");
    const row = JSON.parse(lines.pop()!);
    assert.deepEqual(row.data, stage === "unknown" ? {} : {stage});
    const { hash: _, ...event } = row;
    event.data = { stage: "untrusted text" };
    const hash = digest(JSON.stringify(event));
    assert.throws(() => verifyLedger([...lines, JSON.stringify({...event, hash}), ""].join("\n"), hash));
  }
});
test("Redacted ledger independently reconstructs grants and binds each receipt", async () => {
  const raw = await fixture();
  assert.doesNotMatch(raw, /private-|escalation-queue|draft\.md/);
  const summary = verifyLedger(raw);
  assert.equal(summary.approved, 1);
  assert.equal(summary.denied, 1);
  assert.equal(summary.verified, 2);
  assert.deepEqual(summary.executed, ["oaa_probe", "oaa_write"]);
  assert.throws(() => verifyLedger(raw, digest("wrong head")));
  assert.throws(() => verifyLedger(raw.replace("allow-once", "deny")));
  assert.throws(() => verifyLedger(raw.slice(0, raw.lastIndexOf("\n", raw.length - 2) + 1)));
});
test("Recomputing the chain cannot fix an impossible transition or mismatched receipt", async () => {
  const raw = await fixture();
  for (const [kind, change] of [
    ["consumed", { authority: "allow-once" }],
    ["consumed", { sourceHash: digest("wrong") }],
    ["resolution", { resolution: "allow-always" }],
    ["resolution", { accepted: false }],
    ["verified", { resultHash: digest("other result") }],
    ["verified", { receipt: digest("invalid") }],
    ["bound", { sandboxId: "different" }],
    ["issued", { rawTask: "unexpected" }],
  ] as const) {
    let prev = "0".repeat(64);
    const corrupted =
      raw
        .trimEnd()
        .split("\n")
        .map((line) => {
          const { hash, ...e } = JSON.parse(line);
          if (e.kind === kind) Object.assign(e.data, change);
          e.prev = prev;
          prev = digest(JSON.stringify(e));
          return JSON.stringify({ ...e, hash: prev });
        })
        .join("\n") + "\n";
    assert.throws(() => verifyLedger(corrupted), kind);
  }
});
