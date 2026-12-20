// No live host, user data, gateway or approval resolver. Exact locked SDK exports.
// Run with Node permissions limited to the sources listed in docs/TELEGRAM.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PassThrough, Readable } from "node:stream";
import { EventEmitter } from "node:events";
import { Api } from "grammy";
import shim from "../../node_modules/grammy/out/shim.node.js";
import {
  trustedShell,
  localApi,
  sshArgs,
  isolatedEnv,
  parseDedicatedSettings,
} from "../../scripts/telegram-windows.mjs";
import { telegramPolicy, draftHash, draftTask } from "../../scripts/telegram-policy.mjs";
import { hostWire, guestWire } from "../../scripts/telegram-wire.mjs";
import { buildProfileConfig } from "../../scripts/profile.mjs";

const dir = "../../node_modules/openclaw/dist/";
const { s: describe, n: show } = await import(dir + "exec-approval-reply-Bko_hD9P.mjs");
const { o: buttons } = await import(dir + "button-types-HL7t-PIK.mjs");
const id = "plugin:" + randomUUID(),
  decisions = ["allow-once", "deny"];
const a = describe({ approvalKind: "plugin", approvalCommandId: id, allowedDecisions: decisions });
const markup = { inline_keyboard: buttons({ presentation: show(a) }) };
const { r: render } = await import(dir + "approval-renderers-Bo39BqgO.mjs");
const reviewId = randomUUID();
const now = Date.now();
const proof = {
  contract: randomUUID(),
  pendingHead: "b".repeat(64),
  reviewId,
  actionHash: draftHash,
  createdAt: now,
  expiresAt: now + 120000,
  validUntil: now + 120000,
  action: {
    toolName: "oaa_write",
    path: "reports/escalation-draft.md",
    content: "Synthetic escalation draft for human review.",
  },
};
const text = render({
  request: {
    id,
    request: {
      title: "Only As Asked • report / oaa_write",
      description:
        "One use of reports/escalation-draft.md in OpenShell. Inspect from the VM project directory before approving.\nnode scripts/preview.ts " +
        reviewId +
        "\nAction SHA-256 " +
        draftHash +
        "\nOAA until " +
        (now + 119000),
      allowedDecisions: decisions,
    },
    expiresAtMs: 120000,
  },
  nowMs: 0,
}).text;
const { u: parse } = await import(dir + "native-command-callback-data-Bn-AP0ix.mjs");

const ids = { bot: "11112222", operator: "33334444" };
const marker = "INVALID_SENTINEL";
const settings = parseDedicatedSettings(
  "OAA_APPROVER_ID=" + ids.operator + "\nTELEGRAM_BOT_TOKEN=" + ids.bot + ":" + marker,
);
const chat = { id: +ids.operator, type: "private" };
const from = { id: chat.id, is_bot: false };
const bot = { id: +ids.bot, is_bot: true, username: "synthetic_bot" };
const second = () => Math.floor(Date.now() / 1000) + 1;
const dm = (n, body = draftTask) => ({
  update_id: n,
  message: { message_id: n, chat, from, date: second(), text: body },
});
const sent = () => ({ message_id: 88, date: second(), from: bot, chat, text: "" });
const query = (n, m) => ({
  update_id: n,
  callback_query: {
    id: "66778899",
    chat_instance: "-778899",
    from,
    message: m,
    data: markup.inline_keyboard.flat().find((b) => b.text === "Deny").callback_data,
  },
});
const card = { chat_id: chat.id, text, reply_markup: markup, oaaProof: proof };

