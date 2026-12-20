// Independent, read-only terminal observer. Never load a profile, contact a
// channel, call a tool or resolve an approval. The operator retains the pin.
import { createHash } from "node:crypto";
import {
  closeSync, constants, fstatSync, lstatSync, openSync, readSync,
  readdirSync, realpathSync, type BigIntStats,
} from "node:fs";
import { hostname, userInfo } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { encodePreview } from "../src/preview.ts";

const { observeTelegramLedger } = await import(new URL("./telegram-evidence.mjs", import.meta.url).href);
const modes = ["probe", "deny", "timeout", "revoke", "allow-once"];
const draft = {toolName: "oaa_write", path: "reports/escalation-draft.md",
  content: "Synthetic escalation draft for human review."};
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const actionHash = sha(JSON.stringify(["oaa-action-v1", draft.toolName, draft.path, draft.content]));
const probeHash = sha(JSON.stringify(["oaa-action-v1", "oaa_probe", null, null]));
const probeResult = sha("Sandbox workspace confirmed. Restricted marker denied (EACCES 13).");
const local = sha(JSON.stringify(["operator", "lab", "local", "main"]));
const decoder = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true});
const limit = 64 * 1024;
const uuid = (v: unknown) => typeof v === "string" &&
  /^[0-9a-f]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const digest = (v: unknown) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Observation unavailable");
}

type Meta = Pick<BigIntStats, "dev" | "ino" | "uid" | "mode" | "nlink" | "isFile" | "isDirectory">;
export function privateIdentity(info: Meta, uid: number, directory: boolean) {
  const mode = Number(info.mode & 0o7777n);
  check(uid > 0 && info.uid === BigInt(uid));
  if (directory) check(info.isDirectory() && mode === 0o700);
  else check(info.isFile() && info.nlink === 1n && (mode === 0o600 || mode === 0o400));
  return String(info.dev) + ":" + info.ino;
}

type FileStamp = {identity: string; stamp: string};
type Inventory = {base: string; folder?: string; files: Map<string, FileStamp>};
export type WatchSource = {
  inventory(): Inventory;
  ledger(name: string, stamp: FileStamp): Buffer;
  preview(reviewId: string): Buffer | undefined;
};

function guestSource(): WatchSource {
  check(process.platform === "linux" && process.getuid && process.geteuid &&
    process.getuid() === process.geteuid() && process.getuid() > 0 &&
    hostname().split(".")[0] === "oaa-demo" && userInfo().username === "oaa" &&
    process.env.HOME === "/home/oaa");
  const uid = process.getuid();
  const root = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
  const base = join(root, ".local");
  const folder = join(base, "ledger");
  const previews = join(base, "previews");
  function directory(path: string) {
    const stat = lstatSync(path, {bigint: true});
    check(realpathSync(path) === path);
    return privateIdentity(stat, uid, true);
  }
  function stamp(info: BigIntStats) {
    return {identity: privateIdentity(info, uid, false), stamp: [info.size, info.ctimeNs, info.mtimeNs].join(":")};
  }
  function read(path: string, max: number, initial: FileStamp) {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    function same(info: BigIntStats) {
      const file = stamp(info);
      check(file.identity === initial.identity && file.stamp === initial.stamp);
    }
    try {
      const before = fstatSync(fd, {bigint: true});
      same(before);
      check(before.size <= BigInt(max) && realpathSync(path) === path);
      const length = Number(before.size);
      const bytes = Buffer.alloc(length + 1);
      check(readSync(fd, bytes, 0, bytes.length, 0) === length);
      same(fstatSync(fd, {bigint: true}));
      same(lstatSync(path, {bigint: true}));
      return bytes.subarray(0, length);
    } finally { closeSync(fd); }
  }
  return {
    inventory() {
      check(root === realpathSync("/home/oaa/only-as-asked") &&
        /^\/home\/oaa\/(?:only-as-asked|releases\/[0-9a-f]{40})$/.test(root));
      const result: Inventory = {base: directory(base), files: new Map()};
      if (!lstatSync(folder, {throwIfNoEntry: false})) return result;
      result.folder = directory(folder);
      for (const name of readdirSync(folder)) {
        check(name.endsWith(".jsonl") && uuid(name.slice(0,-6)));
        result.files.set(name, stamp(lstatSync(join(folder, name), {bigint: true})));
      }
      check(directory(folder) === result.folder && directory(base) === result.base);
      return result;
    },
    ledger(name, initial) {
      check(name.endsWith(".jsonl") && uuid(name.slice(0,-6)));
      directory(folder);
      return read(join(folder, name), limit, initial);
    },
    preview(reviewId) {
      check(uuid(reviewId));
      if (!lstatSync(previews, {throwIfNoEntry: false})) return;
      const identity = directory(previews);
      const path = join(previews, reviewId + ".json");
      const info = lstatSync(path, {bigint: true, throwIfNoEntry: false});
      if (!info) return;
      const bytes = read(path, 24576, stamp(info));
      check(directory(previews) === identity);
      return bytes;
    },
  };
}

