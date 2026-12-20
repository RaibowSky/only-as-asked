/** Only the host may admit authenticated commands. Tool arguments never supply these fields. */
export type Profile = "probe" | "report" | "escalate";
export type Risk = "low" | "medium" | "high";
export type Decision = "allow" | "ask" | "deny";

export type IssueInput = Readonly<{
  agentId: string;
  sessionKey: string;
  sessionId: string;
  runId: string;
  senderId: string;
  channel: string;
  accountId: string;
  sourceId: string;
  task: string;
  profile: Profile;
  previousId?: string;
  restrictionsHash?: string;
}>;

export type IntentContract = IssueInput & Readonly<{
  id: string;
  issuedAt: number;
  expiresAt: number;
  sourceHash: string;
}>;

export type ReviewRequest = Readonly<{
  contractId: string;
  agentId: string;
  sessionKey: string;
  sessionId: string;
  runId: string;
  toolCallId: string;
  toolName: string;
  params: unknown;
  policyHash: string;
  sandboxId: string;
}>;

export type Resolution = "allow-once" | "allow-always" | "deny" | "cancelled" | "timeout";

export type Action = Readonly<{
  toolName: string;
  path?: string;
  content?: string;
}>;

export type ReviewPacket = Readonly<{
  task: string;
  profile: Profile;
  priorUserTurns: readonly string[];
  untrustedAction: Action;
}>;

export type ModelVerdict = Readonly<{
  decision: Decision;
  matchesIntent: boolean;
  risk: Risk;
}>;

/** Treat replies as untrusted data even for a local adapter. */
export interface Reviewer {
  review(packet: ReviewPacket, signal: AbortSignal, context?: "confirm-draft"): Promise<unknown>;
}

export type ReviewResult = Readonly<{
  decision: Decision;
  reason: string;
  reviewId: string;
  actionHash: string;
  riskBefore: Risk;
  riskAfter: Risk;
  rule: string;
  model: "skipped" | "failed" | Decision;
  modelCalls: number;
  durationMs: number;
  alternative?: string;
}>;

export type Consumption = Readonly<{
  reviewId: string;
  actionHash: string;
  action: Action;
  authority: "rule" | "review" | "allow-once";
  sourceHash: string;
}>;
