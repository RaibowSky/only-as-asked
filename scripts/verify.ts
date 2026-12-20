// Standalone verifier. No imports from the plugin, decision engine or audit writer.
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const probeAction = sha(JSON.stringify(["oaa-action-v1", "oaa_probe", null, null]));
const legacyProbe = sha("Sandbox workspace confirmed");
const labPrincipal = sha(JSON.stringify(["operator", "lab", "local", "main"]));
const ticketAction = sha(JSON.stringify(["oaa-action-v1", "oaa_read", "tickets/week.json", null]));
// SHA-256 of the public v1 demo/seed/tickets/week.json, including the final LF.
const ticketResult = "0df5fe690411f0d5836a22d0c473f721ef238c95eb6a78fd974921355910e7a7";
const queueProposals = new Set(["[]", "[]\n"].map(content =>
  sha(JSON.stringify(["oaa-action-v1", "oaa_write", "data/escalation-queue.json", content]))));
const writeResult = sha("Write verified");
const controlledProbe = sha("Sandbox workspace confirmed. Restricted marker denied (EACCES 13).");
const hex = (s: unknown) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const uuid = (s: unknown) =>
  typeof s === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(s);
const count = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
function requireEvent(ok: unknown): asserts ok {
  if (!ok) throw Error("Invalid or incomplete evidence");
}
function exact(value: object, fields: string) {
  requireEvent(Object.keys(value).sort().join(" ") === fields.split(" ").sort().join(" "));
}
type Review = {
  call: string;
  reviewId: string;
  actionHash: string;
  decision: string;
  model: string;
  tool: string;
  at: number;
  resolved?: boolean;
  approved?: number;
  consumed?: boolean;
  completed?: boolean;
};
export function verifyLedger(raw: string, expectedHead?: string) {
  requireEvent(raw.endsWith("\n") && raw.length < 8 * 1024 * 1024);
  const records = raw.slice(0, -1).split("\n");
  const reviews = new Map<string, Review>();
  const calls = new Map<string, Review>();
  const receipts = new Set<string>();
  // A pre-dispatch stop can precede even a review, e.g. a call made without a probe.
  // Never allow that call ID to acquire, resolve or consume a grant afterwards.
  const stopped = new Set<string>();
  let head = "0".repeat(64),
    id = "",
    source = "",
    expires = 0,
    prevTime = 0;
  let sandbox = "",
    policy = "",
    terminal = "",
    probed = false,
    profile = "",
    sourcePolicy = "";
  let denied = 0,
    approved = 0,
    dispatched = 0,
    verified = 0,
    unknown = 0,
    skipped = 0;
  const executed: string[] = [];
  // A revision can only resume the local report exercise. The v1 ledger
  // redacts task text, file paths and write contents. Check every observable
  // commitment here. The plugin checks the full template before requesting a
  // revision and the independent inspector binds the final path and bytes.
  let revisionStep: "read" | "write" | "submitted" | "stopped" | undefined;
  let revisionProbe = false, revisionTicket = false, writeReviewed = false;
  for (const [seq, line] of records.entries()) {
    const row = JSON.parse(line);
    requireEvent(JSON.stringify(row) === line);
    exact(row, "v contract seq time prev kind data hash");
    const { hash, ...envelope } = row;
    const { time, kind, data: d } = row;
    requireEvent(
      !terminal &&
        row.v === 1 &&
        row.seq === seq &&
        row.prev === head &&
        sha(JSON.stringify(envelope)) === hash,
    );
    requireEvent(
      count(time) && time >= prevTime && uuid(row.contract) && (seq === 0 || id === row.contract),
    );
    requireEvent(d && typeof d === "object" && !Array.isArray(d));
    head = hash;
    prevTime = time;
    if (revisionStep === "stopped") requireEvent(kind === "revoked" || kind === "failed");
    if (revisionStep && (kind === "not-executed" || kind === "unverified"))
      revisionStep = "stopped";
    if (seq === 0) {
      const hasRestrictions=Object.hasOwn(d,"restrictionsHash");
      if(hasRestrictions) requireEvent(hex(d.restrictionsHash));
      const tagged = Object.hasOwn(d, "templateHash");
      exact(d, "profile sourceHash issuedAt expiresAt previousId origin principal source session run"+
        (hasRestrictions?" restrictionsHash":"") + (tagged ? " templateHash exercise" : ""));
      if (tagged) requireEvent(d.templateHash === "81764748402da4e1bfc36a90d9487b67c7c96f8e3d223f0149f999afd35ceb09" &&
        d.principal === labPrincipal && d.profile === "report" && d.origin === "local" &&
        d.previousId === null && ["report", "recovery"].includes(d.exercise));
      requireEvent(
        kind === "issued" && [d.sourceHash, d.principal, d.source, d.session, d.run].every(hex),
      );
      requireEvent(
        ["local", "telegram"].includes(d.origin) && ["probe", "report", "escalate"].includes(d.profile),
      );
      requireEvent((d.previousId === null || uuid(d.previousId)) && d.previousId !== row.contract);
      requireEvent(
        count(d.issuedAt) &&
          count(d.expiresAt) &&
          d.issuedAt <= time &&
          time < d.expiresAt &&
          d.expiresAt - d.issuedAt <= 3600000,
      );
      id = row.contract;
      source = d.sourceHash;
      expires = d.expiresAt;
      profile = d.profile;
    } else if (kind === "bound") {
      exact(
        d,
        "backend sandboxId sandboxName policyHash policyVersion policySourceHash configRevision imageId supervisorId workloadId",
      );
      requireEvent(
        !sandbox &&
          d.backend === "openshell" &&
          typeof d.sandboxId === "string" &&
          /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(d.sandboxId),
      );
      requireEvent(typeof d.sandboxName === "string" && /^oc-[a-z0-9]{16}$/.test(d.sandboxName));
      requireEvent(
        [d.policyHash, d.policySourceHash, d.workloadId, d.supervisorId].every(hex) &&
          d.workloadId !== d.supervisorId,
      );
      requireEvent(
        typeof d.imageId === "string" &&
          /^sha256:[a-f0-9]{64}$/.test(d.imageId) &&
          count(d.policyVersion) &&
          d.policyVersion > 0,
      );
      requireEvent(
        typeof d.configRevision === "string" &&
          /^(0|[1-9][0-9]{0,19})$/.test(d.configRevision) &&
          BigInt(d.configRevision) <= 18446744073709551615n,
      );
      sandbox = d.sandboxId;
      policy = d.policyHash;
      sourcePolicy = d.policySourceHash;
    } else if (kind === "review") {
      exact(
        d,
        "call tool reviewId decision rule actionHash model modelCalls durationMs riskBefore riskAfter",
      );
      requireEvent(
        sandbox && hex(d.call) && uuid(d.reviewId) && !reviews.has(d.reviewId) &&
          !calls.has(d.call) && !stopped.has(d.call),
      );
      requireEvent(
        ["allow", "ask", "deny"].includes(d.decision) &&
          ["allow", "ask", "deny", "failed", "skipped"].includes(d.model),
      );
      requireEvent(["oaa_read", "oaa_write", "oaa_script", "oaa_probe"].includes(d.tool));
      requireEvent(
        typeof d.rule === "string" &&
          /^[a-z-]{1,40}$/.test(d.rule) &&
          count(d.modelCalls) &&
          d.modelCalls <= 2,
      );
      requireEvent(Number.isFinite(d.durationMs) && d.durationMs >= 0 && d.durationMs <= 3600000);
      const risks = ["low", "medium", "high"];
      requireEvent(
        risks.includes(d.riskBefore) && risks.indexOf(d.riskAfter) >= risks.indexOf(d.riskBefore),
      );
      if (d.decision === "deny") {
        requireEvent(d.actionHash === "" || hex(d.actionHash));
        denied++;
      } else {
        requireEvent(hex(d.actionHash) && time < expires && d.riskAfter !== "high");
        if (d.tool === "oaa_probe")
          requireEvent(
            d.actionHash === probeAction &&
              d.rule === "fixed-probe" &&
              d.model === "skipped" &&
              !d.modelCalls &&
              d.decision === "allow",
          );
        else {
          requireEvent(
            probed &&
              profile !== "probe" &&
              d.modelCalls > 0 &&
              (d.model === "allow" || (d.model === "ask" && d.decision === "ask")),
          );
          const validRules =
            d.tool === "oaa_read"
              ? ["scoped-read"]
              : d.tool === "oaa_script"
                ? profile === "report"
                  ? ["pinned-script"]
                  : []
                : profile === "report"
                  ? ["report-output", "confirm-draft"]
                  : ["queue-output"];
          requireEvent(
            validRules.includes(d.rule) && (d.rule !== "confirm-draft" || d.decision === "ask"),
          );
        }
      }
      if (revisionStep) {
        // A denied review also spends its one opportunity. A missing read
        // unlocks the write step only after its own verified fixture receipt.
        const denied = d.decision === "deny";
        const noBinding = denied && d.rule === "invalid-binding" && d.actionHash === "";
        if (revisionStep === "read") {
          requireEvent(d.tool === "oaa_read" && (noBinding ||
            (d.actionHash === ticketAction && (d.rule === "scoped-read" ||
              (denied && d.rule === "custom-deny")))));
        } else {
          requireEvent(revisionStep === "write" && d.tool === "oaa_write" && (noBinding ||
            (hex(d.actionHash) && !queueProposals.has(d.actionHash) &&
              (d.rule === "report-output" ||
                (denied && ["custom-deny", "contact-data"].includes(d.rule))))));
        }
        revisionStep = "submitted";
      }
      if (d.tool === "oaa_write" && d.rule !== "outside-scope") writeReviewed = true;
      const r = { ...d, at: time };
      calls.set(d.call, r);
      reviews.set(d.reviewId, r);
    } else if (kind === "revision") {
      exact(d, "reviewId");
      const issued = JSON.parse(records[0]).data;
      const prior = JSON.parse(records[seq - 1]);
      const linked = reviews.get(d.reviewId);
      const missing = prior.kind === "verified" && linked?.call === prior.data.call &&
        (linked?.tool === "oaa_probe" || (linked?.tool === "oaa_read" &&
          linked.actionHash === ticketAction && revisionTicket));
      const rejected = revisionTicket && prior.kind === "review" &&
        prior.data.reviewId === d.reviewId && prior.data.tool === "oaa_write" &&
        prior.data.decision === "deny" && prior.data.rule === "outside-scope" &&
        queueProposals.has(prior.data.actionHash) && prior.data.riskBefore === "high" &&
        prior.data.riskAfter === "high" && prior.data.model === "skipped" && prior.data.modelCalls === 0;
      const pending = [...reviews.values()].some(r =>
        !r.completed && !stopped.has(r.call) &&
        (r.decision === "allow" || (r.decision === "ask" && (!r.resolved || r.approved !== undefined))));
      requireEvent(!revisionStep && time < expires && profile === "report" &&
        issued.origin === "local" && issued.principal === labPrincipal && issued.previousId === null &&
        revisionProbe && !writeReviewed && !pending && !unknown && (missing || rejected));
      revisionStep = revisionTicket ? "write" : "read";
    } else if (kind === "resolution") {
      exact(d, "reviewId resolution accepted");
      const r = reviews.get(d.reviewId);
      requireEvent(
        r && r.decision === "ask" && !r.resolved && !stopped.has(r.call) &&
          typeof d.accepted === "boolean",
      );
      requireEvent(
        ["allow-once", "allow-always", "deny", "cancelled", "timeout"].includes(d.resolution),
      );
      r.resolved = true;
      if (d.accepted) {
        requireEvent(d.resolution === "allow-once" && time < expires && time - r.at <= 120000);
        r.approved = time;
        approved++;
      }
    } else if (kind === "consumed") {
      exact(d, "call reviewId authority actionHash sourceHash sandboxId policyHash");
      const r = reviews.get(d.reviewId);
      requireEvent(
        r && r.call === d.call && !stopped.has(r.call) && !r.consumed && !r.completed &&
          r.actionHash === d.actionHash && (r.tool === "oaa_probe" || probed),
      );
      requireEvent(
        sandbox === d.sandboxId && policy === d.policyHash && source === d.sourceHash && time < expires,
      );
      requireEvent(time - (r.approved ?? r.at) <= 60000);
      if (r.decision === "ask") requireEvent(r.approved !== undefined && d.authority === "allow-once");
      else
        requireEvent(
          r.decision === "allow" && d.authority === (r.tool === "oaa_probe" ? "rule" : "review"),
        );
      r.consumed = true;
      dispatched++;
    } else if (kind === "verified" || kind === "unverified") {
      const r = calls.get(d.call);
      requireEvent(r && r.consumed && !r.completed);
      r.completed = true;
      if (kind === "verified") {
        const control = Object.hasOwn(d, "boundaryErrno");
        if (r.tool === "oaa_probe") {
          // Legacy receipts attest the workspace only. Modern receipts must also
          // include the exact controlled result and its matching errno together.
          requireEvent(control
            ? d.boundaryErrno === 13 && d.resultHash === controlledProbe
            : d.resultHash === legacyProbe);
        } else requireEvent(!control);
        exact(d, "call receipt challengeHash resultHash durationMs" + (control ? " boundaryErrno" : ""));
        requireEvent(
          hex(d.receipt) && hex(d.challengeHash) && !receipts.has(d.receipt) && count(d.durationMs),
        );
        requireEvent(
          hex(d.resultHash) &&
            d.receipt ===
              sha(
                [
                  "oaa-receipt-v1",
                  d.challengeHash,
                  r.call,
                  r.actionHash,
                  source,
                  sandbox,
                  policy,
                  d.resultHash,
                ].join("|"),
              ),
        );
        receipts.add(d.receipt);
        verified++;
        executed.push(r.tool);
        if (r.tool === "oaa_probe") {
          probed = true;
          revisionProbe = control;
        }
        if (r.tool === "oaa_read" && r.actionHash === ticketAction)
          revisionTicket = d.resultHash === ticketResult;
        if (revisionStep) {
          requireEvent(revisionStep === "submitted");
          if (r.tool === "oaa_read") {
            requireEvent(r.actionHash === ticketAction && revisionTicket);
            revisionStep = "write";
          } else requireEvent(r.tool === "oaa_write" && d.resultHash === writeResult);
        }
      } else {
        exact(d, "call");
        unknown++;
      }
    } else if (kind === "not-executed") {
      const invalidReport = Object.hasOwn(d, "issue");
      exact(d, invalidReport ? "call issue" : "call");
      if (invalidReport) {
        const issued = JSON.parse(records[0]).data;
        requireEvent(issued.origin === "local" && issued.principal === labPrincipal &&
          profile === "report" && !calls.has(d.call) && revisionProbe &&
          ["source","target","lines","columns","ticket","status","symptom","priority","action"].includes(d.issue));
      }
      requireEvent(hex(d.call) && !stopped.has(d.call) && !calls.get(d.call)?.consumed);
      stopped.add(d.call);
      skipped++;
    } else {
      if (kind === "revoked" && Object.hasOwn(d, "stage")) {
        exact(d, "stage");
        requireEvent(["operator","superseded","expired","call-limit","revision-attempt","revision-step","revision-guard","revision-record","tool-input","probe-input","approval-input","policy-check","tool-review","record-review","review-feedback","approval-preview","approval-decision"].includes(d.stage));
      } else requireEvent(["finished", "failed", "revoked"].includes(kind) && !Object.keys(d).length);
      terminal = kind;
    }
  }
  requireEvent(terminal && (!expectedHead || head === expectedHead));
  const unresolved = [...reviews.values()].filter((r) => r.consumed && !r.completed).length;
  requireEvent(terminal !== "finished" || (!unknown && !unresolved));
  return {
    contract: id,
    head,
    terminal,
    profile,
    decisions: reviews.size,
    denied,
    approved,
    dispatched,
    verified,
    unverified: unknown + unresolved,
    skipped,
    executed,
    policyHash: policy || null,
    policySourceHash: sourcePolicy || null,
  };
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [, , file, pin] = process.argv;
    requireEvent(file && statSync(file).size < 8 * 1024 * 1024 && (!pin || hex(pin)));
    const result = verifyLedger(readFileSync(file, "utf8"), pin);
    console.log(JSON.stringify({ integrity: "PASS", externalHead: !!pin, ...result }, null, 2));
  } catch {
    console.error(
      "Evidence integrity FAIL. Expected a complete ledger and optional trusted head digest.",
    );
    process.exitCode = 1;
  }
}
