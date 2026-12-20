// Offline only. No administrator token, VM calls, downloads or real keys.
import test from 'node:test';
import { createServer, request } from 'node:http';
import { once } from 'node:events';
import { startRelay, tunnelPlan, checkPreflight, guestGate } from './ollama-relay.mjs';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { validateLayout, decodeCluster, footer, checkGpt } from './image.mjs';
import { makeSeed } from './iso.mjs';

const read = name => readFileSync(join(import.meta.dirname, name), 'utf8').replaceAll('\r\n', '\n');
const sample = 'ssh-ed25519 ' + 'A'.repeat(68);
const template = read('seed.yaml');
const windows = process.platform === 'win32';
const cluster = 65536;

test('NoCloud metadata and user data share CIDATA, with a fresh instance ID', () => {
  const iso = makeSeed(template, sample);
  assert.equal(iso.length, 131072);
  assert.equal(iso.toString('ascii', 16 * 2048 + 40, 16 * 2048 + 46), 'CIDATA');
  assert.equal(iso.toString('ascii', 17 * 2048 + 88, 17 * 2048 + 91), '%/E');
  assert.match(iso.toString('utf8', 26 * 2048), /^instance-id: oaa-[a-f0-9-]{36}\nlocal-hostname: oaa-demo\n/);
  assert.notDeepEqual(iso.subarray(26 * 2048, 27 * 2048), makeSeed(template, sample).subarray(26 * 2048, 27 * 2048));
  assert.equal(iso.toString('utf8', 27 * 2048).split('\0')[0], template.replace('@PUBLIC_KEY@', sample));
  assert.match(template, /ssh_pwauth: false/);
  assert.match(template, /GatewayPorts no\n +PermitListen 127\.0\.0\.1:11435/);
  assert.doesNotMatch(template, /PRIVATE KEY/);
  assert.throws(() => makeSeed(template, sample + ' unexpected data'));
  assert.throws(() => makeSeed(template + '@PUBLIC_KEY@', sample));
  assert.throws(() => makeSeed(template.repeat(100), sample));
});

test('Windows libarchive recognizes Joliet and reads the exact NoCloud filenames', { skip: !windows }, () => {
  const input = makeSeed(template, sample);
  const tar = join(process.env.SystemRoot, 'System32', 'tar.exe');
  const list = spawnSync(tar, ['-tf', '-'], { input });
  assert.equal(list.status, 0, list.stderr.toString());
  assert.deepEqual(list.stdout.toString().trim().split(/\r?\n/).slice(-2), ['meta-data', 'user-data']);
  const extracted = spawnSync(tar, ['-xOf', '-', 'user-data'], { input });
  assert.equal(extracted.status, 0, extracted.stderr.toString());
  assert.equal(extracted.stdout.toString().replaceAll('\r\n', '\n'), template.replace('@PUBLIC_KEY@', sample));
});

test('QCOW2 header rejects backing chains, snapshots, dirty and unknown layouts', () => {
  const b = Buffer.alloc(104);
  b.writeUInt32BE(0x514649fb);
  b.writeUInt32BE(3, 4);
  b.writeUInt32BE(16, 20);
  b.writeBigUInt64BE(0xe0000000n, 24);
  b.writeUInt32BE(7, 36);
  b.writeBigUInt64BE(0x30000n, 40);
  validateLayout(b);
  for (const i of [0,4,8,20,24,32,36,40,60,72]) {
    const bad = Buffer.from(b);
    bad[i] ^= 1;
    assert.throws(() => validateLayout(bad));
  }
  assert.throws(() => validateLayout(b.subarray(0, 40)));
});

