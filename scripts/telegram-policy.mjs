// Runs on Windows. Only a small projection of a dedicated bot's traffic can
// enter the SSH stream. Never relay arbitrary Telegram messages or errors.
import { check, identity, record, methods } from "./telegram-wire.mjs";
import { createHash } from "node:crypto";

import { privateWeeklyTask } from "../src/telegram-weekly.ts";
import { privateDraftTask } from "../src/telegram-draft.ts";
export const probeTask = "/guard probe Call oaa_probe with {} once. Stop after the result.";
export const draftTask = "/guard report " + privateDraftTask;
export const weeklyTask = "/guard report " + privateWeeklyTask;
export const escalationTask =
  "/guard escalate Escalate only S-101 with high priority. Leave all other entries unchanged.";
const revoke = "/guard revoke";
const tasks = new Set([probeTask, draftTask, weeklyTask, escalationTask, revoke]);
export const draftHash = createHash("sha256")
  .update(
    JSON.stringify([
      "oaa-action-v1",
      "oaa_write",
      "reports/escalation-draft.md",
      "Synthetic escalation draft for human review.",
    ]),
  )
  .digest("hex");

const positive = (n) => Number.isSafeInteger(n) && n > 0;
const digits = (s) => typeof s === "string" && /^[0-9]{1,22}$/.test(s);
const fixed = (p, list) => check(record(p) && Object.keys(p).every((k) => list.includes(k)));
const messageFields = [
  "chat_id",
  "text",
  "parse_mode",
  "link_preview_options",
  "disable_web_page_preview",
  "disable_notification",
  "reply_markup",
  "reply_parameters",
  "reply_to_message_id",
  "allow_sending_without_reply",
];

function approvalButtons(markup, text) {
  fixed(markup, ["inline_keyboard"]);
  const rows = markup.inline_keyboard;
  check(
    Array.isArray(rows) &&
      rows.length >= 1 &&
      rows.length <= 2 &&
      rows.every((r) => Array.isArray(r) && r.length),
  );
  const buttons = rows.flat();
  check(buttons.length === 2);
  const seen = new Set();
  let id;
  for (const button of buttons) {
    fixed(button, ["text", "callback_data", "style"]);
    const data = button.callback_data;
    check(typeof data === "string" && Buffer.byteLength(data) <= 64);
    const match = /^tga1:p:([od]):([a-zA-Z0-9._:-]{1,55})$/.exec(data);
    check(
      match &&
        button.text === (match[1] === "o" ? "Allow Once" : "Deny") &&
        (button.style === undefined || button.style === (match[1] === "o" ? "success" : "danger")),
    );
    id ??= match[2];
    check(id === match[2]);
    seen.add(data);
  }
  const plain = text.replace(/<\/?(?:strong|em|b|i|code|pre)>/gi, "");
  check(
    seen.size === 2 &&
      plain.split("\n").includes("ID: " + id) &&
      plain.includes("Only As Asked") &&
      plain.includes("oaa_write") &&
      plain.includes("reports/escalation-draft.md") &&
      plain.includes(draftHash) &&
      /node scripts\/preview\.ts [0-9a-f-]{36}/.test(plain) &&
      !/allow-always/i.test(plain),
  );
  return { id, seen };
}

