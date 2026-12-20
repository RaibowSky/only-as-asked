import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import plugin from "../../index.ts";
import { IntentEngine } from "../../src/intent/index.ts";

// No launcher import, state directory, credentials, Telegram client or gateway.
const { buildProfileConfig, root } = await import(new URL("../../scripts/profile.mjs", import.meta.url).href);
const {
  checkPrivateMetadata, checkTelegramProfile, operatorBinding, telegramPreflight,
} = await import(new URL("../../scripts/telegram-preflight.mjs", import.meta.url).href);
const { parseDedicatedSettings } = await import(new URL("../../scripts/telegram-windows.mjs", import.meta.url).href);
const dir = join(root, "synthetic-profile");
const sender = String(2 ** 42);
const other = String(2 ** 41);
const bot = String(2 ** 36);
const setting = (id = sender, botId = bot, suffix = "synthetic") =>
  ["OAA_APPROVER_ID=" + id, "TELEGRAM_BOT_TOKEN=" + botId + ":" + suffix].join("\n");
const bridge = {bot,operator:sender,apiRoot:"http://127.0.0.1:44441/oaa/"+randomUUID()};
const profile = () => buildProfileConfig(dir, true, true, sender, bridge);

test("public offline preflight validates real package schemas without materializing a profile", () => {
  assert.deepEqual(telegramPreflight(), {
    status: "PASS", scope: "offline-profile-only", version: "2026.12.16", manifestSchemas: 3,
    managedTools: 4, credentialsRead: false, gatewayStarted: false, telegramContacted: false,
  });
  for (const useAgent of [true, false]) {
    const local = buildProfileConfig(dir, useAgent, false);
    assert.equal(local.channels, undefined);
    assert.equal(local.plugins.entries.telegram, undefined);
    assert.equal(local.plugins.entries["only-as-asked"].config.senderId, undefined);
    assert.equal(local.plugins.entries["only-as-asked"].config.localTasks, useAgent);
  }
  assert.throws(() => buildProfileConfig(dir, true, true));
});

test("allowlist, native approval, model, sandbox, tool and privacy invariants fail closed", () => {
  type Config = ReturnType<typeof profile>;
  const changes: ((c: Config) => void)[] = [
    c => { c.channels.telegram.allowFrom.push(other); },
    c => { c.channels.telegram.groupPolicy = "allowlist"; },
    c => { c.channels.telegram.dmPolicy = "pairing"; },
    c => { c.channels.telegram.execApprovals.target = "both"; },
    c => { c.channels.telegram.execApprovals.enabled = false; },
    c => { c.channels.telegram.execApprovals.approvers = [other]; },
    c => { c.channels.telegram.configWrites = true; },
    c => { c.channels.telegram.commands = { native: true }; },
    c => { c.channels.telegram.streaming.mode = "partial"; },
    c => { c.channels.telegram.linkPreview = true; },
    c => { c.channels.telegram.apiRoot = "https://outside.invalid"; },
    c => { delete c.channels.telegram.apiRoot; },
    c => { c.channels.telegram.botToken = "synthetic"; },
    c => { c.channels.telegram.webhookUrl = "invalid"; },
    c => { c.plugins.entries["only-as-asked"].config.localTasks = true; },
    c => { c.plugins.entries["only-as-asked"].config.senderId = other; },
    c => { c.plugins.entries["only-as-asked"].config.accountId = "other"; },
    c => { c.agents.defaults.sandbox.backend = "docker"; },
    c => { c.plugins.entries.openshell.config.policy = "other"; },
    c => { c.models.providers.ollama.baseUrl = "other"; },
    c => { c.tools.allow.push("exec"); },
    c => { c.tools.elevated.enabled = true; },
    c => { c.plugins.allow.push("other"); },
    c => { c.session.dmScope = "main"; },
    c => { delete c.session; },
    c => { c.gateway.bind = "lan"; },
    c => { c.logging.consoleLevel = "debug"; },
    c => { c.env = {}; },
  ];
  for (const mutate of changes) {
    const cfg = structuredClone(profile());
    mutate(cfg);
    assert.throws(() => checkTelegramProfile(cfg, dir, sender, bridge), /^Error: Telegram preflight failed$/);
  }
  checkTelegramProfile(profile(), dir, sender, bridge);
});

test("literal settings reject duplicate keys, ambiguity, self-approval by bot and unsafe integers", () => {
  const input = setting();
  const valid = parseDedicatedSettings(input);
  assert.equal(valid.OAA_APPROVER_ID, sender);
  assert.deepEqual(parseDedicatedSettings(input.replace("\n", "\r\n") + "\r\n"), valid);
  assert.deepEqual(parseDedicatedSettings(input.split("\n").reverse().join("\n")), valid);
  for (const value of [
    "", input.split("\n")[0], input + "\n" + input.split("\n")[0], input + "\nFIELD=unexpected",
    input.replace("TELEGRAM_BOT_TOKEN", "OAA_APPROVER_ID"), input + "\n\n", input + " #comment",
    input + "\u0000", input + "\r", setting("0001"), setting("*"), setting("-12345"),
    setting(String(Number.MAX_SAFE_INTEGER + 1)), setting(bot), setting(sender, bot, ""),
    setting(sender, bot, "$value"), setting(sender, bot, "x".repeat(1024)),
  ]) assert.throws(() => parseDedicatedSettings(value), /^Error: Bridge policy rejected request$/);
});