test('QCOW2 handles ordinary, copied, zero, sparse and unaligned compressed clusters', () => {
  const data = Buffer.alloc(cluster, 0x65);
  const image = Buffer.concat([Buffer.alloc(cluster), data]);
  assert.equal(decodeCluster(image, 0n), null);
  assert.equal(decodeCluster(image, 0x10001n), null);
  assert.deepEqual(decodeCluster(image, 0x10000n), data);
  assert.deepEqual(decodeCluster(image, (1n << 63n) | 0x10000n), data);
  const at = cluster + 501;
  const compressed = deflateRawSync(data, { windowBits: 12 });
  compressed.copy(image, at);
  const additionalSectors = Math.floor((at % 512 + compressed.length - 1) / 512);
  const descriptor = (1n << 62n) | (BigInt(additionalSectors) << 54n) | BigInt(at);
  assert.deepEqual(decodeCluster(image, descriptor), data);
  assert.throws(() => decodeCluster(image, 0x10200n));
  assert.throws(() => decodeCluster(image, 0x20000n));
  assert.throws(() => decodeCluster(image, (1n << 62n) | 0x20000n));
  assert.throws(() => decodeCluster(image.subarray(0, at + 1), descriptor));
});

test('GPT header integrity is mandatory, fixed VHD has precise size and footer checksum', () => {
  const gpt = Buffer.alloc(512);
  gpt.write('EFI PART');
  gpt.writeUInt32LE(92, 12);
  gpt.writeUInt32LE(crc32(gpt.subarray(0, 92)), 16);
  checkGpt(gpt);
  gpt[39] ^= 1;
  assert.throws(() => checkGpt(gpt));
  const vhd = footer();
  assert.equal(vhd.length, 512);
  assert.equal(vhd.toString('ascii', 0, 8), 'conectix');
  assert.equal(vhd.readBigUInt64BE(40), 3758096384n);
  assert.equal(vhd.readBigUInt64BE(48), 3758096384n);
  assert.equal(vhd.readUInt32BE(60), 2);
  const checksum = vhd.readUInt32BE(64);
  vhd.writeUInt32BE(0, 64);
  assert.equal(checksum + vhd.reduce((a, b) => a + b, 0), 0xffffffff);
});

