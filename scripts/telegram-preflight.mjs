// Read only the installed public manifests. The dry run has no account, token,
// workspace, gateway, network connection or dependency on an operator's HOME.
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { createJsonSchemaValidatorProvider } from "openclaw/plugin-sdk/json-schema-validator";
import { buildProfileConfig, localTelegramEndpoint, root } from "./profile.mjs";

const version = "2026.12.16";
const tools = ["oaa_probe", "oaa_read", "oaa_write", "oaa_script"];
const model = "qwen3.5:4b";
function check(ok) {
  // Never reflect input, paths or the validation error into the terminal.
  if (!ok) throw Error("Telegram preflight failed");
}
function same(actual, expected) {
  check(isDeepStrictEqual(actual, expected));
}
function validSender(value) {
  return typeof value === "string" && /^[1-9][0-9]{3,17}$/.test(value) &&
    Number.isSafeInteger(Number(value));
}

// A bot may rotate its token without moving one operator's private state to
// another account. Retain no part of the secret in this local binding.
export function operatorBinding(settings) {
  const { operator:id, bot:botId } = settings;
  check(validSender(id) && validSender(botId) && botId !== id);
  return createHash("sha256").update(JSON.stringify(["oaa-telegram-bridge-v2", botId, id])).digest("hex");
}

export function checkPrivateMetadata(info, uid, directory) {
  check(Number.isSafeInteger(uid) && uid > 0 && info.uid === uid);
  const permissions = info.mode & 0o7777;
  if (directory) {
    check(info.isDirectory() && permissions === 0o700);
  } else {
    check(info.isFile() && info.nlink === 1 && (permissions === 0o600 || permissions === 0o400));
  }
}

function manifest(name) {
  const path = join(root, name);
  check(realpathSync(path) === path);
  const info = lstatSync(path);
  check(info.isFile() && info.size > 0 && info.size <= 2 * 1024 * 1024);
  return JSON.parse(readFileSync(path, "utf8"));
}

// Explicit invariants beyond structural schema validity. A valid OpenClaw
// configuration can still be unsafe for the one-operator demonstration.
export function checkTelegramProfile(cfg, dir, id, bridge) {
  check(validSender(id) && bridge?.operator===id);
  same(cfg.session, { dmScope: "per-account-channel-peer" });
  same(cfg.gateway, { mode: "local", bind: "loopback" });
  same(cfg.diagnostics, { enabled: false });
  same(cfg.logging, { level: "silent", consoleLevel: "silent", file: join(dir, "tmp", "openclaw.log") });
  same(cfg.channels, { telegram: {
    ...localTelegramEndpoint(bridge),
    enabled: true, dmPolicy: "allowlist", allowFrom: [id], groupPolicy: "disabled",
    configWrites: false, commands: { nativeSkills: false }, streaming: { mode: "off" },
    linkPreview: false, execApprovals: { enabled: true, approvers: [id], target: "dm" },
  }});
  same(cfg.plugins.allow, ["only-as-asked", "openshell", "ollama", "telegram"]);
  same(cfg.plugins.slots, { memory: "none" });
  same(cfg.plugins.load, { paths: [join(dir, "extension"), join(root, "node_modules/@openclaw/openshell-sandbox")] });
  const entries = cfg.plugins.entries;
  same(entries.telegram, { enabled: true });
  same(entries.ollama, { enabled: true });
  same(entries["only-as-asked"], {
    enabled: true,
    hooks: { allowConversationAccess: true, allowPromptModification: false },
    config: { agentId: "main", model, reviewPort: 11435, localTasks: false,
      channel: "telegram", accountId: "default", senderId: id },
  });
  same(entries.openshell, { enabled: true, config: {
    command: "/usr/bin/openshell", mode: "remote", from: "oaa-sandbox:phase1",
    workspace: "default", gateway: "openshell", providers: [], autoProviders: false,
    gpu: false, remoteWorkspaceDir: "/sandbox/work", remoteAgentWorkspaceDir: "/sandbox/agent",
    policy: join(root, "policies/support.yaml"),
  }});
  same(cfg.agents, { defaults: {
    workspace: join(dir, "workspace"), skipBootstrap: true, model: { primary: "ollama/" + model },
    sandbox: { mode: "all", scope: "session", backend: "openshell", workspaceAccess: "rw" },
  }});
  same(cfg.tools, {
    toolSearch: false, allow: tools,
    deny: ["view_image", "exec", "process", "read", "write", "edit", "apply_patch", "browser", "gateway", "nodes", "message"],
    elevated: { enabled: false }, sandbox: { tools: { allow: tools, deny: ["view_image"] } },
  });
  same(cfg.models, { mode: "replace", providers: { ollama: {
    baseUrl: "http://127.0.0.1:11435", api: "ollama",
    models: [{ id: model, name: "OAA local model", reasoning: false,
      input: ["text"], contextWindow: 16384, maxTokens: 4096 }],
  }}});
  // Reject unexpected top-level settings or extra plugin entries, including
  // accidental credentials or delivery overrides in a materialized profile.
  same(Object.keys(cfg).sort(), ["agents", "channels", "diagnostics", "gateway", "logging", "models", "plugins", "session", "tools"]);
  same(Object.keys(cfg.plugins).sort(), ["allow", "entries", "load", "slots"]);
  same(Object.keys(entries).sort(), ["ollama", "only-as-asked", "openshell", "telegram"]);
}

export function telegramPreflight() {
  const dir = join(root, "offline-profile");
  const id = String(2 ** 42); // Synthetic. No user input or environment lookup.
  const bridge = { operator:id, bot:String(2 ** 41), apiRoot:"http://127.0.0.1:41871/oaa/00000000-0000-4000-8000-000000000001" };
  const cfg = buildProfileConfig(dir, true, true, id, bridge);
  checkTelegramProfile(cfg, dir, id, bridge);
  for (const pkg of ["openclaw", "@openclaw/openshell-sandbox"]) {
    const meta = manifest("node_modules/" + pkg + "/package.json");
    check(meta.name === pkg && meta.version === version);
  }
  const plugin = manifest("openclaw.plugin.json");
  const telegram = manifest("node_modules/openclaw/dist/extensions/telegram/openclaw.plugin.json");
  const openshell = manifest("node_modules/@openclaw/openshell-sandbox/openclaw.plugin.json");
  const ollama = manifest("node_modules/openclaw/dist/extensions/ollama/openclaw.plugin.json");
  check(plugin.id === "only-as-asked" && telegram.id === "telegram" &&
    openshell.id === "openshell" && ollama.id === "ollama");
  same(plugin.contracts.tools, tools);
  same(plugin.contracts.conversationAccess, ["read"]);
  const registry = createJsonSchemaValidatorProvider({ dialect: "draft7", formats: new Map() });
  for (const [schema, value] of [
    [telegram.channelConfigs.telegram.schema, cfg.channels.telegram],
    [plugin.configSchema, cfg.plugins.entries["only-as-asked"].config],
    [openshell.configSchema, cfg.plugins.entries.openshell.config],
  ]) {
    check(schema?.type === "object" && registry.getValidator(schema).check(value));
  }
  return {
    status: "PASS", scope: "offline-profile-only", version, manifestSchemas: 3,
    managedTools: tools.length, credentialsRead: false, gatewayStarted: false, telegramContacted: false,
  };
}