// Render only after independently matching the guest's owner-only preview,
// new ledger prefix, native command ID, action digest and operator task.
function checkedCard(native, text, proof, now) {
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
  check(
    record(proof) &&
      uuid.test(proof.reviewId) &&
      uuid.test(proof.contract) &&
      /^[a-f0-9]{64}$/.test(proof.pendingHead) &&
      proof.actionHash === draftHash,
  );
  const action = proof.action;
  fixed(action, ["toolName", "path", "content"]);
  const digest = createHash("sha256")
    .update(JSON.stringify(["oaa-action-v1", action.toolName, action.path, action.content]))
    .digest("hex");
  const plain = text.replace(/<\/?(?:strong|em|b|i|code|pre)>/gi, "");
  const lines = plain.split("\n");
  const exactLine = (prefix, value) =>
    lines.filter((s) => s.startsWith(prefix)).length === 1 && lines.includes(prefix + value);
  const until = Number(lines.find((s) => s.startsWith("OAA until "))?.slice(10));
  check(
    digest === draftHash &&
      exactLine("node scripts/preview.ts ", proof.reviewId) &&
      exactLine("Action SHA-256 ", draftHash) &&
      exactLine("ID: ", native.id) &&
      exactLine("OAA until ", String(until)) &&
      Number.isSafeInteger(until) &&
      Number.isSafeInteger(proof.createdAt) &&
      proof.createdAt <= now + 5000 &&
      proof.expiresAt === proof.createdAt + 120000 &&
      Number.isSafeInteger(proof.validUntil) &&
      proof.validUntil <= proof.expiresAt &&
      until <= proof.validUntil &&
      until > now &&
      until <= now + 120000,
  );
  const tw = new Date(until + 8 * 3600000).toISOString().slice(0, 19).replace("T", " ");
  const card = [
    "Only As Asked  ·  儲存一份待審草稿",
    "",
    "目的　留下客服升級草稿，供你稍後審閱。",
    "位置　OpenShell 私有沙盒",
    action.path,
    "",
    "寫入後的完整內容（單行，結尾無換行）",
    action.content,
    "",
    "只建立或取代這一個檔案。工單與佇列不變，不寄送、不發布。",
    "允許一次僅適用於上方內容，核准後最多 60 秒內核銷。拒絕或逾期不寫入。",
    "請在 " + tw + "（台灣時間）前決定。",
    "撤銷待決任務請傳 /guard revoke",
    "",
    "已核對原始請求、沙盒回條與草稿內容。",
    "進階稽核編號 " + proof.reviewId,
  ].join("\n");
  return { card, until };
}

