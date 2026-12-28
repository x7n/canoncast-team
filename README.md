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
