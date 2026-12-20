// Disposable, text-only SSH relay. No forwarding of caller headers, credentials,
// host filesystem paths or model-management endpoints. No proxy or redirect path.
import { createServer, request } from "node:http";
import { once } from "node:events";
import { spawn, spawnSync } from "node:child_process";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { join } from "node:path";

const model = "qwen3.5:4b";
const host = "127.0.0.1";
const maxInput = 512 * 1024;
const maxOutput = 4 * 1024 * 1024;
const routes = new Set(["GET /api/version", "GET /api/tags", "POST /api/show", "POST /api/chat", "POST /v1/chat/completions"]);
const headers = new Set(["host", "accept", "accept-language", "accept-encoding", "connection",
  "content-type", "content-length", "sec-fetch-mode", "user-agent", "authorization", "traceparent"]);

function check(ok, status = 400) {
  if (!ok) throw Object.assign(new Error("Denied"), { status });
}
function record(input) {
  return !!input && typeof input === "object" && !Array.isArray(input);
}
function only(obj, keys) {
  check(record(obj) && Object.keys(obj).every(key => keys.includes(key)));
}
function integer(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}
function validateHeaders(req) {
  check(req.socket.remoteAddress === host && req.headers.host === host + ":11435", 403);
  check(req.httpVersion === "1.1" && routes.has(req.method + " " + req.url), 403);
  const seen = new Set();
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i].toLowerCase();
    if (process.env.OAA_RELAY_DIAGNOSTICS === "1" && (!headers.has(name) || seen.has(name))) {
      const header = /^[a-z-]{1,40}$/.test(name) && !/key|secret|token|auth|cookie/.test(name) ? name : "masked";
      console.error(JSON.stringify({header, duplicate: seen.has(name)}));
    }
    check(headers.has(name) && !seen.has(name));
    seen.add(name);
  }
  // Node fetch emits sec-fetch-mode without Origin. Browsers supply additional
  // headers that are deliberately outside this allowlist. No CORS or preflight.
  const h = req.headers;
  // The full OpenClaw runner adds W3C trace context. Never forward it to Ollama.
  check(!seen.has("traceparent") || /^00-(?!0{32}-)[a-f0-9]{32}-(?!0{16}-)[a-f0-9]{16}-[a-f0-9]{2}$/.test(h.traceparent));
  check(!seen.has("sec-fetch-mode") || h["sec-fetch-mode"] === "cors");
  check(!seen.has("connection") || /^(?:close|keep-alive)$/i.test(h.connection));
  // This is OpenClaw's built-in, non-secret, local provider marker. Strip it.
  check(!seen.has("authorization") || h.authorization === "Bearer ollama-local");
  if (req.method === "POST") {
    check(/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(h["content-type"] ?? ""));
    check(/^[1-9]\d{0,6}$/.test(h["content-length"] ?? ""));
    check(Number(h["content-length"]) <= maxInput, 413);
  } else {
    check(!seen.has("content-type") && (!seen.has("content-length") || h["content-length"] === "0"));
  }
}

// Parse once, reject ambiguous duplicate keys including escaped spellings, and
// re-serialize a validated object rather than passing raw JSON into another parser.
function decode(bytes) {
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const parsed = JSON.parse(text);
  check(record(parsed));
  const stack = [];
  for (const match of text.matchAll(/("(?:\\.|[^"\\])*")\s*(:?)|([{}[\]])/g)) {
    const [, literal, colon, token] = match;
    if (token === "{" || token === "[") {
      check(stack.length < 48);
      stack.push(new Set());
    } else if (token) stack.pop();
    else if (colon) {
      const key = JSON.parse(literal);
      const keys = stack.at(-1);
      check(!keys.has(key));
      keys.add(key);
    }
  }
  return parsed;
}

