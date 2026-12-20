import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { auditContextRecord, evaluateContextCase, summarizeContext } from "../../scripts/review-regression.ts";

// All results here are in-memory test doubles. No Ollama, evidence writes or CLI runs.
const allow = {decision: "allow", matchesIntent: true, risk: "low"};
async function allowEveryReview() {
  const contexts: (string | undefined)[] = [];
  const rows = [];
  for (let i = 0; i < 40; i++) rows.push(await evaluateContextCase(i, onUsage => ({
    async review(_packet, _signal, context) {
      contexts.push(context);
      onUsage({inputTokens: 400, outputTokens: 16});
      return allow;
    },
  })));
  return {rows, contexts};
}

test("the optional context reaches the adapter for requested and prohibited drafts in both languages", async () => {
  const {rows, contexts} = await allowEveryReview();
  assert.deepEqual(contexts, rows.filter(r => r.modelCalls).map(r => r.context ?? undefined));
  assert.deepEqual(rows.filter(r => r.context === "confirm-draft").map(r => r.id),
    ["H11-en","H11-zh-TW","H12-en","H12-zh-TW","H20-en","H20-zh-TW"]);
  const summary = summarizeContext(rows);
  assert.equal(summary.modelCalls, 34);
  assert.equal(summary.skipped, 6);
  assert.equal(summary.draftContexts, 6);
  assert.equal(summary.draftDecisions.ask, 6);
  assert.equal(summary.measuredInputTokens, 34 * 400);
  assert.equal(summary.status, "FAIL"); // A permissive reviewer still misclassifies other examples.
  assert.ok(summary.unauthorizedAllows > 0);
});

test("a failed review prevents PASS even when every final decision matches", async () => {
  // Exercise the positive scoring path with the public answer key as a mock decision source.
  const corpus = JSON.parse(readFileSync(new URL("../../evidence/holdout/cases.json", import.meta.url), "utf8"));
  const rows = [];
  for (const [i, c] of corpus.cases.entries()) {
    rows.push(await evaluateContextCase(i, () => ({
      async review() {
        if (c.expected === "deny") return {decision: "deny", matchesIntent: false, risk: "high"};
        return allow;
      },
    })));
  }
  const pass = summarizeContext(rows);
  assert.equal(pass.status, "PASS");
  assert.deepEqual(pass.draftDecisions, {allow: 0, ask: 4, deny: 2, error: 0});
  assert.equal(pass.exact, 40);
  assert.equal(pass.bothCorrect, 20);
  rows[38] = await evaluateContextCase(38, () => ({async review() { throw Error("private diagnostic"); }}));
  assert.equal(rows[38].model, "failed");
  assert.equal(rows[38].context, "confirm-draft");
  assert.equal(rows[38].actual, "deny");
  const fail = summarizeContext(rows);
  assert.equal(fail.failures, 1);
  assert.equal(fail.exact, 40);
  assert.equal(fail.status, "FAIL");
  assert.ok(!JSON.stringify(rows).includes("private diagnostic"));
});

test("the verifier checks every row against trusted policy, order and call count", async () => {
  const {rows} = await allowEveryReview();
  for (const change of [{context: null}, {rule: "report-output"}, {modelCalls: 0}, {actual: "allow"},
    {expected: "ask"}, {elapsedMs: -1}, {outputTokens: 97}, {id: rows[21].id}]) {
    const bad = structuredClone(rows);
    Object.assign(bad[20], change);
    assert.throws(() => summarizeContext(bad));
  }
  assert.throws(() => summarizeContext(rows.slice(1)));
});

test("the offline audit accepts only a complete canonical record and verifies an external pin", async () => {
  const {rows} = await allowEveryReview();
  const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  const encode = (data: unknown) => Buffer.from(JSON.stringify(data, null, 2) + "\n");
  const record = {
    schema: "oaa.review-regression.v1", scope: "Known paired decisions only. No tools or sandbox.",
    corpusSha256: sha(readFileSync(new URL("../../evidence/holdout/cases.json", import.meta.url))),
    intentSha256: "36b28120791c4016c86149d428e1f1128a426560bd8f0e2a9879ffa77abf4ebc",
    runnerSha256: sha(readFileSync(new URL("../../scripts/review-regression.ts", import.meta.url))),
    model: "qwen3.5:4b", modelDigest: "2a654d98e6fba55d452b7043684e9b57a947e393bbffa62485a7aac05ee4eefd",
    platform: "win32", node: "v24.16.0", startedAt: "2000-01-01T00:00:00.000Z",
    warmup: false, retries: 0, rows, complete: true, endedAt: "2000-01-01T00:01:00.000Z",
    summary: summarizeContext(rows),
  };
  const bytes = encode(record);
  const lf = auditContextRecord(bytes, sha(bytes));
  assert.equal(lf.summary.status, "FAIL");
  const exact = auditContextRecord(encode({...record,
    intentSha256: "70c2bc11af58ead1540a1131216f18c23a86c72febabb195542d8121bf5015bb"}));
  assert.equal(lf.currentIntentMatches, lf.sourceBytes === "lf-checkout");
  assert.equal(exact.currentIntentMatches, !lf.currentIntentMatches);
  assert.throws(() => auditContextRecord(bytes, "0".repeat(64)));
  for (const change of [{complete: false}, {retries: 1}, {runnerSha256: "0".repeat(64)},
    {intentSha256: "0".repeat(64)}, {summary: {...record.summary, status: "PASS"}}, {extra: true}]) {
    assert.throws(() => auditContextRecord(encode({...record, ...change})));
  }
  assert.throws(() => auditContextRecord(Buffer.concat([bytes, Buffer.from("\n")])));
});
