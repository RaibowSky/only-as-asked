# Trusted Linux host for the synthetic pilot

**Tried once on one real host.** See the [live trial record](../docs/live-trial.md). The offline demo needs none of this. The client and server contract tests use mocks. There is no SSH connection, Docker build, Slack delivery or OpenShell run in those tests. This guide is for a separately authorized operator.

## Trust and prerequisites

Use a dedicated Linux account and machine under your control. Keep the workstation, host account, gateway, Docker daemon, configuration, code and local ledgers in your trusted computing base. Docker control is highly privileged. Never expose it to Slack users, agents or sandbox workloads. Neither the manager commands nor shared credentials provide enterprise identity isolation. Use only the supplied synthetic tickets.

1. Have the operator install matching OpenShell **0.1.12** CLI, gateway, Docker driver and supervisor on a compatible Linux host. Follow the [versioned installation guide](https://docs.nvidia.com/openshell/v0.1.12/about/installation), [runtime requirements](https://docs.nvidia.com/openshell/v0.1.12/how-it-works/sandboxes/runtimes.md) and [support matrix](https://docs.nvidia.com/openshell/v0.1.12/about/support-matrix). Verify the actual Linux sandbox can pass the mandatory Landlock and seccomp qualifications. Stop on qualification failures. No nested Docker, host socket discovery or relaxed policy.
2. Use an existing dedicated local Docker Engine 28+ at its standard Unix socket, the Docker driver and a local-only, authenticated gateway. The CLI must resolve the name `openshell` to this machine's local **mTLS** endpoint `https://127.0.0.1:<host.port>` under the dedicated non-root account. Have your host administrator prepare that profile using [gateway registration](https://docs.nvidia.com/openshell/v0.1.12/how-it-works/gateways/overview.md). Keep all gateway key material on that host and outside the kit. No browser or unauthenticated gateway mode. The operator account needs authorized access to the local engine and the two dedicated non-default workspaces `desk-a`, `desk-b` and so on, one per person. Have the administrator create these workspaces and restrict attachment of named volumes to the matching workspace. The profile and the privileged host are shared operator infrastructure, not per-employee OS identities.
3. Require Python 3.11+ at `/usr/bin/python3` with SQLite, GNU timeout and the CLI tools on the standard system PATH. Verify `openshell --version`, `openshell gateway list --output json` and the two workspace inventories privately. The [pinned CLI registration format](https://github.com/ai-openshell/openshell/blob/v0.1.12/crates/openshell-cli/src/commands/gateway.rs) must report exactly one matching profile, auth `mtls`, local endpoint, is_remote false, no remote or resolved host. The operator is responsible for independently checking endpoint identity, runtime namespace, image provenance and gateway health. Keep this installation exclusive. Do not reuse a shared demo gateway.
4. Set up an operator-owned OpenSSH alias outside the project on the workstation. Specify the approved host, account and SSH port in that alias. Verify the host key out of band, then test batch access privately. Use a simple alias such as `kit-lab`. No agent forwarding or private key transfer. An alias can invoke arbitrary local SSH configuration, so only use trusted configuration and a trusted executable.

## Stage a reviewed release

Transfer only the reviewed `host/` source files from this kit via your approved administration channel. The contract test also reads `tests/reports.json`, placed beside `host/`. Never stage the whole kit, private bindings, work directories, credentials, logs, an existing ledger or generated files. The destination must be a new dedicated absolute directory ending in `/host`, e.g. `/srv/oaa-kit/host`, with no spaces or symlinks. Keep its parent trusted and non-writable by other users. Keep the exact LF bytes. `office.json` lists everybody and belongs on the operator host. Each sandbox receives a copy of the whole office, and its policy decides which part opens.

Use the operator account, in that directory. The following commands are for a **fresh** installation, only after authorization. On an upgrade preserve the state directory and reconcile pending work first.

```sh
umask 077
chmod 700 .
mkdir -m 700 state
/usr/bin/python3 -I -S -B test_contract.py
openshell --gateway openshell workspace list
```

The host and workstation calculate the same digest over the worker, read-back program, server, contracts, Dockerfile and office file. Verify the transferred files independently before first use. A digest comparison with a compromised machine cannot prove that machine is trustworthy.

### Dedicated gateway

If this account has no suitable gateway, start one that lives entirely in `./home` and listens on loopback only. The server uses `./home` whenever that directory exists, so another gateway of the same account is left alone.

```sh
bash gateway.sh start 17710        # optional third argument: stop after that many seconds
bash gateway.sh people      # after adding somebody to office.json
bash gateway.sh status
bash gateway.sh stop
```

## Build from public sources

The [Dockerfile](Dockerfile) combines the public Ubuntu 24.04 base recipe and the read-only control layer. No prior project image is required. Build it only on the designated host, with approved access to the public registries and package repositories. Stop if the tag is already used by unrelated work. The stdin build does not send the project directory as context.

```sh
docker build --pull --tag oaa-kit:office-v2 - < Dockerfile
docker image inspect oaa-kit:office-v2 --format '{{.Id}} {{.Config.User}}'
```

Record the resulting local image ID (including `sha256:`) independently. Expect `1000:1000`. Ubuntu's tag and package repository can move. This is a build recipe, not a reproducible image attestation. Review each new image before pinning it. Configure the dedicated gateway to use the local image when available. Do not let an unrelated writer retag images or replace volumes or sandboxes during a job.

In the workstation's private `config.json` set the `host` fields below. All are required in live mode.

| Field | Value |
|---|---|
| ssh | `ssh` on a trusted PATH, or an absolute path ending in ssh or ssh.exe |
| destination | Local SSH alias, e.g. `kit-lab` |
| root | Absolute operator directory above, ending in `/host` |
| image | Approved local Docker image ID, 64 lowercase hex digits after the prefix |
| port | Dedicated gateway TCP port, e.g. 17670. Separate from the SSH port |

No daemon from this kit listens on the host. Each job starts one limited-duration SSH stdio exchange. The client disables interactive prompts, forwarding and connection multiplexing. The host checks its profile, CLI version, tagged image and installation. It derives inputs from the pinned synthetic fixture locally. It never runs native sandbox upload. Docker seeds three fresh named, workspace-labelled volumes for the job: the office, the preference and the queue. A fixed no-network, read-only-root helper verifies the initial bytes. The sandbox mounts the office writable, so that only the policy protects it, and the other two read-only.

## Validate and stop

Use the workstation instructions in the [kit README](../README.md). Do not start live mode without approval. Verify both successful paths and both suspension paths. Confirm the real host produced distinct sandbox and container identities, accepted and effective policy, the complete mounts and exact read-back. Every sandbox starts with probes that must match its policy: four attempts to open an input for writing (`13, 30, 13, 30`, or `0` in third place for a manager), then one read and one write of every other desk (`13, 13`, or `0, 13` for a desk that was lent). `13` comes from the OpenShell policy, `30` from a read-only mount, `0` means it opened. `node kit/cli.mjs prove` runs these and one real attempt of each kind for everybody. A policy mismatch, uncertain send, stale generation, unexpected worker output, failed second read-back or absent cleanup acknowledgement blocks delivery.

For a simultaneous pair on the same host and boot, compare each host monotonic timestamp from the ready and last-verified receipts. Require the later ready value to precede the earlier last-verified value. The clean acknowledgement is after deletion, so using that later time would overstate overlap. Neither a workstation process lifetime nor a queued inference proves sandbox overlap. Keep a separate record of the two Slack acknowledgement times.

Stop intake with `quit`. Clean completion rechecks the exact pin before deleting only that job's sandbox, verifies container and sandbox absence, then removes only matching, unchanged and unattached volumes. The server acknowledges cleanup over the same stream. A process crash, EOF, CLI timeout or missing pin can leave resources behind. A lost acknowledgement is never a reason to retry the job. Revocation gates new work and release decisions. It cannot retrieve bytes already transmitted or interrupt an already committed write. The workstation remains the authority for suspensions outside an active host read gate.

After a stop, inspect every workspace inventory and the operator's private `state/actions.sqlite` ledger. Sandbox names are `kit-<lowercase seat>-<first 12 hex of the job ID>` (OpenShell 0.1.12 allows 19 characters). Check any residual containers, volume labels, IDs, workspace, creation stamps and use against the trusted job records. If ownership is uncertain, isolate the lab for administrator review. Never prune the daemon or remove a resource by name alone. Preserve the ledger, including reserved, denied or interrupted jobs, across restarts. Do not clear it to unblock a retry. The host trusts a single exclusive operator and does not defeat a malicious host administrator, concurrent replacement by another privileged writer, or rollback of both trusted stores. Decommission only after revoking access and reconciling the dedicated resources and ledgers. Never stop a shared gateway or another user's services.

The image build, Linux profile and CLI shape, workspace admission, timed concurrency, host-generated errno evidence, transport interruptions, and real cleanup all need independent live verification. Nothing here proves that a rental container grants host administration rights.