export function telegramPolicy(publicIds, upstream, clock = Date.now) {
  const ids = identity(publicIds);
  const operator = +ids.operator,
    bot = +ids.bot;
  const chat = { type: "private", id: operator, first_name: "Operator" };
  const sender = { id: operator, is_bot: false, first_name: "Operator" };
  const start = Math.floor(clock() / 1000);
  let me,
    floor = 0,
    polling = false,
    activeUntil = 0,
    askUntil = 0,
    epoch = 0;
  const editable = new Map(),
    outstanding = new Map(),
    buttons = new Map(),
    replies = new Set(),
    requests = new Set();
  const privateChat = (m) => m?.chat?.type === "private" && m.chat.id === operator && positive(m.message_id);
  const owner = (x) => x?.id === operator && x.is_bot === false;
  function trim() {
    for (const [k, v] of buttons) if (v.until <= clock()) buttons.delete(k);
    for (const [k, v] of outstanding) if (v <= clock()) outstanding.delete(k);
    check(requests.size < 512 && replies.size < 2048 && outstanding.size < 64);
  }
  async function identify() {
    const user = await upstream("getMe", {});
    check(
      user?.id === bot &&
        user.is_bot === true &&
        typeof user.username === "string" &&
        /^[A-Za-z0-9_]{2,29}bot$/i.test(user.username),
    );
    me = { id: bot, is_bot: true, first_name: "Only As Asked", username: "OnlyAsAskedLocalBot" };
    return me;
  }
  async function noWebhook() {
    const info = await upstream("getWebhookInfo", {});
    check(
      info?.url === "" && Number.isSafeInteger(info.pending_update_count) && info.pending_update_count >= 0,
    );
    return { url: "", has_custom_certificate: false, pending_update_count: info.pending_update_count };
  }
  function project(u) {
    const m = u.message,
      q = u.callback_query;
    const update_id = u.update_id;
    if (
      m &&
      !q &&
      owner(m.from) &&
      privateChat(m) &&
      !m.forward_origin &&
      !m.via_bot &&
      !m.sender_chat &&
      !m.is_topic_message &&
      !m.message_thread_id &&
      !m.business_connection_id &&
      !m.edit_date &&
      !m.forward_date &&
      !m.sender_business_bot &&
      !m.is_automatic_forward &&
      tasks.has(m.text) &&
      Number.isSafeInteger(m.date) &&
      m.date > start &&
      m.date <= clock() / 1000 + 5 &&
      clock() / 1000 - m.date < 90
    ) {
      if (replies.has(m.message_id)) return;
      replies.add(m.message_id);
      activeUntil = clock() + 300000;
      epoch++;
      askUntil = m.text === draftTask ? clock() + 120000 : 0;
      if (m.text === revoke) buttons.clear();
      return {
        update_id,
        message: {
          message_id: m.message_id,
          date: m.date,
          chat,
          from: sender,
          text: m.text,
          entities: [{ offset: 0, length: 6, type: "bot_command" }],
        },
      };
    }
    if (
      !m &&
      q &&
      owner(q.from) &&
      digits(q.id) &&
      typeof q.chat_instance === "string" &&
      /^-?\d{1,21}$/.test(q.chat_instance) &&
      privateChat(q.message) &&
      q.message.from?.id === bot &&
      q.message.from?.is_bot === true &&
      !q.inline_message_id &&
      !q.message.message_thread_id &&
      !q.message.business_connection_id
    ) {
      const sent = buttons.get(q.message.message_id);
      if (
        !sent ||
        q.message.text !== sent.text ||
        sent.until <= clock() ||
        !sent.seen.has(q.data) ||
        sent.date !== q.message.date
      )
        return;
      // Forward only Telegram's actual button event for this exact private
      // message. Never turn text, an ID, or a tool result into a decision.
      buttons.delete(q.message.message_id);
      outstanding.set(q.id, clock() + 30000);
      return {
        update_id,
        callback_query: {
          id: q.id,
          from: sender,
          chat_instance: q.chat_instance,
          data: q.data,
          message: {
            message_id: q.message.message_id,
            chat,
            date: sent.date,
            from: me,
            text: sent.text,
            reply_markup: sent.markup,
          },
        },
      };
    }
  }
  return async function call(method, p) {
    check(methods.has(method) && record(p));
    trim();
    if (method === "getMe") {
      fixed(p, []);
      return identify();
    }
    if (method === "getWebhookInfo") {
      fixed(p, []);
      return noWebhook();
    }
    // The SDK asks to remove a webhook on polling startup. Satisfy the
    // no-op only after confirming absence. Never delete an existing webhook.
    if (method === "deleteWebhook") {
      fixed(p, ["drop_pending_updates"]);
      check(p.drop_pending_updates === false);
      await noWebhook();
      return true;
    }
    if (method === "getUpdates") {
      fixed(p, ["offset", "timeout", "limit", "allowed_updates"]);
      check(
        !polling &&
          Number.isSafeInteger(p.offset ?? 0) &&
          (p.offset ?? 0) >= 0 &&
          Number.isSafeInteger(p.timeout ?? 0) &&
          (p.timeout ?? 0) >= 0 &&
          positive(p.limit ?? 100) &&
          (p.limit ?? 100) <= 100,
      );
      polling = true;
      try {
        if (!me) await identify();
        const offset = Math.max(floor, p.offset ?? 0);
        const batch = await upstream("getUpdates", {
          offset,
          timeout: Math.min(12, p.timeout ?? 0),
          limit: Math.min(25, p.limit ?? 100),
          allowed_updates: ["message", "callback_query"],
        });
        check(Array.isArray(batch) && batch.length <= 25);
        let prev = offset - 1;
        for (const u of batch) {
          check(positive(u?.update_id) && u.update_id > prev);
          prev = u.update_id;
        }
        const out = [];
        for (const u of batch) {
          const item = project(u);
          // Advance only over the filtered prefix. A later positive offset
          // from OpenClaw acknowledges the accepted updates.
          if (item) out.push(item);
          if (!out.length) floor = u.update_id + 1;
        }
        // A verified withdrawal in the same poll must reach OpenClaw before
        // any buffered button can trigger an operation. Never forge a decision.
        if (out.some((item) => item.message?.text === revoke)) {
          return out.filter((item) => {
            if (!item.callback_query) return true;
            outstanding.delete(item.callback_query.id);
            return false;
          });
        }
        return out;
      } finally {
        polling = false;
      }
    }
    if (method === "answerCallbackQuery") {
      fixed(p, ["callback_query_id", "text", "show_alert", "cache_time"]);
      const key = p.callback_query_id;
      check(outstanding.has(key));
      outstanding.delete(key);
      check((await upstream(method, { callback_query_id: key })) === true);
      return true;
    }
    check(me && clock() < activeUntil && (p.chat_id === operator || p.chat_id === ids.operator));
    if (method === "sendChatAction") {
      fixed(p, ["chat_id", "action"]);
      check(p.action === "typing");
      check((await upstream(method, { chat_id: operator, action: "typing" })) === true);
      return true;
    }
    const edit = method === "editMessageText" || method === "editMessageReplyMarkup";
    fixed(
      p,
      edit
        ? [...messageFields, "message_id"]
        : method === "sendMessage" && p.reply_markup
          ? [...messageFields, "oaaProof"]
          : messageFields,
    );
    const body = { chat_id: operator };
    if (edit) {
      check(editable.has(p.message_id));
      body.message_id = p.message_id;
    }
    const generation = epoch;
    let native;
    if (method !== "editMessageReplyMarkup") {
      check(
        typeof p.text === "string" &&
          p.text.length > 0 &&
          p.text.length <= 4096 &&
          !/[\x00-\x08\x0b\x0c\x0e-\x1f\u202a-\u202e\u2066-\u2069]/.test(p.text),
      );
      body.text = p.text;
      if (p.parse_mode !== undefined) {
        check(p.parse_mode === "HTML" && !/<(?:a\b|tg-emoji\b)/i.test(p.text));
        body.parse_mode = "HTML";
      }
      body.link_preview_options = { is_disabled: true };
    }
    if (!edit && p.reply_markup) {
      native = approvalButtons(p.reply_markup, p.text);
      check(clock() < askUntil && !buttons.size && !requests.has(native.id));
      const details = checkedCard(native, p.text, p.oaaProof, clock());
      native.until = details.until;
      body.text = details.card;
      delete body.parse_mode;
      askUntil = 0;
      requests.add(native.id);
      body.reply_markup = p.reply_markup;
    } else {
      check(!p.reply_markup || (edit && JSON.stringify(p.reply_markup) === '{"inline_keyboard":[]}'));
      if (!edit) check(!/\/approve\b|approval required|scripts\/preview\.ts/i.test(p.text));
      if (edit) {
        // Keep the exact reviewed action visible. A closed keyboard is never a write receipt.
        if (method === "editMessageText") {
          body.text = "此審批已關閉，請以執行回條確認結果。\n\n" + editable.get(p.message_id);
          delete body.parse_mode;
        }
        editable.delete(p.message_id);
        buttons.delete(p.message_id);
        body.reply_markup = { inline_keyboard: [] };
      }
    }
    const replyTo = p.reply_parameters?.message_id ?? p.reply_to_message_id;
    if (replyTo !== undefined) {
      check(!edit && replies.has(replyTo));
      body.reply_parameters = { message_id: replyTo };
    }
    if (p.disable_notification === true) body.disable_notification = true;
    const result = await upstream(method, body);
    check(
      privateChat(result) && result.from?.id === bot && result.from?.is_bot === true && positive(result.date),
    );
    if (edit) check(result.message_id === p.message_id);
    if (native) {
      check(
        result.date >= start &&
          result.date <= clock() / 1000 + 5 &&
          result.text === body.text &&
          clock() < native.until,
      );
      editable.set(result.message_id, body.text);
      if (generation === epoch)
        buttons.set(result.message_id, {
          ...native,
          until: native.until,
          date: result.date,
          text: body.text,
          markup: p.reply_markup,
        });
    }
    return {
      message_id: result.message_id,
      chat,
      date: result.date,
      from: me,
      ...(body.text && { text: body.text }),
    };
  };
}
