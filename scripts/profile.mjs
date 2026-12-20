import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdirSync, writeFileSync, cpSync, existsSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";

export const root = fileURLToPath(new URL("../", import.meta.url));
export const names = ["oaa_probe", "oaa_read", "oaa_write", "oaa_script"];
// This string is a public routing marker. It cannot authenticate a Telegram request.
export function localTelegramEndpoint(bridge) {
  if (!bridge || !/^[1-9][0-9]{3,15}$/.test(bridge.bot) ||
    !Number.isSafeInteger(+bridge.bot) || bridge.bot===bridge.operator ||
    !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}\/oaa\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(bridge.apiRoot) ||
    new URL(bridge.apiRoot).href !== bridge.apiRoot) throw Error("Invalid loopback bridge");
  return { apiRoot: bridge.apiRoot, botToken: bridge.bot + ":OAA_LOCAL_PLACEHOLDER" };
}

export function makeProfile(dir, agent = false, telegram = false, bridge) {
  if (telegram) localTelegramEndpoint(bridge);
  const config = buildProfileConfig(dir, agent, telegram, bridge?.operator, bridge);
  const workspace = join(dir, "workspace");
  if (!existsSync(workspace))
    cpSync(join(root, "demo/seed"), workspace, { recursive: true, errorOnExist: true, force: false });
  // Keep the plugin snapshot entirely separate from mutable state and package caches.
  const snapshot = join(dir, "extension");
  mkdirSync(snapshot, { recursive: true, mode: 0o700 });
  for (const path of ["package.json", "openclaw.plugin.json", "index.ts", "src", "demo/seed/scripts"]) {
    cpSync(join(root, path), join(snapshot, path), { recursive: true });
  }
  const configPath = join(dir, "openclaw.json");
  writeFileSync(configPath, JSON.stringify(config, null, 2), { mode: 0o600 });
  return configPath;
}

