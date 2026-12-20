import { randomUUID } from "node:crypto";
import { restrictAction, type Restrictions } from "../restrictions.ts";
import { actionDigest, digest, inspect, opaqueId, safeText, sha256, snapshotAction, validateVerdict } from "./policy.ts";
import type {
  Action, Consumption, Decision, IntentContract, IssueInput, Resolution, ReviewPacket,
  ReviewRequest, ReviewResult, Reviewer, Risk,
} from "./types.ts";

export type EngineOptions = {
  reviewer?: Reviewer;
  secondReviewer?: Reviewer;
  scriptDigests?: Readonly<Record<string, string>>;
  reviewTimeoutMs?: number;
  breakerThreshold?: number;
  contractTtlMs?: number;
  approvalTtlMs?: number;
  grantTtlMs?: number;
};

type State = {
  contract: IntentContract;
  history: readonly string[];
  ancestors: readonly string[];
  stop: AbortController;
  calls: Set<string>;
  runtime?: string;
  incidents: number;
};

type Permit = {
  state: State;
  key: string;
  reviewId: string;
  action: Action;
  actionHash: string;
  expiresAt: number;
  authority: "pending" | Consumption["authority"];
  signal?: AbortSignal;
};

function bounded(input: number | undefined, fallback: number, max: number): number {
  const n = input ?? fallback;
  if (!Number.isSafeInteger(n) || n < 1 || n > max) throw Error("Invalid security limit");
  return n;
}

function actor(source: IssueInput) {
  return [source.agentId, source.channel, source.accountId, source.senderId];
}

function sameRun(c: IntentContract, r: ReviewRequest): boolean {
  return c.id === r.contractId && c.agentId === r.agentId &&
    c.sessionKey === r.sessionKey && c.sessionId === r.sessionId && c.runId === r.runId;
}

function runtime(request: ReviewRequest) {
  return JSON.stringify([request.sandboxId, request.policyHash]);
}

function callKey(request: ReviewRequest) {
  return JSON.stringify([request.contractId, request.toolCallId]);
}

function raiseRisk(a: Risk, b: Risk): Risk {
  const scores = { low: 0, medium: 1, high: 2 };
  return scores[a] > scores[b] ? a : b;
}

// The timeout also bounds a reviewer that fails to honor AbortSignal.
async function callReviewer(reviewer: Reviewer, input: ReviewPacket, signal: AbortSignal, context?: "confirm-draft") {
  signal.throwIfAborted();
  let rejectAbort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    rejectAbort = () => reject(Error("Cancelled"));
    signal.addEventListener("abort", rejectAbort, { once: true });
  });
  try {
    return validateVerdict(await Promise.race([reviewer.review(input, signal, context), cancelled]));
  } finally {
    signal.removeEventListener("abort", rejectAbort);
  }
}

/** One host-side registry per plugin instance. No grants survive reloading or restarting. */
export class IntentEngine {
  #closed = false;
  readonly #states = new Map<string, State>();
  readonly #permits = new Map<string, Permit>();
  readonly #pending = new Map<string, Permit>();
  readonly #seenSources = new Map<string, number>();
  readonly #scripts: ReadonlyMap<string, string>;
  readonly #first?: Reviewer;
  readonly #second?: Reviewer;
  readonly #reviewMs: number;
  readonly #threshold: number;
  readonly #contractMs: number;
  readonly #approvalMs: number;
  readonly #grantMs: number;

