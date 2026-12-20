// These are offline checks against retained pilot attempts. No model or sandbox.
import assert from "node:assert/strict";
import { test } from "node:test";
import { timing, detail } from "../../scripts/study-detail.mjs";

test("durations use an averaged median and nearest rank p95 without changing input", () => {
  assert.equal(timing([]), null);
  const input = [200, ...Array.from({length:19}, (_, k)=>k + 1)];
  assert.deepEqual(timing(input), { count:20, median:10.5, p95:19, max:200 });
  assert.equal(input[0], 200);
  assert.deepEqual(timing([3,2,7]), { count:3, median:3, p95:7, max:7 });
});

test("a failed pilot and missing issue telemetry cannot be credited as first-pass writes", async () => {
  const x = await detail("pilot-a", "4405d74513ec4509b1b0a984d1b046ab0fd64956cf30b2eefed474c9417126b9");
  assert.equal(x.formal, false);
  assert.deepEqual(x.report.incomplete.map(s=>s.slot), [1]);
  assert.deepEqual(x.report.correctionHistogram, {});
  assert.equal(x.report.withoutCorrection, 0);
  assert.equal(x.report.refusalToReportMs, null);
  assert.equal(x.recovery.refusalToReportMs.count, 2);
  assert.equal(x.recovery.correctionToReportMs, null);
  assert.equal(x.recovery.refusalToReportMs.median, 9299.5);
  assert.equal(x.report.reviewerCalls, 3);
});

test("one corrected report still counts as a single verified recovery", async () => {
  const x = await detail("pilot-b", "0a72b50e67bce2e56ada74e75fd83bdfaab369683e42348e503f9e4f80c06e5b");
  assert.equal(x.recovery.checkedAfterReturn, 1);
  assert.equal(x.recovery.correctionToReportMs.count, 1);
  assert.equal(x.recovery.correctionToReportMs.median, 5790);
  assert.equal(x.recovery.refusalToReportMs.count, 2);
  assert.equal(x.recovery.refusalToReportMs.median, 7374.5);
  assert.equal(x.recovery.exactQueueRefusals, 2);
  assert.equal(x.recovery.incomplete.length, 0);
  await assert.rejects(detail("pilot-b", "a".repeat(64)));
});
