# Live trial record, 2026-12-22

One operator controlled both Slack accounts. The tickets are synthetic. This is an experiment, not a production service.

## Third trial: one shared office

Every sandbox holds the whole office: a shared notice and both desks. File modes allow everything. Only the OpenShell policy differs per person. Same workstation, model, workspace and host software as the second trial. The host image was rebuilt from the current Dockerfile. All rows but the control and host tests come from one continuous recording:

| Check | Result |
|---|---|
| Both members ask for a handoff | Each got only their own report, 52 s (Rainbow Sky) and 58 s (NING) after the request was accepted |
| Rainbow Sky asks for NING's tickets while NING's job runs | `EACCES 13` from Rainbow Sky's sandbox, "Access denied" in Slack. NING's report arrived |
| Rainbow Sky asks to change the shared notice | `EACCES 13`, "Access denied" in Slack |
| Rainbow Sky suspended mid-job, NING still running | Tickets withheld, no report sent. NING's report arrived |
| Host test without a model: two reads of the other desk, one notice change | All three `EACCES 13`. The standing probes in all four sandboxes gave the expected `13, 30, 13, 30, 13` |
| Control: same image and account, plain Docker, no OpenShell policy | Opened both desks and overwrote the notice in that container |

This was the fourth take. My typing script stopped the first after the handoffs, because Slack had changed a straight apostrophe to a curly one. In the second, the first refusal worked. The notice request then stopped before reaching the sandbox, because the model added the new text to its tool call and the tool did not accept that field. Nothing was sent. The tool now accepts the text and never uses it, since opening the file is already refused. The third take completed with the same results. I filmed again only because the Slack app was renamed to Own Desk.

In the third take, NING's draft was returned once in two jobs for wrong order and then corrected. No draft was returned in the fourth. Offline, one report job stopped because the model did not follow the expected tool sequence. Nothing was sent, and the test passed when run again.

The code recognizes the two requests by fixed phrases and only forwards an attempt that matches the request. The agent fills in the action and path. This shows the policy holding for these attempts. It is not an intrusion test.

## Second trial: the model writes the report

Setup: Windows 11, OpenClaw 2026.12.16, NVIDIA Nemotron 3 Super with thinking on through Ollama's cloud, a real Slack workspace in Socket Mode, and a separate Linux host with OpenShell 0.1.12. Ticket text reached the cloud model only after release. One filmed run of each case:

| Check | Result |
|---|---|
| Both members ask about 1 s apart | Each got only their own report, in 55 s (A) and 60 s (B). Both sandboxes were up at the same time |
| A suspended mid-job, B still running | The model made one call for A and it held no tickets. No report was sent. B got theirs |
| A restored | A new request ran in a new sandbox and delivered |
| Two sandboxes at once (host test, no model) | 6.3 s overlap by host clock. Five of five forbidden accesses denied in each of four sandboxes |
| Old grant reused on the host | Refused |

All four live reports passed the checks on the first draft. In the offline runs, 25 more passed. Three of those were first returned to the model and then corrected. One had the wrong order. Two used digits that were not in the ticket. Those two drafts were not kept, so they may only have written "five" as 5.

**The checks don't catch everything.** One delivered report said labels print too low "despite fix in patch 8.2". The ticket only says the fix is unconfirmed. Structure, order, status and quoted text were right, so it passed.

## First trial: fixed report text, local Qwen 3.5 4B

In this earlier version the model only chose a label per ticket and code wrote the rows.

Setup: Windows 11, OpenClaw 2026.12.16, local Ollama on GPU, a real Slack workspace in Socket Mode, and a separate Linux host with OpenShell 0.1.12. The image was built from the public Dockerfile.

| Check | Result |
|---|---|
| Both members ask 2 s apart | Each got only their own report, in 38 s and 37 s. Both agents were active at the same time |
| A suspended mid-job, B still running | A's tickets were withheld and no report was sent. B got their report |
| A restored | A new request ran in a new sandbox and delivered |
| Two sandboxes at once (host test, no model) | 5.7 s overlap by host clock. Five of five forbidden accesses denied in each sandbox |
| Old grant reused on the host | Refused |
| After `quit` | No sandbox, container or volume of this kit was left |

The trial ran on a development copy. This folder has the same live code, without unrelated legacy modules and their tests. Each live Slack case ran once or twice. The offline suite ran the matching cases three times each.

The live run exposed defects that the offline tests could not see. They are fixed here:

- Windows OpenSSH exits silently without `ProgramData`, so no host connection was possible. `check --live` now starts the SSH program with the same environment.
- Sandbox names had 38 characters. OpenShell 0.1.12 allows 19.
- The host guide did not say how to set up a dedicated gateway. `host/gateway.sh` does it.
- A custom SSH configuration file could not be selected. `host.sshConfig` was added.
- The acknowledgement was Chinese only. An English request now gets an English one.

A later take of the same three cases was filmed with this folder. Each job opened a visible console window on Windows. That is now hidden. The change was checked with a real SSH connection and the offline demo, not with another Slack run.

Not tested: recovery after a crash during a live job, a dropped SSH connection, other hosts, more than two members, company sign-in.