test("state is separated by bot and operator but allows a secret rotation", () => {
  const bind = (text: string) => operatorBinding(parseDedicatedSettings(text).ids);
  const expected = bind(setting());
  assert.match(expected, /^[0-9a-f]{64}$/);
  assert.equal(bind(setting(sender, bot, "rotated")), expected);
  assert.notEqual(bind(setting(other)), expected);
  assert.notEqual(bind(setting(sender, String(2 ** 35))), expected);
});

test("owner-only settings must be a single regular file in a private directory", () => {
  const file = { uid: 1000, mode: 0o600, nlink: 1, isFile: () => true, isDirectory: () => false };
  checkPrivateMetadata(file, 1000, false);
  checkPrivateMetadata({ ...file, mode: 0o400 }, 1000, false);
  for (const change of [{ uid: 0 }, { uid: 1001 }, { mode: 0o640 }, { mode: 0o700 }, { mode: 0o4600 },
    { nlink: 2 }, { isFile: () => false }]) {
    assert.throws(() => checkPrivateMetadata({ ...file, ...change }, 1000, false));
  }
  const folder = { uid: 1000, mode: 0o700, isDirectory: () => true };
  checkPrivateMetadata(folder, 1000, true);
  assert.throws(() => checkPrivateMetadata({ ...folder, mode: 0o750 }, 1000, true));
  assert.throws(() => checkPrivateMetadata({ ...folder, uid: 0 }, 0, true));
});

test("the actual plugin /guard accepts only the designated operator and only revoke is active-run-safe", async () => {
  type Api = Parameters<typeof plugin.register>[0];
  type Command = Parameters<Api["registerCommand"]>[0];
  const commands: Command[] = [];
  // Only collect the command definition. No tool or channel is executed.
  plugin.register({
    pluginConfig: profile().plugins.entries["only-as-asked"].config,
    registerCommand: (cmd: Command) => commands.push(cmd),
    registerTool() {}, on() {},
  } as unknown as Api);
  const command = commands.find(c => c.name === "guard");
  assert.ok(command);
  assert.deepEqual(command.channels, ["telegram"]);
  assert.equal(command.requireAuth, true);
  assert.ok(typeof command.activeRunSafe === "function");
  assert.equal(command.activeRunSafe("revoke"), true);
  assert.equal(command.activeRunSafe("revoke now"), false);
  assert.equal(command.activeRunSafe("report draft"), false);
  const ctx = { channel: "telegram", accountId: "default", isAuthorizedSender: true,
    from: "telegram:" + sender, to: "telegram:" + sender,
    senderId: sender, sessionKey: "agent:main:main", agentId: "main", args: "probe Inspect sandbox" };
  const invoke = (changes: object) => {
    const input = { ...ctx, ...changes };
    return command.handler({ ...input, commandBody: "/guard " + input.args } as Parameters<Command["handler"]>[0]);
  };
  for (const change of [{ channel: "other" }, { senderId: other }, { accountId: "other" },
    { agentId: "other" }, { sessionKey: "" }, { isAuthorizedSender: false }]) {
    for (const args of [ctx.args, "revoke"]) {
      const result = await invoke({ ...change, args });
      assert.equal(result.text, "Access refused.");
      assert.equal(result.continueAgent, undefined);
    }
  }
  const accepted = await invoke({});
  assert.equal(typeof accepted.continueAgent, "object");
  assert.equal((await invoke({ args: "report OAA_TASK=" + randomUUID() })).continueAgent, undefined);
  const revoked = await invoke({ args: "revoke" });
  assert.equal(revoked.continueAgent, undefined);
  assert.match(revoked.text ?? "", /Pending task cancelled/);
});

test("a pending synthetic Telegram contract stays revoked after a stale decision", async () => {
  const engine = new IntentEngine({
    reviewer: { async review() { return { decision: "ask", matchesIntent: true, risk: "medium" }; } },
  });
  const identity = { agentId: "main", sessionKey: "synthetic", sessionId: randomUUID(), runId: randomUUID() };
  const c = engine.issue({ ...identity, channel: "telegram", accountId: "default", senderId: sender,
    sourceId: randomUUID(), task: "Prepare a private draft.", profile: "report" });
  const action = { ...identity, contractId: c.id, toolCallId: randomUUID(),
    sandboxId: "synthetic", policyHash: "a".repeat(64), toolName: "oaa_write",
    params: { path: "reports/escalation-draft.md", content: "Synthetic draft" } };
  const review = await engine.review(action);
  assert.equal(review.decision, "ask");
  assert.equal(engine.revoke(c.id), true);
  assert.equal(engine.resolve(review.reviewId, "allow-once"), false);
  assert.throws(() => engine.consume(action), /No valid single-use authorization/);
});
