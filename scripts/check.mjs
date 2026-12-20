// Offline checks only. Never forward child diagnostics or arbitrary JSON to the archive.
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { root, names } from "./profile.mjs";

const win = process.platform === "win32";
const version = "2026.12.16";
const failed = () => ({ status: "FAIL" });
const check = ok => { if (!ok) throw Error("Invalid check result"); };
const integer = n => Number.isSafeInteger(n) && n >= 0;

export const telegramArgs = Object.freeze([
  "--permission", "--allow-fs-read=node_modules", "--allow-fs-read=openclaw.plugin.json",
  "--allow-fs-read=scripts/profile.mjs", "--allow-fs-read=scripts/telegram-preflight.mjs",
  "--allow-fs-read=scripts/telegram.mjs", "scripts/telegram.mjs", "--preflight",
]);

export function childEnvironment(input = process.env) {
  // Do not inherit model credentials, bot settings, proxy variables or interpreter hooks.
  const env = { NO_COLOR: "1" };
  for (const key of ["PATH", "SystemRoot", "WINDIR", "PATHEXT", "COMSPEC", "TMP", "TEMP",
    "TMPDIR", "LANG", "LC_ALL"]) {
    if (input[key]) env[key] = input[key];
  }
  return env;
}

function nodeCounts(text, status) {
  const counts = {};
  for (const key of ["pass", "fail", "skipped", "cancelled"]) {
    const lines = [...text.matchAll(new RegExp("^# " + key + " (\\d+)$", "gm"))];
    check(lines.length === 1 && integer(Number(lines[0][1])));
    counts[key] = Number(lines[0][1]);
  }
  if (status !== 0 || counts.fail || counts.cancelled) return { status: "FAIL", ...counts };
  return { status: counts.pass ? "PASS" : "NOT TESTED", ...counts };
}

function pythonCounts(text, status) {
  const runs = [...text.matchAll(/^Ran (\d+) tests? in [\d.]+s$/gm)];
  const ok = /^OK(?: \(skipped=(\d+)\))?$/.exec(text.trimEnd().split(/\r?\n/).at(-1));
  check(status === 0 && runs.length === 1 && ok);
  const total = Number(runs[0][1]), skipped = Number(ok[1] ?? 0);
  check(integer(total) && integer(skipped) && skipped <= total);
  const pass = total - skipped;
  return { status: pass ? "PASS" : "NOT TESTED", pass, skipped };
}

function safeSummary(kind, text) {
  const data = JSON.parse(text);
  if (kind === "telegram") {
    const expected = {
      status: "PASS", scope: "offline-profile-only", version, manifestSchemas: 3,
      managedTools: 4, credentialsRead: false, gatewayStarted: false, telegramContacted: false,
    };
    check(isDeepStrictEqual(data, expected) && text.trim() === JSON.stringify(data));
    return expected;
  }
  if (kind === "refusal") {
    const expected = {
      status: "PASS", scope: "embedded before_agent_run refusal only", openclaw: version, cliExit: 1,
      hook: "before_agent_run", blockedBy: "only-as-asked", redactedUserMessages: 1, assistantOrToolMessages: 0,
    };
    check(isDeepStrictEqual(data, expected));
    return expected;
  }
  check(kind === "load" && data.scope === "CLI loader only" && data.runtimeEnforcement === "NOT TESTED" &&
    data.openclaw === version && new Date(data.checkedAt).toISOString() === data.checkedAt &&
    Array.isArray(data.plugins) && data.plugins.length === 2);
  const hooks = ["before_agent_run", "before_tool_call", "before_agent_finalize", "agent_end"];
  const plugins = data.plugins.map((plugin, index) => {
    const id = ["only-as-asked", "openshell"][index];
    check(plugin.id === id && plugin.status === "loaded" && plugin.imported === true && plugin.activated === true);
    const selected = { id, status: "loaded", imported: true, activated: true };
    for (const [key, allowed] of Object.entries({ tools: names, hooks, commands: ["guard"], cliCommands: ["openshell"] })) {
      if (plugin[key] !== undefined) {
        check(Array.isArray(plugin[key]));
        selected[key] = plugin[key].filter(value => allowed.includes(value));
      }
    }
    if (!index) check(names.every(n => selected.tools?.includes(n)) &&
      hooks.every(h => selected.hooks?.includes(h)) && selected.commands?.includes("guard"));
    else check(selected.cliCommands?.includes("openshell"));
    return selected;
  });
  return { checkedAt: data.checkedAt, openclaw: version, plugins,
    scope: "CLI loader only", runtimeEnforcement: "NOT TESTED" };
}