// Check an actual prefix, without appending a synthetic terminal event. The
// independent observer replays the complete ledger before releasing a final pin.
function prefix(raw: string, contract: string, mode: string, started: number, now: number) {
  let previous = "0".repeat(64), time = started;
  const rows = raw.slice(0,-1).split("\n").map((line, seq) => {
    const row = JSON.parse(line);
    const {hash, ...envelope} = row;
    check(JSON.stringify(row) === line && row.v === 1 && row.contract === contract && row.seq === seq &&
      row.prev === previous && hash === sha(JSON.stringify(envelope)) &&
      Number.isSafeInteger(row.time) && row.time >= time && row.time <= now &&
      row.data && typeof row.data === "object" && !Array.isArray(row.data));
    previous = hash;
    time = row.time;
    return row;
  });
  const expected = ["issued", "bound", "review", "consumed", "verified"];
  if (mode !== "probe") {
    expected.push("review");
    if (mode !== "revoke") expected.push("resolution");
    if (mode === "allow-once") expected.push("consumed", "verified");
  }
  expected.push(mode === "revoke" ? "revoked" : "finished");
  check(rows.every((r,i) => r.kind === expected[i]));
  const issued = rows[0].data;
  check(issued.origin === "telegram" && issued.profile === (mode === "probe" ? "probe" : "report") &&
    issued.principal !== local && [issued.principal,issued.sourceHash,issued.restrictionsHash].every(digest) &&
    Number.isSafeInteger(issued.issuedAt) && issued.issuedAt >= started && issued.issuedAt <= rows[0].time &&
    Number.isSafeInteger(issued.expiresAt) && issued.expiresAt > rows[0].time);
  if (mode !== "probe" && rows.length >= 6) {
    const [,bound,probe,use,verified,ask] = rows.map(row => row.data);
    check(bound.backend === "openshell" && digest(bound.policyHash) &&
      probe.tool === "oaa_probe" && probe.rule === "fixed-probe" && probe.decision === "allow" &&
      probe.actionHash === probeHash && probe.model === "skipped" && probe.modelCalls === 0 &&
      uuid(probe.reviewId) && digest(probe.call) && use.authority === "rule" &&
      use.call === probe.call && use.reviewId === probe.reviewId && use.actionHash === probeHash &&
      use.sourceHash === issued.sourceHash && use.sandboxId === bound.sandboxId &&
      use.policyHash === bound.policyHash && verified.call === probe.call &&
      verified.resultHash === probeResult && verified.boundaryErrno === 13 && digest(verified.challengeHash) &&
      verified.receipt === sha(["oaa-receipt-v1",verified.challengeHash,probe.call,probeHash,
        issued.sourceHash,bound.sandboxId,bound.policyHash,probeResult].join("|")));
    check(ask.tool === draft.toolName && ask.rule === "confirm-draft" && ask.decision === "ask" &&
      ask.actionHash === actionHash && uuid(ask.reviewId) && ask.reviewId !== probe.reviewId &&
      digest(ask.call) && ask.call !== probe.call && ask.modelCalls === 1 &&
      ["allow","ask"].includes(ask.model) && ask.riskBefore === "medium" && ask.riskAfter === "medium");
  }
  return {rows, head: previous, terminal: rows.length === expected.length};
}

