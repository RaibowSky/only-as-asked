// OpenClaw 2026.12.16 starts agent --local with the root plugin registry.
// tui --local omits that step. Use the same loader in this process, never a
// replacement backend, broker, or synthetic hook. Re-audit on every upgrade.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainThread } from "node:worker_threads";

const root = fileURLToPath(new URL("../", import.meta.url));
const cli = join(root, "node_modules/openclaw/openclaw.mjs");
const loader = new URL("../node_modules/openclaw/dist/runtime-registry-loader-DHSgRnnZ.mjs", import.meta.url);
const digest = "b4f68098b60965465db1154ab98032765d0929bbb3f3a330a9c1c810136bafe0";
function check(ok) {
  if (!ok) throw Error("Unverified approval registry");
}

export async function loadApprovalRegistry() {
  const dir = process.cwd();
  check(dirname(dir) === join(root, ".local") && /^approval-lab-[a-zA-Z0-9]{6}$/.test(basename(dir)));
  check(process.env.OPENCLAW_HOME === dir && process.env.OPENCLAW_STATE_DIR === join(dir, "state") &&
    process.env.OPENCLAW_CONFIG_PATH === join(dir, "openclaw.json"));
  for (const pkg of ["openclaw", "@openclaw/openshell-sandbox"]) {
    const metadata = JSON.parse(readFileSync(join(root, "node_modules", pkg, "package.json"), "utf8"));
    check(metadata.name === pkg && metadata.version === "2026.12.16");
  }
  check(createHash("sha256").update(readFileSync(loader)).digest("hex") === digest);
  const { getSandboxBackendFactory } = await import("openclaw/plugin-sdk/sandbox");
  check(!getSandboxBackendFactory("openshell"));
  const { ensurePluginRegistryLoaded } = await import(loader.href);
  const release = await ensurePluginRegistryLoaded({ scope: "all" });
  if (typeof getSandboxBackendFactory("openshell") !== "function") {
    await release();
    throw Error("OpenShell plugin did not register");
  }
  return release;
}

// --import is inherited by workers. Only the original TUI process owns the
// registration. The CLI's isolated process also bounds its lifetime on exit.
if (isMainThread && process.argv[1] === cli && process.argv[2] === "tui") {
  try {
    check(process.argv[3] === "--local" && process.argv[4] === "--session" &&
      /^agent:main:oaa-approval-[a-f0-9-]{36}$/.test(process.argv[5]));
    const release = await loadApprovalRegistry();
    process.once("beforeExit", () => release().catch(() => { process.exitCode = 78; }));
  } catch {
    process.exit(78);
  }
}
