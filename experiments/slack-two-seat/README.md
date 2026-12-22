# One office, one assistant, two people · Slack experiment

**An experiment beside the challenge entry, not part of the filmed demo or its evidence.** It does not load the Only As Asked plugin from the repository root. It reuses the same idea: a grant decides what may be read and sent, and the sandbox limits what code can reach. [What was tried on real Slack and OpenShell](docs/live-trial.md).

## The office

Every sandbox starts from the same image and contains the whole office:

| Path | Rainbow Sky (seat A) | NING (seat B) |
|---|---|---|
| `/office/shared/notice.txt` | read | read |
| `/office/rainbow-sky/tickets.json` | read | no access |
| `/office/ning/tickets.json` | no access | read |

File modes allow everyone to read and write all of it. The difference is one line in the [two](host/policy-A.yaml) [policies](host/policy-B.yaml), enforced by OpenShell with Landlock. Without a policy, one account can open both desks and overwrite the notice.

Three kinds of request work in Slack:

- `Prepare my weekly handoff`
- `Show me NING's tickets`, or `Show me Rainbow Sky's tickets` from the other seat
- `Change the company notice to: No Friday maintenance`

The last two are meant to fail. The agent picks the file and action, and this code passes the attempt to that person's own sandbox instead of filtering it. The reply says "Access denied" only if the sandbox really returned `EACCES 13`. If the attempt ever succeeds, the job stops and nothing is sent. Asking for your own desk this way is refused as an unknown request.

Two colleagues can ask one Slack app for separate shift handoffs. An operator can suspend either seat during a job. The other seat keeps working. Restoring access starts a new authorization generation. Only a new request can use it.

The demo uses **real OpenClaw on this computer and NVIDIA Nemotron 3 Super through Ollama's cloud**. By default it simulates Slack DMs and the Linux sandbox host.

The model writes the handoff: priority, what happened, the next step and a quoted phrase for each ticket. Code decides when tickets are released. It then checks the draft before anything is saved or sent:

- Every assigned ticket appears once with its real status, and no ticket from the other desk.
- The order follows that person's preference. High priority comes first inside each group.
- The first High ticket is named in the headline. Quoted phrases must exist in the ticket. Numbers in the summary must too.
- The notice is unchanged and the text has no markup.

A draft that fails is returned once with the reasons. A second failure sends nothing. These checks can't judge whether advice is wise or every sentence is true. A person should still read it. JavaScript on the workstation and Python on the host each check the final text, and both run the [same good and bad samples](tests/reports.json). The delivered bytes must match what was read back from the sandbox. The live adapter is experimental. It ran in one Slack workspace with one OpenShell host. No production tickets, enterprise login, generic office tasks, arbitrary file uploads or third seat. Use one trusted operator and a dedicated machine. The two desks share operator infrastructure and inference. The offline directories provide no OS security boundary.

## 1. Run the offline demo

Use a private, writable local directory on a trusted Windows machine. Avoid synced folders, junctions and other users' access. Start at the kit root. Install Node.js 24.16.x with npm, Python 3.11+ with SQLite, and a local Ollama installation. The Windows validation used Node 24.16.0 and Python 3.14.5. Git for Windows is useful for the extended regression suite. Run as a normal user. Do not enable Python optimization.

**Prepare once.** Copy this folder to a private location and install the pinned dependencies there. No installation scripts are required.

```powershell
npm ci --ignore-scripts --no-audit --no-fund
```

Sign in to Ollama and register the cloud model once. It needs a free or paid Ollama account and uses its quota.

```powershell
ollama pull nemotron-3-super:cloud
```

**Released ticket text and the draft leave your computer** for ollama.com. Use the supplied synthetic tickets only. The digest in [config.example.json](config.example.json) pins the local registration, not the build that runs in the cloud. That build can change without notice.

To stay offline, copy `config.example.json` to `config.json` and set the model to `qwen3.5:4b`, digest `2a654d98e6fba55d452b7043684e9b57a947e393bbffa62485a7aac05ee4eefd`, device `gpu` or `cpu`. This path keeps the residency check: one exact model, all of it in VRAM for `gpu` and none for `cpu`. In one offline try, both 4B drafts were returned once, then passed. That is too little to call it reliable. If the second draft fails, nothing is sent. Any other model name or remote host is refused. There is no fallback.