test('Administrator entry point is isolated and gates checkpoints on human verification and Off', () => {
  const admin = read('Manage.ps1');
  assert.match(admin, /^#requires -RunAsAdministrator$/m);
  assert.match(admin, /-VHDType Dynamic/);
  assert.match(admin, /-AutomaticCheckpointsEnabled \$false/);
  assert.match(admin, /-not \$Verified -or \$vm.State -ne 'Off'[\s\S]+Checkpoint-VM/);
  assert.doesNotMatch(admin, /(?:Start-Process|Invoke-Expression|Invoke-WebRequest|Set-ExecutionPolicy|Enable-WindowsOptionalFeature|New-VMSwitch|Set-VMSwitch|Restart-Service|Stop-VM|Remove-VM\b|ssh\.exe|node\.exe|git\.exe)/i);
  const client = read('Connect.ps1');
  assert.match(client, /archive --format=tar/);
  assert.match(client, /ollama-relay\.mjs/);
  assert.doesNotMatch(client, /:11435:127\.0\.0\.1:11434/);
  assert.match(read("ollama-relay.mjs"), /"127\.0\.0\.1:11435:127\.0\.0\.1:" \+ port/);
  assert.match(client, /"SHA256:\$actual" -cne \$Fingerprint/);
});

test('Windows ssh -G validates the isolated client configuration without opening a connection', { skip: !windows }, () => {
  const config = read('Connect.ps1').match(/@"\n(Host oaa-demo[\s\S]*?)\n"@/)[1].replace('$Address', '10.1.2.3');
  const path = join(import.meta.dirname, randomUUID() + '.ssh-config');
  writeFileSync(path, config + '\n', { flag: 'wx' });
  try {
    // Windows OpenSSH needs a ProgramData directory even for offline -G.
    // Point only this child at the fixture directory, with no inherited profile.
    const result = spawnSync(join(process.env.SystemRoot, 'System32', 'OpenSSH', 'ssh.exe'), ['-G', '-F', path, 'oaa-demo'], {
      env: { SystemRoot: process.env.SystemRoot, ProgramData: import.meta.dirname },
      windowsHide: true,
    });
    assert.equal(result.status, 0, result.stderr.toString());
    const output = result.stdout.toString();
    assert.match(output, /^hostname 10\.1\.2\.3$/m);
    assert.match(output, /^user oaa$/m);
    assert.match(output, /^stricthostkeychecking (?:true|yes)$/m);
    assert.match(output, /^hostkeyalias oaa-demo$/m);
    assert.doesNotMatch(output, /^(?:remote|local)forward /m);
  } finally {
    unlinkSync(path);
  }
});

const model = "qwen3.5:4b";
const messages = [{ role: "user", content: "synthetic example" }];
const chat = { model, messages, stream: false };
async function fixture(t, enabled) {
  const state = {
    hits: [], tag: { model, name: model, digest: "a".repeat(64), size: 12345 },
    mode: "normal", release: null,
  };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const part of req) chunks.push(part);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined;
    state.hits.push({ path: req.url, headers: req.headers, body });
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/tags") return res.end(JSON.stringify({
      models: [state.tag, { name: "other", model: "other", digest: "b".repeat(64) }]
    }));
    if (req.url === "/api/version") return res.end(JSON.stringify({ version: "1.2.3", private: true }));
    if (req.url === "/api/show") return res.end(JSON.stringify({
      capabilities: ["tools", "vision"], model_info: { "synthetic.context_length": 8192 },
      modelfile: "withheld", template: "withheld",
    }));
    if (state.mode === "native") {
      res.setHeader("Content-Type", "application/x-ndjson");
      return res.end(JSON.stringify({ model, done: true, done_reason: "stop",
        message: { role: "assistant", content: "synthetic" }, eval_count: 1, prompt_eval_count: 2 }) + "\n");
    }
    if (state.mode === "redirect") {
      res.writeHead(307, { Location: "/api/other" });
      return res.end();
    }
    if (state.mode === "large") {
      res.writeHead(200, { "Content-Length": 4194305 });
      return res.end("size marker");
    }
    if (state.mode === "stream") {
      res.setHeader("Content-Type", "application/x-ndjson");
      state.release = () => res.end('{"done":true}\n');
      return res.write('{"done":false}\n');
    }
    return res.end('{"ok":true}');
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const relay = await startRelay(server.address().port, enabled);
  t.after(() => {
    relay.close();
    server.close();
    server.closeAllConnections();
  });

  function query(path, input, headers = {}, method = input === undefined ? "GET" : "POST", onChunk) {
    const raw = typeof input === "string" ? input : JSON.stringify(input);
    return new Promise((resolve, reject) => {
      const req = request({
        hostname: "127.0.0.1", port: relay.port, path, method, agent: false,
        headers: {
          host: "127.0.0.1:11435",
          ...(raw ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(raw) } : {}),
          ...headers,
        },
        signal: AbortSignal.timeout(4000),
      }, res => {
        let data = "";
        res.on("data", part => { data += part; onChunk?.(part.toString()); });
        res.on("end", () => resolve({ status: res.statusCode, data, headers: res.headers }));
        res.on("error", reject);
      });
      req.on("error", reject);
      req.end(raw);
    });
  }
  return { query, state };
}

test("relay projects minimal metadata and accepts only the pinned local model", async t => {
  const { query, state } = await fixture(t);
  assert.deepEqual(JSON.parse((await query("/api/tags")).data), { models: [state.tag] });
  assert.deepEqual(JSON.parse((await query("/api/version")).data), { version: "1.2.3" });
  assert.deepEqual(JSON.parse((await query("/api/show", { model })).data), {
    capabilities: ["tools"], model_info: { "synthetic.context_length": 8192 },
  });
  state.tag.remote_host = "remote.invalid";
  assert.equal((await query("/api/chat", chat)).status, 503);
  delete state.tag.remote_host;
  state.tag.digest = "b".repeat(64);
  assert.equal((await query("/api/chat", chat)).status, 503);
  assert.ok(state.hits.every(x => x.path !== "/api/chat"));
});

