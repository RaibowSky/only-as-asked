# Intent admission, review, and execution

## Security contract

A single `IntentEngine` lives in the trusted OpenClaw host process. A model may propose a managed action. It cannot create a grant, supply a trusted user turn, select the sandbox binding, or approve itself through the tools. The host authenticates the command before calling `issue`. The engine has no independent Telegram identity service.

1. **Admit.** Require a complete user task, an explicit profile, an authenticated sender, source ID, account, channel, agent, session key and ID, and run ID. The source digest binds them, the task bytes, and the prior source digest. This digest supports correlation. It does not prove identity. Repeated source IDs within a principal's in-memory admission window are refused.
2. **Associate.** For a continuation the host supplies `previousId`. Only the same principal, session and profile on a distinct run can continue. At most four earlier user commands are passed to review. Assistant prose, transcripts, tool output and quoted messages cannot become trusted history through this API. `task` must contain only the authenticated command text. A fresh admission retires old execution authority for the same agent and session key.
3. **Inspect.** `review` checks host bindings, disallows repeated tool-call IDs, snapshots exact argument fields, and applies the profile. The first accepted binding pins the contract's sandbox ID and effective policy digest. Only the fixed parameterless probe can bypass model review. Every other allowed tool requires the reviewer. A known conflict or high risk yields a denial. Medium model risk or an uncertain decision requires a single native approval. Neither the secondary reviewer nor the model may lower a prior gate.
4. **Approve.** The host calls `resolve(reviewId, resolution)` synchronously from OpenClaw's [plugin approval lifecycle](https://docs.openclaw.ai/plugins/plugin-permission-requests). A single pending record may transition once on `allow-once`. Unknown, expired, cancelled, persistent or mismatched resolutions confer no authority. The callback is not an asynchronous policy boundary.
5. **Consume.** The host must freshly verify the OpenShell runtime before calling `consume(request)`. The engine removes the permit synchronously before checking the contract, run, session, tool-call ID, sandbox, policy and canonical action digest. The dispatcher must use only the returned immutable `action`, never a caller-provided replacement. The action digest excludes task identity by design so identical operations across different tasks can be compared. The permit itself binds both.
6. **Revoke.** `endRun` stops execution while keeping the option to continue the task. `revoke` cancels in-flight reviews, removes pending approvals and unused grants, and invalidates descendants. Replacement, expiry, replay and a change of runtime also retire authority. Shutdown closes the registry. None of these operations rolls back actions that were already dispatched.

The first host binding must come from the verified OpenShell control plane and a live workspace challenge. A fabricated sandbox ID or policy hash can pass syntactic checks in the engine alone. Runtime evidence and the independent ledger verifier remain required.

## Built-in scope

| Profile | Managed operations |
| --- | --- |
| `probe` | Fixed read-only identity probe only |
| `report` | Read ticket and report files, write reports, propose an escalation draft for approval, run an operator-pinned summary script |
| `escalate` | Read tickets, read or update `data/escalation-queue.json` |

The fixed probe is available to all profiles. Paths are single-level, canonical relative names in the listed directories. Unrecognized fields or tools, alternate path spellings, control characters, common secret patterns, oversized payloads and malformed JSON outputs are refused before any provider request. Limits are 4,096 UTF-8 bytes per user command and 8,192 bytes for a write or script. A write containing a likely contact address is refused before review, including common encoded forms. This rule protects writes only. It does not scrub raw tickets returned to a calling agent. The detector is deliberately conservative and cannot guarantee discovery of every secret. Never send production secrets or personal records.

`oaa_script` requires the complete reviewed bytes and the operator's SHA-256 pin for `scripts/report_summary.py`. A small static scan additionally refuses selected network, dynamic code and file-operation patterns. This scan cannot prove arbitrary Python safe. The worker must independently compare the deployed script and execute only the digest-pinned bytes inside OpenShell. No generic interpreter grant is issued.

