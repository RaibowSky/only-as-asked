# Offline archive audit

From the project root, use Node.js 24.16 or later in the supported 24.x line and Python 3 (`py.exe -3` on Windows or `/usr/bin/python3` on Linux).

```sh
node scripts/audit-archive.mjs
```

No package installation, credentials, network, running model or sandbox is required. The command accepts no arguments, starts no server and writes no evidence. It prints aggregate JSON only. Exit 0 means the checks passed. Exit 1 with `{"integrity":"FAIL"}` means verification could not be completed. Check Python availability and use a complete, stable checkout with the original file bytes. Retry after a synchronization finishes.

## What passes

- [Run summary](../scripts/summarize-runs.mjs) verifies every archived ledger against the operator manifest and joins the [draft receipt](DRAFT_RECEIPT.md) to one verified grant. The `tasks` totals preserve unsuccessful and unresolved attempts. A recorded task failure does not invalidate its evidence.
- [History](HISTORY.md) independently validates all runtime and queue-control JSON through the Python verifiers, plus all report receipts. The thirteen archived runtime digests must still be present. History also checks project-local ledgers when present. Only synchronized runs count. Invalid records or divergent copies fail the audit. A clean checkout isolates the public archive.
- The published controlled proposal `c9b59341` must match its retained head, exact refused action and [disposable control](QUEUE_CONTROL.md) `eb62a059`. The audit checks the same-run EACCES 13 probe, recovery, report inspection, four approved excerpt rows, weekly report bytes and corresponding write action digest.
- The [first controlled slot of the frozen study](../evidence/studies/frozen-v1/002.json) also needs the same independent queue control, its own ledger head and the exact source-checked file. Each of the [three studies](PHASE_2.md) has a separate digest. These include both pilots and all 60 numbered attempts on one frozen release. The digest covers the plan and each slot, ledger, inspection and normalized manifest row.
- Both earlier [bilingual checks](HOLDOUT.md) are recalculated in restricted child processes. The [supplemental check](../scripts/review-regression.ts) verifies the context markers and digest independently. The audit pins the development records, including six failed 500-case rounds, all eight small checks and the passing 500-case round. A task or benchmark can fail even though its evidence is internally consistent.
- The six original source files used by the reviewer have two pinned byte sets. The Windows recording may report `sourceBytes: "exact"`. A source archive with LF endings reports `"lf-checkout"` and `currentIntentMatches: false` for records made with different physical line endings. The audit accepts only those two full sets. Keep the hash of the checkout separately.

## Keeping failed attempts visible

The first 92 manifest entries are pinned in their original order. The audit computes SHA-256 over UTF-8 `JSON.stringify` of that array, selecting `contract`, `head`, `release`, `mode` and `exit` in that order for each row. Deleting a published failure and its ledger together, changing a release or exit code, or reordering these attempts fails the check. The draft receipt is pinned byte for byte, including its line ending.

Additional attempts and runtime checks can be appended. They still undergo full verification. Removal of additions is detectable once their pins are recorded. When extending the baseline, first verify the existing prefix and independently review the added attempts, including failures. Update `publishedRunCount` and `publishedRunsSha` together in the audit script. Run `node --test tests/runtime/archive.test.ts` to check the pins against synchronized evidence in memory.

`integrity` describes consistency against the checkout and its embedded digests. It cannot authenticate the origin of an entire replacement checkout, prove a live sandbox still enforces policy or establish who approved a request. Retain trusted release hashes independently.