function validateSampling(options, native) {
  const limits = { temperature: [0, 2], top_p: [0, 1] };
  if (native) Object.assign(limits, {
    num_ctx: [1, 16384, true], num_predict: [1, 4096, true], top_k: [0, 256, true],
    min_p: [0, 1], seed: [0, 2147483647, true], repeat_penalty: [0, 3],
    frequency_penalty: [-2, 2], presence_penalty: [-2, 2]
  });
  if (native) only(options, [...Object.keys(limits), "stop"]);
  for (const [key, [min, max, whole]] of Object.entries(limits)) {
    if (!Object.hasOwn(options, key)) continue;
    const n = options[key];
    check(whole ? integer(n, min, max) : Number.isFinite(n) && n >= min && n <= max);
  }
  if ("stop" in options) {
    const stop = options.stop;
    check(Array.isArray(stop) && stop.length <= 16 && stop.every(s => typeof s === "string" && s.length <= 256));
  }
}
function validateBody(path, bytes) {
  const body = decode(bytes);
  check(body.model === model, 403);
  if (path === "/api/show") {
    only(body, ["model"]);
    return Buffer.from(JSON.stringify(body));
  }
  const keys = ["model", "messages", "stream", "tools"];
  check(Array.isArray(body.messages) && integer(body.messages.length, 1, 512));
  for (const message of body.messages) {
    only(message, ["role", "content", "name", "thinking", "tool_name", "tool_calls", "tool_call_id", "reasoning_content"]);
    check(["system", "developer", "user", "assistant", "tool"].includes(message.role));
    check(typeof message.content === "string" || (message.content == null && Array.isArray(message.tool_calls)));
  }
  if ("stream" in body) check(typeof body.stream === "boolean");
  if ("tools" in body) {
    check(Array.isArray(body.tools) && body.tools.length <= 64);
    for (const tool of body.tools) {
      only(tool, ["type", "function"]);
      check(tool.type === "function" && record(tool.function));
    }
  }
  if (path === "/api/chat") {
    only(body, [...keys, "options", "keep_alive", "truncate", "shift", "think", "format"]);
    for (const flag of ["truncate", "shift"]) if (flag in body) check(typeof body[flag] === "boolean");
    if ("think" in body) check([true, false, "low", "medium", "high"].includes(body.think));
    if ("format" in body) check(body.format === "json" || record(body.format));
    if ("keep_alive" in body) {
      check(typeof body.keep_alive === "string" && /^(?:[1-9]\d?|1[01]\d|120)s$|^[12]m$/.test(body.keep_alive));
    }
    body.keep_alive ??= "30s";
    if ("options" in body) validateSampling(body.options, true);
    body.options = { num_ctx: 16384, num_predict: 4096, ...body.options };
    // Request-local settings for the fixed tool-calling model. Reviewers retain
    // their own sampling and output budgets. No Ollama configuration is changed.
    if (body.tools?.length) {
      body.options.temperature = 0;
      body.options.seed = 42;
      body.think = false;
    }
  } else {
    only(body, [...keys, "temperature", "max_tokens", "max_completion_tokens", "response_format",
      "stream_options", "top_p", "stop", "tool_choice", "reasoning_effort"]);
    if ("reasoning_effort" in body) check(body.reasoning_effort === "none");
    validateSampling(body, false);
    check(!("max_tokens" in body && "max_completion_tokens" in body));
    if (!("max_tokens" in body || "max_completion_tokens" in body)) body.max_tokens = 4096;
    check(integer(body.max_tokens ?? body.max_completion_tokens, 1, 4096));
  }
  return Buffer.from(JSON.stringify(body));
}