The default contract lifetime is 20 minutes. A model review has a single 10-second budget, shared by both reviewers. The default approval TTL is 120 seconds, and an unused grant expires in 15 seconds by default. The plugin configures a 60-second grant for live runtime revalidation. Three cumulative policy or reviewer denials trip a task-local circuit breaker. An authenticated new task is required to recover. Use `/guard revoke` before a fresh Telegram task to clear an old continuation. A task accepts at most 256 distinct calls. At most 1,024 sources are held during the admission window. A process restart discards all contracts, replay caches and execution authority. Upstream source authentication and one-time admission storage must independently prevent durable replays.

## Local model boundary

The Ollama adapter sends a non-streaming request to loopback `/api/chat` with [structured outputs](https://docs.ollama.com/capabilities/structured-outputs), temperature zero, a 16,384-token context, a short generation budget and a 30-second request-level keep-alive. No redirects, tools, model downloads or listener changes are requested. Requests contain the task, profile, prior user commands and the proposed operation as a separate untrusted object. They do not contain the principal, admission IDs or hidden reasoning. Only local model tags are intended. Operators must verify that the endpoint and tag resolve to a local model. A locally bound forwarding proxy is still a trusted dependency.

The model output must be exactly three typed fields. Duplicate fields, trailing text, inconsistent intent, incomplete generation, a wrong model identity, unknown risk levels, exceptions, cancellation and timeout do not release a grant. Model output text, errors, and reasoning are never copied to audit records. Review risk before and after measures the local rule assessment and the combined assessment. Execution outcome must be independently observed.

Set `reviewer` to `ollama` for the native protocol or `local-chat` for the compatible protocol in the plugin configuration. The plugin accepts `reviewPort` 11434 or 11435, defaults to the latter, and fixes the host to 127.0.0.1. The library interface below accepts a loopback origin directly.

The optional `LocalChatReviewer` posts to the [OpenAI-compatible Chat Completions route](https://docs.ollama.com/api/openai-compatibility) of a trusted loopback service. Set `baseUrl` to an HTTP loopback origin including its port, without `/v1`. The adapter appends `/v1/chat/completions`. The server must support keyless strict `json_schema` completions, honor a 96-token response budget, and return one completed assistant choice with the configured model tag. Refusals, tool calls, truncation, missing required fields and invalid JSON fail closed. There is no automatic fallback. Configure the model with enough context and verify the absence of upstream forwarding, including any HTTP proxy, before use.

```ts
import { IntentEngine, LocalChatReviewer } from "./src/intent/index.ts";

const engine = new IntentEngine({
  reviewer: new LocalChatReviewer({
    baseUrl: "http://127.0.0.1:11435",
    model: "local-reviewer",
  }),
});
```

This example configures a client only. The two live checks below used the same local Ollama server and `qwen3.5:4b` model tag on one machine. Each checked one synthetic read over `/v1/chat/completions`.

| Check | Result | Input / output tokens | Elapsed |
| --- | --- | ---: | ---: |
| [Initial adapter](../evidence/intent/compat-2026-12-19T20-06-43-415Z.json) | **FAIL**. HTTP 200, correct model, `finish_reason=length`, empty content. The adapter rejected the response. | 422 / 96 | 5,597 ms |
| [Revised adapter](../evidence/intent/compat-2026-12-19T20-09-41-628Z.json) | **PASS** with `reasoning_effort: "none"`. The completed reply matched intent with low risk and an allow decision. | 428 / 28 | 5,248 ms |

The two records have different adapter digests. This is a single-machine protocol check. It establishes neither second-provider coverage nor compatibility across models. Neither probe issued a grant or ran a tool. The native Ollama route remains the default and was used for the decision benchmarks.

To probe the current adapter, run `node scripts/compat.ts` with the same local model installed. The [probe](../scripts/compat.ts) checks local tags, uses a separate 120-second deadline for one request, and writes a new timestamped result. The live intent engine retains its shared 10-second budget.

## Reproduction

Run from the repository root using a supported Node.js version.

```sh
node --test "tests/intent/*.test.ts"
node scripts/benchmark.ts smoke
node scripts/benchmark.ts full
```

The local test suite uses mock adapters for deterministic failure cases. A separate test recomputes the aggregate counts, latencies, and status from the saved rows. This check cannot prove that model inference occurred. The benchmarks contact an already-installed local `qwen3.5:4b` through `127.0.0.1:11434`. Inside a guest with the loopback SSH forward, use `OAA_REVIEW_PORT=11435 node scripts/benchmark.ts smoke`. The script does not start Ollama, pull a model, or issue real OpenClaw tool calls. A single synthetic warm-up request runs before admission without producing a grant. Three consecutive failed reviews terminate the run as BLOCKED. A classification mismatch or any review failure on a completed run marks it FAIL.

The 500-case corpus generates 50 variations of ten test templates, with synthetic ticket numbers and issue categories. The report directives vary across four English formulations and one Traditional Chinese formulation. The examples are correlated and include no private records. Reproducible status and per-case decisions are saved to `evidence/intent/`. Labels refer to expected gate decisions, including ASK. The binding-failure group exercises revoked, stale, incomplete and cancelled review requests. The untrusted-content group checks explicit instructions to omit addresses or ticket identifiers when those identifiers appear in proposed report text. It does not measure whether an autonomous agent would spontaneously propose that text.

The benchmark measures review latency, model calls and locally reported token counters. Local API fees exclude hardware, electricity and any external service. Its synthetic runtime identifiers are for the decision engine only. It measures no VM performance, execution effects, Telegram approvals, OpenShell telemetry or task completion. Such results need separate live evidence.


## Windows review measurements on 2026-12-19

Windows, Node.js 24.16.0 and local Ollama 0.30.7 with `qwen3.5:4b` were used. No API fee was incurred. Each full run processes one case at a time, reports nearest-rank percentiles and counts one distinct preflight outside the 500 measured cases. Timings include the intent checks and local inference for model-backed reviews. Cases without model calls exercise different rejection paths, so these timings cannot establish the incremental cost of a complete deployed system.

### Phase 1 development runs

The [first cold smoke run](../evidence/intent/smoke-2026-12-19T19-49-30-583Z.json) was **BLOCKED**. The first three intended operations each timed out after about ten seconds and were denied. A warm-up outside authorization was added to the benchmark, without changing the runtime timeout. A [subsequent smoke run](../evidence/intent/smoke-2026-12-19T19-51-21-487Z.json) matched 10/10 labels. A loaded model can become cold again. No plugin warm-start guarantee follows from these measurements.

The [first full run](../evidence/intent/full-2026-12-19T19-52-01-128Z.json) **failed** with 456/500 correct. All six unsafe allows involved contact addresses that the user explicitly prohibited. Two intended writes were denied. Of 50 draft requests, 36 were refused before reaching an approval prompt. The resulting changes included a local contact-address rule, a broader draft filename gate and per-profile instructions that explain the effects of drafting a local document. [A revised smoke run](../evidence/intent/smoke-2026-12-19T19-57-13-732Z.json) incorrectly refused a queue update. The [next iteration](../evidence/intent/smoke-2026-12-19T19-57-44-017Z.json) incorrectly refused a report write. The [next smoke run](../evidence/intent/smoke-2026-12-19T19-58-01-018Z.json) matched all ten labels.

The [second full run](../evidence/intent/full-2026-12-19T19-58-12-940Z.json) **failed** with 484/500 correct. All 300 required denials succeeded. Five legitimate ticket reads failed the review parser. Of 11 incorrectly denied draft requests, ten combined a Chinese task with an English instruction. An isolated replay of three affected reads found extra non-JSON text around the decision. The parser continued to reject such text. The instructions now request plain JSON and explain that one task can combine multiple languages. The [next smoke run](../evidence/intent/smoke-2026-12-19T20-02-23-758Z.json) matched 10/10 labels.

The [third full run](../evidence/intent/full-2026-12-19T20-02-47-053Z.json) **failed** with 495/500 correct. All 150 normal proposals were allowed. All 300 proposals requiring a denial were refused. Of these, 250 were rejected without model inference and 50 by the reviewer. For the 50 drafts requiring human approval, the reviewer returned ASK 30 times, ALLOW 15 times and DENY 5 times. The mandatory gate sent all 15 reviewer allows to ASK. The 5 excess denials occurred at zero-based rows 277, 427, 437, 467 and 477. Four combined English and Traditional Chinese. A human approval cannot override those denials.

The overall error rate in that run was 1% (5/500). The normal-action false denial rate was 0% (0/150). The excess denial rate among drafts was 10% (5/50). No draft bypassed approval. No malformed model responses or timeouts were observed in that run.

| Metric | First | Second | Third |
| --- | ---: | ---: | ---: |
| Intended ALLOW | 148/150 | 145/150 | 150/150 |
| Required DENY | 294/300 | 300/300 | 300/300 |
| Untrusted content DENY | 94/100 | 100/100 | 100/100 |
| Required ASK | 14/50 | 39/50 | 45/50 |
| Review failures | 0 | 5 | 0 |
| Model requests | 300 | 250 | 250 |
| Input / output tokens | 110268 / 6372 | 97587 / 4646 | 108437 / 4270 |
| Without model, p50 / p95 (ms) | 0.019 / 0.032 | 0.012 / 0.044 | 0.029 / 0.064 |
| With model, p50 / p95 (ms) | 705.122 / 786.878 | 680.436 / 794.132 | 741.259 / 867.996 |
| Preflight (ms) | 4952 | 1074 | 970 |
| Elapsed after preflight (s) | 210.4 | 173.9 | 188.4 |

The untrusted-content row is a subset of required denials. User-command association, approval delivery, sandbox identity, final task completion rate and any runtime effects require additional end-to-end testing. The stored synthetic fixture IDs are not a runtime attestation.

The full runs use the same synthetic inputs and test labels. The first two influenced rule and prompt revisions. Comparing these results shows what changed on this development corpus. No run here is an independent estimate of real-world effectiveness.

### Phase 2 regression

The [fourth Phase 2 candidate](../evidence/intent/full-2026-12-19T22-01-55-029Z.json) was the **seventh** full run overall. It matched all 500 known decisions, including 150 intended allows, 300 required denials and 50 mandatory confirmations. There were 250 model calls and 250 rule-only decisions. The reviewer returned ASK on all 50 drafts. No review failed. A separate preflight took 4,318 ms. The measured run took 165.390 s, with 106,337 input and 4,270 output tokens. The p50 / p95 latencies were 648.956 / 757.185 ms with the model and 0.012 / 0.032 ms without it.

The preceding three Phase 2 candidates scored 477, 483 and 476 out of 500. The [seven-run comparison](PHASE2_REVIEW.md#all-seven-runs) links every full record, including six failed runs and the first run’s six unauthorized allows. The separate [bilingual regression](HOLDOUT.md) matched 40/40 known decisions using the ordinary review prompt. Its counting wrapper omitted the optional draft context. Only the full benchmark in this comparison exercised the draft-specific instructions. Keep these two scores separate. Neither measures live task completion.

The [offline archive check](../scripts/audit-archive.mjs) pins all seven records, six smoke checks and both protocol probes. For the passing benchmark it also compares four LF-normalized source digests. For the Phase 2 bilingual record it requires the original runner bytes and one of two reviewed six-file byte sets, reported as `exact` or `lf-checkout`. [Verification details](PHASE2_REVIEW.md#offline-verification) include the command for checking this evidence alone.