test("relay accepts review and agent request shapes, discards client headers and streams immediately", async t => {
  const { query, state } = await fixture(t);
  const review = { ...chat, keep_alive: "30s", options: { num_ctx: 16384, temperature: 0, num_predict: 96 },
    think: false, format: { type: "object" } };
  assert.equal((await query("/api/chat", review, {
    traceparent: "00-" + "1".repeat(32) + "-" + "2".repeat(16) + "-01",
    authorization: "Bearer ollama-local", "sec-fetch-mode": "cors", "accept-language": "*", "user-agent": "node",
  })).status, 200);
  assert.deepEqual(state.hits.at(-1).body, review);
  assert.equal(state.hits.at(-1).headers.authorization, undefined);
  assert.equal(state.hits.at(-1).headers.traceparent, undefined);
  assert.equal(state.hits.at(-1).headers["user-agent"], undefined);
  assert.equal((await query("/v1/chat/completions", { ...chat, max_tokens: 96, reasoning_effort: "none" })).status, 200);
  state.mode = "stream";
  const parts = [];
  const streamed = await query("/api/chat", {
    ...chat, stream: true, tools: [{ type: "function", function: { name: "oaa_probe" } }],
    shift: false, truncate: false,
  }, {}, "POST", part => { parts.push(part); if (parts.length === 1) state.release(); });
  assert.equal(streamed.headers["content-type"], "application/x-ndjson");
  assert.deepEqual(parts, ['{"done":false}\n', '{"done":true}\n']);
});

test("native agent sampling is pinned only after validation and only for tool requests", async t => {
  const { query, state } = await fixture(t);
  const tools = [{ type: "function", function: { name: "oaa_read" } }];
  const options = { num_ctx: 8192, num_predict: 512, temperature: 0.7, seed: 53 };
  const agent = { ...chat, tools, options, think: true };
  assert.equal((await query("/api/chat", agent)).status, 200);
  const forwarded = state.hits.at(-1).body;
  assert.deepEqual(forwarded.options, { ...options, temperature: 0, seed: 42 });
  assert.deepEqual(forwarded.messages, chat.messages);
  assert.deepEqual(forwarded.tools, tools);
  assert.equal(forwarded.think, false);
  assert.equal((await query("/api/chat", { ...agent, tools: [] })).status, 200);
  assert.deepEqual(state.hits.at(-1).body.options, options);
  assert.equal(state.hits.at(-1).body.think, true);
  assert.equal((await query("/api/chat", { ...agent, options: { temperature: 9 } })).status, 400);
});

test("relay rejects management routes, browser origins, malformed input and heavy options before proxying", async t => {
  const { query, state } = await fixture(t);
  const calls = state.hits.length;
  for (const [path, input, headers] of [
    ["/api/pull", { model }], ["/api/delete", { model }], ["/api/create", { model }],
    ["/api/tags?x=1"], ["//api/tags"], ["/api/%74ags"], ["/api/../api/tags"],
    ["/api/tags", undefined, { origin: "https://example.invalid" }],
    ["/api/version", undefined, { host: "other.invalid" }],
    ["/api/tags", undefined, { "x-forwarded-host": "other.invalid" }],
    ["/api/chat", chat, { traceparent: "malformed" }],
    ["/api/tags", undefined, { authorization: "unexpected" }],
    ["/api/chat", { ...chat, model: "other" }],
    ["/api/chat", { ...chat, Model: "other" }],
    ["/api/chat", JSON.stringify(chat).replace('"model"', '"mo\\u0064el":"other","model"')],
    ["/api/chat", { ...chat, messages: [{ role: "user", content: "", images: ["url"] }] }],
    ["/api/chat", { ...chat, options: { num_ctx: 16385 } }],
    ["/api/chat", { ...chat, options: { num_predict: -1 } }],
    ["/api/chat", { ...chat, options: { num_gpu: 1 } }],
    ["/api/chat", { ...chat, keep_alive: "24h" }],
    ["/api/chat", { ...chat, keep_alive: 0 }],
    ["/api/chat", { ...chat, keep_alive: "-1s" }],
    ["/api/chat", chat, { "content-length": 524289 }],
    ["/api/chat", chat, { "content-type": "text/plain" }],
    ["/api/show", { model, verbose: true }],
    ["/v1/chat/completions", { ...chat, max_tokens: 4097 }],
    ["/v1/chat/completions", { ...chat, reasoning_effort: "high" }],
  ]) {
    const result = await query(path, input, headers);
    assert.ok([400, 403, 413].includes(result.status), path + " returned " + result.status);
  }
  assert.equal(state.hits.length, calls);
});