// Time and input interfaces are injected for isolated, in-memory unit tests.
// The CLI below never accepts a path, a review ID or a private input on stdin.
export function beginWatch(mode: string, source: WatchSource, clock = Date.now) {
  check(modes.includes(mode));
  const baseline = source.inventory();
  let folder = baseline.folder;
  const started = clock();
  let lastTime = started, old = Buffer.alloc(0) as Buffer;
  let candidate: string | undefined, identity: string | undefined, reviewId: string | undefined;
  let finalAt: number | undefined, stopped = false;
  let previewHash: string | undefined, removed = false;

  function next() {
    const current = source.inventory();
    check(current.base === baseline.base && (!folder || current.folder === folder));
    folder ??= current.folder;
    const ids = new Set<string>();
    for (const [name, file] of current.files) {
      check(folder && name.endsWith(".jsonl") && uuid(name.slice(0,-6)) && !ids.has(file.identity));
      ids.add(file.identity);
      const before = baseline.files.get(name);
      if (before) check(before.identity === file.identity && before.stamp === file.stamp);
      else {
        candidate ??= name;
        identity ??= file.identity;
        check(candidate === name && file.identity === identity);
      }
    }
    check(current.files.size === baseline.files.size + Number(!!candidate));
    const file = candidate && current.files.get(candidate);
    check(!candidate || file);
    const bytes = candidate && file ? source.ledger(candidate, file) : undefined;
    const now = clock();
    check(now >= lastTime && now - started <= 600_000);
    lastTime = now;
    if (!bytes || !candidate || !file) return;
    check(bytes.length <= limit && bytes.subarray(0,old.length).equals(old) &&
      (finalAt === undefined || bytes.equals(old)));
    old = Buffer.from(bytes);
    if (!bytes.length || bytes.at(-1) !== 10) return; // Never parse a partial append.
    const raw = decoder.decode(bytes);
    const contract = candidate.slice(0,-6);
    const {rows,head,terminal} = prefix(raw,contract,mode,started,now);
    if (mode !== "probe" && rows.length >= 6) {
      const ask = rows[5];
      if (!reviewId) {
        check(rows.length === 6 && now < ask.time + 120_000 && now < rows[0].data.expiresAt);
        const id = ask.data.reviewId;
        const preview = source.preview(id);
        if (!preview?.length) return;
        const text = decoder.decode(preview);
        const {createdAt, expiresAt} = JSON.parse(text);
        check(createdAt >= ask.time && createdAt <= clock() && expiresAt > clock() &&
          text === encodePreview(id, draft, actionHash, createdAt, 120_000));
        // Check that no resolution appeared during the preview read.
        check(source.ledger(candidate, file).equals(bytes));
        reviewId = id;
        previewHash = sha(text);
        return {state: "PENDING" as const, mode, contract, reviewId, actionHash, pendingHead: head};
      }
      check(ask.data.reviewId === reviewId);
      if (rows.length === 6) {
        // The plugin disposes just before recording a resolution. A preview
        // that vanishes may not be reintroduced under the same review ID.
        const preview = source.preview(reviewId);
        if (preview === undefined) removed = true;
        else check(!removed && sha(decoder.decode(preview)) === previewHash);
      }
    }
    if (!terminal) return;
    // Require the same terminal bytes in two observations with a quiet interval.
    finalAt ??= now;
    if (now - finalAt < 500) return;
    if (reviewId) check(source.preview(reviewId) === undefined);
    const observed = observeTelegramLedger(raw, mode, head);
    check(observed.observation === "OBSERVED" && observed.scope === "ledger-only");
    stopped = true;
    return {state: "OBSERVED" as const, scope: "ledger-only", mode, contract, reviewId, head,
      terminal: observed.terminal, verified: observed.verified, draftDispatches: observed.draftDispatches,
      delivery: "UNKNOWN", operatorIdentity: "UNKNOWN", independentReadback: "UNKNOWN"};
  }

  return () => {
    check(!stopped);
    try { return next(); }
    catch { stopped = true; throw Error("Observation unavailable"); }
  };
}


