// A real fail-closed test of the pinned embedded runner, never a production profile.
// A nonzero exit or model error is insufficient. Require a matching hook redaction
// from the fresh agent transcript, and no assistant, tool call or tool result.
import { randomUUID } from "node:crypto";
import { basename, dirname, join, resolve } from "node:path";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { zstdDecompressSync } from "node:zlib";
import { root, makeProfile, runCLI } from "./profile.mjs";

const version = "2026.12.16";
const expected = "Your message could not be sent: blocked by only-as-asked";
const base = resolve(root, ".local");
let dir;
let stage = "version";
const summary = { status: "BLOCKED", scope: "embedded before_agent_run refusal only" };
const requireCheck = value => { if (!value) throw Error("Check failed"); };
const jsonFile = path => JSON.parse(readFileSync(path, "utf8"));

function configure() {
  const file = makeProfile(dir, true);
  const profile = jsonFile(file);
  const provider = profile.models.providers.ollama;
  provider.baseUrl = "http://127.0.0.1:1";
  const config = {
    gateway: profile.gateway,
    agents: { defaults: { ...profile.agents.defaults, sandbox: { mode: "off" } } },
    plugins: {
      allow: ["only-as-asked", "ollama"], load: { paths: [join(dir, "extension")] },
      entries: { "only-as-asked": profile.plugins.entries["only-as-asked"], ollama: { enabled: true } },
      slots: { memory: "none" }
    },
    tools: { deny: ["*"], elevated: { enabled: false }, sandbox: { tools: { deny: ["*"] } } },
    models: { mode: "replace", providers: { ollama: provider } },
    diagnostics: { enabled: false },
    logging: { level: "silent", consoleLevel: "silent", file: join(dir, "tmp", "openclaw.log") }
  };
  writeFileSync(file, JSON.stringify(config), { mode: 0o600 });
}

function verifyTranscript(sessionId, started) {
  const path = join(dir, "state", "agents", "main", "agent", "openclaw-agent.sqlite");
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = db.prepare("SELECT session_id, event_json, event_zstd FROM transcript_events ORDER BY seq LIMIT 65").all();
    requireCheck(rows.length > 0 && rows.length <= 64);
    const events = rows.map(row => {
      requireCheck(row.session_id === sessionId);
      return JSON.parse(row.event_json ?? zstdDecompressSync(row.event_zstd, { maxOutputLength: 1024 * 1024 }).toString());
    });
    const messages = events.filter(entry => entry.type === "message").map(entry => entry.message);
    requireCheck(messages.length === 1 && messages[0].role === "user");
    const redacted = messages[0];
    const block = redacted.__openclaw?.beforeAgentRunBlocked;
    requireCheck(block?.blockedBy === "only-as-asked" && block.blockedAt >= started && block.blockedAt <= Date.now());
    requireCheck(redacted.idempotencyKey?.startsWith("hook-block:before_agent_run:user:"));
    requireCheck(redacted.content?.length === 1 && redacted.content[0].text === expected);
    return { hook: "before_agent_run", blockedBy: block.blockedBy, redactedUserMessages: 1, assistantOrToolMessages: 0 };
  } finally {
    db.close();
  }
}

try {
  requireCheck(jsonFile(join(root, "node_modules/openclaw/package.json")).version === version);
  summary.openclaw = version;
  stage = "profile";
  mkdirSync(base, { recursive: true, mode: 0o700 });
  requireCheck(lstatSync(base).isDirectory() && realpathSync(base) === base);
  dir = mkdtempSync(join(base, "refusal-"));
  configure();
  const sessionId = randomUUID();
  const sessionKey = "agent:main:refusal-" + randomUUID();
  stage = "cli";
  const started = Date.now();
  const result = runCLI(dir, ["agent", "--local", "--agent", "main", "--session-key", sessionKey,
    "--session-id", sessionId, "--message-file", "-", "--json"],
    { input: "Synthetic refusal check. Please start a protected task." });
  summary.cliExit = result.status;
  if (result.error?.code === "ETIMEDOUT") stage = "cli_timeout";
  requireCheck(!result.error && !result.signal && result.status === 1);
  stage = "cli_response";
  const response = JSON.parse(result.stdout);
  requireCheck(response.payloads?.length === 1 && response.payloads[0].text === expected);
  stage = "transcript";
  Object.assign(summary, verifyTranscript(sessionId, started));
  summary.status = "PASS";
} catch {
  summary.reason = stage;
} finally {
  if (dir) {
    try {
      requireCheck(dirname(dir) === base && /^refusal-[A-Za-z0-9]{6}$/.test(basename(dir)) &&
        lstatSync(dir).isDirectory() && realpathSync(dir) === dir);
      rmSync(dir, { recursive: true, maxRetries: 3, retryDelay: 250 });
    } catch {
      summary.status = "BLOCKED";
      summary.reason = "temporary_profile_cleanup";
    }
  }
}
// Never forward CLI diagnostics, transcript content, generated IDs or private paths.
console.log(JSON.stringify(summary));
if (summary.status !== "PASS") process.exitCode = 1;