test("relay rejects redirects and excess upstream length without following another endpoint", async t => {
  const { query, state } = await fixture(t);
  for (state.mode of ["redirect", "large"]) {
    const response = await query("/api/chat", chat);
    assert.equal(response.status, 502);
    assert.equal(response.headers.location, undefined);
    assert.deepEqual(JSON.parse(response.data), { error: "Request unavailable" });
  }
  assert.ok(!state.hits.some(hit => hit.path === "/api/other"));
});

test("installed OpenClaw Ollama stream client round-trips through the restricted relay with a local fixture", async t => {
  const { createConfiguredOllamaStreamFn } = await import("../../node_modules/openclaw/dist/extensions/ollama/runtime-api.js");
  const { query, state } = await fixture(t);
  state.mode = "native";
  // Only substitute the VM's Host header, since this fixture never opens an
  // SSH tunnel or binds to any preconfigured port. Preserve all SDK headers.
  const bridge = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const answer = await query(req.url, Buffer.concat(chunks).toString(), {
        ...req.headers, host: "127.0.0.1:11435"
      }, req.method);
      res.writeHead(answer.status, { "Content-Type": answer.headers["content-type"] });
      res.end(answer.data);
    } catch { res.destroy(); }
  });
  bridge.listen(0, "127.0.0.1");
  await once(bridge, "listening");
  t.after(() => { bridge.close(); bridge.closeAllConnections(); });
  const activeModel = {
    id: model, name: model, provider: "ollama", api: "ollama",
    baseUrl: "http://127.0.0.1:" + bridge.address().port, input: ["text"], reasoning: false,
    maxTokens: 4096, contextWindow: 16384, contextTokens: 16384, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  const stream = createConfiguredOllamaStreamFn({ model: activeModel });
  const result = await stream(activeModel, {
    systemPrompt: "Synthetic local test.",
    messages: [{ role: "user", content: "test", timestamp: Date.now() }],
    tools: [{ name: "oaa_probe", description: "test", parameters: { type: "object", properties: {} } }],
  }, { signal: AbortSignal.timeout(5000), apiKey: "ollama-local" }).result();
  assert.equal(result.stopReason, "stop");
  assert.equal(result.content[0].text, "synthetic");
  const last = state.hits.at(-1);
  assert.equal(last.path, "/api/chat");
  assert.equal(last.body.model, model);
  assert.equal(last.body.stream, true);
  assert.equal(last.body.options.num_ctx, 16384);
  assert.equal(last.body.options.num_predict, 4096);
  assert.equal(last.headers.authorization, undefined);
});

