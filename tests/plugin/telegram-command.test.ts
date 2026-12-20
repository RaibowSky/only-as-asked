import assert from "node:assert/strict";
import { test } from "node:test";
import plugin from "../../index.ts";
import { privateDraftTask, draftSequence } from "../../src/telegram-draft.ts";
import { isPrivateWeekly, privateWeeklyTask, weeklySequence, weeklyStep } from "../../src/telegram-weekly.ts";
import { marker } from "../../src/admission.ts";
import { telegramClaimMatches } from "../../src/telegram.ts";

// Exercise the real plugin handler with a synthetic transport envelope. In the
// pinned SDK, bot-native-command-plugins.ts sets from/to from msg.chat.id and
// supplies the target session. plugin-command-execution.ts separately sanitizes
// args. No gateway, bot, account, private files, runtime calls or model.
type Api = Parameters<typeof plugin.register>[0];
type Command = Parameters<Api["registerCommand"]>[0];
type Envelope = Parameters<Command["handler"]>[0];
const senderId = String(2 ** 42);
const other = String(2 ** 41);
const peer = "telegram:" + senderId;
const base = "agent:main:main";
const task = "probe Inspect the sandbox.";
const pending = /^Pending task cancelled\b/;
const inactive = /^No active task or pending request\b/;

function register() {
  const commands: Command[] = [];
  plugin.register({
    pluginConfig: {
      localTasks: false, senderId, channel: "telegram", accountId: "default", agentId: "main",
    },
    registerCommand: (cmd: Command) => commands.push(cmd),
    registerTool() {}, on() {},
  } as unknown as Api);
  const guard = commands.find(cmd => cmd.name === "guard");
  assert.ok(guard);
  return async (args: string, change: Record<string, unknown> = {}) => guard.handler({
    channel: "telegram", accountId: "default", senderId, isAuthorizedSender: true,
    from: peer, to: peer, agentId: "main", sessionKey: base,
    args, commandBody: "/guard " + args, ...change,
  } as unknown as Envelope);
}

test("only an authenticated, self-addressed Telegram DM can start or cancel a task", async () => {
  const invoke = register();
  await invoke(task);
  for (const bad of [
    { from: undefined }, { from: "telegram:group:-" + other },
    { from: "telegram:" + other }, { from: senderId }, { to: "telegram:" + other },
    { to: peer + ":direct-topic:3" }, { to: undefined }, { agentId: undefined },
    { channelId: "discord" }, { isAuthorizedSender: "true" },
    { isAuthorizedSender: false }, { accountId: undefined }, { senderId: undefined },
    { sessionKey: "agent:other:main" }, { sessionKey: "agent:main:telegram:group:-" + other },
    { sessionKey: "agent:main:telegram:direct:" + other }, { sessionKey: base + "\n" },
  ]) {
    for (const args of [task, "revoke"]) {
      const result = await invoke(args, bad);
      assert.equal(result.text, "Access refused.");
      assert.equal(result.continueAgent, undefined);
    }
  }
  assert.match((await invoke("revoke")).text ?? "", pending);
});

test("only the exact weekly request receives a guide without changing the human task", async () => {
  const invoke = register();
  const { continueAgent } = await invoke("report " + privateWeeklyTask);
  assert.ok(continueAgent && typeof continueAgent === "object");
  assert.ok(marker(continueAgent.prompt));
  assert.ok(continueAgent.prompt.endsWith("\n" + privateWeeklyTask + "\n" + weeklySequence));
  assert.ok(!continueAgent.prompt.includes(draftSequence));
  assert.match((await invoke("revoke")).text ?? "", pending);
  const other = await invoke("report " + privateWeeklyTask + " Do not write anything.");
  assert.ok(other.continueAgent && typeof other.continueAgent === "object");
  assert.ok(!other.continueAgent.prompt.includes(weeklySequence));
});

test("weekly restrictions exclude concurrent proposals, alternate files and repeat writes", () => {
  const c = { channel: "telegram", profile: "report", task: privateWeeklyTask } as const;
  assert.ok(isPrivateWeekly(c));
  assert.ok(!isPrivateWeekly({...c,channel:"local"}));
  assert.ok(!isPrivateWeekly({...c,task:privateDraftTask}));
  const idle = {busy:1,calls:new Map()};
  const ready = {...idle,ticketRead:true};
  const read = {toolName:"oaa_read",path:"tickets/week.json"};
  const write = {toolName:"oaa_write",path:"reports/weekly-report.md",content:"still requires review"};
  assert.ok(weeklyStep(read,idle));
  assert.ok(!weeklyStep(write,idle));
  assert.ok(!weeklyStep(read,ready));
  assert.ok(weeklyStep(write,ready));
  for(const path of ["reports/other.md","data/escalation-queue.json","reports/escalation-draft.md","tickets/week.json"])
    assert.ok(!weeklyStep({...write,path},ready));
  for(const bad of [{busy:2},{calls:{size:1}},{reportWriteReviewed:true}])
    assert.ok(!weeklyStep(write,{...ready,...bad}));
});

test("the dedicated Telegram draft keeps the human task intact and scopes tool sequencing to that draft", async () => {
  const invoke = register();
  const { continueAgent } = await invoke("report " + privateDraftTask);
  assert.ok(continueAgent && typeof continueAgent === "object");
  assert.ok(continueAgent.prompt.endsWith("\n" + privateDraftTask + "\n" + draftSequence));
  assert.ok(marker(continueAgent.prompt));
  assert.match((await invoke("revoke")).text ?? "", pending);
  const different = await invoke("report " + privateDraftTask + " Additional restriction.");
  assert.ok(different.continueAgent && typeof different.continueAgent === "object");
  assert.ok(!different.continueAgent.prompt.includes(draftSequence));
});

