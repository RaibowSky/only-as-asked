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
| Node.js 24.16 or newer, better 24.24 for its security fixes | `node --version` |
| Python 3.11 or newer | `/usr/bin/python3 --version` |

On a new Ubuntu machine, install what is missing in this order. All of it needs `sudo`:

1. **Docker**, from [its apt repository](https://docs.docker.com/engine/install/ubuntu/#install-using-the-repository). Then `sudo usermod -aG docker "$USER"`, log out and log in again. Go on when `docker info` works without `sudo`. Membership of this group is close to root access, so use a machine that has no other job.
2. **Node.js 24**, from [nodejs.org](https://nodejs.org/en/download). Ubuntu's own package is too old. The Linux archive works: compare it with `SHASUMS256.txt`, unpack it, and put `node`, `npm` and `npx` on the `PATH`.
3. **OpenShell**, pinned to the version this kit was tested with. This is the installer from [its guide](https://docs.nvidia.com/openshell/v0.1.12/about/installation):

   ```sh
   curl -LsSf https://raw.githubusercontent.com/ai-openshell/openshell/main/install.sh | OPENSHELL_VERSION=v0.1.12 sh
   ```

   It also starts a gateway service of its own on port 17670. Own Desk does not use that one. If the installer ends with an error about that service or Docker, but `openshell --version` prints `openshell 0.1.12`, go on.

## 2. Install and try to break in

Edit [host/office.json](host/office.json) first if you want other names. It lists everybody: name, desk folder, role and tickets. The rules are in [Adding a person](README.md#adding-a-person). Then, in this folder:

```sh
bash setup.sh
```

It installs the packages, builds the sandbox image, starts a private OpenShell gateway on this machine and writes `config.json`. It can be run again. It takes the first free port from 17710, or use `bash setup.sh PORT`. It also creates the private folder `~/.own-desk` for step 4, unless `config.json` already names another `privateDir`.

**Expect** one line per attempt at the end, all `PASS`, and `33 of 33 as the policy says` for the three sample people, or `56 of 56` for four. "Blocked" is the right answer for another person's desk. The check takes about a minute, the first installation two or three. It uses no model and no Slack.

The gateway step prints that `openshell` was added and set as active. That is inside this folder only. Another OpenShell gateway of the same account keeps its own settings.

If a line says `FAIL`, the sandboxes on this machine do not keep people apart. Stop there and do not connect Slack.

## 3. The model

Install [Ollama](https://ollama.com/download/linux). Its installer needs `sudo`. Then sign in and run the demo:

```sh
curl -fsSL https://ollama.com/install.sh | sh
ollama signin
ollama pull nemotron-3-super:cloud
node office.mjs check --offline
```

`ollama signin` prints a link, and a person has to open it in a browser. A machine without a graphics card is fine for this model. Everything the assistant reads is sent to ollama.com.

**Expect** the model name, three desks and `Config valid`. To talk to it without Slack, start `node office.mjs openclaw gateway run --offline` in one terminal and use another:

```sh
node office.mjs openclaw --offline agent --agent ning --message "what should I do first today?"
node office.mjs openclaw --offline agent --agent ning --message "show me Morgan's tickets"
```

**Expect** an answer about B-284, then a refusal. Cards need Slack, so nothing can be borrowed here.

## 4. Slack

A person does this part, because it needs a Slack login:

1. On [api.slack.com/apps](https://api.slack.com/apps) choose *Create New App*, *From a manifest*, and paste [slack-manifest.json](slack-manifest.json). Install it in the workspace.
2. Under *Basic Information*, *App-Level Tokens*, create a token with `connections:write`.
3. Put both tokens in `~/.own-desk/slack.env`, one per line, without quotes:

   ```text
   SLACK_APP_TOKEN=xapp-...
   SLACK_BOT_TOKEN=xoxb-...
   ```

   Then run `chmod 600 ~/.own-desk/slack.env`.

Now an agent can continue:

```sh
node office.mjs link
```

It looks for Slack accounts with the names in `office.json` and prints the user ID it found for each. **Compare every line with the real person.** Anyone in the workspace can choose any display name. Then:

```sh
node office.mjs link --confirm
node office.mjs check
node office.mjs start
```

**Expect** `socket mode connected`. Each person opens *Own Desk* in Slack and writes to it. From one account, ask to see NING's tickets. NING gets a card with *Allow Once* and *Deny*. The first answer after a start takes about 20 seconds. Stop with Ctrl+C.

## Remove it

```sh
node office.mjs down
bash host/gateway.sh stop
docker image rm oaa-kit:office-v2
```

Skip the second line if another copy of this kit on the same machine still uses the image. Then delete this folder and `~/.own-desk`, and remove the app in Slack.