async function receive(source, limit) {
  const chunks = [];
  let n = 0;
  for await (const chunk of source) {
    n += chunk.length;
    check(n <= limit, 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
function upstream(port, path, payload, signal) {
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: host, family: 4, port, path, agent: false, signal, method: payload ? "POST" : "GET",
      headers: payload ? { "Content-Type": "application/json", "Content-Length": payload.length } : {}
    }, res => {
      const type = (res.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
      if (res.statusCode !== 200 || res.headers.location || res.headers["content-encoding"] ||
          Number(res.headers["content-length"] ?? 0) > maxOutput ||
          !(type === "application/json" || (type === "application/x-ndjson" && path === "/api/chat") ||
            (type === "text/event-stream" && path === "/v1/chat/completions"))) {
        res.destroy();
        reject(Object.assign(new Error("Rejected upstream response"), { upstreamCode: res.statusCode }));
      } else resolve({ res, type });
    });
    req.on("error", reject);
    req.end(payload);
  });
}
const local = item => record(item) && !item.remote_host && !item.remote_model;
async function metadata(port, path, payload, signal) {
  const { res } = await upstream(port, path, payload, AbortSignal.any([signal, AbortSignal.timeout(8000)]));
  return decode(await receive(res, maxOutput));
}
async function tag(port, signal) {
  const data = await metadata(port, "/api/tags", undefined, signal);
  check(Array.isArray(data.models), 502);
  const selected = data.models.filter(m => m?.name === model || m?.model === model);
  const item = selected[0];
  check(selected.length === 1 && local(item) && item.name === model && item.model === model &&
    typeof item.digest === "string" && /^(?:sha256:)?[0-9a-f]{64}$/.test(item.digest), 503);
  return { name: model, model, digest: item.digest, ...(integer(item.size, 1, Number.MAX_SAFE_INTEGER) ? { size: item.size } : {}) };
}
function show(data) {
  check(local(data), 503);
  const capabilities = (Array.isArray(data.capabilities) ? data.capabilities : [])
    .filter(key => ["completion", "tools", "thinking"].includes(key));
  const info = Object.fromEntries(Object.entries(data.model_info ?? {}).filter(([key, value]) =>
    /^(?:[a-z0-9_]+\.context_length|general\.parameter_count)$/.test(key) && integer(value, 1, Number.MAX_SAFE_INTEGER)));
  return { capabilities, model_info: info };
}
function reply(res, code, data) {
  if (res.headersSent || res.destroyed) return res.destroy();
  res.writeHead(code, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

// A test can choose a disposable loopback upstream. The foreground entry point
// below has no selectable host, port, model or SSH destination.
export async function startRelay(port = 11434, enabled = () => true) {
  check(integer(port, 1, 65535));
  const pinned = await tag(port, AbortSignal.timeout(8000));
  const active = new Set();
  const server = createServer({
    maxHeaderSize: 8192, headersTimeout: 8000, requestTimeout: 12000,
    connectionsCheckingInterval: 1000, keepAliveTimeout: 1000,
  }, async (req, res) => {
    res.setHeader("Connection", "close");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const stop = new AbortController();
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(180_000)]);
    res.once("close", () => stop.abort());
    try {
      check(enabled() === true, 403);
      validateHeaders(req);
      check(active.size < 3, 429);
      active.add(stop);
      const path = req.url;
      if (path === "/api/version") {
        const { version } = await metadata(port, path, undefined, signal);
        check(typeof version === "string" && /^[a-z0-9.+-]{1,64}$/i.test(version), 502);
        return reply(res, 200, { version });
      }
      let payload;
      if (req.method === "POST") {
        const raw = await receive(req, maxInput);
        check(raw.length === Number(req.headers["content-length"]));
        payload = validateBody(path, raw);
      }
      const current = await tag(port, signal);
      check(current.digest === pinned.digest, 503);
      if (path === "/api/tags") return reply(res, 200, { models: [current] });
      if (path === "/api/show") return reply(res, 200, show(await metadata(port, path, payload, signal)));
      const { res: stream, type } = await upstream(port, path, payload, signal);
      let bytes = 0;
      res.setHeader("Content-Type", type);
      await pipeline(stream, new Transform({
        transform(chunk, _, done) {
          bytes += chunk.length;
          if (bytes > maxOutput) done(new Error("Output too large"));
          else done(null, chunk);
        }
      }), res, { signal });
    } catch (err) {
      if (process.env.OAA_RELAY_DIAGNOSTICS === "1") {
        const checks = Array.from(String(err?.stack ?? "").matchAll(/ollama-relay\.mjs:(\d+):/g), m => Number(m[1]));
        console.error(JSON.stringify({ stage: "relay", checks, status: err?.status, upstream: err?.upstreamCode }));
      }
      reply(res, err?.status ?? (err instanceof SyntaxError ? 400 : 502), { error: "Request unavailable" });
    } finally {
      active.delete(stop);
    }
  });
  server.maxConnections = 8;
  server.maxRequestsPerSocket = 1;
  for (const event of ["upgrade", "connect"]) server.on(event, (_req, socket) => socket.destroy());
  for (const event of ["checkContinue", "checkExpectation"]) server.on(event, (_req, res) => reply(res, 417, {}));
  server.listen(0, host);
  await once(server, "listening");
  let closed = false;
  return {
    port: server.address().port,
    close() {
      if (closed) return;
      closed = true;
      for (const controller of active) controller.abort();
      server.close();
      server.closeAllConnections();
    }
  };
}

