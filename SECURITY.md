# Security operations

Use only synthetic records in the dedicated lab. Keep the working tree, profile, policy files, audit directory, runtime identities and preview data outside every agent-writable directory. Never copy an existing OpenClaw profile, Telegram history or private project configuration.

- The installed [GCE guest](docs/GCP.md) uses the existing IAP configuration. Keep the [Hyper-V procedure](docs/HYPERV.md) separate. Running the GCE lab requires no Windows elevation. Do not change host firewall, service, global shell policy or Ollama settings for the lab.
- Pin the console fingerprint out of band. Stop on identity or source drift. Rebuild and verify a clean guest before changing trusted images and policies.
- Keep the local gateway on loopback. Open the inference tunnel only during a trusted session and disconnect when finished. Do not supply secrets or user records to a model.
- The operator inspects the entire proposed operation in the VM before a one-time approval. Use `/guard revoke` to invalidate pending authority. Stop the local runner to end its in-process grants. Revocation cannot roll back an operation already dispatched.
- Never auto-retry an unverified write. Retain the ledger head separately. Check the actual target and sandbox identity before deciding how to recover. A missing receipt indicates an unknown outcome.
- Runtime artifacts stay private. OpenClaw's own state, SSH material and optional transient preview files require separate protection. The CLI refuses expired previews. An abrupt process termination can leave private files until cleanup.
- If a defect is found, stop the affected test and provide a minimal synthetic reproduction to the maintainer privately. Share version, failure stage and sanitized digests only. No public reporting endpoint has been provisioned.

## Reading a denial or approval

A report validation return has no grant and no dispatch. Recheck the new proposal under the original contract. An unverified dispatched action is different. Stop, preserve its identifiers privately and inspect the real target before authorizing any follow-up.

For [Telegram](docs/TELEGRAM.md), use a dedicated identity only after approval for a live trial. Store the dedicated token in the operator-only Windows file outside the checkout. Never place real API credentials on the guest, including in process memory, logs or environment variables. Only the Windows bridge constructs authenticated Telegram requests. Do not use the old guest launcher. Compare the pending operation on a separate trusted terminal. An old or expired decision cannot authorize a new request. The watcher has no approval interface. Do not place private session material, bot settings or operator identifiers in the public archive. The public report sample is restricted to a known synthetic fixture.

See [the threat model](THREAT_MODEL.md) for the limits of these controls. No production security certification is claimed.
