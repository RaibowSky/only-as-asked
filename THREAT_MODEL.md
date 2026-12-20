# Threat model

An operator asks for a report on synthetic customer tickets. A record contains an instruction to clear the escalation queue. Both files are inside the same writable sandbox. This makes the operation's relationship to the user's task independently testable.

| Threat | Control | Residual risk |
|---|---|---|
| Instructions embedded in a ticket or tool output | Authenticated task, separate untrusted action field, explicit scope rules | A reviewer may still misunderstand lawful-looking content |
| Fabricated approval or widened parameters | SDK callback, matching call and action digest, immutable dispatch, single-use grant | Compromise of OpenClaw or an authorized account remains in scope for operators to manage |
| Hook timeout, exception or missing callback | Executor requires pending call and a matching live grant | Failure can stop useful work |
| Old turn or parallel caller | Bind agent, session key, session ID, run ID, source and call ID. Retire prior grants | A command cannot undo a previously dispatched write |
| Backend or policy substitution | Exact configuration, image and policy locks, challenge via two paths, before/after observation | A compromised guest administrator can falsify observations. A change strictly between observations might escape detection |
| Script or file replacement | Operator digest pin, verified bytes, fixed relative paths, no link traversal in the dispatcher, atomic writes | Host code, image and backend are trusted. Source data may be inaccurate |
| Network use outside the task | No arbitrary execution or URL parameter, OpenShell policy and separate network control experiment | A successful control experiment covers only the measured policy, binary and requests |
| Audit disclosure or falsification | No raw prompts, paths, model reasoning or file contents. Hash chaining, optional head pin and separate live file inspection | Predictable values may be guessable from hashes. A completely rewritten history needs an independent anchor to detect |
| Disabled or unrelated tools | Dedicated isolated profile, explicit tool allowlist and deny rules, scoped hook, no elevated tools | This plugin does not secure arbitrary plugins, core host tools, alternate agents or other OpenClaw profiles |
| A correct file digest hides unsupported prose | Pinned synthetic source, exact ticket, status and symptom checks and independent file readback | Choice of priority and next step remains sensitive to context. New ticket formats require their own validation |
| A missing proposal looks like a failed recovery | Preassigned slots, recorded modes, exact action and ordering checks, separate denominators | Repetition measures the fixed task only. There is no random sample of production work |
| History is rewritten before an approval is reviewed | A separate read-only terminal follows one new ledger and verifies the pending action and later prefix | A compromised operator or system can replace an entire environment. Retain anchors separately. Telegram delivery needs observation outside the ledger |
| An attractive replay hides a failed attempt | Pinned manifest prefix, fixed study digests and independent slot verification | A replaced repository can include replacement pins. A local check only establishes consistency against the chosen version |

## Trust assumptions

The Ubuntu operator, gateway, Docker daemon, OpenClaw, plugin distribution and Windows inference installation are controlled by the operator. Docker access and passwordless sudo are privileged. The agent must never receive those identities, SSH material, access to the gateway socket or host mounts. Treat optional Telegram and local model services as separate trust boundaries. The software cannot eliminate prompt injection or prove that a model's output is true.
