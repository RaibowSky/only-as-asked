# Install Own Desk

Written so that a coding agent can do it, or a person who can use a terminal. Everything runs on **one Linux machine** under one ordinary account. Use the made-up tickets that come with it.

**Rules for an agent doing this**

- Do the steps in order. After each one, compare the output with "Expect". If it differs, stop, show the output and say what is missing. Do not work around a check.
- Never ask for a Slack token in chat, print one or read `slack.env`. The person types it into the file.
- Do not edit files under `host/` except `office.json`. Do not loosen a policy to make a line pass.
- Ask before installing system packages, using `sudo` or spending money.

## 1. What the machine needs

| Needed | Check |
|---|---|
| x86_64 or arm64 Linux with Landlock, 4 cores, 8 GB memory, 20 GB free disk | `cat /sys/kernel/security/lsm` contains `landlock` |
| Docker Engine 28 or newer, usable without `sudo` | `docker info` |
| NVIDIA OpenShell, exactly 0.1.12 | `openshell --version` prints `openshell 0.1.12` |
| Node.js 24.16 or newer | `node --version` |
| Python 3.11 or newer | `/usr/bin/python3 --version` |

Install what is missing from its own documentation. For OpenShell use the [0.1.12 guide](https://docs.nvidia.com/openshell/v0.1.12/about/installation). Membership of the `docker` group is close to root access, so use a machine that has no other job.

## 2. Install and try to break in

Edit [host/office.json](host/office.json) first if you want other names. It lists everybody: name, desk folder, role and tickets. The rules are in [Adding a person](README.md#adding-a-person). Then, in this folder:

```sh
bash setup.sh
```

It installs the packages, builds the sandbox image, starts a private OpenShell gateway on this machine and writes `config.json`. It can be run again. It takes the first free port from 17710, or use `bash setup.sh PORT`. It also creates the private folder `~/.own-desk` for step 4, unless `config.json` already names another `privateDir`.

**Expect** one line per attempt at the end, all `PASS`, and `12 of 12 as the policy says` for the three sample people. It is four lines per person, so 16 for four people. "Blocked" is the right answer for another person's desk. "Opened" is right only after the owner said yes. The check takes about a minute, the first installation two or three. It uses no model and no Slack.

The gateway step prints that `openshell` was added and set as active. That is inside this folder only. Another OpenShell gateway of the same account keeps its own settings.

If a line says `FAIL`, the sandboxes on this machine do not keep people apart. Stop there and do not connect Slack.

## 3. The model

Install [Ollama](https://ollama.com/download/linux), then:

```sh
ollama signin
ollama pull nemotron-3-super:cloud
node kit/cli.mjs check
node kit/cli.mjs demo
```

A person has to finish the sign-in in a browser. With this model, ticket text that a person may read is sent to ollama.com. The [README](README.md#the-model) explains the local alternative.

**Expect** only `OK` lines from `check`. The demo ends with a list of what happened. Slack and the sandbox are simulated in the demo, the agent and the model are real.

## 4. Slack

A person does this part, because it needs a Slack login:

1. On [api.slack.com/apps](https://api.slack.com/apps) choose *Create New App*, *From a manifest*, and paste [slack/manifest.json](slack/manifest.json). Install it in the workspace.
2. Under *Basic Information*, *App-Level Tokens*, create a token with `connections:write`.
3. Put both tokens in `~/.own-desk/slack.env`, one per line, without quotes:

   ```text
   SLACK_APP_TOKEN=xapp-...
   SLACK_BOT_TOKEN=xoxb-...
   ```

   Then run `chmod 600 ~/.own-desk/slack.env`.
4. Each person opens *Own Desk* in Slack and sends it any message.

Now an agent can continue:

```sh
node kit/cli.mjs link
```

It looks for Slack accounts with the names in `office.json` and prints the username it found for each. **Compare every line with the real person.** Anyone in the workspace can choose any display name. Then:

```sh
node kit/cli.mjs link --confirm
node kit/cli.mjs check --live
node kit/cli.mjs live --connect
```

**Expect** `Slack READY`. Send `Show me NING's tickets` from another account. The answer is `Access denied`, and NING is asked. Type `quit` to stop.

## Remove it

```sh
bash host/gateway.sh stop
docker image rm oaa-kit:office-v2
```

Skip the second line if another copy of this kit on the same machine still uses the image. Then delete this folder and `~/.own-desk`, and remove the app in Slack.
