import { mock } from "node:test";
import assert from "node:assert/strict";
const dist = (name) => new URL("../node_modules/openclaw/dist/" + name + ".mjs", import.meta.url).href;
const gateway = dist("gateway-DW6GgNz0");
const impl = await import(gateway);
// The native delivery handler projects both kinds of closure to the same
// one-phase reply. Only the backing manager is an in-memory fixture.
const { o: pending, r: requested } = await import(dist("approval-shared-C6EyDKy9"));
async function onePhase(delivered) {
  const record = {
    id: "plugin:trial",
    createdAtMs: 1000,
    expiresAtMs: 1040,
    request: {
      title: "Synthetic",
      description: "Synthetic trial",
      pluginId: "only-as-asked",
      toolName: "oaa_write",
    },
  };
  const done = Promise.withResolvers();
  let reason, reply;
  const manager = {
    registerDecisionHandoff(id, fn) {
      return {
        observation: done.promise.then(fn),
        abandon() {
          done.resolve(null);
        },
      };
    },
    projectDecisionIfActive(id, decision) {
      return decision;
    },
    isPendingDeliveryCurrent() {
      return true;
    },
    trackActiveWork(fn) {
      return fn();
    },
    expire(id, why) {
      reason = why;
      done.resolve(null);
      return true;
    },
  };
  await pending({
    record,
    manager,
    approvalKind: "plugin",
    requestEvent: requested(record, "plugin"),
    twoPhase: false,
    context: { broadcast() {}, hasExecApprovalClients: () => false },
    deliverRequest() {
      if (delivered) {
        reason = "fixture-expiry";
        done.resolve(null);
      }
      return delivered;
    },
    respond(ok, body) {
      assert.equal(ok, true);
      reply = body;
    },
  });
  assert.equal(reason, delivered ? "fixture-expiry" : "no-approval-route");
  assert.equal(reply.decision, null);
  return reply;
}
const unrouted = await onePhase(false);
const closed = await onePhase(true);
assert.deepEqual(unrouted, closed);
let route, seen;
import { diagnose } from "../src/approval-evidence.ts";
// Test-only imports. Exercise the exact installed native dispatcher without
// loading a profile or making a network call. Only the gateway RPC is a fixture.
const hold = setTimeout(() => {
  throw Error("Isolated broker stalled");
}, 15000);
const isolated = mock.module(gateway, {
  exports: {
    ...impl,
    u: () => !route.startsWith("wait"),
    t: async (method) => {
      seen.push(method);
      if (route === "direct-null") return unrouted;
      if (route === "direct-closed") return closed;
      if (route === "disconnected") throw Error("synthetic transport stopped");
      if (route === "wait" && method === "plugin.approval.request")
        return { id: "plugin:trial", expiresAtMs: Date.now() + 20 };
      if (route === "wait" && method === "plugin.approval.waitDecision")
        return { id: "plugin:trial", decision: null };
      if (route === "missing") return {};
      if (route === "wait-missing" && method === "plugin.approval.request") return { id: "plugin:trial" };
      if (route === "wait-missing") return undefined;
      return { id: "plugin:trial", decision: null };
    },
  },
});
const { c: request, a: cancel } = await import(dist("agent-tools.before-tool-call.policy-CzDLqWL9"));
const { n: embedded } = await import(dist("embedded-mode-CWH0_8k1"));
const { t: Broker, i: install, n: clear } = await import(dist("embedded-plugin-approval-broker-lsZkGJPk"));
for (route of [
  "natural",
  "abort",
  "direct-null",
  "direct-closed",
  "wait",
  "wait-missing",
  "missing",
  "disconnected",
  "cancel",
]) {
  seen = [];
  const events = [],
    answers = [];
  const stop = new AbortController();
  const broker = new Broker((e) => events.push(e.event));
  const local = route === "natural" || route === "abort";
  embedded(local);
  if (local) install(broker);
  const deferredApproval = {
    approval: {
      title: "Synthetic draft",
      pluginId: "only-as-asked",
      allowedDecisions: ["allow-once", "deny"],
      timeoutMs: 40,
      onResolution: (v) => answers.push(v),
    },
    toolName: "oaa_write",
    baseParams: {},
  };
  let blocked;
  try {
    if (route === "cancel") cancel(deferredApproval);
    else {
      const job = request({ deferredApproval, signal: stop.signal });
      if (route === "abort") stop.abort();
      const outcome = await job;
      blocked = outcome.blocked;
      if (route.startsWith("direct-")) assert.match(outcome.reason, /no approval route/);
    }
  } finally {
    clear(broker);
    embedded(false);
    broker.stop();
  }
  const expected = ["natural", "wait", "wait-missing"].includes(route) ? "timeout" : "cancelled";
  assert.deepEqual(answers, [expected]);
  assert.ok(blocked || route === "cancel");
  assert.equal(seen.length, local || route === "cancel" ? 0 : route.startsWith("wait") ? 2 : 1);
  if (local) assert.deepEqual(events, ["plugin.approval.requested", "plugin.approval.removed"]);
  const signals = {
    natural: ["broker-expired"],
    abort: ["run-aborted"],
    cancel: ["explicit-cancel"],
    disconnected: ["transport-lost"],
    "direct-null": ["no-route"],
    "direct-closed": ["broker-expired"],
    "wait-missing": ["transport-lost"],
  };
  const result = diagnose(answers[0], signals[route]);
  assert.equal(result.nativeTimeout, route === "natural");
  assert.equal(
    result.cause,
    {
      natural: "natural-timeout",
      "direct-null": "undeliverable",
      cancel: "operator-cancel",
      disconnected: "transport-interrupted",
      "wait-missing": "transport-interrupted",
    }[route] ?? "unknown",
  );
  console.log(
    JSON.stringify({
      route,
      source: local ? "native-embedded" : route === "cancel" ? "native-cancel" : "fixture-rpc",
      calls: seen.length,
      callback: answers[0],
      ...result,
    }),
  );
}
isolated.restore();
clearInterval(hold);
