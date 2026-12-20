import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import type { IntentContract, ReviewResult, Consumption, Resolution } from "./intent/types.ts";
import type { Attestation } from "./runtime/boundary.ts";
import { REPORT_TASK } from "./report-task.ts";

export const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const stages = ["operator","superseded","expired","call-limit","revision-attempt","revision-step","revision-guard","revision-record","tool-input","probe-input","approval-input","policy-check","tool-review","record-review","review-feedback","approval-preview","approval-decision"] as const;
export type RevocationStage = typeof stages[number];

// Explicit projection. Never serialize a conversation, tool arguments, SDK context,
// caller-provided error, approval body or raw result, even on the failure path.
export class Ledger {
  #seq = 0;
  #head = "0".repeat(64);
  #file: string;
  #id: string;
  constructor(dir: string, contract: IntentContract, restrictionsHash?:string, controlled = false) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.#id = contract.id;
    this.#file = join(dir, contract.id + ".jsonl");
    writeFileSync(this.#file, "", { mode: 0o600, flag: "wx" });
    const { profile, sourceHash, issuedAt, expiresAt, previousId } = contract;
    const { senderId, accountId, channel, sourceId, agentId, sessionKey, sessionId, runId } = contract;
    // Only a fixed, public lab task may carry its stand-alone fingerprint.
    // No hash of a private Telegram message is ever exposed as a template.
    const lab = senderId === "operator" && accountId === "lab" && channel === "local" &&
      agentId === "main" && profile === "report" && sessionKey === "agent:main:oaa-" + sourceId &&
      !previousId && contract.task === REPORT_TASK;
    this.#record("issued", {
      ...(lab ? { templateHash: digest(REPORT_TASK), exercise: controlled ? "recovery" : "report" } : {}),
      ...(restrictionsHash ? {restrictionsHash} : {}),
      profile,
      sourceHash,
      issuedAt,
      expiresAt,
      previousId: previousId ?? null,
      origin: channel === "telegram" ? "telegram" : "local",
      principal: digest(JSON.stringify([senderId, accountId, channel, agentId])),
      source: digest(sourceId),
      session: digest(JSON.stringify([sessionKey, sessionId])),
      run: digest(runId),
    });
  }
  #record(kind: string, data: Record<string, unknown>) {
    const envelope = {
      v: 1,
      contract: this.#id,
      seq: this.#seq,
      time: Date.now(),
      prev: this.#head,
      kind,
      data,
    };
    const hash = digest(JSON.stringify(envelope));
    appendFileSync(this.#file, JSON.stringify({ ...envelope, hash }) + "\n", { flush: true });
    this.#head = hash;
    this.#seq++;
  }
  bound(i: Attestation) {
    const {
      backend,
      sandboxId,
      sandboxName,
      policyHash,
      policyVersion,
      policySourceHash,
      configRevision,
      imageId,
      supervisorId,
      workloadId,
    } = i;
    this.#record("bound", {
      backend,
      sandboxId,
      sandboxName,
      policyHash,
      policyVersion,
      policySourceHash,
      configRevision,
      imageId,
      supervisorId,
      workloadId,
    });
  }
  review(tool: string, call: string, r: ReviewResult) {
    const {
      decision,
      rule,
      actionHash,
      model,
      modelCalls,
      durationMs,
      reviewId,
      riskBefore,
      riskAfter,
    } = r;
    this.#record("review", {
      call: digest(call),
      tool,
      reviewId,
      decision,
      rule,
      actionHash,
      model,
      modelCalls,
      durationMs,
      riskBefore,
      riskAfter,
    });
  }
  revision(reviewId: string) {
    this.#record("revision", {reviewId});
  }
  approved(reviewId: string, resolution: Resolution, accepted: boolean) {
    this.#record("resolution", { reviewId, resolution, accepted });
  }
  consume(call: string, c: Consumption, i: Attestation) {
    const { reviewId, authority, actionHash, sourceHash } = c;
    this.#record("consumed", {
      call: digest(call),
      reviewId,
      authority,
      actionHash,
      sourceHash,
      sandboxId: i.sandboxId,
      policyHash: i.policyHash,
    });
  }
  result(call: string, receipt: string, challengeHash: string, resultHash: string, durationMs: number, boundaryErrno?:13) {
    this.#record("verified", { call: digest(call), receipt, challengeHash, resultHash, durationMs,
      ...(boundaryErrno ? {boundaryErrno} : {}) });
  }
  invalidReport(call: string, issue: import("./grounding.ts").ReportIssue) {
    this.#record("not-executed", { call: digest(call), issue });
  }
  stop(call: string, started: boolean) {
    this.#record(started ? "unverified" : "not-executed", { call: digest(call) });
  }
  end(reason: "revoked" | "finished" | "failed", stage?: RevocationStage) {
    // Persist the name of a check, never an exception, caller text or arguments.
    this.#record(reason, reason === "revoked" && stage && stages.includes(stage) ? {stage} : {});
  }
}
