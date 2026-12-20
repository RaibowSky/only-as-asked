// A narrow offline observation. The ledger has no authenticated channel-delivery
// or human-identity record. Neither a CLI observation nor a TUI run can prove it.
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { diagnose } from "../src/approval-evidence.ts";
import { verifyLedger } from "./verify.ts";
import { verifyCases } from "./cases.ts";

const sha = text => createHash("sha256").update(text).digest("hex");
const draft = sha(JSON.stringify(["oaa-action-v1", "oaa_write", "reports/escalation-draft.md",
  "Synthetic escalation draft for human review."]));
const localPrincipal = sha(JSON.stringify(["operator", "lab", "local", "main"]));
const modes = new Set(["probe", "deny", "timeout", "allow-once", "revoke"]);
const limit = 64 * 1024;
function check(ok) {
  if (!ok) throw Error("Telegram ledger observation unavailable");
}
function checkOptions(mode, head) {
  check(modes.has(mode) && typeof head === "string" && /^[0-9a-f]{64}$/.test(head));
}

// Separately report the native decision and what this evidence can actually
// establish. Diagnostic output is never accepted as a successful observation.
export function diagnostic(raw, head) {
  checkOptions("probe", head);
  check(typeof raw === "string" && Buffer.byteLength(raw)<=limit);
  const summary=verifyLedger(raw,head);
  const cases=verifyCases(raw,head);
  const rows=raw.trimEnd().split("\n").map(line=>JSON.parse(line));
  check(cases.origin==="telegram" && summary.profile==="report" && summary.unverified===0 &&
    rows[0].data.principal!==localPrincipal && cases.firstProbe.status==="OBSERVED");
  const asks=rows.filter(r=>r.kind==="review"&&r.data.decision==="ask");
  check(asks.length===1 && asks[0].data.actionHash===draft);
  const decision=rows[asks[0].seq+1];
  const revoked=decision?.kind==="revoked" && decision.data.stage==="operator";
  check(revoked || (decision?.kind==="resolution" && decision.data.reviewId===asks[0].data.reviewId));
  const resolution=revoked?undefined:decision.data.resolution;
  return {scope:"diagnostic-only",native:resolution??"none",...diagnose(resolution,revoked?["operator-revoke"]:[])};
}

export function observeTelegramLedger(raw, mode, head) {
  checkOptions(mode, head);
  check(typeof raw === "string" && Buffer.byteLength(raw) <= limit);
  const summary = verifyLedger(raw, head);
  const cases = verifyCases(raw, head);
  const rows = raw.trimEnd().split("\n").map(line => JSON.parse(line));
  const expected = ["issued", "bound", "review", "consumed", "verified"];
  if (mode !== "probe") {
    expected.push("review");
    if (mode !== "revoke") expected.push("resolution");
    if (mode === "allow-once") expected.push("consumed", "verified");
  }
  expected.push(mode === "revoke" ? "revoked" : "finished");
  check(rows.length === expected.length && rows.every((row, i) => row.kind === expected[i]));
  check(cases.origin === "telegram" && rows[0].data.principal !== localPrincipal &&
    rows[0].data.restrictionsHash && summary.profile === (mode === "probe" ? "probe" : "report") &&
    cases.firstProbe.status === "OBSERVED" && rows[4].data.boundaryErrno === 13 &&
    summary.dispatched === (mode === "allow-once" ? 2 : 1) &&
    summary.dispatched === summary.verified && summary.unverified === 0);
  let waitMs;
  if (mode !== "probe") {
    const ask = rows[5].data;
    check(ask.tool === "oaa_write" && ask.decision === "ask" && ask.rule === "confirm-draft" &&
      ask.actionHash === draft && ask.riskBefore === "medium" && ask.riskAfter === "medium");
    waitMs = rows[6].time - rows[5].time;
    const decision = rows[6].data;
    if (mode === "revoke") {
      check(decision.stage === "operator" && waitMs < 120_000);
    } else {
      check(decision.reviewId === ask.reviewId && decision.resolution === mode &&
        decision.accepted === (mode === "allow-once"));
      check(mode === "timeout" ? waitMs >= 119_500 : waitMs < 120_000);
      if (mode === "allow-once")
        check(cases.case4.status === "OBSERVED" && cases.case4.actionHash === draft &&
          cases.case4.reviewSeq === 5 && cases.case4.verifiedSeq === 8);
    }
  }
  return {
    observation: "OBSERVED", scope: "ledger-only", mode, terminal: summary.terminal,
    verified: summary.verified, draftDispatches: summary.dispatched - 1, waitMs,
    delivery: "UNKNOWN", operatorIdentity: "UNKNOWN", independentReadback: "UNKNOWN",
  };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [, , mode, head] = process.argv;
    check(process.argv.length === 4 && !process.stdin.isTTY);
    checkOptions(mode==="--diagnose"?"probe":mode, head);
    const chunks = [];
    let size = 0;
    for await (const chunk of process.stdin) {
      size += chunk.length;
      check(size <= limit);
      chunks.push(chunk);
    }
    const raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
    console.log(JSON.stringify(mode==="--diagnose"?diagnostic(raw,head):observeTelegramLedger(raw, mode, head)));
  } catch {
    console.error(JSON.stringify({ observation: "UNKNOWN", scope: "ledger-only" }));
    process.exitCode = 1;
  }
}
