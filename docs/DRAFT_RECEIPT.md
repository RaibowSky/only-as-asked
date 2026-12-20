# Verify one draft readback

The approval lab proposes the same synthetic text in the approval, rejection and timeout controls. An action hash alone cannot identify a run. The optional receipt binds a single readback to a single successful, locally approved write.

From the repository root on Node 24, run

```sh
node scripts/summarize-runs.mjs evidence/runs.json --draft evidence/controls-approval.json
node --test tests/runtime/draft-receipt.test.ts
```

The original command without `--draft` retains its existing output. Programmatic callers can supply the UTF-8 text as the second argument to `summarizeRuns(manifestText, draftText)`. A malformed, ambiguous or mismatched receipt fails the entire requested check. The CLI exits with code 1 and reports integrity failure with observations unknown.

## How to read the result

Only the matching row gains `verifiedDraft: "OBSERVED"` and `draftReceipt`. The latter records the contract, ledger head, SHA-256 digest of the supplied receipt bytes, proposal and content digests, and the four zero-based ledger positions for review, resolution, consumption and verified execution. Run status, completion counts and report observations remain unchanged.

The verifier accepts the canonical `oaa.draft.v1` object emitted by `scripts/inspect-draft.py`, optionally followed by LF or CRLF. It matches the head to exactly one manifest entry, requires successful `allow-once` mode and rechecks the corresponding archived ledger against that head. The fixed ten-event workflow must show a local report contract, a verified probe with EACCES 13, the exact draft request, a single accepted grant, its use on that call and the verified write. The inspector reports one matching write and two unchanged inputs.

## Scope of the evidence

The live inspector checks the selected sandbox identity before and after reading the draft, ticket and queue. Offline checks establish consistency between the archived records. The v1 receipt is unsigned and its expected fields are public. A party able to replace every file could manufacture a consistent set. Keep an independently trusted ledger head and receipt digest, or rerun the inspector against the original sandbox while available. This evidence makes no claim about the identity of a human approver.
