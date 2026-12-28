# Private Slack-to-Codex alpha

One operator, one decision (synthetic export by default) and one local directory.
The Slack link grants no access. Only the configured reviewer can see the
card through Slack sign-in. The operator has direct access to the files.

## Fresh rehearsal without credentials

Use the Node version in [README](README.md) and fresh private checkouts.

```sh
git clone https://github.com/x7n/canoncast.git core
git -C core checkout --detach 7006df2
export CORE_DIR="$PWD/core"
(cd core && npm ci && npm run build)
git clone https://github.com/x7n/canoncast-team.git team
cd team
npm ci && npm run check && npm test
```

For a draft PR, check out its reviewed commit before testing. Stop here for the mock rehearsal. Tests use temporary SQLite files, locally signed mock
Slack responses and simulated Codex events. They exercise reviewer denial,
evidence, competing submissions, restart, dispatch races and escaped output.
CI runs syntax and card tests only.

## Private installation for an authorized trial

Use a dedicated test workspace, private non-shared channel and consenting
test accounts. Keep all configuration and trial files outside Git.

## Prepare HTTPS first

Use the Node and core build from [the README](README.md). Reserve a dedicated
HTTPS origin with a trusted certificate and reverse proxy all paths to
`http://127.0.0.1:3100` on the same trusted machine. Preserve the public Host,
Origin, cookies, paths and query strings. Disable access logs, request capture,
caching and analytics, especially on /callback. Never proxy the bearer-link demo.
The server needs outbound HTTPS to slack.com. Slack needs no inbound events.
For a single-machine trial, the reviewer's browser must resolve the registered
HTTPS hostname locally and trust its certificate. For a teammate, use a stable
HTTPS proxy reachable from their device (e.g. over VPN). Keep one backend.
Plain HTTP loopback alone cannot run this sign-in flow.

## App and permissions