async function setup(t, fault) {
  const causes = [];
  const down = new PassThrough(),
    up = new PassThrough(),
    calls = [],
    trace = [];
  let batch = [],
    message;
  for (const stream of [down, up]) stream.on("data", (b) => trace.push(b.toString()));
  function transport(options, cb) {
    assert.equal(options.hostname, "api.telegram.org");
    assert.ok(options.path.startsWith("/bot" + settings.TELEGRAM_BOT_TOKEN + "/"));
    assert.equal(options.rejectUnauthorized, true);
    const method = options.path.split("/").at(-1);
    const req = new EventEmitter();
    req.setTimeout = () => req;
    req.end = (body) => {
      if (method === "sendMessage" && fault) {
        if (fault === "shutdown") {
          controller.abort();
          req.emit("error", Error(marker));
        } else if (fault === "transport") req.emit("error", Error(marker));
        else {
          const res = Readable.from([
            Buffer.from(JSON.stringify({ ok: false, error_code: 403, description: marker })),
          ]);
          res.statusCode = 403;
          cb(res);
        }
        return;
      }
      const p = JSON.parse(body);
      calls.push({ method, p });
      let result;
      if (method === "getMe") result = { ...bot, first_name: marker };
      else if (method === "getWebhookInfo") result = { url: "", pending_update_count: 0 };
      else if (method === "getUpdates") {
        result = batch;
        batch = [];
      } else if (method === "sendMessage") result = message = { ...sent(), text: p.text };
      else if (method === "editMessageText") result = message;
      else if (method === "answerCallbackQuery") result = true;
      else throw Error("Unexpected operation");
      const res = Readable.from([Buffer.from(JSON.stringify({ ok: true, result, extra: marker }))]);
      res.statusCode = 200;
      cb(res);
    };
    return req;
  }
  const controller = new AbortController();
  const call = localApi(settings, controller.signal, transport, (c) => causes.push(c));
  const stop = hostWire(up, down, ids, call, () => controller.abort());
  const g = await guestWire(down, up, () => {}, { proof: () => proof, updates: () => {} });
  t.after(() => {
    g.close();
    stop();
    up.destroy();
    down.destroy();
  });
  const cfg = buildProfileConfig("synthetic", true, true, ids.operator, g);
  const { apiRoot, botToken } = cfg.channels.telegram;
  assert.ok(!JSON.stringify(cfg).includes(marker));
  assert.equal(botToken, ids.bot + ":OAA_LOCAL_PLACEHOLDER");
  const origin = new URL(apiRoot).origin;
  assert.equal(new URL(apiRoot).hostname, "127.0.0.1");
  const api = new Api(botToken, {
    apiRoot,
    fetch: (url, init) => {
      assert.equal(new URL(url).origin, origin);
      return shim.fetch(url, { ...init, redirect: "error" });
    },
  });
  return {
    cfg,
    causes,
    api,
    apiRoot,
    botToken,
    calls,
    trace,
    down,
    up,
    controller,
    origin,
    endpoint: apiRoot + "/bot" + botToken + "/",
    message: () => message,
    batch: (...items) => {
      batch = items;
    },
  };
}

for (const fault of ["transport", "undeliverable", "shutdown"])
  test("card delivery diagnostic / " + fault, async (t) => {
    const h = await setup(t, fault);
    h.batch(dm(1));
    await h.api.getUpdates({ offset: 0 });
    await assert.rejects(h.api.sendMessage(chat.id, text, { reply_markup: markup }));
    assert.deepEqual(h.causes, [
      fault === "transport" ? "transport-interrupted" : fault === "shutdown" ? "unknown" : "undeliverable",
    ]);
    assert.ok(!h.trace.join("").includes(marker));
  });

test("grammY through loopback and SSH streams keeps native SDK callback bytes and omits private payloads", async (t) => {
  const h = await setup(t),
    api = h.api;
  assert.equal((await api.getMe()).id, bot.id);
  assert.equal(await api.deleteWebhook({ drop_pending_updates: false }), true);
  assert.ok(!h.calls.some((c) => c.method === "deleteWebhook"));
  await assert.rejects(api.sendMessage(chat.id, "unsolicited"));
  const wrong = dm(1),
    group = dm(2),
    forward = dm(3),
    good = dm(6);
  wrong.message.from = { ...from, id: 1 };
  group.message.chat = { ...chat, type: "group" };
  forward.message.forward_origin = { type: "user" };
  good.message.reply_to_message = { text: marker };
  h.batch(wrong, group, forward, dm(4, "/approve " + id + " allow-once"), dm(5, marker), good);
  const events = await api.getUpdates({ offset: 0, timeout: 0 });
  assert.deepEqual(
    events.map((x) => x.message.text),
    [draftTask],
  );
  await assert.rejects(api.sendMessage(1, "wrong recipient"));
  await assert.rejects(api.sendMessage(chat.id, text));
  await api.sendMessage(chat.id, text, { reply_markup: markup });
  assert.match(h.message().text, /完整內容/);
  assert.ok(!h.message().text.includes(draftHash) && !h.message().text.includes("/approve"));
  assert.ok(!JSON.stringify(h.calls).includes(proof.pendingHead));
  const m = h.message(),
    spoof = query(7, m),
    mismatch = query(8, m);
  spoof.callback_query.from = { ...from, id: 1 };
  mismatch.callback_query.data += "x";
  h.batch(spoof, mismatch, query(9, m), query(10, m));
  const received = await api.getUpdates({ offset: 7 });
  assert.equal(received.length, 1);
  const q = received[0].callback_query;
  assert.deepEqual(parse(q.data), {
    type: "approval",
    approvalId: id,
    approvalKind: "plugin",
    decision: "deny",
  });
  await api.answerCallbackQuery(q.id, { text: "ignored" });
  await assert.rejects(api.answerCallbackQuery(q.id));
  await api.editMessageText(chat.id, m.message_id, "Closed");
  const closed = h.calls.find((c) => c.method === "editMessageText").p;
  assert.ok(closed.text.endsWith(m.text));
  assert.deepEqual(closed.reply_markup, { inline_keyboard: [] });
  assert.equal(h.calls.filter((c) => c.method === "sendMessage").length, 1);
  assert.ok(!h.trace.join("").includes(marker));
});

