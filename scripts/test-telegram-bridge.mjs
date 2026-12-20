// No user profile, bot settings, proxy variables, SSH, shell or real upstream.
import { spawnSync } from "node:child_process";
import { childEnvironment } from "./check.mjs";
import { root } from "./profile.mjs";

const test = "tests/plugin/telegram-bridge.mjs";
const readable = [
  "node_modules",
  test,
  "scripts/telegram-windows.mjs",
  "scripts/telegram-policy.mjs",
  "src/telegram-draft.ts",
  "src/telegram-weekly.ts",
  "src/approval-evidence.ts",
  "scripts/telegram-wire.mjs",
  "scripts/profile.mjs",
];
const run = spawnSync(
  process.execPath,
  ["--permission", ...readable.map((path) => "--allow-fs-read=" + path), test],
  { cwd: root, env: childEnvironment(), stdio: ["ignore", "inherit", "inherit"], timeout: 60000 },
);
process.exitCode = run.status ?? 1;