In [Slack apps](https://api.slack.com/apps), choose Create New App → From a
manifest, choose the test workspace and paste this YAML after replacing
`https://pilot.example` with the exact HTTPS origin.

```yaml
display_information:
  name: Canon Cast Pilot
features:
  bot_user:
    display_name: Canon Cast Pilot
    always_online: false
oauth_config:
  redirect_urls:
    - https://pilot.example/callback
  scopes:
    bot:
      - chat:write
settings:
  org_deploy_enabled: false
  socket_mode_enabled: false
  token_rotation_enabled: false
```

Review and create. In OAuth & Permissions choose Install to Workspace, obtain
any required admin approval and allow the bot. Invite the app via the private
channel’s Integrations → Add apps → Canon Cast Pilot. Confirm the intended
reviewer is a channel member. Only the invited bot needs
[chat:write](https://docs.slack.dev/reference/methods/chat.postMessage/).
[Sign in with Slack](https://docs.slack.dev/authentication/sign-in-with-slack/)
requests only `openid` in a separate browser flow. No channel history,
directory access, public posting scope, interactivity, signing secret or
event subscription is required.

## Run only when ready to send

Supply these environment variables through a private process environment or
secret manager. Never commit, log or paste credentials or identifiers into chat.

| Variable | Value |
| --- | --- |
| CORE_DIR | Trusted built core checkout |
| PILOT_ORIGIN | Exact HTTPS origin above, no trailing slash |
| SLACK_CLIENT_ID, SLACK_CLIENT_SECRET | Basic Information → App Credentials |
| SLACK_BOT_TOKEN | OAuth & Permissions → Bot User OAuth Token |
| SLACK_TEAM_ID | Workspace ID from the Slack web client URL after /client/ |
| SLACK_CHANNEL_ID | Channel ID from private channel details |
| SLACK_REVIEWER_ID | Copy member ID from the authorized reviewer’s profile |

1. Run `npm run check` and `npm test`. Slack tests use mock transport.
2. Create an empty private directory on trusted persistent local disk with
   `umask 077` and `mkdir "$HOME/alpha-trial"`. Keep it separate from any
   demo or earlier trial. **`npm run pilot -- "$HOME/alpha-trial"` sends a
   real Slack notification.** It checks the bot workspace
   and posts current status plus a review link. A timeout can leave delivery
   uncertain. Inspect the channel before any restart.
3. Open the link as another member and expect denial without evidence.
   In a separate browser sign in as the reviewer. Verify the chosen pilot’s
   question and evidence. The server validates Slack's signed token, binds
   sign-in to the browser and checks Slack userInfo and DecisionGate on every
   read and submission. The configured workspace and member map to the fixture
   reviewer. Channel membership alone conveys no authority. The allowlist is
   fixed at startup. Stop the process immediately to revoke access.
4. Choose once. Expect a stored choice on refresh, a conflict on stale submit
   and a second status-only message. Delivery is best effort, without retries.
   Check stderr for failure. A failed post cannot undo the recorded decision.
5. While the server runs, use a separate trusted shell with CORE_DIR and
   the authorized Codex CLI from [shared CLI prerequisites](README.md#shared-cli-prerequisites).
   **`node brief.js "$HOME/alpha-trial"` authorizes a potentially billable
   OpenAI request.** No Slack secrets are needed in that shell. Refresh
   the reviewer card for the receipt status and untrusted draft. Slack
   receives no draft or evidence. Refresh alone cannot launch work.
6. Session cookies expire after ten minutes. Close private windows and stop
   with Ctrl+C. Remove the app and revoke credentials after the trial.

Live installation, actual Slack claims, browser redirects and channel delivery
require an authorized workspace trial. Keep private records out of both pilots.


## Optional Offerbound #19 trial

Use the same setup and authorization above. For step 2, choose a new
persistent directory and run the following **only when authorized to post**.

```sh
umask 077
mkdir "$HOME/alpha-restore-19" && npm run pilot -- "$HOME/alpha-restore-19" offerbound-19
```

The reviewer selects which specification to draft first. Overlapping-ID
conflict guidance and older backup migration preview are both required.
After steps 3 and 4, use a separate shell with CORE_DIR and no Slack
credentials. Step 5 becomes **`node brief.js "$HOME/alpha-restore-19"`**.
This sends only the selected issue-derived topic and drafting instructions
to OpenAI. It asks for one draft of up to 150 words with three acceptance
cases. Review the output privately. Completion does not verify its content.
No Offerbound checkout, live issue fetch, participant records or posting
tools are used by the job.

The selector loads a reviewed snapshot from restore.js. Revision 1 is local.
The trial pins the decision and both briefs alongside the Slack mapping.
Restart with the same selector, original reviewed code and intact directory.
An omitted selector starts the export pilot in an empty directory.
Never reuse a demo or earlier trial directory for a different decision.

## Restart and ambiguous results

Restart the pilot with the same directory and configuration. Previous
links and sessions expire and startup posts a fresh link, even for a
resumed decision. Slack delivery can duplicate or fail. The directory
pins origin, client, team, channel and reviewer. Membership is not checked.
Never open this directory with the bearer-link demo, which bypasses Slack.

A committed choice survives restart. Pending dispatch means no recorded
claim. Repeating the brief command on the intact directory claims pending
work or reads the existing receipt. SQLite allows at most one launch
attempt per job in that database. A crash after claim but before spawn
can mean zero launches. Unknown means no usable receipt. Started proves
only a local thread. Completed requires final text and turn completion.
Check again for late writes, inspect private events.jsonl and investigate
ambiguous results manually. Never clear a claim, copy or restore state,
or create a replacement trial to retry. There is no exactly-once guarantee,
automatic recovery, provider deduplication or power-loss protection.

## Daily Work for Offerbound #27

This selector replaces the export trial steps above. An administrator prepares
the HTTPS origin, Slack app and private channel as above, sets all listed
variables plus `SLACK_OPERATOR_ID` (a different member in the same workspace),
and configures trusted GitHub CLI read access and the [Codex prerequisites](README.md#shared-cli-prerequisites).
Keep one backend and one dedicated, persistent private directory.

```sh
umask 077
mkdir "$HOME/daily-27"   # first setup only
npm run pilot -- "$HOME/daily-27" offerbound-27
```

Always include the selector. The legacy export mode without a selector posts
on startup. This mode reads only the reviewed issue on first setup, pins it
and prints the sign-in URL. Give that URL to the operator privately. Neither
participant needs a terminal. Use separate browser profiles.

1. The operator signs in with Slack, checks the pinned snapshot, destination
   and reviewer, then selects **Send Slack notification**. Only the status
   and authenticated link go to Slack. There is no automatic follow-up post.
2. The assigned reviewer follows the Slack link, signs in and chooses the
   mobile hierarchy once. The operator refreshes and checks the brief.
3. **Start Codex · live** authorizes one potentially billable draft from the
   pinned title, body and decision. Both roles can refresh to see the unverified
   final answer. No repository checkout, edits or issue comments are involved.
4. For an uncertain send, check the channel. The reviewer can still follow a
   delivered link. For an uncertain launch, refresh to reconcile late events
   against the displayed job ID. Escalate unresolved cases to the administrator
   to inspect the original channel or private runner records. Never resend,
   clear claims or start a replacement run. A crash after a claim may leave
   zero sends or launches.
5. Restart with the same command, directory and configuration. The link stays
   stable and sessions expire. Preserve the database, binding and event files
   together. Missing or damaged state requires manual investigation.

For local preflight, `SPAN_READ_27=yes npm test` includes the scoped GitHub
read. Slack authentication and delivery and Codex execution are simulated.
The [participant preview](README.md) uses local capabilities in place of Slack.