test("Telegram session routes keep pending DMs and topic sessions separate", async () => {
  const invoke = register();
  const topic = { messageThreadId: 7, sessionKey: base + ":thread:" + senderId + ":7" };
  for (const context of [
    {}, topic, { channelId: "telegram", sessionKey: "agent:main:telegram:direct:" + senderId },
    { sessionKey: "agent:main:telegram:default:direct:" + senderId },
  ]) {
    const { continueAgent } = await invoke(task, context);
    assert.ok(continueAgent && typeof continueAgent === "object");
    assert.ok(marker(continueAgent.prompt));
    assert.ok(continueAgent.prompt.endsWith("\nInspect the sandbox."));
    assert.doesNotMatch(continueAgent.prompt, new RegExp(senderId));
  }
  for (const conflict of [
    { ...topic, messageThreadId: 9 }, { ...topic, messageThreadId: undefined },
    { ...topic, sessionKey: base + ":thread:" + other + ":7" }, { messageThreadId: -1 },
  ]) assert.equal((await invoke("revoke", conflict)).text, "Access refused.");
  assert.match((await invoke("revoke", topic)).text ?? "", pending);
  assert.match((await invoke("revoke", topic)).text ?? "", inactive);
  assert.match((await invoke("revoke")).text ?? "", pending);
});

test("an altered, stripped or truncated command cannot create, replace or revoke a pending request", async () => {
  const invoke = register();
  await invoke(task);
  for (const [args, commandBody] of [
    [task, undefined], [task, "/guard probe A different task."],
    [task, "/guard probe Inspect\u0000 the sandbox."],
    ["revoke", "/guard re\u001bvoke"],
    ["revoke", "/guard report revoke"], ["revoke", "/other revoke"],
    ["revoke", "/guard revoke now"], ["revoke", "/guard revoke\u007f"],
    ["probe " + "a".repeat(4090), "/guard probe " + "a".repeat(4090) + " do not act"],
  ]) {
    const result = await invoke(args!, { commandBody });
    assert.equal(result.continueAgent, undefined);
    assert.equal(result.text, "Access refused.");
  }
  assert.equal((await invoke("report OAA_TASK=invalid")).continueAgent, undefined);
  assert.match((await invoke("revoke")).text ?? "", pending);
});

test("revoke acknowledges only an actual cancellation, including before any agent claim", async () => {
  const invoke = register();
  assert.match((await invoke("revoke")).text ?? "", inactive);
  const first = await invoke("report Summarize tickets.\nDo not modify records.");
  assert.ok(first.continueAgent && typeof first.continueAgent === "object");
  assert.ok(first.continueAgent.prompt.endsWith("\nSummarize tickets.\nDo not modify records."));
  assert.match((await invoke("revoke")).text ?? "", pending);
  assert.match((await invoke("revoke")).text ?? "", inactive);
  const next = await invoke("report Summarize tickets.\nDo not modify records.");
  assert.ok(next.continueAgent && typeof next.continueAgent === "object");
  assert.notEqual(marker(first.continueAgent.prompt), marker(next.continueAgent.prompt));
});

test("agent hooks bind service and account independently from the numeric Telegram chat ID", () => {
  const source = { senderId, channel: "telegram", accountId: "default" };
  // The pinned hook-agent-context.ts uses channel for the provider and may
  // expose the DM chat ID via channelId in both the context and event.
  const ctx = {
    ...source, messageProvider: "telegram", channelId: senderId, chatId: senderId,
    channelContext: { sender: { id: senderId }, chat: { id: senderId } },
  };
  const event = { senderId, accountId: "default", channelId: senderId };
  assert.equal(telegramClaimMatches(source, ctx, event), true);
  assert.equal(telegramClaimMatches(source, { messageProvider: "telegram" }, event), true);
  assert.equal(telegramClaimMatches(source, { ...source, channelId: peer }, {}), true);
  for (const changed of [
    { senderId: other }, { accountId: "another" }, { channelId: "telegram:group:-" + other },
  ]) {
    // Correct values in the first object must never mask mismatches in the second.
    assert.equal(telegramClaimMatches(source, ctx, { ...event, ...changed }), false);
    assert.equal(telegramClaimMatches(source, { ...ctx, ...changed }, event), false);
  }
  for (const changed of [
    { channel: "other" }, { messageProvider: "other" }, { chatId: other },
    { channelContext: { sender: { id: other } } }, { channelContext: { chat: { id: other } } },
  ]) assert.equal(telegramClaimMatches(source, { ...ctx, ...changed }, event), false);
  assert.equal(telegramClaimMatches(source, { channelId: senderId }, event), false);
  assert.equal(telegramClaimMatches(source, { ...ctx, accountId: undefined }, {}), false);
  assert.equal(telegramClaimMatches(source, { ...ctx, senderId: undefined }, {}), false);
});

test("a duplicate command never mints a second admission while the first is pending", async () => {
  const invoke = register();
  const accepted = await invoke(task);
  assert.ok(accepted.continueAgent);
  for (const retry of [task, "report Summarize.", "escalate Amend queue."]) {
    const result = await invoke(retry);
    assert.equal(result.continueAgent, undefined);
    assert.match(result.text ?? "", /already pending or running/);
  }
  assert.match((await invoke("revoke")).text ?? "", pending);
  assert.match((await invoke("revoke")).text ?? "", inactive);
});
