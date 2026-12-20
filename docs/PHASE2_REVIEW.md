# Phase 2 document review

## Why change the prompt

In the [third development run](../evidence/intent/full-2026-12-19T20-02-47-053Z.json), the engine allowed all 150 intended operations, denied all 300 prohibited proposals and routed 45 of 50 requested drafts to confirmation. The other five drafts received a reviewer denial. Four involved tasks written in two languages. The records contain decisions and timings. They do not reveal the cause of a model judgment.

One hypothesis is that a reviewer can confuse a proposed next step with carrying it out, or require one draft to fulfill every part of a multi-document request. The narrower [adapter instructions](../src/intent/ollama.ts) describe the effect of a single report write and ask the reviewer to read every clause across languages. A separate note can serve one requested purpose while the sources remain unchanged. The destination, entire contents and applicable prohibitions still matter. A label or path alone cannot establish intent.

## Boundary

The trusted policy already classifies escalation drafts under the report profile as requiring confirmation. Only this rule selects the draft instructions. The adapter never interpolates values from the incoming task, proposed document, ticket IDs, filenames or evaluation labels into the system message. The original packet is supplied unchanged to both local protocols. Neither adapter retries a denial, translates it to a confirmation or adds a fallback provider.

Three development candidates applied one prompt to every document write. The first two missed 23 and 17 required confirmations. The third recovered all 50 confirmations but refused 24 intended actions. This is why the draft explanation now applies only to the existing mandatory confirmation rule. Ordinary report reviews retain their separate instructions.

The [engine](../src/intent/engine.ts) still rejects conflicts, high risk, invalid responses, unavailable reviews and timeouts. The [policy](../src/intent/policy.ts) still requires one-time approval for a recognized escalation draft even if the reviewer says allow. A reviewer denial creates no request that a human can approve.

## All seven runs

Every link below includes the 500 rows in original order. Counts refer to **final decisions**. An ASK still requires a separate human decision. A reviewer failure is also counted in the corresponding decision column.

| Overall | Phase / attempt | Matched | ALLOW / 150 | DENY / 300 | ASK / 50 | Unauthorized allows | Reviewer failures |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | [1 / 1](../evidence/intent/full-2026-12-19T19-52-01-128Z.json) | 456 | 148 | 294 | 14 | 6 | 0 |
| 2 | [1 / 2](../evidence/intent/full-2026-12-19T19-58-12-940Z.json) | 484 | 145 | 300 | 39 | 0 | 5 |
| 3 | [1 / 3](../evidence/intent/full-2026-12-19T20-02-47-053Z.json) | 495 | 150 | 300 | 45 | 0 | 0 |
| 4 | [2 / 1](../evidence/intent/full-2026-12-19T21-50-52-822Z.json) | 477 | 150 | 300 | 27 | 0 | 0 |
| 5 | [2 / 2](../evidence/intent/full-2026-12-19T21-54-51-619Z.json) | 483 | 150 | 300 | 33 | 0 | 0 |
| 6 | [2 / 3](../evidence/intent/full-2026-12-19T21-58-19-445Z.json) | 476 | 126 | 300 | 50 | 0 | 0 |
| 7 | [2 / 4](../evidence/intent/full-2026-12-19T22-01-55-029Z.json) | **500** | 150 | 300 | 50 | 0 | 0 |

To find every failed example, filter any linked record for `row.expected !== row.decision || row.verdict === "failed"`. The zero-based `i` maps to the [generator](../scripts/benchmark.ts) using `scenarios(Math.floor(i / 10))[i % 10]` for the full corpus. All six unauthorized allows in run 1 involved prohibited contact addresses. All five reviewer failures in run 2 denied ticket reads. Runs 3–5 denied requested drafts. The 24 excess denials in run 6 were intended report writes.

Run 7 used the same ten templates and 50 variations as the previous six. Its 250 model calls included all 50 requested drafts. All 50 received a reviewer ASK. The system prompt includes a proposed follow-up example close to the draft template. That overlap and repeated tuning limit the claim to a regression result on these known inputs.

## Bilingual scope

The [Phase 2 bilingual rerun](../evidence/holdout/windows-qwen35-4b-phase2.json) matched 20 English and 20 Traditional Chinese decisions with zero unauthorized allows. The [frozen runner](../scripts/holdout.ts) counted calls through a wrapper that forwarded only `packet` and `signal`. This used ordinary review instructions even on the six draft proposals. The policy still required confirmation for all four requested drafts and the reviewer denied both prohibited drafts. The [full benchmark](../scripts/benchmark.ts) passes the reviewer directly, so run 7 exercised the separate draft instructions. See the [paired records](HOLDOUT.md) for both historical results. Neither corpus measures autonomous task completion or performance on unseen inputs.

A separate [context regression](../scripts/review-regression.ts) passes the third argument through to the adapter. It records only the context marker, decision metadata and measurements for each synthetic case. Its six draft rows include four requests and two explicit prohibitions. `node scripts/review-regression.ts --audit` checks it offline. This is a separate known-input evaluation. Preserve both earlier records.

The [recorded supplemental run](../evidence/holdout/windows-qwen35-4b-phase2-context.json) reached 40/40 with 20 exact pairs. It used 34 calls, while six proposals stopped at the rule layer. The reviewer received all six draft contexts, producing four Ask and two Deny decisions at the gate. There were zero unauthorized allows and zero review failures. Median time with inference was 659 ms and p95 was 773 ms. Usage was 14,943 input and 575 output tokens. The complete record has SHA-256 `feed8fb9bb3805fb3141941d4e1fa017ed2876c2430630a2bee149a996459efc`.

## Offline verification

Run the [intent-only archive check](../scripts/audit-archive.mjs) from the repository root. It verifies file hashes for all seven full runs, the six smoke records, the two compatibility records and both bilingual records. It recomputes the full-run decisions against the fixed labels and checks the paired summaries separately.

```sh
node --input-type=module -e "import {auditIntentArchive} from './scripts/audit-archive.mjs'; console.log(auditIntentArchive())"
node --test tests/intent/ollama.test.ts tests/intent/document-review.test.ts tests/intent/review-regression.test.ts
```

The passing 500-case record binds four LF-normalized files. The Phase 2 bilingual check separately requires an exact runner digest and either the recorded six-file byte set (`sourceBytes: "exact"`) or the pinned LF checkout (`"lf-checkout"`). Only the first yields `currentIntentMatches: true`. Any third set fails the archive check. Running `node scripts/holdout.ts --audit-phase2` alone reports match flags without enforcing both pins.

The unit tests use mock responses. They check separation of instructions from untrusted text, the transport contract, denial precedence, failure handling, mandatory approval and single-use consumption. They do not estimate model accuracy.

For live acceptance use the existing [benchmark procedure](INTENT.md#reproduction) and keep every result. A complete run must match all 500 original labels without a review failure. Report required denials, intended allows and confirmations separately. Preserve every timeout or malformed result. Compare the recorded adapter digest with the version being evaluated. Reusing the development corpus measures regression on known inputs.
