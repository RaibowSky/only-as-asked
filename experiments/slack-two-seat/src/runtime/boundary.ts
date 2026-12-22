import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { randomBytes, createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { OpenClawPluginToolContext } from "openclaw/plugin-sdk/plugin-entry";
import type { Action } from "../intent/types.ts";

export const root =
  process.platform === "linux" && process.env.HOME === "/home/oaa"
    ? realpathSync("/home/oaa/only-as-asked")
    : fileURLToPath(new URL("../../", import.meta.url));
const exec = promisify(execFile);
const worker = readFileSync(join(root, "src/runtime/worker.py"), "utf8");
const hex = /^[a-f0-9]{64}$/;
const nameRE = /^oc-[a-z0-9]{16}$/;
export const sha = (v: string | Buffer) =>
  createHash("sha256").update(v).digest("hex");
export type Attestation = Readonly<{
  backend: "openshell";
  sandboxId: string;
  sandboxName: string;
  policyHash: string;
  policySourceHash: string;
  policyVersion: number;
  configRevision: string;
  imageId: string;
  workloadId: string;
  supervisorId: string;
}>;
type Binding = { token: string; proof: string; identity: Attestation };
type Context = OpenClawPluginToolContext<2>;

export function checkIdentity(
  value: unknown,
  name: string,
  source: string,
  prior?: Attestation,
): Attestation {
  const v = value as Attestation & { gateway: string; workspace: string };
  if (
    !nameRE.test(name) ||
    v?.backend !== "openshell" ||
    v.sandboxName !== name ||
    v.gateway !== "openshell" ||
    v.workspace !== "default" ||
    typeof v.sandboxId !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(v.sandboxId) ||
    !hex.test(source) ||
    v.policySourceHash !== source ||
    ![v.policyHash, v.workloadId, v.supervisorId].every(
      (s) => typeof s === "string" && hex.test(s),
    ) ||
    typeof v.imageId !== "string" ||
    !/^sha256:[a-f0-9]{64}$/.test(v.imageId) ||
    !Number.isSafeInteger(v.policyVersion) ||
    v.policyVersion < 1 ||
    typeof v.configRevision !== "string" ||
    !/^(0|[1-9][0-9]{0,19})$/.test(v.configRevision) ||
    BigInt(v.configRevision) > 18446744073709551615n ||
    v.workloadId === v.supervisorId
  )
    throw Error("Unverified identity");
  const {
    backend,
    sandboxId,
    sandboxName,
    policyHash,
    policySourceHash,
    policyVersion,
    configRevision,
    imageId,
    workloadId,
    supervisorId,
  } = v;
  const result = {
    backend,
    sandboxId,
    sandboxName,
    policyHash,
    policySourceHash,
    policyVersion,
    configRevision,
    imageId,
    workloadId,
    supervisorId,
  };
  if (
    prior &&
    Object.keys(result).some(
      (k) => prior[k as keyof Attestation] !== result[k as keyof Attestation],
    )
  )
    throw Error("Runtime changed");
  return Object.freeze(result);
}

// An admission is inert. OpenClaw can report sandboxed=false in before_agent_run
// before lazily binding V2 capabilities. Check configuration here, then require
// the actual execution bridge and a live two-path attestation at dispatch.
export function checkProfile(cfg: Context["config"]) {
  const sandbox = cfg?.agents?.defaults?.sandbox;
  const entry = cfg?.plugins?.entries?.openshell;
  const os = entry?.config;
  if (
    process.platform !== "linux" ||
    sandbox?.backend !== "openshell" ||
    sandbox.mode !== "all" ||
    sandbox.scope !== "session" ||
    entry?.enabled !== true ||
    os?.mode !== "remote" ||
    os.from !== "oaa-sandbox:phase1" ||
    os.workspace !== "default" ||
    os.gateway !== "openshell" ||
    os.command !== "/usr/bin/openshell" ||
    os.gatewayEndpoint ||
    os.autoProviders !== false ||
    os.policy !== join(root, "policies/support.yaml") ||
    !Array.isArray(os.providers) ||
    os.providers.length ||
    cfg?.tools?.elevated?.enabled !== false ||
    cfg.tools.toolSearch !== false ||
    !Array.isArray(cfg.tools.allow) ||
    [...cfg.tools.allow].sort().join(",") !==
      "oaa_probe,oaa_read,oaa_script,oaa_write"
  )
    throw Error("Unverified backend");
}
export function checkBackend(ctx: Context) {
  ctx.assertInvocationCurrent();
  const cfg = ctx.getRuntimeConfig?.() ?? ctx.runtimeConfig ?? ctx.config;
  checkProfile(cfg);
  if (!ctx.sandboxed || ctx.sandbox?.workspaceDir !== "/sandbox/work")
    throw Error("Missing sandbox bridge");
  return ctx.sandbox;
}

async function operator(binary: string, args: string[], signal?: AbortSignal) {
  const { stdout } = await exec(binary, args, {
    signal,
    timeout: 25_000,
    maxBuffer: 524288,
    encoding: "utf8",
    cwd: root,
    env: {
      PATH: "/usr/bin:/bin",
      HOME: "/home/oaa",
      USER: "oaa",
      LANG: "C.UTF-8",
    },
  });
  return stdout.trim();
}
function cli(args: string[], signal?: AbortSignal) {
  return operator(
    "/usr/bin/openshell",
    ["--gateway", "openshell", "--workspace", "default", "sandbox", ...args],
    signal,
  );
}
async function attest(name: string, signal?: AbortSignal, prior?: Attestation) {
  if (!nameRE.test(name)) throw Error("Bad name");
  const data = JSON.parse(
    await operator(
      "/bin/bash",
      [join(root, "infra/guest/attest.sh"), name],
      signal,
    ),
  );
  return checkIdentity(
    data,
    name,
    sha(readFileSync(join(root, "policies/support.yaml"))),
    prior,
  );
}

// The operator accesses the nonce independently of the V2 bridge.
async function crossCheck(
  name: string,
  token: string,
  expected: string,
  done: boolean,
  signal?: AbortSignal,
) {
  if (
    !nameRE.test(name) ||
    !hex.test(expected) ||
    !/^[a-f0-9]{48}$/.test(token)
  )
    throw Error("Invalid challenge");
  const script =
    "import os,sys; p=sys.argv[1]; f=os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK); print(os.read(f,65).decode())" +
    (done ? "; os.unlink(p)" : "");
  const actual = await cli(
    [
      "exec",
      name,
      "--timeout",
      "15",
      "--no-tty",
      "--no-login-shell",
      "--",
      "/usr/bin/python3",
      "-I",
      "-S",
      "-c",
      script,
      "/tmp/oaa-" + token + (done ? ".done" : ""),
    ],
    signal,
  );
  if (actual !== expected) throw Error("Runtime mismatch");
}
async function bridge(ctx: Context, input: object, signal?: AbortSignal) {
  const result = await checkBackend(ctx).run({
    argv: ["/usr/bin/python3", "-I", "-S", "-c", worker],
    input: JSON.stringify(input),
    maxOutputBytes: 420000,
    signal,
  });
  if (result.code !== 0 || result.stderr.trim())
    throw Error("Command incomplete");
  return result.stdout.trim();
}

// Pinned to OpenClaw 2026.12.16 resolveSandboxScopeKey and the matching
// openshell-sandbox buildOpenShellSandboxName. A naming change must fail closed.
export function expectedSandboxName(
  session: string,
  workspace: string,
): string {
  if (
    !/^agent:main:[^\s\p{C}]{1,500}$/u.test(session) ||
    !workspace.startsWith("/") ||
    workspace.trim() !== workspace ||
    /(?:^|\/)\.{1,2}(?:\/|$)|\/\/|[\0\r\n]/.test(workspace)
  )
    throw Error("Invalid session scope");
  const key = session + ":workspace:" + sha(workspace).slice(0, 32);
  return (
    "oc-" +
    BigInt("0x" + sha(key).slice(0, 20))
      .toString(36)
      .padStart(16, "0")
  );
}

export async function bind(
  ctx: Context,
  signal?: AbortSignal,
  previous?: Attestation,
): Promise<Binding> {
  const cfg = ctx.getRuntimeConfig?.() ?? ctx.runtimeConfig ?? ctx.config;
  checkProfile(cfg);
  const workspace = cfg?.agents?.defaults?.workspace;
  if (!ctx.sessionKey || !workspace || realpathSync(workspace) !== workspace)
    throw Error("Unverified workspace");
  const name = expectedSandboxName(ctx.sessionKey, workspace);
  if (previous && previous.sandboxName !== name)
    throw Error("Session scope changed");
  const token = randomBytes(24).toString("hex");
  // The only pre-grant operation is a fixed identity challenge, without user parameters.
  const proof = await bridge(ctx, { stage: "bind", token }, signal);
  if (!hex.test(proof)) throw Error("Malformed challenge");
  await crossCheck(name, token, proof, false, signal);
  return { token, proof, identity: await attest(name, signal, previous) };
}

export async function executeBound(
  ctx: Context,
  binding: Binding,
  action: Action,
  operation: { call: string; actionHash: string; sourceHash: string },
  signal?: AbortSignal,
) {
  const { token, proof, identity } = binding;
  const challengeHash = sha(proof);
  const tag = [
    "oaa-receipt-v1",
    challengeHash,
    sha(operation.call),
    operation.actionHash,
    operation.sourceHash,
    identity.sandboxId,
    identity.policyHash,
  ].join("|");
  const result = JSON.parse(
    await bridge(ctx, { stage: "execute", token, proof, action, tag }, signal),
  );
  if (
    typeof result.result !== "string" ||
    sha(tag + "|" + sha(result.result)) !== result.receipt
  )
    throw Error("Missing execution receipt");
  if (
    action.toolName === "oaa_probe" &&
    result.result !==
      "Sandbox workspace confirmed. Restricted marker denied (EACCES 13)."
  )
    throw Error("Missing runtime control");
  await crossCheck(identity.sandboxName, token, result.receipt, true, signal);
  await attest(identity.sandboxName, signal, identity);
  return {
    text: result.result as string,
    receipt: result.receipt as string,
    challengeHash,
    resultHash: sha(result.result),
  };
}