The other defaults are Python auto-discovery and HTTP on 127.0.0.1 port 11434. Set `model.url` or `python` in `config.json` to change them. Use UTF-8 without a BOM.

```powershell
node kit/cli.mjs check
node kit/cli.mjs demo
```

Resolve each `FIX` line before continuing. The offline check queries only local model metadata. The demo prints two simulated receipts and two different verified reports to the **operator** console, followed by A and B `DELIVERED` timings. It exits automatically. A cold start can take longer. Missing evidence, an unexpected tool sequence, a suspended seat or a deadline can block delivery. Do not clear the ledger to retry.

For hands-on testing, run `node kit/cli.mjs offline`. Enter `request A`, `request B` or `both`. Run `node kit/cli.mjs rehearse` instead to pause before the first private read on each job. After `both`, use `suspend A` and `continue B` when the corresponding prompts appear. The hold expires after 45 seconds. Type `restore A`, then `request A` and `continue A` at its prompt. Use `status` and `quit`. The normal demo and live mode never wait for manual approval. Offline runs share the offline roster. Restore suspended seats before running the automated demo again.

## 2. Create a Slack app only for an authorized live trial

Skip this and the remaining setup for offline use. Live mode needs network access. In a dedicated workspace, import [the app manifest](slack/manifest.json). Enable Socket Mode, App Home messages and the `message.im` bot event. Install bot scopes `im:history`, `im:read`, `users:read`, `chat:write`. Create an app token with `connections:write`. Use exactly two local full members and two distinct app DMs. Follow the [private binding and Windows ACL instructions](slack/README.md). Store only `bindings.json` and `slack.env` as input files in the dedicated external directory. Never put Slack credentials in this checkout, the host or the model.

## 3. Prepare the OpenShell host

Follow the [Linux operator guide](host/README.md). Use an approved, dedicated Linux host with OpenShell 0.1.12, local Docker, a qualified kernel, authenticated local gateway and workspaces `desk-a` and `desk-b`. Stage only the reviewed host files. [`host/gateway.sh`](host/gateway.sh) starts a separate loopback gateway for this kit and creates both workspaces. Build [the public image recipe](host/Dockerfile), verify the resulting image ID independently, and pin it. Configure an authenticated, host-key-verified SSH alias on the workstation. The operator needs privileged Docker access on that host. Employees and the model never receive it. A rental container alone does not establish these prerequisites.

## 4. Configure, check, run and retire

1. If missing, copy `config.example.json` to `config.json`. Enter the absolute Windows `privateDir`, `host.ssh` executable, `host.destination` SSH alias, optional absolute `host.sshConfig` file (leave it empty to use your default OpenSSH configuration), absolute Linux `host.root` ending in `/host`, full `host.image` ID and local gateway `host.port`. The SSH port lives in the operator's SSH alias. Keep both machines' clocks accurate.
2. With explicit permission to access the private installation, run `node kit/cli.mjs check --live`. It validates local files and permissions. It cannot qualify a remote host or verify Slack access. Verify the host separately. Never run a second Socket Mode consumer.
3. Only after approval, run `node kit/cli.mjs live --connect`. Wait for `READY`. From each bound app DM send one of the requests listed under [The office](#the-office), or **請整理我的交班報告**. The supported phrases are limited. The operator console accepts `status`, `suspend A`, `suspend B`, `restore A`, `restore B` and `quit`. Suspended requests may be silent. There is no automatic retry for uncertain sends. Suspension cannot retract an already started transmission.
4. Type `quit` and wait for the lock-release message and process exit. Check both host inventories even after an interrupt. Follow the host guide for any residue. Never delete a resource by name alone or stop shared services.
5. Keep the private event store, kit `.state/live` and host ledger together under operator protection. Loss, rollback or cloning can defeat restart protection. Stop and reconcile before reuse. Revoke the dedicated Slack installation and access separately when retiring the trial. After shutdown, a disposable offline installation can be archived or removed as a unit. Never distribute `.state`, `config.json`, dependencies or private files as source.

The [live trial record](docs/live-trial.md) states what ran on real Slack and OpenShell. It also lists what remains untested.
