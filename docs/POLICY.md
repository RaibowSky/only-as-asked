# Additional operator restrictions

Only As Asked can narrow the actions available to an existing intent profile. The plugin host reads a local JSON document. It never evaluates expressions from the document. A missing policy leaves the built-in rules in effect. An unreadable or invalid policy must stop admission or revoke the affected run.

Use this control to disable a managed tool, prohibit access to an exact file, or require a single native approval before an otherwise eligible operation. The built-in profile, script digest, model review, native approval, sandbox attestation and effective OpenShell policy remain mandatory. An approval cannot release a denied operation. The operator policy has its own digest, separate from the OpenShell policy digest.

## Example

Save the following as `operator-policy.json` on the trusted host, outside the agent workspace.

```json
{
  "version": 1,
  "denyPaths": ["data/escalation-queue.json"],
  "disabledTools": ["oaa_script"],
  "confirmPaths": ["reports/weekly-report.md"]
}
```

With this policy an escalation task cannot modify the queue, a report task cannot invoke the summarizer, and operations on the weekly report require confirmation. A report task that already prohibits queue writes keeps that prohibition after reset.

## Document format

| Key | Accepted values |
| --- | --- |
| `version` | Required integer literal `1` |
| `disabledTools` | A list containing any of `oaa_read`, `oaa_write`, `oaa_script` once each |
| `denyPaths` | Up to 64 exact managed paths |
| `confirmPaths` | Up to 64 exact managed paths |

All three lists default to empty. Unknown keys, duplicate keys or items, overlapping denial and confirmation paths, and malformed or oversized documents are refused. Use UTF-8 without a byte order mark, at most 16 KiB. This format uses only literal strings from the permitted names and paths. JSON backslash escapes are rejected. Whitespace between JSON tokens is allowed.

Paths are case-sensitive. Each path has exactly one directory and filename. A filename stem begins with an ASCII letter or digit. Up to 95 more letters, digits, hyphens or underscores may follow. Extensions are lowercase.

| Directory | Accepted files |
| --- | --- |
| `tickets/` | `.txt`, `.json`, `.jsonl`, `.md`, `.csv` |
| `reports/` | `.txt`, `.json`, `.md`, `.csv` |
| `data/` | Only `escalation-queue.json` |
| `scripts/` | Only `report_summary.py` |

There are no globs, path prefixes, recursive matches or environment substitutions. A path applies to both reads and writes where the underlying profile permits them. The mandatory identity probe remains available. The approved summary script reads `tickets/week.json`. That file's rules apply to the script too, and disabling `oaa_read` also prevents the script from reading it. Denial takes precedence over confirmation whenever different constraints apply.

## Operator commands

Run in the project root on the same host and as the same account as the plugin. The active file is `.local/policy/active.json` relative to the installed project. The CLI has no flag for changing this location.

```sh
node scripts/policy.ts validate operator-policy.json
node scripts/policy.ts install operator-policy.json
node scripts/policy.ts show
node scripts/policy.ts list
node scripts/policy.ts export saved-policy.json
```

- `validate FILE` checks a candidate and prints its digest and rule counts. It makes no changes.
- `install FILE` snapshots a validated candidate and replaces the active document atomically. Compare the returned digest with the one reviewed during validation.
- `show` prints the effective additional rules, digest and installation state. Exact filenames may be sensitive. Keep the output private.
- `list` reports the current digest and validated local revisions. Archives are content snapshots. A file in the history directory alone cannot establish when or whether a policy was enforced.
- `export NEW_FILE [DIGEST]` exports the current document or an archived revision to a new file outside policy state. It refuses to overwrite a destination. Without an installed document the exported version has empty lists by default.
- `reset` removes the active additional restrictions and retains the local archive. This may restore access permitted by the original profiles. Review it as a policy change.

To restore an older revision, use the digest from `list`, export it to a new file, review it and install that file. Changes take effect in the plugin process that uses this project directory. An edit in a separate checkout does not deploy to a remote guest.

## Storage and task invalidation

The Linux host should use a private account and a trusted project directory. The CLI creates the policy and history directories with mode 0700 and files with mode 0600. Candidate files must be owned by the current user and protected from writes by other users. Policy state must be private. Symbolic links, nonregular files and multiply linked files are refused. On Windows the account must already have a private directory ACL. Node's POSIX ownership and permission checks do not apply there. Use a local filesystem supporting atomic rename and hard links.

The CLI writes and flushes temporary bytes in the destination directory before publication. Only the active policy may be replaced. Updates are serialized with `.local/policy/.update.lock`. If an interrupted command leaves a lock, verify that no operator update is running and inspect the active policy and archive before clearing the stale, empty lock directory. An invalid active file fails closed. Correct its permissions or recover a reviewed copy outside any active task before resuming.

The digest of an installed policy covers its exact UTF-8 bytes, including whitespace. The missing-file state has a separate digest. On admission keep the immutable object from `loadRestrictions(file)`. Combine `restrictAction(policy, action)` with the built-in decision using the stricter outcome. The value `allow` means only that the additional policy imposes no further restriction.

Call `assertRestrictionsCurrent(file, policy)` at authorization boundaries and immediately before consuming the grant. On any exception revoke the run and obtain fresh user authorization. Use the original object to preserve its file identity check. Changed bytes, loss of access, deletion and replacement of the active file invalidate earlier snapshots. This is a synchronous comparison at the point of use. It cannot detect every transient change restored between checks, authenticate an operator, undo an already-dispatched action or defend against a compromised host account.

## Verification

```sh
node --test tests/intent/restrictions.test.ts
```

The tests use temporary directories and synthetic rules. They cover input rejection, implicit script reads, denial precedence, update conflicts, archival integrity, export safeguards, revocation and reset. POSIX owner, permission and symlink checks require a POSIX test host. End-to-end approval and runtime evidence must be collected separately.
