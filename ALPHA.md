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

## Private setup and preflight

From `team` on macOS or Linux with the prerequisites above, run once:

```sh
npm run setup
```

This creates `~/.canoncast-team/config.env` (600) and an empty
`~/.canoncast-team/data` (700) under a private directory. Repeating setup
preserves existing configuration and state. Never use setup to repair missing
files from a previous trial. Use a dedicated account with a private local
home outside all repositories, without cloud sync. Keep the default umask
or use 077. Setup installs nothing. Windows permissions are unsupported.

Edit the private, trusted `config.env` in Node env-file format. Use each
template key once. Optional extra keys are `PILOT_ISSUE_PROVIDER` and `PILOT_NOTIFICATION_PROVIDER`
(see the provider rehearsal below). Quote values containing spaces or `#`. Set `CORE_DIR`
to the absolute path of the trusted built Git checkout. Never put secrets in
command arguments, logs or version control. Use a clean shell with the template
variables unset, including `CORE_DIR` from rehearsal. Shell variables override
`--env-file` at startup, while preflight reads the file directly.


- Choose a team-owned GitHub.com issue, with a title (≤256 characters) and
  nonempty body (≤8,000 characters). Review both for sensitive content and
  consent to show them to both roles and send them to OpenAI. Use a trusted
  `gh` login with read access. No checkout of the issue repository is needed.
- Prepare [HTTPS and the Slack app](SLACK.md#prepare-https-first) through the
  [environment table](SLACK.md#run-only-when-ready-to-send). Stop before that
  page's numbered commands. Use a dedicated workspace, private non-shared
  channel, invited bot and two consenting members. Verify channel membership
  manually for Slack delivery. Preview needs only the workspace, sign-in app and two members. Set `SLACK_OPERATOR_ID` distinct from `SLACK_REVIEWER_ID`.
- Set `PILOT_ISSUE_URL` to the exact canonical
  `https://github.com/OWNER/REPO/issues/NUMBER` in `config.env`.
  Confirm the [Codex CLI and login](README.md#shared-cli-prerequisites), budget,
  proxy access and trusted storage. Never log URLs, secrets or trial files.

Run `node setup.js preflight` for offline checks. Use the same shell PATH
for both checks and any later authorized startup. Fix every FAIL and repeat.
A zero exit only covers the reported checks. Git HEAD and tracked changes
plus readable build files cannot establish build provenance. Access checks
do not write a probe file or establish disk capacity. Codex help only
checks advertised flags. Verify all SKIP items manually.

Only with permission, run `node setup.js github` to check issue access.
This also makes one authenticated GET to api.github.com using the same
GitHub CLI credential and issue validation as startup. No issue is saved
or displayed. Neither preflight starts a server, contacts Slack or runs
a draft. Trust your local Git, gh and Codex executables.

## First run

Check that data is empty for a **new** trial. Use a separate private OS
account for each new trial with this setup. Only for a separately authorized later live
run, start the existing pilot from `team` after preflight:

```sh
umask 077
node --env-file="$HOME/.canoncast-team/config.env" live.js "$HOME/.canoncast-team/data" team-issue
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

For an authorized restart, repeat the first-run command with the original account, path,
code and environment. Sign in again. The URL and snapshot persist. A restart
does not send or dispatch. If delivery is uncertain, inspect the channel.
If launch is uncertain, refresh and reconcile the job ID with the original
private event files. Never resend, reset claims, copy or restore state, or
start a replacement run to retry. Stop for administrator investigation on
missing state, wrong identity, changed configuration or unresolved outcomes.

## Rehearse a provider swap without live actions

With the built core and CORE_DIR from rehearsal, run
`node --test --test-name-pattern="team issue handoff" pilot.test.js`.
The eight cases use the same team-issue pilot, mocked Slack and runner,
and two choices. Each checks the pinned evidence, notification, decision,
dispatch, restart and duplicate-start refusal. Each source runs with both notification settings.

| PILOT_ISSUE_PROVIDER | PILOT_ISSUE_URL |
| --- | --- |
| omitted or `github` | `https://github.com/sample-org/widgets/issues/42` (mocked) |
| `fixture` | `fixture://sample/widgets/issues/42` |

The optional provider key is absent from the default template. Unset it
in the shell before using an env file. Offline preflight accepts the exact
fixture pair. The github probe rejects fixtures. **The fixture replaces only
issue intake.** The live pilot still uses Slack sign-in and live Codex. Use the
test above for mock actions and fresh state for a different source.

For team-issue, `issueIntake` binds one configured source before I/O.
`read()` and offline `restore(snapshot)` return a frozen snapshot and
evidence reference. The existing five fields, serialized order, SHA-256
identity and timestamp revision keep GitHub runs readable. The fixture
is fixed synthetic data with a distinct URL. Changing it requires a new
source URL to avoid invalidating old pins. There is no module discovery.
Core's snapshot.read plugin expects an already scoped, revisioned ticket
and supporting facts. This adapter precedes that stage and supplies the
existing DecisionGate evidence format directly. The fixed Offerbound
selector keeps its own reviewed-content check.

## Rehearse reviewer notifications

The same test above varies only `PILOT_NOTIFICATION_PROVIDER` within each
source and choice. Unset this key in the shell before using an env file.
Omit it or set `slack` for existing Daily Work behavior. Set `preview`
explicitly in a fresh run for local delivery. The channel and bot token
can be left blank in preview. Both modes require Slack sign-in and the
same distinct actors. The setting is rejected outside Daily Work.

In preview, replace the channel step with **Save local preview**. This
writes `reviewer-preview.json` once in the private data directory without
network access. The administrator privately gives the reviewer the sign-in
URL from that file. It contains only a waiting summary and the URL.
There is no web route serving the file. Issue intake, identity checks and
live Codex remain independent. Use tests for an entirely mocked rehearsal.

The provider checks readiness before the shared SQLite claim and delivers
once after it. A failed or interrupted delivery remains uncertain. Inspect
the original file or channel privately and use the original sign-in URL
for recovery. Never retry or change provider on an existing run.
