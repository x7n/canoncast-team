# One private handoff with your own GitHub issue

## Install and rehearse

Start a setup timer. A trusted team administrator needs authorized local copies
of this private package (including the `team-issue` selector) and its private
core dependency at `7006df2`. Stop if either is unavailable. Do not grant
repository access or exchange credentials as part of this exercise.

Use Node 22.17+ on 22.x or 24+, npm and a private machine. With fresh
sibling directories named `team` and `core`, run from their parent:

```sh
export CORE_DIR="$PWD/core"
unset SPAN_READ_27
(cd core && npm ci && npm run build) &&
  cd team && npm ci && npm run check && npm test
```

Expect no failures and one skipped live read. Tests use disposable state,
synthetic Slack identities, mock issue data and simulated runner events.
Stop here for rehearsal.

## Preflight for an authorized live run

- Choose a team-owned GitHub.com issue, with a title (≤256 characters) and
  nonempty body (≤8,000 characters). Review both for sensitive content and
  consent to show them to both roles and send them to OpenAI. Use a trusted
  `gh` login with read access. No checkout of the issue repository is needed.
- Prepare [HTTPS and the Slack app](SLACK.md#prepare-https-first) through the
  [environment table](SLACK.md#run-only-when-ready-to-send). Stop before that
  page's numbered commands. Use a dedicated workspace, private non-shared
  channel, invited bot and two consenting members. Verify channel membership
  manually. Set `SLACK_OPERATOR_ID` distinct from `SLACK_REVIEWER_ID`.
- Set `PILOT_ISSUE_URL` to the exact canonical
  `https://github.com/OWNER/REPO/issues/NUMBER` in the private environment.
  Confirm the [Codex CLI and login](README.md#shared-cli-prerequisites), budget,
  proxy access and trusted storage. Never log URLs, secrets or trial files.

## First run

From `team`, with a new path outside all checkouts on persistent local disk:

```sh
umask 077
trial="$HOME/team-alpha-01"
mkdir "$trial" && npm run pilot -- "$trial" team-issue
```

Startup reads and pins the issue once. Never omit the selector. The legacy
default can post on startup. Keep the terminal private.

1. The administrator gives the printed sign-in URL privately to the operator.
   In a separate browser profile, the operator checks the snapshot, channel
   and reviewer. **Send Slack notification** posts a status and sign-in link.
2. The reviewer signs in from the channel and picks three acceptance criteria
   or three risks with mitigations. The choice is final.
3. The operator refreshes and reviews the brief. **Start Codex · live** permits
   one potentially billable read-only draft using the title, body and choice.
   The prompt requests ≤180 words. Both roles refresh to retrieve and verify
   the draft privately. No draft is posted to Slack or GitHub.
4. Record setup minutes, interventions, time to decision, successful retrieval
   and repeat use counts only. A genuinely new handoff needs a new directory.
   Stop with Ctrl+C after settlement and revoke trial access when finished.

## Recovery

Restart with `npm run pilot -- "$trial" team-issue` using the original path,
code and environment. Sign in again. The URL and snapshot persist. A restart
does not send or dispatch. If delivery is uncertain, inspect the channel.
If launch is uncertain, refresh and reconcile the job ID with the original
private event files. Never resend, reset claims, copy or restore state, or
start a replacement run to retry. Stop for administrator investigation on
missing state, wrong identity, changed configuration or unresolved outcomes.
