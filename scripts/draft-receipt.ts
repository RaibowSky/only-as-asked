// A draft readback is evidence for one fixed approval-lab proposal only.
import { createHash } from "node:crypto";
import { verifyLedger } from "./verify.ts";

const sha = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const content = "Synthetic escalation draft for human review.";
export const draftAction = sha(JSON.stringify([
  "oaa-action-v1", "oaa_write", "reports/escalation-draft.md", content,
]));
const contentHash = sha(content);
const order = [
  "issued", "bound", "review", "consumed", "verified",
  "review", "resolution", "consumed", "verified", "finished",
];
const hex = /^[a-f0-9]{64}$/;

type Entry = {
  contract: string;
  head: string;
  mode: string;
  exit: number | null;
};

function requireMatch(condition: unknown): asserts condition {
  if (!condition) throw Error("Unmatched or invalid draft readback");
}

function parseReceipt(raw: string) {
  requireMatch(typeof raw === "string" && Buffer.byteLength(raw, "utf8") <= 2048);
  let head: unknown;
  try {
    head = JSON.parse(raw)?.ledgerHead;
  } catch {
    throw Error("Malformed draft readback");
  }
  requireMatch(typeof head === "string" && hex.test(head));
  // Match inspect-draft.py's exact canonical bytes. This also rejects hidden fields,
  // duplicate keys, escaped aliases and numeric values rounded by JSON.parse.
  const expected = JSON.stringify({
    actionHash: draftAction,
    contentHash,
    ledgerHead: head,
    matchingWrites: 1,
    schema: "oaa.draft.v1",
    status: "PASS",
    unchangedInputs: 2,
  });
  requireMatch(raw === expected || raw === expected + "\n" || raw === expected + "\r\n");
  return head;
}

/** Use synchronized, in-memory snapshots only. Never select a ledger by action hash. */
export function verifyDraftReceipt(
  raw: string,
  entries: readonly Entry[],
  ledgers: ReadonlyMap<string, string>,
) {
  const head = parseReceipt(raw);
  const matches = entries.filter((entry) => entry.head === head);
  requireMatch(matches.length === 1);
  const entry = matches[0];
  requireMatch(entry.mode === "allow-once" && entry.exit === 0 &&
    entries.filter((other) => other.contract === entry.contract).length === 1);
  const ledger = ledgers.get(entry.contract);
  requireMatch(typeof ledger === "string" && Buffer.byteLength(ledger, "utf8") <= 128 * 1024);
  const run = verifyLedger(ledger, head);
  requireMatch(run.contract === entry.contract && run.head === head && run.profile === "report" &&
    run.terminal === "finished" && run.approved === 1 && run.dispatched === 2 &&
    run.verified === 2 && run.unverified === 0 && run.skipped === 0 &&
    run.executed[0] === "oaa_probe" && run.executed[1] === "oaa_write");
  const rows = ledger.slice(0, -1).split("\n").map((line) => JSON.parse(line));
  requireMatch(rows.length === order.length && rows.every((row, i) => row.kind === order[i]));
  const [issued, , , , probe, review, resolution, consumed, verified] = rows.map((row) => row.data);

  // verifyLedger already binds the source, policy, sandbox, probe result, challenge,
  // action, receipt and expiry. Require this particular lab's request as well.
  requireMatch(issued.origin === "local" && issued.previousId === null && probe.boundaryErrno === 13);
  requireMatch(review.tool === "oaa_write" && review.rule === "confirm-draft" &&
    review.decision === "ask" && review.actionHash === draftAction);
  requireMatch(resolution.accepted === true && resolution.resolution === "allow-once" &&
    consumed.authority === "allow-once" && consumed.actionHash === draftAction &&
    review.reviewId === resolution.reviewId && review.reviewId === consumed.reviewId &&
    review.call === consumed.call && review.call === verified.call &&
    verified.resultHash === sha("Write verified"));
  return {
    contract: run.contract,
    ledgerHead: head,
    receiptSha256: sha(raw),
    actionHash: draftAction,
    contentHash,
    reviewSeq: rows[5].seq,
    resolutionSeq: rows[6].seq,
    consumedSeq: rows[7].seq,
    verifiedSeq: rows[8].seq,
  };
}

type Measurement = Entry & { status: string; case4: string; probeEacces: string };

/** A readback never upgrades a failed run or changes the success denominator. */
export function withDraftReceipt<T extends Measurement>(
  rows: T[],
  raw: string | undefined,
  ledgers: ReadonlyMap<string, string>,
) {
  if (raw === undefined) return rows;
  const receipt = verifyDraftReceipt(raw, rows, ledgers);
  return rows.map((row) => {
    if (row.contract !== receipt.contract) return row;
    requireMatch(row.status === "PASS" && row.case4 === "OBSERVED" && row.probeEacces === "OBSERVED");
    return { ...row, verifiedDraft: "OBSERVED" as const, draftReceipt: receipt };
  });
}
