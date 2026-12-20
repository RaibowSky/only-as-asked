// Framed RPC over an existing SSH process. No socket on Windows and no SSH forwarding rule.
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { once } from "node:events";

export const methods = new Set([
  "getMe",
  "getWebhookInfo",
  "deleteWebhook",
  "getUpdates",
  "sendMessage",
  "editMessageText",
  "editMessageReplyMarkup",
  "answerCallbackQuery",
  "sendChatAction",
]);
export function check(ok) {
  if (!ok) throw Error("Bridge policy rejected request");
}
export function record(x) {
  return x !== null && typeof x === "object" && !Array.isArray(x);
}
export function exact(x, fields) {
  check(record(x) && Object.keys(x).sort().join(" ") === fields.split(" ").sort().join(" "));
}
export const validId = (x) =>
  typeof x === "string" && /^[1-9][0-9]{3,15}$/.test(x) && Number.isSafeInteger(+x);
export function identity(x) {
  exact(x, "bot operator");
  check(validId(x.bot) && validId(x.operator) && x.bot !== x.operator);
  return Object.freeze({ bot: x.bot, operator: x.operator });
}
export function emit(stream, value) {
  const line = JSON.stringify(value) + "\n";
  check(
    !stream.destroyed &&
      stream.writable &&
      stream.writableLength < 262144 &&
      Buffer.byteLength(line) <= 65536,
  );
  stream.write(line);
}
export function listenFrames(input, receive, stop) {
  let buffer = "",
    closed = false;
  const fail = () => {
    if (!closed) {
      closed = true;
      stop();
    }
  };
  input.setEncoding("utf8");
  input.on("data", (chunk) => {
    if (closed) return;
    try {
      buffer += chunk;
      let at;
      while ((at = buffer.indexOf("\n")) >= 0) {
        check(at > 0 && at < 65536);
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        const value = JSON.parse(line);
        check(JSON.stringify(value) === line);
        receive(value);
      }
      check(buffer.length < 65536);
    } catch {
      fail();
    }
  });
  for (const event of ["end", "error", "close"]) input.once(event, fail);
  return fail;
}

// One connection, one identity, one gateway lifetime. No raw upstream errors.
export function hostWire(input, output, ids, call, onClose, authorize = async () => {}) {
  const fixed = identity(ids);
  let active = false,
    checking = false,
    busy = 0,
    last = 0,
    closed = false;
  const stop = listenFrames(
    input,
    (frame) => {
      if (!active) {
        exact(frame, "ready");
        check(!checking && frame.ready === "oaa-telegram/1");
        checking = true;
        Promise.resolve()
          .then(() => {
            check(!closed);
            return authorize();
          })
          .then(() => {
            check(!closed);
            active = true;
            emit(output, fixed);
          })
          .catch(stop);
        return;
      }
      exact(frame, "id method params");
      const { id, method, params } = frame;
      check(
        Number.isSafeInteger(id) && id === last + 1 && methods.has(method) && record(params) && busy < 12,
      );
      last = id;
      busy++;
      Promise.resolve()
        .then(() => {
          check(!closed);
          return call(method, params);
        })
        .then(
          (result) => ({ id, ok: true, result }),
          () => ({ id, ok: false, result: null }),
        )
        .then((reply) => {
          if (!closed) emit(output, reply);
        })
        .catch(stop)
        .finally(() => {
          busy--;
        });
    },
    () => {
      closed = true;
      onClose();
    },
  );
  output.on("error", stop);
  return stop;
}

// The guest accepts only the native Bot API subset on an ephemeral loopback route.
// Local routing values do not authenticate to any upstream service.
export async function guestWire(input, output, onClose, gate) {
  let ids,
    route,
    origin,
    counter = 0,
    ended = false,
    accept,
    reject;
  const pending = new Map();
  const ready = new Promise((yes, no) => {
    accept = yes;
    reject = no;
  });
  const timer = setTimeout(() => stop(), 85000);
  const server = createServer(
    { maxHeaderSize: 8192, requestTimeout: 5000, headersTimeout: 5000 },
    async (req, res) => {
      const reply = (code, value) => {
        res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify(value));
      };
      try {
        check(
          !ended &&
            req.socket.remoteAddress === "127.0.0.1" &&
            req.headers.host === origin &&
            !req.headers.origin &&
            !req.headers.referer &&
            !req.headers["transfer-encoding"] &&
            !req.headers["content-encoding"] &&
            req.url.startsWith(route),
        );
        const method = req.url.slice(route.length);
        check(methods.has(method));
        const get = req.method === "GET" && ["getMe", "getWebhookInfo"].includes(method);
        const size = Number(req.headers["content-length"] ?? 0);
        check(
          get
            ? size === 0
            : req.method === "POST" &&
                /^application\/json(?:;.*)?$/i.test(req.headers["content-type"] ?? "") &&
                Number.isInteger(size) &&
                size > 0 &&
                size <= 24576,
        );
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = Buffer.concat(chunks);
        check(body.length === size);
        const params = get ? {} : JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
        check(record(params) && pending.size < 12 && !ended);
        check(!Object.hasOwn(params, "oaaProof"));
        if (method === "sendMessage" && params.reply_markup) {
          check(gate);
          params.oaaProof = gate.proof();
        }
        const id = ++counter;
        const answer = await new Promise((resolve, reject) => {
          pending.set(id, { resolve, reject, timer: setTimeout(stop, 55000) });
          try {
            emit(output, { id, method, params });
          } catch {
            stop();
          }
        });
        if (answer.ok && method === "getUpdates" && gate) gate.updates(answer.result, ids.operator);
        if (answer.ok) return reply(200, { ok: true, result: answer.result });
      } catch {
        /* Never return diagnostics or forward body bytes into an error. */
      }
      reply(403, { ok: false, error_code: 403, description: "Bridge request denied" });
    },
  );
  server.maxConnections = 20;
  const stop = listenFrames(
    input,
    (frame) => {
      if (!ids) {
        ids = identity(frame);
        clearTimeout(timer);
        accept();
        return;
      }
      exact(frame, "id ok result");
      const waiter = pending.get(frame.id);
      check(waiter && typeof frame.ok === "boolean");
      clearTimeout(waiter.timer);
      pending.delete(frame.id);
      waiter.resolve(frame);
    },
    () => {
      ended = true;
      clearTimeout(timer);
      reject(Error("Bridge closed"));
      for (const w of pending.values()) {
        clearTimeout(w.timer);
        w.reject(Error("Bridge closed"));
      }
      pending.clear();
      server.close();
      server.closeAllConnections();
      onClose();
    },
  );
  output.on("error", stop);
  server.on("error", stop);
  try {
    emit(output, { ready: "oaa-telegram/1" });
    await ready;
    check(!ended);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    check(!ended);
    origin = "127.0.0.1:" + server.address().port;
    const path = "/oaa/" + randomUUID();
    route = path + "/bot" + ids.bot + ":OAA_LOCAL_PLACEHOLDER/";
    return { ...ids, apiRoot: "http://" + origin + path, close: stop };
  } catch {
    stop();
    throw Error("Bridge unavailable");
  }
}
