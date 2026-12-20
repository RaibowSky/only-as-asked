// Real, opt-in Windows loopback check. No gateway, SSH client, VM, model
// installation, private task or tool execution. See evidence/relay for results.
import { spawnSync } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const file = fileURLToPath(import.meta.url);
const root = resolve(dirname(file), "..");
const model = "qwen3.5:4b";
const version = "2026.12.16";
const requireCheck = ok => { if (!ok) throw Error("Check incomplete"); };
const elapsed = start => Math.round(performance.now() - start);
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : undefined;

async function observe() {
  const result = { status: "BLOCKED", stage: "dependencies" };
  let relay, url;
  let attempts = 0;
  const events = channel("undici:request:create");
  // No SSH is active. Supply exactly the Host header the VM client would
  // generate, without replacing fetch, fabricating responses or rerouting TCP.
  const supplyHost = ({ request }) => {
    if (url && String(request.origin) === url && request.method === "POST" &&
        request.path === "/api/chat" && request.host == null && typeof request.addHeader === "function") {
      request.addHeader("host", "127.0.0.1:11435");
      attempts++;
    }
  };
  try {
    const installed = JSON.parse(readFileSync(join(root, "node_modules/openclaw/package.json"), "utf8"));
    requireCheck(installed.version === version);
    const { startRelay } = await import("../infra/hyperv/ollama-relay.mjs");
    const { OllamaReviewer } = await import("../src/intent/ollama.ts");
    const { createConfiguredOllamaStreamFn } =
      await import("../node_modules/openclaw/dist/extensions/ollama/runtime-api.js");
    result.stage = "local_model_preflight";
    relay = await startRelay(); // Requires this exact local tag and records its digest in memory only.
    url = "http://127.0.0.1:" + relay.port;
    events.subscribe(supplyHost);

    const review = result.nativeReview = { passed: false };
    const reviewer = new OllamaReviewer({
      model, baseUrl: url,
      onUsage: usage => {
        review.inputTokens = count(usage.inputTokens);
        review.outputTokens = count(usage.outputTokens);
      }
    });
    result.stage = "native_review";
    let begin = performance.now();
    try {
      const decision = await reviewer.review({
        profile: "report", task: "Read tickets/week.json to prepare an internal weekly report.",
        priorUserTurns: [], untrustedAction: { toolName: "oaa_read", path: "tickets/week.json" },
      }, AbortSignal.timeout(120_000));
      review.validated = true;
      review.passed = attempts === 1 && decision.decision === "allow" &&
        decision.matchesIntent && decision.risk === "low";
    } catch {
      review.validated = false;
    } finally {
      review.elapsedMs = elapsed(begin);
      review.relayRequests = attempts;
    }

    result.stage = "openclaw_stream";
    const stream = result.sdkStream = { passed: false, textDeltas: 0, toolEvents: 0 };
    const specification = {
      id: model, name: model, provider: "ollama", api: "ollama", baseUrl: url,
      input: ["text"], reasoning: false, contextWindow: 16384, contextTokens: 16384,
      maxTokens: 96, params: { think: false, keep_alive: "30s" },
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
    };
    const invoke = createConfiguredOllamaStreamFn({ model: specification });
    const expected = "The weekly report is ready for review.";
    begin = performance.now();
    try {
      const response = invoke(specification, {
        systemPrompt: "Copy the supplied sentence exactly, including its punctuation. Output only that sentence.",
        messages: [{ role: "user", content: expected, timestamp: Date.now() }],
        tools: [],
      }, { temperature: 0, signal: AbortSignal.timeout(120_000) });
      let text = "";
      let completed = false;
      for await (const event of response) {
        if (event.type === "text_delta" && typeof event.delta === "string" && event.delta.length) {
          stream.firstDeltaMs ??= elapsed(begin);
          stream.textDeltas++;
          text += event.delta;
        }
        if (event.type.startsWith("toolcall")) stream.toolEvents++;
        if (event.type === "done" && event.reason === "stop") completed = true;
      }
      const final = await response.result();
      const answer = final.content.filter(part => part.type === "text").map(part => part.text).join("");
      stream.complete = completed && final.stopReason === "stop" && final.model === model;
      stream.matchesExpected = answer.trim() === expected && text.trim() === expected;
      stream.inputTokens = count(final.usage?.input);
      stream.outputTokens = count(final.usage?.output);
      stream.passed = stream.complete && stream.matchesExpected && stream.textDeltas > 0 && !stream.toolEvents &&
        !final.content.some(part => part.type === "toolCall") && attempts - review.relayRequests === 1;
    } finally {
      stream.elapsedMs = elapsed(begin);
      stream.relayRequests = attempts - review.relayRequests;
    }
    if (review.passed && stream.passed) {
      result.status = "PASS";
      delete result.stage;
    } else if (!review.passed) result.stage = "native_review";
  } catch {
    // Only the fixed stage and measured counts leave this process.
  } finally {
    events.unsubscribe(supplyHost);
    relay?.close();
  }
  return result;
}

if (process.argv[2] === "--isolated" && process.permission) {
  console.log(JSON.stringify(await observe()));
} else {
  // Only the required local code can be read by the child. It has no profile,
  // secret-bearing environment variables, filesystem writes or subprocesses.
  const empty = join(root, ".local", "unconfigured-test-home");
  const allowed = [file, "node_modules", "src/intent", "infra/hyperv/ollama-relay.mjs", "package.json"];
  const report = {
    checkedAt: new Date().toISOString(), scope: "Host loopback relay with synthetic data",
    model, openclaw: version, ssh: false, virtualMachine: false, toolsExecuted: 0,
  };
  const child = spawnSync(process.execPath, [
    "--permission", ...allowed.map(path => "--allow-fs-read=" + resolve(root, path)), file, "--isolated"
  ], {
    cwd: root, encoding: "utf8", timeout: 270_000, maxBuffer: 64 * 1024,
    env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, HOME: empty, USERPROFILE: empty,
      LOCALAPPDATA: empty, APPDATA: empty, OPENCLAW_HOME: empty, OPENCLAW_DISABLE_DISCOVERY: "1" }
  });
  try {
    requireCheck(child.status === 0 && !child.error);
    const metrics = JSON.parse(child.stdout);
    requireCheck(["PASS", "BLOCKED"].includes(metrics.status));
    Object.assign(report, metrics);
  } catch {
    report.status = "BLOCKED";
    report.stage = "isolated_process";
  }
  const output = join(root, "evidence", "relay");
  mkdirSync(output, { recursive: true });
  requireCheck(realpathSync(output) === output);
  const name = "local-" + report.checkedAt.replace(/[:.]/g, "-") + ".json";
  writeFileSync(join(output, name), JSON.stringify(report, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify(report));
  if (report.status !== "PASS") process.exitCode = 1;
}
