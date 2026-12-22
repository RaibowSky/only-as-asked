# Slack operator guide

The offline demo needs neither an app nor a workspace. The following steps are for a separately authorized live test with synthetic tickets, a trusted operator on Windows or Linux and at least two local full members. Use a dedicated workspace installation. Delivery was tried in one workspace. See the [live trial record](../docs/live-trial.md).

## Create the test installation

1. In [Slack app management](https://api.slack.com/apps), create an app from [manifest.json](manifest.json) in your test workspace. Check that App Home allows messages, Socket Mode is on, and bot events contain only [message.im](https://docs.slack.dev/reference/events/message.im/).
2. Check bot scopes. `im:history` receives direct messages, `im:read` supports [conversations.info](https://docs.slack.dev/reference/methods/conversations.info/), `users:read` supports [users.info](https://docs.slack.dev/reference/methods/users.info/), and `chat:write` supports [chat.postMessage](https://docs.slack.dev/reference/methods/chat.postMessage/). Install in the intended workspace. Reinstall if you changed scopes.
3. Generate an app-level token with only [connections:write](https://docs.slack.dev/reference/methods/apps.connections.open/). The bot token comes from the workspace installation. Keep both exclusively on the operator machine. No public HTTP callback is needed.
4. Have each member open the app's Messages tab and send a harmless test message before collecting the DM IDs. The installation must be local to the workspace. This experiment excludes organizational installations, guests, Slack Connect, channel messages and threads.

## Bind identities privately

Use a dedicated **new** non-synced directory outside the kit on a local drive. On Linux both the directory (`700`) and the files (`600`) must belong to the operator only, and the ACL notes below do not apply. Set its absolute path in the operator's private `config.json` under `privateDir`. The operator must run without elevation, own this directory and the files, and be the only account with allow entries in their ACLs. Reject links, junctions and shared folders. Make sure new SQLite files also inherit this private ACL. No tool will change permissions for you.

Create two UTF-8 files without a byte order mark in that directory.

- `bindings.json` follows [bindings.example.json](bindings.example.json). Use the workspace team ID, the **app ID** from Basic Information, and the **bot user ID** from the installation. The bot user ID is different from the bot ID. The authorized operator can confirm workspace and bot user using [auth.test](https://docs.slack.dev/reference/methods/auth.test/) on their own trusted device. For each member, copy their member ID from the Slack profile and the app-to-member DM ID from that conversation's link. Confirm the peer independently. No two people may share a user ID or a DM ID. `node kit/cli.mjs link` can fill in this file from the names in `host/office.json`. It prints each match, and `link --confirm` saves it. Do not paste IDs or tokens into issues, chat or source files.
- `slack.env` contains exactly two unquoted lines named `SLACK_APP_TOKEN` and `SLACK_BOT_TOKEN`. Put one equals sign between each name and its token. No comments, spaces or other variables are accepted. Never put these in the process environment or send them to a model, employee or sandbox.

Keep the same private directory and protected state across restarts. Only the operator's live process may read credentials. Close other Socket Mode consumers for this dedicated app through their own documented operator procedure first. The local process lock cannot prevent an external consumer from taking messages.

## Validate a separately approved session

Follow the root [README](../README.md) for host prerequisites, launch, shutdown and cleanup. The receiver reserves every accepted event in SQLite before acknowledging its Socket Mode envelope. In Kit mode each report receives a separate fixed text receipt after identity checks. Try `Prepare my weekly handoff` in separate DMs. A blocked message may produce no reply. Do not retry uncertain deliveries automatically.

The connection URL accepts the configured app ID or exactly 64 lowercase hex characters when the app ID parameter is present. The first hello must still prove the configured app ID. Check `READY` before sending requests. Pin workspace, bot user and both DM bindings. A valid URL alone cannot establish sender identity.

On shutdown, stop intake, invalidate pending work and close the transport before retiring a test installation. The SQLite owner transaction releases automatically when its process exits. The small owner database may remain. Never remove the owner file to force a second receiver. Preserve admissions and suspension state through restarts. Treat loss or rollback of either store as a reason to stop and investigate. Pending delivery at the instant of suspension can be uncertain if the POST has already begun. A later approval does not replay that attempt.

## Offline tests

From the kit root:

```sh
node --test "slack/*.test.mjs" slack/workflow/workflow.test.mjs
py -3 -I -S -B host/test_contract.py
py -3 -I -S -B agent/test_worker.py
```

These use fake transports and a fake host. They cannot establish a sandbox denial, Slack delivery or revocation on a live system.