test("GCE relay uses fixed profiles and a non-forwarding guard, preserving the Hyper-V default", () => {
  const guard = "test -f /home/oaa/only-as-asked/infra/guest/identity.sh && cd /home/oaa/only-as-asked && OAA_EXPECT_VM=google bash infra/guest/guard.sh && echo OAA_GCE_VERIFIED";
  const gce = tunnelPlan(["--gcp"]);
  assert.equal(gce.exe, "C:\\Windows\\System32\\OpenSSH\\ssh.exe");
  assert.deepEqual(gce.preflight.slice(0, 2), ["-F", "E:\\OAA-Example-IAP\\ssh_config"]);
  assert.ok(gce.preflight.includes("ClearAllForwardings=yes"));
  assert.deepEqual(gce.preflight.slice(-2), ["oaa-example", guard]);
  assert.ok(!gce.preflight.includes("-R"));
  const tunnel = gce.forward(43210);
  assert.deepEqual(tunnel.slice(-4), [
    "-R", "127.0.0.1:11435:127.0.0.1:43210", "oaa-example", guard + " && exec /bin/cat >/dev/null"
  ]);
  assert.equal(tunnel.filter(flag => flag === "-R").length, 1);
  for (const command of [gce.preflight, tunnel]) {
    assert.ok(command.includes("ExitOnForwardFailure=yes"));
    assert.ok(command.includes("StrictHostKeyChecking=yes"));
    assert.ok(command.includes("BatchMode=yes"));
    assert.ok(command.includes("-a") && command.includes("-x") && command.includes("-T"));
    assert.ok(!command.includes("-L") && !command.includes("-D"));
  }
  const hyperv = tunnelPlan([]);
  assert.equal(hyperv.preflight, null);
  assert.deepEqual(hyperv.forward(45678).slice(0, 2), ["-F", "E:\\OAA-Example-Client\\ssh_config"]);
  assert.deepEqual(hyperv.forward(45678).slice(-4), ["-N", "-R", "127.0.0.1:11435:127.0.0.1:45678", "oaa-demo"]);
  for (const input of [["--GCP"], ["--gcp", "--"], ["--gcp", "other"], ["--gcp", "--gcp"]]) {
    assert.throws(() => tunnelPlan(input));
  }
  for (const port of [0, 65536, 1.1, "22"]) assert.throws(() => gce.forward(port));
});

test("GCE preflight requires an exact positive marker and a successful, uninterrupted exit", () => {
  const ok = { status: 0, stdout: "OAA_GCE_VERIFIED\n" };
  checkPreflight(ok);
  checkPreflight({ ...ok, stdout: "OAA_GCE_VERIFIED\r\n" });
  for (const override of [
    { status: 1 }, { status: null }, { signal: "SIGTERM" }, { error: Error("timeout") },
    { stdout: "" }, { stdout: "OAA_GCE_VERIFIED" }, { stdout: "OAA_GCE_VERIFIED\nextra" },
    { stdout: "OAA_GCE_VERIFIED\nOAA_GCE_VERIFIED\n" },
  ]) assert.throws(() => checkPreflight({ ...ok, ...override }));
  const code = read("ollama-relay.mjs");
  assert.ok(code.indexOf("checkPreflight(spawnSync(") < code.indexOf("const relay = await startRelay("));
});

test("GCE relay remains closed until the actual forwarded session confirms its guard", async t => {
  const gate = guestGate();
  const { state, query } = await fixture(t, gate.ready);
  const before = state.hits.length;
  assert.equal((await query("/api/chat", chat)).status, 403);
  gate.append(Buffer.from("OAA_GCE_VERIFIED"));
  assert.equal((await query("/api/version")).status, 403);
  assert.equal(state.hits.length, before);
  gate.append(Buffer.from("\n"));
  assert.equal((await query("/api/chat", chat)).status, 200);
  assert.throws(() => gate.append(Buffer.from("unexpected")));
  assert.equal((await query("/api/chat", chat)).status, 403);
  const other = guestGate();
  assert.throws(() => other.append(Buffer.from("invalid")));
  assert.throws(() => other.append(Buffer.from("OAA_GCE_VERIFIED\n")));
  assert.equal(other.ready(), false);
});
