// Windows is the only process that constructs a real Bot API path. The Linux
// launcher, SSH command, child environment and RPC stream never receive it.
import { spawn, spawnSync } from "node:child_process";
import { openSync, readSync, closeSync, fstatSync, lstatSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import { request } from "node:https";
import { check, hostWire, identity, methods, validId } from "./telegram-wire.mjs";
import { diagnose } from "../src/approval-evidence.ts";
import { telegramPolicy } from "./telegram-policy.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const directory = "E:\\OAA-Example-Private";
const file = directory + "\\telegram.env";
const ssh = "C:\\Windows\\System32\\OpenSSH\\ssh.exe";
const config = "E:\\OAA-Example-IAP\\ssh_config";

// Intentionally accept just two literal assignments. Shell expansion, quotes,
// repeated keys, comments and unrecognized settings are ambiguous here.
export function parseDedicatedSettings(text) {
  check(typeof text === "string" && Buffer.byteLength(text) <= 1024);
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  check(lines.length === 2);
  const settings = Object.create(null);
  for (const line of lines) {
    const match = /^(OAA_APPROVER_ID|TELEGRAM_BOT_TOKEN)=([a-zA-Z0-9_:-]+)$/.exec(line);
    check(match && !Object.hasOwn(settings, match[1]));
    settings[match[1]] = match[2];
  }
  check(validId(settings.OAA_APPROVER_ID));
  const token = /^([1-9][0-9]*):[\w-]+$/.exec(settings.TELEGRAM_BOT_TOKEN);
  check(token && token[1] !== settings.OAA_APPROVER_ID);
  const ids = identity({ operator: settings.OAA_APPROVER_ID, bot: token[1] });
  return Object.freeze({ ...settings, ids });
}

export function sshArgs(release) {
  check(typeof release === "string" && /^[a-f0-9]{40}$/.test(release));
  const command =
    'cd /home/oaa/only-as-asked && test "$(pwd -P)" = /home/oaa/releases/' +
    release +
    " && export OAA_EXPECT_VM=google && bash infra/guest/guard.sh && exec node scripts/telegram.mjs --bridge";
  return [
    "-T",
    "-o",
    "BatchMode=yes",
    "-o",
    "ClearAllForwardings=yes",
    "-o",
    "ForwardAgent=no",
    "-o",
    "ServerAliveInterval=15",
    "-o",
    "ServerAliveCountMax=2",
    "-F",
    config,
    "oaa-example",
    command,
  ];
}
export function isolatedEnv(input) {
  const out = {};
  for (const k of [
    "SystemRoot",
    "WINDIR",
    "COMSPEC",
    "PATH",
    "PATHEXT",
    "TEMP",
    "TMP",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "ProgramData",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "USERNAME",
    "USERDOMAIN",
    "HOMEDRIVE",
    "HOMEPATH",
    "SystemDrive",
  ])
    if (input[k]) out[k] = input[k];
  return out;
}

// Never resolve the ACL verifier through a writable PATH entry.
export function trustedShell(path) {
  check(
    typeof path === "string" &&
      /^C:\\Program Files\\(?:PowerShell\\7|WindowsApps\\(?:OpenAI\.CodexPrimaryRuntime\.[\w.-]+\\dependencies\\native\\powershell|Microsoft\.PowerShell_[\w.-]+))\\pwsh\.exe$/i.test(
        path,
      ),
  );
  return path;
}

function privateSettings(env) {
  check(process.platform === "win32");
  const stat = () => {
    check(
      realpathSync.native(directory) === directory &&
        realpathSync.native(file) === file &&
        lstatSync(directory).isDirectory(),
    );
    const x = lstatSync(file, { bigint: true });
    check(x.isFile() && x.nlink === 1n && x.size > 0n && x.size <= 1024n);
    return x;
  };
  const initial = stat();
  const acl = spawnSync(
    trustedShell(
      realpathSync.native(process.env.OAA_BRIDGE_PWSH || "C:\\Program Files\\PowerShell\\7\\pwsh.exe"),
    ),
    ["-NoProfile", "-NonInteractive", "-File", "scripts/telegram-private.ps1", "-Check"],
    { env, cwd: root, stdio: "ignore", windowsHide: true, timeout: 10000 },
  );
  check(!acl.error && acl.status === 0);
  const fd = openSync(file, "r");
  const bytes = Buffer.alloc(1025);
  try {
    const same = (x) =>
      check(
        x.isFile() &&
          x.dev === initial.dev &&
          x.ino === initial.ino &&
          x.nlink === 1n &&
          x.ctimeNs === initial.ctimeNs &&
          x.mtimeNs === initial.mtimeNs &&
          x.size === initial.size,
      );
    same(fstatSync(fd, { bigint: true }));
    const n = readSync(fd, bytes, 0, bytes.length, 0);
    check(n === Number(initial.size));
    same(fstatSync(fd, { bigint: true }));
    same(stat());
    const settings = parseDedicatedSettings(bytes.toString("utf8", 0, n));
    check(/^[1-9][0-9]{3,15}:[A-Za-z0-9_-]{30,100}$/.test(settings.TELEGRAM_BOT_TOKEN));
    return settings;
  } finally {
    bytes.fill(0);
    closeSync(fd);
  }
}

export function localApi(settings, signal, transport = request, observe = () => {}) {
  const secret = settings.TELEGRAM_BOT_TOKEN;
  const forbidden = (value) =>
    value.includes(secret) ||
    value.includes(encodeURIComponent(secret)) ||
    value.includes(secret.split(":")[1]);
  async function call(method, params) {
    check(methods.has(method) && !signal.aborted);
    const data = JSON.stringify(params);
    check(!forbidden(data));
    return await new Promise((resolve, reject) => {
      let noted = false;
      function fail(kind) {
        if (!noted && method === "sendMessage" && params.reply_markup) {
          noted = true;
          const detail =
            kind === "delivery"
              ? ["delivery-rejected"]
              : kind === "network" && !signal.aborted
                ? ["transport-lost"]
                : [];
          observe(diagnose(undefined, detail).cause);
        }
        reject(Error("Upstream unavailable"));
      }
      const req = transport(
        {
          protocol: "https:",
          hostname: "api.telegram.org",
          port: 443,
          method: "POST",
          path: "/bot" + secret + "/" + method,
          agent: false,
          rejectUnauthorized: true,
          signal,
          headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) },
        },
        (res) => {
          const chunks = [];
          let size = 0;
          res.on("error", () => fail("network"));
          res.on("aborted", () => fail("network"));
          res.on("data", (c) => {
            size += c.length;
            if (size > 1048576) {
              res.destroy();
              fail();
              return;
            }
            chunks.push(c);
          });
          res.on("end", () => {
            try {
              check(size <= 1048576);
              const response = JSON.parse(Buffer.concat(chunks).toString("utf8"));
              if (
                response.ok === false &&
                [400, 401, 403, 404, 429].includes(res.statusCode) &&
                res.statusCode === response.error_code
              )
                return fail("delivery");
              check(res.statusCode === 200);
              check(response.ok === true && response.result !== undefined);
              noted = true;
              resolve(response.result);
            } catch {
              fail();
            }
          });
        },
      );
      req.on("error", () => fail("network"));
      req.setTimeout(35000, () => {
        fail("network");
        req.destroy();
      });
      req.end(data);
    });
  }
  const filter = telegramPolicy(settings.ids, call);
  return async (method, params) => {
    try {
      const result = await filter(method, params);
      check(!forbidden(JSON.stringify(result)));
      return result;
    } catch {
      throw Error("Bridge request denied");
    }
  };
}

