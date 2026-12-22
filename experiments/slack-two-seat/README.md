# Own Desk

**One office, one assistant, and a desk nobody else can open.** For small teams that already share a Slack, but don't have an IT department. This is an experiment with made-up tickets, not a finished product. [What was tried on real Slack and OpenShell](docs/live-trial.md).

It does not load the Only As Asked plugin from the repository root. It reuses the same idea: a grant decides what may be read and sent, and the sandbox limits what code can reach.

## The office

Everybody is listed in one file, [host/office.json](host/office.json). Every job gets a fresh OpenShell sandbox with a copy of the **whole** office on a writable disk:

| Path | Rainbow Sky | NING | Morgan (manager) |
|---|---|---|---|
| `/office/shared/notice.txt` | read | read | read and write |
| `/office/rainbow-sky/tickets.json` | read | no access | no access |
| `/office/ning/tickets.json` | no access | read | no access |
| `/office/morgan/tickets.json` | no access | no access | read |

File modes let everyone read and write all of it. Only the OpenShell policy, enforced with Landlock, tells people apart. It is generated from the office file, and you can print it: `python3 host/contract.py policy A`.

## What people can say

| Message | Who | What happens |
|---|---|---|
| `Prepare my weekly handoff` | everyone | The assistant writes a report from your own tickets |
| `Show me NING's tickets` | everyone else | **Access denied.** NING is asked if you may look once |
| `Allow Rainbow Sky` or `Refuse Rainbow Sky` | the owner of the desk | A yes opens the desk once, within 10 minutes. `Refuse` also takes a yes back |
| `Change the company notice to: ...` | everyone | Works for a manager, denied for others |
| `Who can see what?` | manager | Current rights, including open loans |
| `What happened today?` | manager | Who tried what and the result. Never file contents |
| `Suspend NING`, `Restore NING` | manager | Stops running work and further messages |

**A yes is one extra line in the policy.** `python3 host/contract.py policy A B` prints Rainbow Sky's policy while NING lends a desk: the same rules plus read access to `/office/ning`. The next sandbox is created without it.

**A manager is not above the desks.** Morgan decides who may use the assistant and what the notice says. To read NING's tickets, Morgan has to ask NING like everyone else.

Opening a desk and changing the notice are tried, not filtered. The agent picks the file and action, and this code passes them to that person's own sandbox. The reply says "Access denied" only if the sandbox really returned `EACCES 13`. If the sandbox gives any answer that differs from the policy, the job stops and nothing is sent. The text of a borrowed desk goes to the person who asked and not through the model.

`Allow`, `Suspend` and the manager's questions are different. This code answers them from its own records and checks the sender's Slack account. No model or sandbox takes part.

## Install

**[INSTALL.md](INSTALL.md)** puts everything on one Linux machine. It is written so that a coding agent can follow it. It ends by trying to break in for every person and printing `PASS` or `FAIL` for each attempt:

```sh
bash setup.sh                # also runs the check
node kit/cli.mjs prove       # only the check, any time
```

The live trial used a Windows operator with a separate Linux host. For that setup see [the host guide](host/README.md) and [the Slack guide](slack/README.md).

### Adding a person

1. Add an entry to `host/office.json`: an unused letter as `seat`, their Slack display name, a new `desk` folder name, `role` (`member` or `manager`), which tickets come `first` (`open` or `resolved`), and 1 to 6 tickets. A ticket ID is the seat letter, a dash and three digits, like `D-101`. Its text is 20 to 300 plain characters without `< > & @ #`.
2. Run `bash setup.sh` again. With a separate host, copy `host/` there again and run `bash gateway.sh people`.
3. They send the app one message in Slack. Run `node kit/cli.mjs link`, compare the names, then `node kit/cli.mjs link --confirm`, and restart.

No code changes. An existing person never moves to another Slack account by accident: the program refuses to start. To pause somebody, a manager sends `Suspend` and their name.

## What the model does

The model writes the handoff: priority, what happened, the next step and a quoted phrase for each ticket. Code decides when tickets are released. It then checks the draft before anything is saved or sent:

- Every assigned ticket appears once with its real status, and no ticket from another desk.
- The order follows that person's preference. High priority comes first inside each group.
- The first High ticket is named in the headline. Quoted phrases must exist in the ticket. Numbers in the summary must too.
- The notice is unchanged and the text has no markup.

A draft that fails is returned once with the reasons. A second failure sends nothing. These checks can't judge whether advice is wise or every sentence is true. A person should still read it. JavaScript on the workstation and Python on the host each check the final text, and both run the [same good and bad samples](tests/reports.json). The delivered bytes must match what was read back from the sandbox.

## The model

The demo and the live trial use **OpenClaw on the operator's machine and NVIDIA Nemotron 3 Super through Ollama's cloud**. Ticket text that a person may read, and the draft, leave your computer for ollama.com. Use the supplied tickets only. The digest in [config.example.json](config.example.json) pins the local registration, not the build that runs in the cloud. That build can change without notice.

To keep text on your own machine, set the model in `config.json` to `qwen3.5:4b`, digest `2a654d98e6fba55d452b7043684e9b57a947e393bbffa62485a7aac05ee4eefd`, device `gpu` or `cpu`. In one offline try with an earlier version, both drafts were returned once, then passed. That is too little to call it reliable. Any other model name or remote host is refused. There is no fallback.

## Try it without Slack or a host

You need Node.js 24.16 or newer, Python 3.11 or newer and Ollama. Slack and the sandbox are simulated. The agent and the model are real, so this shows the flow and proves nothing about isolation.

```sh
npm ci --ignore-scripts --no-audit --no-fund
ollama pull nemotron-3-super:cloud
node kit/cli.mjs check
node kit/cli.mjs demo
```

`node kit/cli.mjs offline` lets you type as anybody, for example `A Show me NING's tickets`, then `B Allow Rainbow Sky`. Also `request A`, `request all`, `suspend A`, `restore A`, `status` and `quit`. `rehearse` holds each job before its first read.

## Run it

1. `node kit/cli.mjs check --live` checks settings, private files and their permissions.
2. `node kit/cli.mjs live --connect` starts the assistant. Wait for `Slack READY`. Never run a second copy for the same Slack app.
3. The console accepts `status`, `suspend A`, `restore A` and `quit`. Type `quit` and wait for the lock message before you turn the machine off.

Keep the private folder, `.state/live` and `host/state` together. They hold who is suspended, which yes was used and which messages were already handled. A message is never handled twice, and an uncertain send is never repeated.

## Limits

- **Your Slack account is your key.** Whoever takes over an account gets that desk.
- Whoever runs the machine can read everything on it. Own Desk separates colleagues from each other, not from the owner of the computer.
- Every job starts with the tickets in `office.json`. Nothing is connected to a mailbox, calendar or ticket system.
- The assistant understands the sentences above and a few Chinese ones, not free conversation.
- Company-wide sign-in, guests, channels and threads are not supported.
- This is not a penetration test. It shows that the policy answers these attempts as written.
