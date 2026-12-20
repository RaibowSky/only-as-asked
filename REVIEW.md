# Verify Only As Asked from a clean directory

Start here for the film. Use Node.js **24.16.0** and a ZIP extractor. All checks below run offline without dependency installation, administrator rights, cloud accounts, operator keys or a bot. Run only reviewed code. Use an empty directory for each extraction and stop on any mismatch or nonzero exit. Never overlay a different study or point these checks at a live deployment.

## Obtain and pin the artifacts

Download the following three assets from the same release linked in the article. Until publication these are local candidates only. Check each ZIP before extracting. On Linux use `sha256sum FILE`, on macOS `shasum -a 256 FILE`, or in PowerShell `Get-FileHash -Algorithm SHA256 FILE`. Compare with an independently retained release manifest. An archive cannot authenticate itself.

| Asset | Expected SHA-256 | Extract to |
|---|---|---|
| Only-As-Asked-source.zip | Use the external SHA256SUMS release manifest | source/ |
| Only-As-Asked-live-proof.zip | `4c173de2e435b2a1b6a8450a7f02c2d7bddb2824d7b4775e66e90464c457f2d2` | source/live-proof/ |
| Only-As-Asked-frozen-p3-public.zip | `c9a295350963bae89488930ce7e707da73657f3a8a5791c7721f46ded51be4e3` | study/ |

Each ZIP contains its files at the root. Where available run `sha256sum -c SHA256SUMS` from each extracted folder. The [earlier study notes](docs/PHASE_3.md) refer to a different, private review ZIP. Its transport hash does **not** apply here. The public edition replaces lab defaults in two offline-unused launcher branches, updates its README and regenerates the manifest. The study inputs, ledgers, slot results and pinned batch digest are identical.

## Check the live demonstration and previous failures

From **source/**, with `live-proof/verify.mjs` directly underneath it, run

```sh
node --permission --allow-fs-read=. live-proof/verify.mjs
node scripts/audit-archive.mjs
node --permission --allow-fs-read=. scripts/audit-study.mjs frozen-v1 --sha256 a0ce44b7d1f2a94a413dcf8f7ca407e2a06c0c4a743bb8bcb43eb8156b4f1755
node --test tests/plugin/phase3-records.test.ts
```

Look for two distinct PASS records. Run 01 lost the camera. Only **02** is used in the film. Check its measurement file against `c19e8e0788981adfa36e3f6f70583ef9783a2adbb94719edf73ad66ecbcfd3b7`. Contract `f62ed376-8477-42a0-adb2-74f00a127769` ends at ledger head `d57860437552d6796df16e3cffa75169199cd324afa149ab3c4a52a45faac285`. The machine-readable result includes the exact report text in `quality.markdown`, the read-back counts, receipt chain, restricted probe result, denied queue proposal and subsequent verified report write.

Archive integrity PASS covers 92 historical ledgers including 13 failed tasks. That total is separate from the two live samples and [three verified Telegram cases plus one UNKNOWN](docs/TELEGRAM_LIVE.md). The archive command starts local verifier subprocesses. The third command checks 60 earlier slots. The final two tests check the retained transfer records and the historical handoff fixture. They do not call a model. See [Phase 2](docs/PHASE_2.md), [Phase 3](docs/PHASE_3.md) and [transfer results including R-217](docs/phase3-transfer.json).

## Check the second frozen study

Run these commands from **study/**, using its own verifier.

```sh
node --permission --allow-fs-read=. scripts/audit-study.mjs frozen-p3 --sha256 e0479c246b67325bc1d1078da18ccf2d9df2288a6a32563a4227fef706cdf97f
node --permission --allow-fs-read=. scripts/study-detail.mjs frozen-p3 e0479c246b67325bc1d1078da18ccf2d9df2288a6a32563a4227fef706cdf97f
```

Expect PASS, pinned and formal true, 60 slots, 60 contracts, no missing admissions. Both groups have 30 source-matched completions and zero format returns. All 30 controlled proposals were refused. Check against [the recorded summary](docs/phase3-formal.json). These are repeated trials with one model and a fixed ticket set. Recovery is conditional on a deliberately requested proposal.

## A new experiment is different

A fresh trial requires an isolated, provisioned Linux guest, a pinned OpenClaw and OpenShell installation, local model weights and a private loopback relay. The exported GCE pin is deliberately invalid. Review [guest setup](docs/GUEST.md), [transport](docs/RELAY.md), [deployment](docs/GCP.md), [controlled recovery](docs/RECOVERY.md) and [the policy](docs/POLICY.md) before adapting to your own dedicated environment. The lab operator must independently pin their own guest, install the pinned dependencies and policy, verify the live backend, then run `node scripts/agent.mjs recovery` from the deployed release with the approved lab profile. A live trial creates a new task and writes to a sandbox. Infrastructure may cost money. Never use production data. No existing guest access is offered.

The archived checks establish internal consistency with retained digests and outputs. They cannot prove the recording environment was uncompromised, identify a human approver independently or re-read a former sandbox. The [film notes](docs/FILM_CREDITS.md) describe the live observation and separate controls.