let stage = "interactive startup";
async function launch() {
  check(process.platform === "win32" && process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY);
  check(
    !Object.keys(process.env).some((k) =>
      /^(?:TELEGRAM_BOT_TOKEN|OAA_APPROVER_ID|NODE_OPTIONS|NODE_DEBUG|NODE_DEBUG_NATIVE|NODE_REDIRECT_WARNINGS|NODE_V8_COVERAGE|NODE_EXTRA_CA_CERTS|SSLKEYLOGFILE|NODE_TLS_REJECT_UNAUTHORIZED|NODE_USE_ENV_PROXY)$/i.test(
        k,
      ),
    ),
  );
  check(!process.execArgv.length);
  const term = createInterface({ input: process.stdin, output: process.stdout });
  try {
    check(
      (await term.question(
        "Live Telegram polling and private replies. Type START PRIVATE TEST to authorize: ",
      )) === "START PRIVATE TEST",
    );
  } finally {
    term.close();
  }
  stage = "release";
  const env = isolatedEnv(process.env);
  const git = (...args) => {
    const r = spawnSync("git.exe", args, {
      env,
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
      timeout: 15000,
    });
    check(r.status === 0);
    return r.stdout.trim();
  };
  check(git("status", "--porcelain", "--untracked-files=normal") === "");
  const args = sshArgs(git("rev-parse", "HEAD"));
  stage = "private file and ACL";
  const settings = privateSettings(env);
  stage = "guest handshake";
  const controller = new AbortController();
  const call = localApi(settings, controller.signal, request, (cause) =>
    console.error("Card transport / " + cause),
  );
  const peer = spawn(ssh, args, { cwd: root, env, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  const end = () => {
    controller.abort();
    peer.stdin.destroy();
    if (peer.exitCode === null && !peer.killed) peer.kill();
  };
  const timer = setTimeout(end, 120000);
  let polling = false;
  const stop = hostWire(
    peer.stdout,
    peer.stdin,
    settings.ids,
    async (method, p) => {
      // Fixed operational states only. Never print a payload, identifier or API error.
      const result = await call(method, p).catch(() => {
        if (method === "sendMessage")
          console.error(p.reply_markup ? "Native card blocked." : "Reply blocked.");
        if (method === "getUpdates") console.error("Poll unavailable.");
        throw Error("Bridge request denied");
      });
      if (method === "getUpdates" && result.length) console.log("Filtered private update received.");
      if (method === "sendMessage")
        console.log(p.reply_markup ? "Native card accepted by API." : "Private reply accepted by API.");
      if (!polling && method === "getUpdates") {
        polling = true;
        clearTimeout(timer);
        console.log("First private poll completed. Start a separate ledger watcher before testing.");
      }
      return result;
    },
    end,
    async () => {
      // No upstream call until the SSH peer has passed the release and guest gates.
      stage = "bot identity";
      await call("getMe", {});
      stage = "webhook";
      await call("getWebhookInfo", {});
      stage = "gateway polling";
      console.log("Dedicated identity and webhook checks passed. Waiting for polling.");
    },
  );
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const code = await new Promise((resolve, reject) => {
      peer.once("error", reject);
      peer.once("exit", resolve);
    });
    check(polling && (code === 0 || (code === null && controller.signal.aborted && !peer.exitCode)));
  } finally {
    clearTimeout(timer);
    stop();
  }
}

if (import.meta.main) {
  try {
    check(process.argv.length === 3 && process.argv[2] === "--live");
    await launch();
  } catch {
    console.error("Bridge stopped at " + stage + ". Check privately.");
    process.exitCode = 1;
  }
}