test("no generic HTTP relay, extra recipients, browser access or unknown frame", async (t) => {
  const h = await setup(t);
  for (const [path, headers] of [
    ["getMe?x", {}],
    ["sendDocument", {}],
    ["getMe", { Origin: "null" }],
    ["../getMe", {}],
  ]) {
    assert.equal((await fetch(h.endpoint + path, { headers, redirect: "error" })).status, 403);
  }
  assert.equal(h.calls.length, 0);
  h.up.write('{"id":1,"method":"other","params":{}}\n');
  assert.ok(h.controller.signal.aborted);
  h.down.end();
  await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(fetch(h.endpoint + "getMe"));
});

test("an authenticated withdrawal supersedes a button in the same poll", async (t) => {
  const h = await setup(t);
  h.batch(dm(1));
  await h.api.getUpdates({ offset: 0 });
  const m = await h.api.sendMessage(chat.id, text, { reply_markup: markup });
  h.batch(query(2, m), dm(3, "/guard revoke"));
  const batch = await h.api.getUpdates({ offset: 2 });
  assert.deepEqual(
    batch.map((row) => row.message?.text),
    ["/guard revoke"],
  );
  h.batch(query(4, m));
  assert.deepEqual(await h.api.getUpdates({ offset: 4 }), []);
});

for (const mode of ["revoke", "timeout", "in-flight revoke"])
  test(mode + " invalidates the native card", async () => {
    let now = Date.now(),
      batch = [dm(1)],
      release;
    const m = sent();
    const call = telegramPolicy(
      ids,
      async (method, body) => {
        if (method === "getMe") return bot;
        if (method === "getUpdates") return batch;
        if (method === "sendMessage") {
          m.text = body.text;
          return mode === "in-flight revoke"
            ? new Promise((r) => {
                release = r;
              })
            : m;
        }
        throw Error("unexpected");
      },
      () => now,
    );
    await call("getUpdates", {});
    const pending = call("sendMessage", card);
    if (release === undefined) await pending;
    if (mode === "timeout") now += 125000;
    else {
      batch = [dm(2, "/guard revoke")];
      assert.equal((await call("getUpdates", { offset: 2 }))[0].message.text, "/guard revoke");
    }
    if (release) {
      release(m);
      await pending;
    }
    batch = [query(3, m)];
    assert.deepEqual(await call("getUpdates", { offset: 3 }), []);
    await assert.rejects(call("sendMessage", card));
  });

test("wrong digest, ID, reusable or substituted buttons cannot request approval", async () => {
  const call = telegramPolicy(ids, async (method) => {
    if (method === "getMe") return bot;
    if (method === "getUpdates") return [dm(1)];
    throw Error("upstream should never be reached");
  });
  await call("getUpdates", {});
  const extra = structuredClone(markup);
  extra.inline_keyboard[0].push({ text: "Allow Always", callback_data: "tga1:p:a:" + id });
  for (const change of [
    { oaaProof: undefined },
    { oaaProof: { ...proof, reviewId: randomUUID() } },
    { oaaProof: { ...proof, validUntil: proof.expiresAt - 4000 } },
    { oaaProof: { ...proof, action: { ...proof.action, content: proof.action.content + "\n" } } },
    { text: text.replace("OAA until " + (proof.expiresAt - 1000), "OAA until " + (proof.expiresAt + 1)) },
    { text: text.replace(draftHash, "bad") },
    { text: text.replaceAll(id, "wrong") },
    { reply_markup: extra },
    { reply_markup: { inline_keyboard: [] } },
  ])
    await assert.rejects(call("sendMessage", { ...card, ...change }), /policy rejected/);
});