export function classify(kind, result) {
  const { status, stdout, stderr } = result;
  if (result.error || result.signal || status === null ||
      (kind === "python" && status === 112)) return { status: "BLOCKED" };
  try {
    if (kind === "node") return nodeCounts(stdout, status);
    if (kind === "python") return pythonCounts(stderr, status);
    if (status !== 0) {
      if (kind === "telegram" && stderr?.trim() === '{"status":"BLOCKED","stage":"offline-preflight"}')
        return { status: "BLOCKED" };
      if (kind === "refusal" && JSON.parse(stdout).status === "BLOCKED") return { status: "BLOCKED" };
      return failed();
    }
    if (kind === "compile") return { status: "PASS" };
    return { status: "PASS", summary: safeSummary(kind, stdout) };
  } catch {
    return failed();
  }
}

function main() {
  const started = new Date().toISOString();
  const checks = {};
  function run(name, command, args, kind) {
    const time = performance.now();
    const result = spawnSync(command, args, {
      cwd: root, encoding: "utf8", timeout: 300000, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 4 * 1024 * 1024, env: childEnvironment(),
    });
    const data = { ...classify(kind, result), durationMs: Math.round(performance.now() - time) };
    checks[name] = data;
    console.log(name, data.status, data.durationMs + "ms");
  }
  run("strictTypeScript", process.execPath, ["node_modules/typescript/bin/tsc", "--noEmit"], "compile");
  run("unit", process.execPath, ["--test", "--test-reporter=tap", "tests/**/*.test.ts"], "node");
  // Browser replay requires an explicitly started read-only dashboard. Keep it separate.
  run("history", process.execPath, ["--test", "--test-reporter=tap", "dashboard/tests/history.mjs"], "node");
  if (win) run("windowsUnit", process.execPath, ["--test", "--test-reporter=tap", "infra/hyperv/tests.mjs"], "node");
  for (const file of ["test_evidence", "test_result", "test_queue_control", "test_report_quality", "test_telegram_draft"]) {
    const dir = ["test_report_quality", "test_telegram_draft"].includes(file) ? "tests/runtime/" : "infra/guest/";
    run(file, win ? "py.exe" : "python3", [...(win ? ["-3"] : []), "-I", "-B", dir + file + ".py"], "python");
  }
  run("telegramPreflight", process.execPath, telegramArgs, "telegram");
  for (const name of ["load", "refusal"]) run(name, process.execPath, ["scripts/test-" + name + ".mjs"], name);
  const report = {
    started, platform: process.platform, node: process.version, checks,
    scope: "Local verification. Unit tests include synthetic fixtures. OpenShell and Telegram are separate live gates.",
    openshell: "NOT TESTED", telegram: "NOT TESTED",
  };
  const dir = join(root, "evidence", "phase1");
  for (const path of [join(root, "evidence"), dir]) {
    mkdirSync(path, { recursive: true, mode: 0o700 });
    check(lstatSync(path).isDirectory() && realpathSync(path) === path);
  }
  const file = started.replace(/[:.]/g, "-") + ".json";
  writeFileSync(join(dir, file), JSON.stringify(report, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  console.log(file);
  if (Object.values(checks).some(x => x.status !== "PASS")) process.exitCode = 1;
}

if (import.meta.main) {
  try { main(); }
  catch {
    console.error("Local checks BLOCKED");
    process.exitCode = 1;
  }
}
