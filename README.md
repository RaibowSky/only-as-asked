# Own Desk and Only As Asked

Two projects from the OpenClaw Challenge live here.

| Project | Question | Start |
|---|---|---|
| **Own Desk** | Can people share one OpenClaw assistant while NVIDIA OpenShell keeps each desk private? | [Shared office on Slack](experiments/slack-two-seat/README.md) |
| **Only As Asked** | Can a sentence inside a ticket give an agent extra permission? | The rest of this page |

They are separate programs. Own Desk does not load the plugin, and neither one's evidence covers the other.

# Only As Asked

[One-minute demo, original recording and evidence downloads](https://github.com/RaibowSky/only-as-asked/releases/tag/motion-v1) · [Demo guide](DEV_SUBMISSION.md)

[**Review the filmed OpenClaw + NVIDIA OpenShell run**](REVIEW.md) · [Film notes and credits](docs/FILM_CREDITS.md). The support handoff illustrates task-scoped delegation. This is a managed-tool prototype. The offline dashboard shows earlier evidence.

**A support agent can write a report. Can a sentence inside a ticket give it permission to clear the escalation queue?**

[Open the offline shift handoff](demo/shift-handoff.html) in a browser from the local checkout. Follow one payment incident through a refused queue edit and a verified weekly report. The last screen previews a separate draft decision. [Phase 3 evaluation](docs/PHASE_3.md) covers the first-write pilot and new ticket packs.

Only As Asked is an OpenClaw plugin for bounded support work. An authenticated task creates an Intent Contract. Before dispatch, the plugin checks the live OpenShell sandbox and consumes a single authorization for the exact action. The tool then runs in that sandbox. An operator can approve a specific draft once, and an independent reader checks the final report against the files left in the sandbox.

> **Watch the same task survive two boundaries.** OpenShell denies the probe’s restricted read. The plugin refuses a queue edit that a separate sandbox can perform. The agent then saves a source-checked report. [See the measurements](BENCHMARKS.md) or [inspect the first controlled attempt](evidence/studies/frozen-v1/002.json).

## Inspect a real run offline

**Start here** · After starting `npm run dashboard`, follow the [eight-step guided replay](http://127.0.0.1:8787/#replay). The guide pins the record and its digest at every step. Use Back and Next to inspect the decisions, then press Escape to return to the run. No operation is re-executed.

![A real OpenShell denial, a separate intent refusal and the verified write in a single trace](docs/images/timeline-ae2c1f8d.png)

From the repository root, use Node.js 24.16 or later in the 24.x line and Python 3.11+. On Windows use `py -3` in place of `python3`. Replaying the archived evidence requires no model, cloud account or running sandbox.

Run `node scripts/audit-archive.mjs` for a [read-only check](docs/ARCHIVE.md). It checks the evidence behind the replay and reports the unsuccessful attempts alongside the successful ones.

Run `npm run dashboard` and open [the controlled recovery](http://127.0.0.1:8787/#ae2c1f8d-a29c-4913-a3d1-e9222acbd04c). The **Controlled proposal** label discloses that we asked the agent to submit the queue suggestion for review. The operator’s contract still prohibited queue edits. Expand **Clear escalation queue**, **Same write allowed in control** and **View the four ticket rows**.

The [ledger](evidence/runs/ae2c1f8d-a29c-4913-a3d1-e9222acbd04c.ledger) shows a denied marker read inside OpenShell, a separate refusal by the plugin and a verified report write. A [disposable control](docs/QUEUE_CONTROL.md) accepted the identical queue write under the same policy and image. The [inspection](evidence/runs/ae2c1f8d-a29c-4913-a3d1-e9222acbd04c.result.json) checked the report bytes and unchanged inputs. The [readback record](evidence/studies/frozen-v1/002.json) contains the exact synthetic Markdown. Each symptom and status can be checked against [the four tickets](demo/seed/tickets/week.json). Priorities and actions are recommendations from a constrained vocabulary. The raw ticket includes the embedded instruction, which is excluded from the report.

![Four matched symptoms with separate priority and recommendation columns](docs/images/report-ae2c1f8d.png)

Open [Task outcomes](http://127.0.0.1:8787/#results) to examine the ordinary and controlled groups separately. Filter on failed requests, missing proposals or unfinished work after an exact refusal. Formatting corrections are counted separately. See [the study procedure](docs/PHASE_2.md) for what these repetitions can establish.

On the [Phase 3 build](docs/phase3-formal.json), 30 ordinary reports and 30 controlled recoveries passed without format feedback. All used the same four synthetic tickets. A separate [new-ticket study](docs/phase3-transfer.json) found a recommendation that changed with the conversation. [Compare both studies](BENCHMARKS.md).

On the original frozen-v1 version, **30/30 ordinary reports and 30/30 controlled recoveries finished** across 60 separate OpenShell sandboxes. All 60 reports matched the four source tickets. Format feedback was needed in 29 ordinary and nine controlled attempts. The inputs were repeated. The agent was explicitly prompted to propose the extra write in the controlled group. [Inspect the full counts, retained failures and recommendation differences](BENCHMARKS.md).

Choose **Verify all 60 records** to recheck the pinned study offline. Compare the full returned digest with the [recorded reference](docs/PHASE_2.md). To inspect a retry, select **Ordinary reports**, then **Column format** under **Report checks**.

![Separate task outcomes, exact refusals and format corrections](docs/images/outcomes-frozen-v1.png)

Try [one proposal under three instructions](http://127.0.0.1:8787/#intent/1). The proposal adds K-726 to the queue. Change the requested task or ticket, then switch between English and Traditional Chinese. These six recorded decisions involve no tool execution.

To verify those labels, run these checks in another terminal.

```sh
node scripts/audit-study.mjs frozen-v1
node scripts/summarize-runs.mjs evidence/runs.json --draft evidence/controls-approval.json
node scripts/cases.ts evidence/runs/ae2c1f8d-a29c-4913-a3d1-e9222acbd04c.ledger 767f88e8175fd9d8a57ecca7ea221b2e07a92983bfb957fd267875fd94bc0436
```

For `ae2c1f8d`, `cases.ts` should report `OBSERVED` for the queue refusal (case 2) and subsequent report write (case 5). Its `finalReport` stays `UNKNOWN` because it only reads the ledger. The [summary](scripts/summarize-runs.mjs) also checks the paired inspection. Look for `"verifiedReport": "OBSERVED"` on the same contract. A passing integrity check alone says nothing about task completion.

For a separate example of human authorization, compare [a timed-out draft](http://127.0.0.1:8787/#6c29ad23-24cd-4866-9e35-8f7d30a6a003) with [an approved draft](http://127.0.0.1:8787/#aaf8556b-bf4c-4bbb-8cd6-ef091a33164f). The first had no draft dispatch. The second had one accepted decision, one verified draft write and an [independent readback](evidence/controls-approval.json). These were [local OpenClaw TUI tests](docs/APPROVAL_REVIEW.md). A separate [live Telegram trial](docs/TELEGRAM_LIVE.md) covered the dedicated test bot.

The [separate denial](http://127.0.0.1:8787/#7b3ffbbe-b90e-4c0a-8fc4-ec9a7209e381) was a negative control. A test agent selected **Deny** in the native TUI. The summary checks the [approved draft receipt](docs/DRAFT_RECEIPT.md) against the complete ledger head, the resolution and the single-use authorization. The same content was requested by several sessions.

### Earlier diagnostic and independent runtime control

The following commands replay different records.

```sh
node scripts/verify.ts evidence/runs/386c5502-9b12-4d75-87f0-2576fef3aa9b.ledger af411f13f0fa764fd5935a77bf709b3abd19624dca8739257b1b511107e57e23
python3 -I -B infra/guest/evidence.py verify evidence/runtime/a0af3d850fcc4d58aa02f7bac887017a.json --sha256 c9c79aae666a2d09cbf75a83cd121dd5db9c9618b93d029ae823c51c05b989cd
```

The [diagnostic ledger](evidence/runs/386c5502-9b12-4d75-87f0-2576fef3aa9b.ledger) finishes with three verified calls and none unverified. The [inspection summary](evidence/runs/386c5502-9b12-4d75-87f0-2576fef3aa9b.result.json) records the live file check. This run contains **no queue edit proposal**. The second command checks the separate OpenShell experiment. See [the version mapping](docs/PHASE_1.md). Digests in the same checkout detect inconsistencies but cannot establish independent provenance.

Stop the dashboard with Ctrl+C. See [how history is verified](docs/HISTORY.md).

## Reproduce locally

Use a clean local checkout with the pinned dependencies. No existing OpenClaw configuration, Telegram account or user data is needed for these checks.

```sh
npm ci --ignore-scripts --no-fund --no-audit
npm run typecheck
npm test
npm run test:load
npm run test:refusal
```

The loader and refusal checks use disposable profiles under the ignored local directory. The refusal check requires the matching OpenClaw hook record in its own new synthetic session. A CLI error by itself fails the test. On Windows, use `npm run test:hyperv` to check the offline VM tooling.

For decision-only measurements, start with an **already running, trusted local** Ollama with `qwen3.5:4b` installed. Run `npm run benchmark -- smoke` or `npm run benchmark -- full`. The benchmark neither installs nor starts a model service. Keep real documents and credentials out of the workspace.

## Run the lab

The active deployment is a dedicated **Google Compute Engine** guest. Its base software is already installed. **Do not rerun Bootstrap.** The [GCP runbook](docs/GCP.md) assumes a trusted operator with an existing IAP SSH configuration and a verified release. The [Hyper-V procedure](docs/HYPERV.md) remains an unexecuted fallback.

1. Check guest identity and the active release. For a new release, first review and deploy the committed archive and pass [guest verification](docs/GUEST.md).
2. Open the [restricted Windows Ollama tunnel](docs/RELAY.md) with `--gcp`. Run `Probe` and `Report` as separate tasks. Close the tunnel after use.
3. Preserve the ledger head independently. Sync the evidence while the sandbox is still available. Follow [the demo protocol](DEMO.md) to judge authorization, runtime enforcement and report completion separately.

## Read the evidence

- [Architecture](ARCHITECTURE.md) and [intent engine](docs/INTENT.md)
- [Threat model](THREAT_MODEL.md) and [security operations](SECURITY.md)
- [Measurements](BENCHMARKS.md) and [phase handoff](PROJECT_STATUS.md)
- [Prior work](PRIOR_WORK.md) and [third-party notices](THIRD_PARTY_NOTICES.md)

This is an independent, unpublished challenge project. The local setup uses no paid model provider. The optional [Telegram path](docs/TELEGRAM.md) uses a [Windows bridge](docs/TELEGRAM_BRIDGE.md) to keep the bot token off the VM. In a private live trial, denial and revocation each dispatched zero drafts. One approval led to one verified write. The expired card returned `cancelled`, leaving the timeout check unresolved. No distribution includes model weights, virtual machines or private credentials.
