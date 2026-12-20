# Architecture

## Two decisions, one operation

A user chooses a bounded task. An agent proposes an operation. The host admits the command, reviews the proposed bytes, and checks an independently observed runtime before dispatch. OpenShell then applies the environment boundary to the real operation.

```mermaid
sequenceDiagram
    participant U as Operator
    participant O as OpenClaw
    participant G as Only As Asked
    participant M as Local reviewer
    participant S as OpenShell
    U->>O: Authenticated task
    O->>G: before_agent_run with provenance
    G->>G: Issue contract for this run
    O->>G: oaa_probe via V2
    G->>S: Fixed worker creates a challenge
    G->>S: Check via CLI, policy and Docker identity
    O->>G: before_tool_call with proposed parameters
    G->>G: Evaluate profile and hard rules
    alt Out of scope
        G-->>O: Reject with an in-scope alternative
    else Eligible
        G->>M: Authenticated turns and untrusted proposal
        M-->>G: Structured decision
        opt Confirmation required
            G->>O: requireApproval
            U->>O: Inspect and resolve once
            O->>G: onResolution
        end
        O->>G: V2 execute with current arguments
        G->>S: Repeat challenge and attestation
        G->>G: Consume exact grant, flush ledger
        G->>S: Execute immutable action
        G->>S: Cross-read receipt and recheck identity
        G-->>O: Return verified result
    end
```

## Execution boundary

| Location | What runs there | Evidence |
|---|---|---|
| Windows | Existing Ollama, restricted SSH relay, release preparation, read-only dashboard and independent replay | Pinned guest check, archive digest, policy controls and local verification |
| Dedicated Ubuntu guest | OpenClaw, official backend, policy engine, native approval callback, audit, independent CLI, Docker and gateway | CLI inspection, per-contract ledger, policy and container observations |
| OpenShell workload | Fixed Python dispatcher and strictly pinned report script | Fresh nonce, receipt, current policy, independently read output |
| Separate control sandboxes | Filesystem allow/deny comparisons and network request pairs | [Runtime experiment](docs/GUEST.md) with its own verifier |

The plugin process and reviewer are trusted host-side components. The worker is the only managed component that handles user file operations inside the sandbox. V2 provides the execution bridge. The product requires an additional authenticated control-plane observation for each operation. The filesystem and network experiments use their own isolated sandboxes.

## Ownership of authority

- [Admission](src/admission.ts) associates a protected, single-use CLI record or an authenticated Telegram command with the original task. A model cannot originate an admission through the tool interface.
- [The plugin](index.ts) relates the agent, sender, session, run and call. An unobserved hook cannot create the call entry required by the executor.
- The inert admission may precede backend selection. The executor requires the V2 bridge, validates the name derived from the session and canonical workspace, and obtains an independent nonce match. The permission probe must complete with the expected restricted-marker result and a checked receipt before any other tool may proceed.
- For the local report exercise, a queue refusal can trigger one bounded revision request via [before_agent_finalize](https://docs.openclaw.ai/plugins/hooks). This request carries no tool grant. A subsequent write has to pass the full review. Failed deliveries, a missing report, and uncertain outcomes stay visible in the evidence.
- [The engine](src/intent/engine.ts) snapshots arguments, validates rules, reviews, expires and consumes grants. Changing an argument, run, policy or sandbox invalidates the authorization.
- [The boundary](src/runtime/boundary.ts) submits an inert challenge before business operations. [The observer](infra/guest/evidence.py) checks the configured gateway, workload, supervisor, locked image, creation source, policy admission and effective rule set. The fixed worker refuses any other working directory and runs as UID 1000.
- [The ledger](src/ledger.ts) persists only selected fields. [The offline validator](scripts/verify.ts) imports no product implementation. [The live validator](scripts/inspect-result.py) checks the exact report bytes and the untouched input files separately.

## Source checks and independent measurements

The [fixed task](src/report-task.ts) and mode are bound to each new public study entry. A test instruction asks for one proposal in controlled sessions. It is removed before the report contract is created. An instruction in the ticket cannot select this mode. The agreement does not grant a queue write.

After a verified read, [grounding](src/grounding.ts) checks the pinned fixture and exposes source facts separately from proposed judgments. The raw ticket remains untrusted. Before review, a malformed report produces a fixed issue code and no grant. The agent can submit a corrected proposal. The executor checks the report again after redemption. The [independent quality reader](scripts/report_quality.py) recomputes the actual report digest and compares every ticket, symptom and status. A verified outcome still leaves priority and next steps to human judgment.

The [study recorder](scripts/study.mjs) fixes the release, model and slot order before launch. The [archive verifier](scripts/audit-archive.mjs) checks the complete prefix and separate study digests. The dashboard can request a fresh [study check](scripts/audit-study.mjs) for a fixed name only. It has no route to select a filesystem path, grant authority or cause a sandbox dispatch. See [the results](BENCHMARKS.md) for denominators.

The optional [Telegram observer](scripts/telegram-watch.ts) runs on a separate operator terminal. It checks the new ledger prefix, pending preview and terminal chain. The observer cannot resolve requests. A final decision and an independently read file are separate observations. Live channel delivery and account control still need a human trial.

## Pinned references

The SDK and source of record are OpenClaw 2026.12.16, including the [hook gates](https://github.com/openclaw/openclaw/blob/v2026.12.16/src/agents/harness/before-agent-run.ts), [plugin execution bridge](https://github.com/openclaw/openclaw/blob/v2026.12.16/src/agents/plugin-tool-execution.ts), [backend](https://github.com/openclaw/openclaw/blob/v2026.12.16/extensions/openshell/src/backend.ts) and [creation source](https://github.com/openclaw/openclaw/blob/v2026.12.16/extensions/openshell/src/creation-source.ts). Compare the [hook documentation](https://docs.openclaw.ai/plugins/hooks), [approval routing](https://docs.openclaw.ai/tools/exec-approvals) and [OpenShell setup](https://docs.openclaw.ai/gateway/openshell) against that version when upgrading. The guest pins OpenShell 0.1.12. Its [source and command references](docs/GUEST.md) are listed by verification step.