test("webhook, unknown bot, failures and debug values cannot escape to the peer", async () => {
  const call = telegramPolicy(ids, async (method) =>
    method === "getMe" ? { ...bot, id: 1 } : { url: "nonempty", pending_update_count: 0 },
  );
  await assert.rejects(call("getMe", {}));
  await assert.rejects(call("deleteWebhook", { drop_pending_updates: false }));
  await assert.rejects(call("deleteWebhook", { drop_pending_updates: true }));
  const api = localApi(settings, new AbortController().signal, () => {
    throw Error(marker);
  });
  await assert.rejects(api("getMe", {}), /^Error: Bridge request denied$/);
  assert.deepEqual(isolatedEnv({ ...settings, NODE_DEBUG: "http", PATH: "ok" }), { PATH: "ok" });
  assert.throws(() => trustedShell("C:\\Temp\\pwsh.exe"));
  assert.throws(() => trustedShell("C:\\Program Files\\PowerShell\\7\\..\\pwsh.exe"));
  trustedShell(
    "C:\\Program Files\\WindowsApps\\OpenAI.CodexPrimaryRuntime.v1_x64__test\\dependencies\\native\\powershell\\pwsh.exe",
  );
  const args = sshArgs("a".repeat(40));
  assert.ok(args.includes("ClearAllForwardings=yes") && !args.join(" ").includes(marker));
  assert.throws(() => sshArgs("a".repeat(40) + ";"));
});

test(
  "pinned OpenClaw long-poll worker reaches the loopback route and spools only filtered updates",
  { timeout: 10000 },
  async (t) => {
    const h = await setup(t);
    h.batch(dm(1, marker), dm(2));
    const { t: worker } = await import(dir + "telegram-ingress-worker.runtime-D8Hisnts.mjs");
    let receive, forwarded, error;
    const port = {
      onMessage(fn) {
        receive = fn;
      },
      postMessage(event) {
        if (event.type === "updates") {
          forwarded = event.updates;
          receive({ type: "spool-ack", requestId: event.requestId, result: { ok: true, updateId: 2 } });
          receive({ type: "stop" });
        }
        if (event.type.includes("error") || event.type === "poll-success" || event.type === "poll-error") {
          if (event.type !== "poll-success") error = event.type;
          receive({ type: "stop" });
        }
      },
    };
    const timer = setTimeout(() => receive?.({ type: "stop" }), 5000);
    try {
      await worker({
        port,
        options: {
          token: h.botToken,
          apiRoot: h.apiRoot,
          initialUpdateId: null,
          timeoutSeconds: 5,
          network: { autoSelectFamily: false },
        },
      });
    } finally {
      clearTimeout(timer);
    }
    assert.equal(error, undefined);
    assert.deepEqual(
      forwarded?.map((u) => u.message.text),
      [draftTask],
    );
    assert.ok(!h.trace.join("").includes(marker));
  },
);

test("release handshake and identity checks fail closed before requests or identity frames", async () => {
  for (const valid of [true, false]) {
    const up = new PassThrough(),
      down = new PassThrough();
    let closed = 0,
      checks = 0,
      calls = 0;
    const stop = hostWire(
      up,
      down,
      ids,
      () => {
        calls++;
      },
      () => {
        closed++;
      },
      async () => {
        checks++;
        throw Error(marker);
      },
    );
    up.write(JSON.stringify({ ready: valid ? "oaa-telegram/1" : "old" }) + "\n");
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(checks, Number(valid));
    assert.equal(closed, 1);
    assert.equal(down.readableLength, 0);
    assert.equal(calls, 0);
    stop();
    up.destroy();
    down.destroy();
  }
});

test("a new bridge session cannot revive a card or forward stale, edited or untrusted messages", async () => {
  const stale = dm(1),
    edited = dm(2),
    topic = dm(3),
    wrongChat = dm(4);
  stale.message.date -= 200;
  edited.message.edit_date = second();
  topic.message.message_thread_id = 55;
  wrongChat.message.chat = { type: "private", id: 1 };
  const call = telegramPolicy(ids, async (method) =>
    method === "getMe" ? bot : [stale, edited, topic, wrongChat, query(5, sent()), dm(6, "/guard revoke")],
  );
  const rows = await call("getUpdates", {});
  assert.deepEqual(
    rows.map((u) => u.message.text),
    ["/guard revoke"],
  );
  await assert.rejects(call("sendMessage", card), /policy rejected/);
});

test("pinned OpenClaw sender formats a native pending card using the same loopback client", async (t) => {
  const h = await setup(t);
  h.batch(dm(1));
  await h.api.getUpdates({ offset: 0 });
  const { u: send } = await import(dir + "send-Cvvn0Qc6.mjs");
  await send(ids.operator, text, {
    cfg: h.cfg,
    api: h.api,
    accountId: "default",
    buttons: markup.inline_keyboard,
    retry: { attempts: 1 },
  });
  const messages = h.calls.filter((c) => c.method === "sendMessage");
  assert.equal(messages.length, 1);
  assert.equal(messages[0].p.chat_id, chat.id);
  assert.deepEqual(messages[0].p.reply_markup.inline_keyboard, markup.inline_keyboard);
});
