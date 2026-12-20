import assert from "node:assert/strict";
import { test } from "node:test";

type Child = { status: number | null; stdout?: string; stderr?: string; error?: Error; signal?: string };
type Runner = {
  classify(kind: string, child: Child): Record<string, unknown>;
  childEnvironment(env: Record<string, string>): Record<string, string>;
  telegramArgs: readonly string[];
};
const { classify, childEnvironment, telegramArgs }: Runner =
  await import(new URL("../../scripts/check.mjs", import.meta.url).href);
const python = (stderr: string, status = 0) => classify("python", { status, stderr });
const counts = "Ran 6 tests in 0.007s\n\n";
const output = { status: "PASS", scope: "offline-profile-only", version: "2026.12.16",
  manifestSchemas: 3, managedTools: 4, credentialsRead: false, gatewayStarted: false, telegramContacted: false };
const report = (kind: string, value: unknown) => classify(kind, { status: 0, stdout: JSON.stringify(value) });

test("Python unittest skipped counts never inflate passed tests", () => {
  assert.deepEqual(python("......\n" + counts + "OK\n"), { status: "PASS", pass: 6, skipped: 0 });
  assert.deepEqual(python(("..s...\n" + counts + "OK (skipped=1)\n").replaceAll("\n", "\r\n")),
    { status: "PASS", pass: 5, skipped: 1 });
  assert.deepEqual(python("Ran 1 test in 0.000s\n\nOK (skipped=1)\n"),
    { status: "NOT TESTED", pass: 0, skipped: 1 });
  assert.deepEqual(python("Ran 0 tests in 0.000s\n\nOK"),
    { status: "NOT TESTED", pass: 0, skipped: 0 });
});

test("invalid unittest summaries, failures and interruptions remain distinguishable", () => {
  for (const text of ["", "OK", counts + "OK (skipped=7)", counts + "OK (skipped=-1)",
    counts + "OK (unexpected successes=1)", counts + "OK\nfailed", counts + counts + "OK",
    counts + "FAILED (failures=1, skipped=2)"])
    assert.deepEqual(python(text), { status: "FAIL" });
  assert.deepEqual(python(counts + "OK", 1), { status: "FAIL" });
  assert.deepEqual(python("No installed Python found!", 112), { status: "BLOCKED" });
  for (const kind of ["python", "node", "telegram", "load", "refusal", "compile"]) {
    assert.deepEqual(classify(kind, { status: null, error: Error("private diagnostic") }), { status: "BLOCKED" });
    assert.deepEqual(classify(kind, { status: null, signal: "SIGTERM" }), { status: "BLOCKED" });
  }
});

test("TAP counters reject ambiguous totals and retain the unexecuted count", () => {
  const stdout = "# pass 8\n# fail 0\n# skipped 2\n# cancelled 0\n";
  assert.deepEqual(classify("node", { status: 0, stdout }),
    { status: "PASS", pass: 8, fail: 0, skipped: 2, cancelled: 0 });
  assert.equal(classify("node", { status: 0, stdout: stdout.replace("pass 8", "pass 0") }).status, "NOT TESTED");
  assert.equal(classify("node", { status: 0, stdout: stdout.replace("cancelled 0", "cancelled 1") }).status, "FAIL");
  assert.deepEqual(classify("node", { status: 0, stdout: stdout + "# pass 9\n" }), { status: "FAIL" });
});

test("the offline-only Telegram child has restricted read paths and no inherited options", () => {
  assert.ok(Object.isFrozen(telegramArgs));
  assert.deepEqual(telegramArgs.slice(-2), ["scripts/telegram.mjs", "--preflight"]);
  assert.equal(telegramArgs[0], "--permission");
  assert.ok(telegramArgs.slice(1, -2).every(a => a.startsWith("--allow-fs-read=")));
  assert.doesNotMatch(telegramArgs.join(" "), /--start|\.local|\.env|\*|\.\./);
  assert.deepEqual(childEnvironment({
    NODE_OPTIONS: "--require private", NODE_DEBUG: "http", HTTPS_PROXY: "private",
    BOT_SETTINGS: "private", HOME: "private", PATH: "bin", SystemRoot: "system",
  }), { NO_COLOR: "1", PATH: "bin", SystemRoot: "system" });
});

test("a successful profile check can never stand in for live Telegram approval", () => {
  assert.deepEqual(report("telegram", output), { status: "PASS", summary: output });
  for (const patch of [{ telegramContacted: true }, { gatewayStarted: true }, { credentialsRead: true },
    { status: "BLOCKED" }, { managedTools: 3 }, { manifestSchemas: 2 }, { debug: "private diagnostic" }])
    assert.deepEqual(report("telegram", { ...output, ...patch }), { status: "FAIL" });
  assert.deepEqual(classify("telegram", { status: 1,
    stderr: '{"status":"BLOCKED","stage":"offline-preflight"}\n' }), { status: "BLOCKED" });
  assert.deepEqual(classify("telegram", { status: 1, stderr: "private diagnostic" }), { status: "FAIL" });
});

test("existing CLI summaries retain public fields without reflecting unexpected diagnostics", () => {
  const refusal = { status: "PASS", scope: "embedded before_agent_run refusal only",
    openclaw: "2026.12.16", cliExit: 1, hook: "before_agent_run", blockedBy: "only-as-asked",
    redactedUserMessages: 1, assistantOrToolMessages: 0 };
  assert.deepEqual(report("refusal", refusal), { status: "PASS", summary: refusal });
  assert.deepEqual(report("refusal", { ...refusal, raw: "private" }), { status: "FAIL" });
  const loaded = { status: "loaded", imported: true, activated: true };
  const load = { scope: "CLI loader only", runtimeEnforcement: "NOT TESTED",
    checkedAt: "2026-12-19T00:00:00.000Z", openclaw: "2026.12.16", plugins: [
      { id: "only-as-asked", ...loaded, tools: ["oaa_read", "oaa_write", "oaa_probe", "oaa_script"],
        hooks: ["before_agent_run", "before_tool_call", "before_agent_finalize", "agent_end"], commands: ["guard"] },
      { id: "openshell", ...loaded, cliCommands: ["openshell"] },
    ] };
  assert.deepEqual(report("load", load), { status: "PASS", summary: load });
  const extra = { ...load, privatePath: "private", plugins: [
    { ...load.plugins[0], commands: ["guard", "private"] }, load.plugins[1],
  ] };
  assert.deepEqual(report("load", extra), { status: "PASS", summary: load });
  assert.deepEqual(report("load", { ...load, plugins: [] }), { status: "FAIL" });
});
