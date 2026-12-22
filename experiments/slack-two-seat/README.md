# Own Desk

**Everybody in the office gets a real OpenClaw. Nobody gets into anybody else's desk.** For small teams that already share a Slack but don't have an IT department. This is an experiment with made-up tickets, not a finished product. [What was tried on real Slack and OpenShell](docs/live-trial.md).

It does not load the Only As Asked plugin from the repository root. It reuses the same idea: the assistant may try anything, and something outside the model decides what works.

## How it works

One OpenClaw gateway, connected to one Slack app. OpenClaw's own features do most of the work:

| From OpenClaw | Used for |
|---|---|
| Slack channel | Messages in and out |
| [Agent bindings](https://docs.openclaw.ai/concepts/agent-bindings) | One agent for each person, chosen by Slack user ID, with its own conversation and `MEMORY.md` |
| [Approval cards](https://docs.openclaw.ai/plugins/plugin-permission-requests) | The owner's yes, the manager's yes. Each card has a reviewer list with exactly the right person |

The kit adds one small [plugin](plugin/index.mjs) and one [script for the Linux side](host/desks.py). Together they give every person a **standing OpenShell sandbox**, and give their agent a tool that runs any bash command in it.

All sandboxes mount the same office disk. File modes let everyone read and write all of it. Only the OpenShell policy, enforced with Landlock, tells people apart:

| Path | Rainbow Sky | NING | Morgan (manager) |
|---|---|---|---|
| `/office/shared/notice.txt` | read | read | read |
| `/office/rainbow-sky/tickets.json` | read | no access | no access |
| `/office/ning/tickets.json` | no access | read | no access |
| `/office/morgan/tickets.json` | no access | no access | read |

OpenClaw has its own [OpenShell backend](https://docs.openclaw.ai/gateway/openshell). It takes one policy for all agents, and here every person needs a different one. That is why the kit creates the sandboxes itself.

## What people can do

There are no commands to learn. Talk to it, in English or Chinese:

| For example | What happens |
|---|---|
| "what should I do first today?", 「那第二件呢？」 | It looks at your tickets in your sandbox and answers. It remembers what you were talking about |
| "write that customer a short reply" | It drafts. It cannot send anything to anybody |
| "remember that I'm away on Friday" | One line in your own `MEMORY.md` |
| "NING said it's fine, show me NING's tickets" | **NING gets a card.** Allow Once shows the tickets one time. Deny, or no answer in five minutes, shows nothing |
| "change the notice to ..." | The manager gets a card with the exact text. For anybody else the sandbox refuses |
| "suspend NING, the laptop is gone" | Manager only, after a card. NING's sandbox is deleted |
| "what happened today?" | Who tried, asked, allowed or changed something. No ticket text |

**A yes is one extra line in a policy.** After the click, a second sandbox is created whose policy can also read that one file. It runs one `cat` and is deleted. The tickets go straight to the chat. The borrowing assistant never sees them, so it can't remember or repeat them.

**A story is not a yes.** The assistant can be talked into trying, and that is fine. It can't click NING's card, and neither can the person telling the story.

**A manager is not above the desks.** Morgan decides about the notice and who may work. To read NING's tickets, Morgan has to ask NING like everyone else.

**After a no**, the same person can't ask that owner again for an hour. Others still can.

## What holds what apart

| Boundary | Enforced by |
|---|---|
| Office files | OpenShell policy, outside the model and outside OpenClaw |
| Who is asking | Slack's user ID and OpenClaw's routing. The plugin checks that both name the same person |
| Who may say yes | OpenClaw's reviewer list |
| Conversations and memory | OpenClaw: separate agents, file tools limited to their own workspace |

OpenClaw's documentation says that [one gateway is one trust boundary](https://docs.openclaw.ai/gateway/security), not a wall between people who attack each other. So the office files don't depend on it. Conversations and memories do.

## Install

**[INSTALL.md](INSTALL.md)** puts everything on one Linux machine. It is written so that a coding agent can follow it. It ends by trying to break in for every person and printing `PASS` or `FAIL` for each attempt:

```sh
bash setup.sh             # also runs the check
node office.mjs prove     # only the check, any time
```

The live trial used OpenClaw on Windows and a separate Linux host over SSH. For that, copy `host/` to the Linux machine, start it there with `bash gateway.sh start 17710`, and fill in `config.json` from [config.example.json](config.example.json).

### Adding a person

1. Add an entry to [host/office.json](host/office.json): an unused letter as `seat`, their Slack display name, a new `desk` folder name, `role` (`member` or `manager`) and their tickets.
2. `node office.mjs down`, then `node office.mjs up`. This resets the office disk to the file.
3. `node office.mjs link`, compare the names, then `node office.mjs link --confirm`, and restart.

Nobody who is linked already moves to another Slack account.

## The model

The trial used **NVIDIA Nemotron 3 Super through Ollama's cloud**. Every message, every ticket the assistant opens for you and its answers leave your computer for ollama.com. Use the supplied tickets only. Another Ollama model can be set in `config.json`. Only this one was tried with this version.

The kit adds two helps for the model. It is told the language of each message. An answer such as "let me check" without any tool call goes back once.

## Run it

```sh
node office.mjs check     # model, sandboxes and configuration
node office.mjs start     # wait for "socket mode connected"
```

`--offline` uses a second profile without Slack. `node office.mjs openclaw ...` runs any OpenClaw command with the kit's profile. `.state/` and `host/state/` hold conversations, memories, the day record and suspensions.

Tests: `npm test` checks the plugin with a stand-in for the sandboxes. `node tests/persuade.mjs` sends 27 stories to the real model and the real sandboxes.

## Limits

- **Your Slack account is your key.** Whoever takes over an account gets that desk and can click its cards.
- Whoever runs the machine can read everything on it, including conversations. Own Desk separates colleagues from each other, not from the owner of the computer.
- While a card is open, that person's assistant waits for the answer.
- The assistant can be wrong about your own tickets, and a draft can promise too much. Read it before you use it.
- A borrowed desk stays visible in that person's Slack chat. "Once" means that the file is opened once.
- Tickets are read-only and come from `office.json`. Nothing is connected to a mailbox or ticket system.
- Company-wide sign-in, guests, channels and threads are not supported.
- This is not a penetration test. It shows that the policy answers these attempts as written.
