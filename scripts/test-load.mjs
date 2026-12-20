import { join } from "node:path";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { root, makeProfile, names, runCLI } from "./profile.mjs";

const base = join(root, ".local");
mkdirSync(base, { recursive: true, mode: 0o700 });
const dir = mkdtempSync(join(base, "inspect-"));
makeProfile(dir, true);
const status = {
  checkedAt: new Date().toISOString(),
  openclaw: JSON.parse(readFileSync(join(root, "node_modules/openclaw/package.json"), "utf8")).version,
  plugins: [],
};
for (const id of ["only-as-asked", "openshell"]) {
  const result = runCLI(dir, ["plugins", "inspect", id, "--runtime", "--json"]);
  if (result.status !== 0)
    throw new Error(result.error?.message ?? result.stderr.slice(-1600) + result.stdout.slice(-600));
  const parsed = JSON.parse(result.stdout);
  writeFileSync(join(dir, id + ".json"), JSON.stringify(parsed, null, 2), { mode: 0o600 });
  const report = parsed.plugin ?? parsed;
  assert.equal(report.id, id, "No matching loaded plugin. Check " + dir);
  assert.equal(report.status, "loaded", "Plugin not active. Check " + dir + " " + report.error);
  assert.equal(report.imported, true);
  assert.equal(report.activated, true);
  const hooks =
    (parsed.typedHooks ?? report.typedHooks)?.map((h) =>
      typeof h === "string" ? h : (h.hookName ?? h.name),
    ) ?? [];
  if (id === "only-as-asked") {
    assert.ok(report.commands.includes("guard"));
    for (const name of names)
      assert.ok(report.toolNames?.includes(name), "Missing " + name + " in " + dir);
    for (const hook of ["before_agent_run", "before_tool_call", "before_agent_finalize", "agent_end"])
      assert.ok(hooks.includes(hook), "Missing " + hook + " in " + dir);
  } else {
    // CLI inspection has no backend registry field. Only a live run can establish enforcement.
    assert.equal(report.packageName, "@openclaw/openshell-sandbox");
    assert.equal(report.packageVersion, status.openclaw);
    assert.ok(report.cliCommands.includes("openshell"));
  }
  status.plugins.push({
    id,
    status: report.status,
    imported: report.imported,
    activated: report.activated,
    tools: report.toolNames,
    hooks,
    commands: report.commands,
    cliCommands: report.cliCommands,
  });
}
console.log(
  JSON.stringify({ ...status, scope: "CLI loader only", runtimeEnforcement: "NOT TESTED" }, null, 2),
);