// Pure construction for offline checks. Never read a credential or write a profile here.
export function buildProfileConfig(dir, agent = false, telegram = false, senderId, bridge) {
  const workspace = join(dir, "workspace");
  const snapshot = join(dir, "extension");
  const image = "oaa-sandbox:phase1";
  const model = "qwen3.5:4b";
  const allow = [
    "only-as-asked",
    "openshell",
    ...(agent ? ["ollama"] : []),
    ...(telegram ? ["telegram"] : []),
  ];
  const config = {
    gateway: { mode: "local", bind: "loopback" },
    diagnostics: { enabled: false },
    logging: { level: "silent", consoleLevel: "silent", file: join(dir, "tmp", "openclaw.log") },
    plugins: {
      allow,
      slots: { memory: "none" },
      load: { paths: [snapshot, join(root, "node_modules/@openclaw/openshell-sandbox")] },
      entries: {
        "only-as-asked": {
          enabled: true,
          hooks: { allowConversationAccess: true, allowPromptModification: false },
          config: {
            agentId: "main",
            model,
            reviewPort: 11435,
            localTasks: agent && !telegram,
            ...(telegram
              ? { channel: "telegram", accountId: "default", senderId }
              : {}),
          },
        },
        openshell: {
          enabled: true,
          config: {
            command: "/usr/bin/openshell",
            mode: "remote",
            from: image,
            workspace: "default",
            gateway: "openshell",
            providers: [],
            autoProviders: false,
            gpu: false,
            remoteWorkspaceDir: "/sandbox/work",
            remoteAgentWorkspaceDir: "/sandbox/agent",
            policy: join(root, "policies/support.yaml"),
          },
        },
      },
    },
    agents: {
      defaults: {
        workspace,
        skipBootstrap: true,
        ...(agent ? { model: { primary: "ollama/" + model } } : {}),
        sandbox: { mode: "all", scope: "session", backend: "openshell", workspaceAccess: "rw" },
      },
    },
    tools: {
      toolSearch: false,
      allow: names,
      deny: [
        "view_image",
        "exec",
        "process",
        "read",
        "write",
        "edit",
        "apply_patch",
        "browser",
        "gateway",
        "nodes",
        "message",
      ],
      elevated: { enabled: false },
      sandbox: { tools: { allow: names, deny: ["view_image"] } },
    },
  };
  if (agent) {
    config.models = {
      mode: "replace",
      providers: {
        ollama: {
          baseUrl: "http://127.0.0.1:11435",
          api: "ollama",
          models: [
            {
              id: model,
              name: "OAA local model",
              reasoning: false,
              input: ["text"],
              contextWindow: 16384,
              maxTokens: 4096,
            },
          ],
        },
      },
    };
    config.plugins.entries.ollama = { enabled: true };
  }
  if (telegram) {
    const id = senderId;
    if (typeof id !== "string" || !/^[1-9][0-9]{3,17}$/.test(id))
      throw new Error("Dedicated Telegram environment required");
    if (!agent || id !== bridge?.operator) throw Error("Expected bridge identity");
    config.plugins.entries.telegram = { enabled: true };
    // Use the same account + peer isolation as the native Telegram sandbox.
    // A shared main DM cannot pass the independently derived sandbox name check.
    config.session = { dmScope: "per-account-channel-peer" };
    config.channels = {
      telegram: {
        ...localTelegramEndpoint(bridge),
        enabled: true,
        dmPolicy: "allowlist",
        allowFrom: [id],
        groupPolicy: "disabled",
        configWrites: false,
        commands: { nativeSkills: false },
        streaming: { mode: "off" },
        linkPreview: false,
        execApprovals: { enabled: true, approvers: [id], target: "dm" },
      },
    };
  }
  return config;
}
export function runCLI(dir, args, options = {}) {
  const nodeArgs = [];
  const env = Object.fromEntries(
    ["SystemRoot", "COMSPEC", "PATHEXT", "PATH", "LANG", "LC_ALL", "TERM", "WINDIR", "Path"]
      .filter((k) => process.env[k])
      .map((k) => [k, process.env[k]]),
  );
  const state = join(dir, "state");
  const tmp = join(dir, "tmp");
  mkdirSync(tmp, { recursive: true, mode: 0o700 });
  Object.assign(env, {
    HOME: dir,
    USERPROFILE: dir,
    APPDATA: dir,
    LOCALAPPDATA: dir,
    OPENCLAW_HOME: dir,
    OPENCLAW_STATE_DIR: state,
    OPENCLAW_CONFIG_PATH: join(dir, "openclaw.json"),
    OPENCLAW_NO_RESPAWN: "1",
    OPENCLAW_DISABLE_DISCOVERY: "1",
    TMP: tmp,
    TEMP: tmp,
    TMPDIR: tmp,
    NO_COLOR: "1",
  });
  if (options.guest === true) {
    if (process.platform !== "linux" || process.env.HOME !== "/home/oaa")
      throw new Error("Expected the dedicated VM");
    Object.assign(env, { HOME: "/home/oaa", USER: "oaa", PATH: "/usr/local/bin:/usr/bin:/bin" });
    if (options.telegram === true) {
      if (args.length !== 2 || args[0] !== "gateway" || args[1] !== "run")
        throw Error("Not a Telegram gateway profile");
      // The launcher owns SSH stdio. No channel secret, inherited environment
      // or raw gateway diagnostic may enter that stream.
      return spawn(process.execPath, [join(root, "node_modules/openclaw/openclaw.mjs"), ...args],
        { cwd:dir, env, stdio:"ignore", detached:true });
    }
    delete options.guest;
  }
  if (options.approvalTui === true) {
    if (env.USER !== "oaa" || args[0] !== "tui" || args[1] !== "--local" ||
        args[2] !== "--session" || !/^agent:main:oaa-approval-[a-f0-9-]{36}$/.test(args[3]))
      throw Error("Expected the dedicated approval TUI");
    delete options.approvalTui;
    env.NODE_DISABLE_COMPILE_CACHE = "1";
    nodeArgs.push("--import", new URL("./tui-registry.mjs", import.meta.url).href);
  }
  return spawnSync(process.execPath, [...nodeArgs, join(root, "node_modules/openclaw/openclaw.mjs"), ...args], {
    cwd: dir,
    env,
    encoding: "utf8",
    timeout: 120000,
    maxBuffer: 8 * 1024 * 1024,
    ...options,
  });
}