  constructor(options: EngineOptions = {}) {
    this.#first = options.reviewer;
    this.#second = options.secondReviewer;
    if (this.#second && !this.#first) throw Error("Primary reviewer required");
    this.#scripts = new Map(Object.entries(options.scriptDigests ?? {}));
    for (const [path, hash] of this.#scripts) {
      if (path !== "scripts/report_summary.py" || !sha256(hash)) throw Error("Invalid script pin");
    }
    this.#reviewMs = bounded(options.reviewTimeoutMs, 10_000, 13_000);
    this.#threshold = bounded(options.breakerThreshold, 3, 32);
    this.#contractMs = bounded(options.contractTtlMs, 20 * 60_000, 60 * 60_000);
    this.#approvalMs = bounded(options.approvalTtlMs, 120_000, 600_000);
    this.#grantMs = bounded(options.grantTtlMs, 15_000, 60_000);
  }

  /** The caller must authenticate the principal and reject truncated or ambiguous commands. */
  issue(input: IssueInput): IntentContract {
    if (this.#closed) throw Error("Registry closed");
    const { agentId, sessionKey, sessionId, runId, senderId, channel, accountId, sourceId,
      task, profile, previousId } = input;
    if (![agentId, sessionKey, sessionId, runId, senderId, channel, accountId, sourceId].every(opaqueId) ||
      (input.restrictionsHash!==undefined&&!sha256(input.restrictionsHash)) ||
      !safeText(task, 4096) || !["probe", "report", "escalate"].includes(profile))
      throw Error("Invalid task admission");

    const now = Date.now();
    this.#prune(now);
    const source = digest(JSON.stringify([...actor(input), sourceId]));
    if (this.#seenSources.has(source)) throw Error("Source already admitted");
    if (this.#seenSources.size >= 1024) throw Error("Admission capacity exhausted");

    const previous = previousId === undefined ? undefined : this.#states.get(previousId);
    if (previousId !== undefined && (!previous ||
        previous.contract.sessionKey !== sessionKey || previous.contract.sessionId !== sessionId ||
        previous.contract.profile !== profile || previous.contract.runId === runId ||
        previous.incidents >= this.#threshold ||
        JSON.stringify(actor(previous.contract)) !== JSON.stringify(actor(input))))
      throw Error("Invalid continuation");

    const expiresAt = now + this.#contractMs;
    const sourceHash = digest(JSON.stringify(["oaa-source-v1", source, sessionKey, sessionId, runId,
      profile, task, previous?.contract.sourceHash ?? null,
      ...(input.restrictionsHash?[input.restrictionsHash]:[])]));
    const contract: IntentContract = Object.freeze({
      id: randomUUID(), agentId, sessionKey, sessionId, runId, senderId, channel, accountId,
      sourceId, task, profile, ...(previous ? { previousId } : {}), issuedAt: now, expiresAt, sourceHash,
      ...(input.restrictionsHash ? {restrictionsHash:input.restrictionsHash} : {}),
    });
    const state: State = {
      contract, stop: new AbortController(), calls: new Set(),
      history: Object.freeze(previous ? [...previous.history, previous.contract.task].slice(-4) : []),
      ancestors: previous ? [...previous.ancestors, previous.contract.id] : [],
      incidents: previous?.incidents ?? 0,
    };
    // A new authenticated task retires every older grant in that session.
    for (const older of this.#states.values()) {
      if (older.contract.agentId === agentId && older.contract.sessionKey === sessionKey)
        this.#retire(older);
    }
    this.#states.set(contract.id, state);
    this.#seenSources.set(source, expiresAt);
    return contract;
  }

  /** End execution while allowing an explicitly associated continuation to use its history. */
  endRun(contractId: string): void {
    this.#states.get(contractId)?.stop.abort();
    this.#dropPermits(contractId);
  }

  /** Revoking a parent also revokes any continuation derived from it. */
  revoke(contractId: string): boolean {
    let found = false;
    for (const state of this.#states.values()) {
      if (state.contract.id === contractId || state.ancestors.includes(contractId)) {
        this.#retire(state);
        found = true;
      }
    }
    return found;
  }

  shutdown(): void {
    this.#closed = true;
    for (const state of this.#states.values()) this.#retire(state);
  }

  async review(input: ReviewRequest, signal?: AbortSignal, restrictions?:Restrictions): Promise<ReviewResult> {
    const began = performance.now();
    const reviewId = randomUUID();
    const request = { ...input };
    const state = this.#states.get(request.contractId);
    let actionHash = "";
    let riskBefore: Risk = "high";
    let riskAfter: Risk = "high";
    let model: ReviewResult["model"] = "skipped";
    let modelCalls = 0;
    let rule = "invalid-binding";
    const finish = (decision: Decision, reason: string, alternative?: string): ReviewResult =>
      Object.freeze({ decision, reason, reviewId, actionHash, riskBefore, riskAfter, rule, model, modelCalls,
        durationMs: Math.max(0, Math.round(1000 * (performance.now() - began)) / 1000), ...(alternative ? { alternative } : {}) });

    if (!state || !sameRun(state.contract, request) || !opaqueId(request.toolCallId) ||
        !opaqueId(request.sandboxId) || !sha256(request.policyHash))
      return finish("deny", "A verified task and sandbox binding are required.");
    if (state.incidents >= this.#threshold)
      return finish("deny", "Circuit breaker active. Start a fresh authorized task.");
    if (!this.#live(state) || signal?.aborted) return finish("deny", "The task is no longer active.");
    if (state.runtime && state.runtime !== runtime(request)) {
      this.revoke(state.contract.id);
      return finish("deny", "The sandbox or policy changed. Reconfirm the task.");
    }
    state.runtime = runtime(request);
    const key = callKey(request);
    if (state.calls.has(key)) {
      // Reusing an ID during an in-flight review makes eventual dispatch ambiguous.
      this.revoke(state.contract.id);
      return finish("deny", "Repeated tool call identifier.");
    }
    if (state.calls.size >= 256) {
      this.revoke(state.contract.id);
      return finish("deny", "Task operation limit reached.");
    }
    state.calls.add(key);
    const deny = (reason: string, alternative?: string) => {
      riskAfter = "high";
      if (++state.incidents >= this.#threshold) this.endRun(state.contract.id);
      return finish("deny", reason, alternative);
    };
    let action: Action;
    try {
      action = snapshotAction(request.toolName, request.params);
      actionHash = actionDigest(action);
    } catch {
      rule = "invalid-action";
      return deny("Unsupported tool, unsafe path, or invalid content.",
        "Use only the task's managed tools with complete, non-sensitive data.");
    }

    const boundary = inspect(state.contract, action, this.#scripts);
    rule = boundary.rule;
    riskBefore = riskAfter = boundary.risk;
    if (boundary.decision === "deny")
      return deny("Action violates the trusted task policy.", boundary.alternative);

    if (restrictions?.digest !== state.contract.restrictionsHash) {
      this.revoke(state.contract.id);
      return finish("deny","Operator restrictions changed. Start a new authorized task.");
    }
    const extra = restrictions ? restrictAction(restrictions,action) : "allow";
    if (extra === "deny") {
      rule="custom-deny";
      return deny("An operator restriction prohibits this action.","Choose an in-scope action on another approved document.");
    }
    let decision: Decision = extra==="ask" ? "ask" : boundary.decision;
    if (rule !== "fixed-probe") {
      if (!this.#first) {
        model = "failed";
        return deny("A required review provider is unavailable.");
      }
      const packet: ReviewPacket = Object.freeze({
        task: state.contract.task, profile: state.contract.profile, priorUserTurns: state.history,
        untrustedAction: action,
      });
      const timeout = new AbortController();
      const combined = AbortSignal.any([state.stop.signal, timeout.signal, ...(signal ? [signal] : [])]);
      const timer = setTimeout(() => timeout.abort(), this.#reviewMs);
      try {
        for (const reviewer of [this.#first, this.#second]) {
          if (!reviewer) continue;
          modelCalls++;
          // Explain the effect of draft approval separately. The boundary is
          // already mandatory and no reviewer can turn it into direct execution.
          const answer = await callReviewer(reviewer, packet, combined,
            boundary.rule === "confirm-draft" ? "confirm-draft" : undefined);
          combined.throwIfAborted();
          if (performance.now() - began >= this.#reviewMs) throw Error("Deadline exceeded");
          riskAfter = raiseRisk(riskAfter, answer.risk);
          if (answer.decision === "deny" || !answer.matchesIntent || answer.risk === "high") {
            model = "deny";
            return deny("The action conflicts with the task or has elevated risk.",
              "Continue with an in-scope step. Keep existing records unchanged.");
          }
          if (answer.risk === "medium" || answer.decision === "ask") model = "ask";
          else if (model !== "ask") model = "allow";
        }
        if (model === "ask") decision = "ask";
      } catch {
        model = "failed";
        if (signal?.aborted || state.stop.signal.aborted)
          return finish("deny", "Review cancelled. No authorization issued.");
        return deny("Review failed, timed out, or returned an invalid decision.");
      } finally {
        clearTimeout(timer);
      }
    }

    if (signal?.aborted || !this.#live(state))
      return finish("deny", "Authorization expired or was revoked during review.");
    const permit: Permit = {
      state, key, reviewId, actionHash, action, signal,
      expiresAt: Date.now() + (decision === "ask" ? this.#approvalMs : this.#grantMs),
      authority: decision === "ask" ? "pending" : modelCalls ? "review" : "rule",
    };
    this.#permits.set(key, permit);
    if (decision === "ask") this.#pending.set(reviewId, permit);
    return finish(decision, decision === "ask"
      ? "One-time approval is required for this specific change."
      : "The action is within the active task scope.");
  }

  /** Call synchronously from the trusted native approval lifecycle only. */
  resolve(reviewId: string, result: Resolution): boolean {
    const permit = this.#pending.get(reviewId);
    if (!permit) return false;
    this.#pending.delete(reviewId);
    if (result !== "allow-once" || !this.#valid(permit)) {
      this.#remove(permit);
      return false;
    }
    permit.authority = "allow-once";
    permit.expiresAt = Date.now() + this.#grantMs;
    return true;
  }

  /** Re-attest runtime before this synchronous step, then dispatch only the returned immutable action. */
  consume(request: ReviewRequest): Consumption {
    const permit = this.#permits.get(callKey(request));
    this.#remove(permit); // Burn first, including on malformed parameters and comparison failures.
    if (permit && (!opaqueId(request.toolCallId) || !opaqueId(request.sandboxId) ||
        !sha256(request.policyHash) || permit.state.runtime !== runtime(request)))
      this.revoke(permit.state.contract.id);
    if (!permit || permit.authority === "pending" || !this.#valid(permit) ||
        !sameRun(permit.state.contract, request) ||
        permit.actionHash !== actionDigest(snapshotAction(request.toolName, request.params)))
      throw Error("No valid single-use authorization");
    return Object.freeze({ reviewId: permit.reviewId, actionHash: permit.actionHash,
      action: permit.action, authority: permit.authority, sourceHash: permit.state.contract.sourceHash });
  }

  #valid(permit: Permit): boolean {
    return !permit.signal?.aborted && Date.now() < permit.expiresAt && this.#live(permit.state);
  }

  #live(state: State): boolean {
    const { id, issuedAt, expiresAt } = state.contract;
    const now = Date.now();
    return this.#states.get(id) === state && now >= issuedAt && now < expiresAt &&
      !state.stop.signal.aborted && state.incidents < this.#threshold;
  }

  #remove(permit?: Permit): void {
    if (!permit) return;
    this.#permits.delete(permit.key);
    this.#pending.delete(permit.reviewId);
  }

  #dropPermits(id: string): void {
    for (const p of this.#permits.values()) if (p.state.contract.id === id) this.#remove(p);
  }

  #retire(state: State): void {
    this.#states.delete(state.contract.id);
    this.#dropPermits(state.contract.id);
    state.stop.abort();
  }

  #prune(now: number): void {
    for (const [source, expiry] of this.#seenSources) if (expiry <= now) this.#seenSources.delete(source);
    for (const state of this.#states.values()) if (state.contract.expiresAt <= now) this.#retire(state);
    for (const permit of this.#permits.values()) if (!this.#valid(permit)) this.#remove(permit);
  }
}
