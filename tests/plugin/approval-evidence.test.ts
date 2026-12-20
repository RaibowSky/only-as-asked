import { test } from "node:test";
import assert from "node:assert/strict";
import { diagnose } from "../../src/approval-evidence.ts";
test("only an explicit, uncontradicted timeout can support a timeout diagnosis", () => {
  assert.equal(diagnose("timeout").nativeTimeout, false);
  assert.equal(diagnose("timeout", ["broker-expired"]).nativeTimeout, true);
  assert.equal(diagnose("timeout", ["broker-expired", "transport-lost"]).cause, "unknown");
  assert.equal(diagnose("timeout", ["transport-lost"]).cause, "transport-interrupted");
  assert.equal(diagnose("cancelled", ["broker-expired"]).cause, "unknown");
  for (const v of [null, undefined, "cancelled", "expired", 120001, "timeout "]) {
    assert.equal(diagnose(v).cause, "unknown");
    assert.equal(diagnose(v).nativeTimeout, false);
  }
  assert.equal(diagnose("cancelled", ["explicit-cancel"]).cause, "operator-cancel");
  assert.equal(diagnose("cancelled", ["run-aborted"]).cause, "unknown");
  assert.equal(diagnose("cancelled", ["no-route"]).cause, "undeliverable");
  assert.equal(diagnose(undefined, ["delivery-rejected"]).cause, "undeliverable");
  assert.equal(diagnose(undefined, ["transport-lost"]).cause, "transport-interrupted");
  assert.equal(diagnose("timeout", ["transport-lost"]).nativeTimeout, false);
  assert.equal(diagnose("cancelled", ["broker-expired"]).nativeTimeout, false);
  assert.equal(diagnose("deny", ["operator-revoke"]).cause, "unknown");
});