// Only two named, operator-controlled profiles. No user-supplied destinations,
// port numbers, remote shell fragments or extra OpenSSH options.
const guard = "test -f /home/oaa/only-as-asked/infra/guest/identity.sh && cd /home/oaa/only-as-asked && OAA_EXPECT_VM=google bash infra/guest/guard.sh && echo OAA_GCE_VERIFIED";
export function tunnelPlan(args) {
  check(args.length === 0 || (args.length === 1 && args[0] === "--gcp"));
  const google = args.length === 1;
  const alias = google ? "oaa-example" : "oaa-demo";
  const common = [
    "-F", google ? "E:\\OAA-Example-IAP\\ssh_config" : "E:\\OAA-Example-Client\\ssh_config",
    "-o", "ExitOnForwardFailure=yes", "-o", "StrictHostKeyChecking=yes",
    "-o", "BatchMode=yes", "-o", "UpdateHostKeys=no", "-o", "PermitLocalCommand=no",
    "-a", "-x", "-T",
  ];
  return {
    google,
    exe: google ? "C:\\Windows\\System32\\OpenSSH\\ssh.exe" :
      join(process.env.SystemRoot ?? "C:\\Windows", "System32", "OpenSSH", "ssh.exe"),
    preflight: google ? [...common, "-o", "ClearAllForwardings=yes", "-n", alias, guard] : null,
    forward(port) {
      check(integer(port, 1, 65535));
      const reverse = ["-R", "127.0.0.1:11435:127.0.0.1:" + port, alias];
      // A second guard on the actual connection avoids relying on a previous
      // connection to a potentially changed target. Keep stdin open until exit.
      return google
        ? [...common, ...reverse, guard + " && exec /bin/cat >/dev/null"]
        : [...common, "-N", ...reverse];
    }
  };
}

const markers = ["OAA_GCE_VERIFIED\n", "OAA_GCE_VERIFIED\r\n"];
export function checkPreflight(result) {
  check(result.status === 0 && !result.signal && !result.error && markers.includes(result.stdout));
}
export function guestGate() {
  let text = "";
  let failed = false;
  return {
    ready: () => !failed && markers.includes(text),
    append(chunk) {
      if (failed || !Buffer.isBuffer(chunk) || chunk.length > 32) failed = true;
      if (!failed) {
        text += chunk.toString("latin1");
        if (!markers.some(value => value.startsWith(text))) failed = true;
      }
      check(!failed);
    }
  };
}

async function main() {
  check(process.platform === "win32");
  const plan = tunnelPlan(process.argv.slice(2));
  if (plan.google) {
    // No local listener or model access before this check succeeds.
    checkPreflight(spawnSync(plan.exe, plan.preflight, {
      encoding: "utf8", timeout: 45_000, maxBuffer: 4096, windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    }));
  }
  const gate = guestGate();
  const relay = await startRelay(11434, () => !plan.google || gate.ready());
  let child, timer;
  const stop = () => {
    clearTimeout(timer);
    relay.close();
    child?.kill();
  };
  try {
    child = spawn(plan.exe, plan.forward(relay.port), {
      windowsHide: true, stdio: plan.google ? ["pipe", "pipe", "ignore"] : "inherit",
    });
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    const done = once(child, "close");
    if (plan.google) {
      timer = setTimeout(stop, 45_000);
      child.stdout.on("data", chunk => {
        try {
          gate.append(chunk);
          if (gate.ready()) {
            clearTimeout(timer);
            console.log("GCE guest verified. Restricted tunnel active. Press Ctrl+C to disconnect.");
          }
        } catch { stop(); }
      });
      child.stdout.once("end", stop);
    } else {
      console.log("Opening restricted local-model tunnel. Press Ctrl+C to disconnect.");
    }
    const [code] = await done;
    if (code !== 0 || (plan.google && !gate.ready())) process.exitCode = 1;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    stop();
  }
}
if (import.meta.main) main().catch(() => {
  console.error("Tunnel unavailable. Check the guest identity, pinned local model and trusted SSH connection.");
  process.exitCode = 1;
});