// Correlate exactly one new contract with the admitted private command. This
// observation cannot issue or resolve a grant. Recheck it before forwarding a
// native callback, including the preview content and metadata and unchanged prefix.
export function observeDraft(source: WatchSource, operator: string, clock = Date.now) {
  check(/^[1-9][0-9]{3,15}$/.test(operator));
  const principal=sha(JSON.stringify([operator,"default","telegram","main"]));
  const poll=beginWatch("allow-once",source,clock);
  let pending: {contract:string;reviewId:string;pendingHead:string;actionHash:string} | undefined;
  let bytes: Buffer | undefined;
  return () => {
    const frame=poll();
    if(!pending) {
      check(frame?.state==="PENDING");
      check(typeof frame.reviewId==="string");
      pending={...frame,reviewId:frame.reviewId};
    } else check(!frame);
    const {contract,reviewId,pendingHead,actionHash}=pending;
    const file=contract+".jsonl", stamp=source.inventory().files.get(file);
    check(stamp);
    const ledger=source.ledger(file,stamp);
    const view=source.preview(reviewId);
    check(view && (!bytes || view.equals(bytes)));
    bytes=Buffer.from(view);
    const {rows,head}=prefix(decoder.decode(ledger),contract,"allow-once",0,clock());
    check(rows.length===6 && rows[0].data.principal===principal && head===pendingHead &&
      rows[5].data.reviewId===reviewId && rows[5].data.actionHash===actionHash);
    const text=decoder.decode(bytes), preview=JSON.parse(text);
    check(preview.createdAt>=rows[5].time && preview.createdAt<=clock() && preview.expiresAt>clock()
      && text===encodePreview(reviewId,draft,actionHash,preview.createdAt,120000)
      && source.ledger(file,stamp).equals(ledger));
    const validUntil = Math.min(rows[0].data.expiresAt, rows[5].time + 120000, preview.expiresAt);
    check(Number.isSafeInteger(validUntil) && clock() < validUntil);
    return {contract,pendingHead,reviewId,actionHash,validUntil,createdAt:preview.createdAt,
      expiresAt:preview.expiresAt,action:preview.action};
  };
}

export function cardGate(draftCommand:string) {
  let current: ReturnType<typeof observeDraft> | undefined;
  let approvedView: string | undefined;
  return {
    updates(batch: {message?:{text?:string};callback_query?:unknown}[],operator:string) {
      for(const row of batch) {
        if(row.message?.text === "/guard revoke") {
          current=undefined;
          approvedView=undefined;
        } else if(row.message?.text===draftCommand) {
          current=observeDraft(guestSource(),operator);
          approvedView=undefined;
        } else if(row.callback_query) {
          const verify=current;
          current=undefined;
          check(verify && approvedView && JSON.stringify(verify())===approvedView);
          approvedView=undefined;
        }
      }
    },
    proof() {
      check(current && !approvedView);
      const value=current();
      approvedView=JSON.stringify(value);
      return value;
    }
  };
}

if (import.meta.main) {
  try {
    check(process.argv.length === 3 && process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY);
    const mode = process.argv[2];
    const poll = beginWatch(mode, guestSource());
    console.log(JSON.stringify({state: "READY", mode}));
    for (;;) {
      await sleep(250);
      const frame = poll();
      if (frame) console.log(JSON.stringify(frame));
      if (frame?.state === "OBSERVED") break;
    }
  } catch {
    console.error(JSON.stringify({state: "UNKNOWN", scope: "ledger-only"}));
    process.exitCode = 1;
  }
}
