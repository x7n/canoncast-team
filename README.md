# canoncast-team
Canon Cast team workspace and cross-team coordination


For the private Slack-to-Codex alpha, see [setup and mock rehearsal](SLACK.md).

## Daily Work · Needs you

This local [handoff pilot](https://github.com/x7n/canoncast-team/issues/1)
uses the synthetic waiting run and SQLite DecisionGate from
[Canon Cast #7](https://github.com/x7n/canoncast/issues/7). It covers one
export brief decision. The card supplies illustrative summaries for ticket
revision 3 and note revision 2, plus the consequence of resolving the question.
Core supplies the evidence references and restricts the whole view to the reviewer.

### Start on a trusted computer

Use Node 22.17+ on 22.x or Node 24+, npm and a trusted local checkout of
[merged core PR #8](https://github.com/x7n/canoncast/pull/8) at `7006df2`. The build is loaded as executable code. Review it
before running. From this repository, adjust the path to your separate checkout.

```sh
export CORE_DIR="../canoncast"
(cd "$CORE_DIR" && npm ci && npm run build)
npm ci
npm run check
npm test
npm run demo
```

The server binds only to 127.0.0.1 on an ephemeral port. It prints two
temporary bearer links. Anyone with the reviewer link can act as the reviewer.
This simulates trusted role assignment for a single-machine exercise. Keep the
terminal private, use separate private browser sessions, and never forward,
log or screenshot the URLs. Do not tunnel the server or use real team data.

1. Open only the denied link in the first session. Expect HTTP 403 and
   “Access denied”. Close that session.
2. Open the reviewer link in a fresh session. A teammate who missed the
   discussion should be able to identify the question, conflicting evidence
   and next step without a briefing. Each option submits immediately.
3. Select a scope. Expect “Run resumed” and the chosen scope even after
   refresh. Core records one resolution. Nothing drafts a brief automatically,
   changes permissions or posts externally.
4. Close private windows and stop the process with Ctrl+C to discard the
   in-memory run and revoke both links. Relaunch for a fresh run.

### Handoff record

| Step | Performed by | Observation |
| --- | --- | --- |
| Relay fixture, API, build and access instructions | Manual coordination via Orca | Separate repositories and an explicit local build |
| Pause, authorize reads and writes, record resolution, resume | Canon Cast core | Automated HTTP tests use real SQLite, including denied, stale and repeated submissions and a second connection |
| Render permitted evidence, submit a choice and display stored state | Daily Work | Automated Chrome run at 375px verified denial, selection and refresh |
| Recruit teammate, present the card, time the handoff and count follow-ups | Manual, pending | No human decision wait or context restatement measured |

For a human trial record the time from offering the waiting card to seeing
“Run resumed”, the count of additional explanations needed and whether the
teammate could state what was unblocked. Keep only aggregate observations.
Stop if access differs from the expected role. Automated run time cannot
substitute for human decision wait.

## Checks

GitHub Actions runs syntax checks and `npm run test:card` against a synthetic
authorized view. It has no access to private core. Run `npm test` with
`CORE_DIR` as above for the full suite, including HTTP authorization,
stale submissions and SQLite resume. Run the browser steps above to verify
form submission in a real browser.

## Optional one-shot export brief

### Shared CLI prerequisites

Keep each trial in a new private directory outside any checkout on local disk,
under one trusted operator, with the database and receipt together. Never
edit, copy, restore or share its files.
Use the merged core build above and trusted Codex CLI (tested with 0.179.0)
with an existing authorized OpenAI login. The CLI runs locally and sends
the selected prompt to OpenAI. Model usage may incur charges. The default export job
asks for one sentence and includes only a fixed job ID and allowlisted
audience as decision inputs. It runs ephemeral and read-only with shell,
apps, web search and subagents disabled, in a fresh job directory with
a 90 second direct child timeout. No external posting or permission changes.
Treat returned text as untrusted. Keep event logs private.

### Bearer-link demo only

For Slack, follow [the private trial steps](SLACK.md#run-only-when-ready-to-send)
for dispatch, result display and recovery. Never run the bearer-link demo
against a Slack directory. The following procedure uses a separate demo.

```sh
trial=$(mktemp -d)
npm run demo -- "$trial"
# Submit as reviewer, then stop the server with Ctrl+C.
node brief.js "$trial"
```

The last command explicitly authorizes dispatch. Without it, a saved
decision stays available indefinitely. Restart the demo with the same
directory for fresh links and saved state. Repeat the last command with
that directory to recover or check status. The default in-memory demo
still discards everything. The card shows decision state only.

* **blocked** means no matching resumed fixture. Core authorizes the
  reviewer and validates the saved resolution. The immutable resumed
  decision is the pending work, including after a crash before claim.
* A SQLite primary key over job kind, schema version, run, decision and
  revision permits at most one launch attempt per intact database across
  processes. Scope comes from the committed decision. The claim commits
  before spawning. A crash in that gap can lose the launch.
* Codex writes JSONL directly to the job file. **unknown** means no usable
  thread receipt. **started** records local thread creation, without
  proof of provider acceptance or success. **completed** requires a final
  answer and terminal turn completion. Check again for late writes.
  For missing or ambiguous results, inspect the private events and stop
  for manual investigation. Never clear the claim to retry. Errors after
  claim, including missing CLI or timeout, can leave work unresolved.
  There is no automatic redelivery, exactly-once execution, provider
  deduplication, power-loss guarantee or background supervisor.

Full local tests use file-backed core and substitute a process that exits
after writing simulated events. CI checks syntax and the card only.

## Span · Browser walkthrough

With the same trusted built CORE_DIR and Node setup above, run `npm run browser`
and open the printed loopback address on a trusted machine. Keep it local.
Everyone with the run URL plays both roles. Use synthetic text only. There is
no authentication, external notification, real runner, or GitHub access.
The server retains temporary SQLite files and open gates until shutdown.
Ctrl+C removes the demo directory on normal exit. Restarting invalidates URLs.

1. Use the pinned Offerbound #27 URL. Edit the question and descriptions
   and pick a fictional reviewer. The two layout types stay fixed. The mock
   result uses only the chosen type, never free text. Inspect both previews.
2. Send the mock notification, then choose once as reviewer. Reload to
   verify the saved choice. Start Codex as operator and wait for the spec.
3. In a separate new run, choose the other layout. Under Demo recovery
   scenario start with a missing receipt. Reload and verify start stays locked.
   Reconciliation guidance is illustrative. No real runner logs exist.

Run `npm test` for local integration checks. CI only checks syntax and card tests.

## Span · Private participant handoff

This separate path uses one read-only GitHub API GET for the fixed
Offerbound #27 issue at startup. The GitHub CLI credential stays in memory for
that request. Redirects are disabled. It rejects changed title/body content,
other URLs and pull requests. Only the canonical URL, number, update time,
title and body enter the private snapshot. No comments, linked issues,
repository checkout, browser text or Slack integration. The decision and
two mobile hierarchies are fixed in this mode. The default browser demo
above stays entirely offline.

Use the same trusted Node and CORE_DIR setup, a trusted GitHub CLI signed
in with read access, and a private terminal on a trusted single machine.
For a disposable real-read verification with fake events and a mock
notification, run `SPAN_READ_27=yes node --test browser/handoff.test.js`.
For an interactive rehearsal run

```sh
npm run participant -- --github-mock "$(mktemp -d)/run"
```

1. Keep both printed bearer links private. Use isolated browser profiles
   on this machine. Anyone holding a link has that role. No identity check,
   tunneling or remote delivery is provided. Do not share the terminal,
   browser history or operator link with the participant.
2. In the operator profile inspect the pinned context and record the mock
   notification. Nothing is sent. Open only the reviewer link in the other
   profile and choose once. Refresh the operator view to preview the brief.
3. Start the mock job once and refresh both profiles after a few seconds.
   The reviewer sees the saved choice and escaped final draft or status.
   Treat all output as untrusted. Close private sessions and stop with
   Ctrl+C to revoke links. The new directory retains the private snapshot,
   decision, claim and any runner events. Protect and remove disposable
   data after inspection. No restart, replay or resume is supported.
4. Only for a separately authorized live trial, use
   `--github-live-codex` in place of `--github-mock` with an unused private
   directory and a trusted signed-in Codex CLI. The operator's live Start
   action sends the reviewed title/body and fixed layout instructions to
   OpenAI through the existing read-only adapter. Charges may apply.
   One claim is permitted per run. A new directory is a separate run.
   Never recreate a run to retry an uncertain launch. Inspect the original
   local records and reconcile with the runner first, including after
   process interruption. Stop the server only after dispatch settles.

## Daily Work · Project

On a trusted private machine with Node and GitHub CLI already authenticated
for read access to x7n Project 2 and both private repositories, run
`npm run project`. Open the printed temporary loopback link in a private
window. Keep it private, never tunnel the server and stop with Ctrl+C.
This separate Daily Work view uses the browser prototype styles without
loading core, running mock jobs or exposing GitHub credentials to the page.

Reload for a fresh read. Each successful snapshot shows its UTC completion
time. Todo maps to Planned and Done to Shipped. Only explicit Blocked or
Needs decision statuses or issue labels move work into the attention lane.
Original status stays visible. Check notices highlight discrepancies for
human review. A merge can be partial. Review shows GitHub's review decision
and CI shows the latest commit status rollup, which can include other checks.

Only active issues in x7n/canoncast and x7n/canoncast-team are displayed.
Other active items are counted as omitted. PRs come from visible GitHub
cross-reference and connection history within those repos, so links may
be historical, incidental or missing. No title matching. Reads fail closed
on query errors, responses over 16 MiB, timeouts over 15 seconds per call or overflow (100 board items including archived, 100 labels
and 100 reference events per issue, 100 distinct PRs overall).
Run `npm run test:card` for offline card and Project tests.
