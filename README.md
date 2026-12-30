# canoncast-team
Canon Cast team workspace and cross-team coordination
[Outside-team alpha setup and recovery](ALPHA.md) uses your own GitHub issue.



For the private Slack-to-Codex alpha, see [Daily Work for Offerbound #27](SLACK.md#daily-work-for-offerbound-27) and [mock rehearsal](SLACK.md#fresh-rehearsal-without-credentials).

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

## Delivery · implementation handoff to Orca

Use the existing private participant server with a fixed synthetic issue,
`synthetic.mobile.1` revision 1. The reviewer chooses which mobile section
leads. The implementation is a declarative `layout.json` file consumed by the
row preview. The operator can dispatch only that scope. The browser cannot
supply a prompt, checkout, URL, shell command or runner.

With Git, Node and the built `CORE_DIR` described above, run locally in a
private terminal. The fixture needs no Orca account, Slack, GitHub or API key.

```sh
node --test browser/implementation.test.js browser/handoff.test.js orca-run.test.js
run="$(mktemp -d)/delivery"
npm run participant -- --delivery-fixture "$run"
```

1. Open the operator link and enable the private reviewer link. Anyone with
   a link has that role. Keep both links private. Nothing is sent.
2. Open the reviewer link and choose **Interview first**. Refresh the operator
   page, inspect the pinned criteria and instructions, then dispatch once.
3. Refresh the reviewer page. Inspect the preview, added file, both checks and
   observed trace. To rehearse restart, stop with Ctrl-C and run
   `npm run participant -- --delivery-fixture "$run" --resume` in the same
   shell. Use the new links. Only one server can own a run.
4. The reviewer can accept a passing revision or request rework. Both choices
   are final for this attempt. Refresh the operator page to see the exact
   verdict. A failing check allows only rework. A modified artifact invalidates
   review. The private ledger and workspace remain under `$run`.

**Live boundary.** The opt-in terminal mode `--delivery-orca` replaces
`--delivery-fixture` only for a separately authorized run on an externally
confined host. The mode is pinned across restart. Dispatch creates a fresh
Git working tree with no remote or copied project files and asks Orca for
one local Codex chat. The prompt requests only data, without tools. Delivery
writes the returned text to a fixed new file and checks it as JSON without
executing it. The CLI can fall back to a terminal, cannot guarantee filesystem
or network confinement, and may incur charges. Disable automatic setup and
hooks. One authorized laptop pilot exercised this path with synthetic roles.
Its private artifacts stay outside the repository. The adapter checks
the session’s local workspace before reading. Only the operator can check
the original session again. Missing launch receipts require manual inspection
in Orca. Never retry an uncertain launch. The local SQLite ledger, worktree
and terminal are trusted. Existing GitHub, Slack and draft modes are unchanged.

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

### Delivery in Daily Work

Fresh Slack-authenticated Daily Work runs pin the predefined `issue-draft/v1` plan.
The graph and ordered list show step states and dependencies.
Open **Steps, observed times and evidence** to inspect events, waits, the pinned issue, reviewer
selection, one dispatch and draft revision. Only the reviewer can accept that
exact draft or request rework. Acceptance covers the requested draft alone.
Keep the original directory intact. Rework needs a separately authorized fresh
run. Never retry an uncertain claim. Reconcile it using the original runner and
event file. Existing pre-plan directories retain their old behavior.

The private SQLite ledger stores role names (mapped in the original pilot
binding), safe metadata and references. Keep it together with pilot.json and
the job directory. The first observed completion may follow a restart. Handoff
claim to decision includes delivery time. Dispatch to observed result includes
any queue and observation delay. Neither interval measures active effort.
The runner selects its default model. Only explicit final event model and
token counts are shown when available. Missing telemetry stays unknown.

For a no-send rehearsal with the pinned core built and CORE_DIR set, run
`node --test --test-name-pattern='no-send rehearsal' pilot.test.js`.
It uses fixture intake, fake Slack identity, local preview and a mock runner,
then prints observed event offsets. In one local fixture trace, handoff was
claimed at +23 ms, confirmed at +34 ms and decided at +35 ms. Thus 11 of
the 12 ms before the decision elapsed before preview confirmation. This
illustrates how to locate a wait in a test, without attributing it to a person.
Preview alone does **not** disable live dispatch or Slack identity checks.
Real M1 acceptance still needs an authorized internal delivery and a teammate
who can explain a measured delay or rework from that record.

For Offerbound #17 only, the optional `offerbound-17` pilot selector uses
the same authenticated setup and GitHub intake with
`PILOT_ISSUE_URL=https://github.com/x7n/offerbound/issues/17`. Use a fresh
directory and keep the selector on restart. The reviewer chooses which
acceptance slice to draft first. Both remain required. The ledger records
`approval-publication` for maintainer approval and explicit publication or
`stale-history` for stale proposal handling and version history. The operator
can explicitly dispatch one draft of three criteria, capped by the prompt at
180 words. The standard `team-issue` selector retains criteria versus risks,
including on #17. Run the mock checks with
`node --test --test-name-pattern='Offerbound 17' pilot.test.js`.

### Run Review

After a reviewer accepts a draft or requests rework, that same reviewer can inspect
the pinned plan, source revision, outcome and observed waits. The operator cannot
request or decide a proposal. W5 measures the interval from observed completion
to verification. It cannot establish what caused the wait.

The optional `pilot` adapter `propose(evidence, constraints)` returns JSON text
or a promise for it. Use a trusted tools-disabled model adapter with no other
context. Treat evidence as data. Return the supplied constraints unchanged plus
`hypothesis`, `impact` and `uncertainty` strings of up to 300 characters each.
Live proposals are disabled by default. Preview with a mock runner defaults
to a labeled deterministic fixture. Without an adapter other runs show evidence only.

The only edit adds a scope and source checklist to Verify. The SQLite
`delivery_events` ledger stores the snapshot and proposal in `proposed` and the
reviewer decision with an optional full candidate plan in `reviewed`.
Approval alone leaves the current plan and future defaults unchanged.
With the same Node and CORE_DIR setup as above, rehearse both outcomes locally
with `node --test --test-name-pattern='Run Review' pilot.test.js`. This uses
mock authentication, synthetic Offerbound #17 data, a 12-minute verification
interval of unknown cause and no external services.

### Compare an approved candidate

1. On the original Daily Work page the operator chooses **Start follow-up**.
   This pins the approved plan, checklist and same issue revision for one new
   run. Repeated submissions open the same follow-up. The original run
   remains accessible through **Open baseline**.
2. The operator initiates a fresh handoff. Use the existing sign-in link
   and **Open follow-up** after notification. Local preview writes
   `candidate-preview.json` alongside the baseline preview.
3. The reviewer chooses scope again. The operator starts the draft separately.
   The reviewer checks the scope and source before accepting or requesting
   rework. Each new verdict binds the run, attempt, draft, plan and checklist.
4. Both pages compare observed waits and outcomes. One pair is preliminary.
   Scope, model or runner may differ, and restart can delay observation.
   No result promotes the plan. Rework remains a terminal verdict.

With built core, run `node --test --test-name-pattern='approved follow-up' pilot.test.js`
for the offline walkthrough. It uses mock identities, synthetic #17, local
preview, a simulated proposal, matching scope, identical mock runner and
reported model, and synthetic 12- and 8-minute intervals. These are test
inputs. They provide no evidence of improvement.


### Optional paid Run Review

Only for an authorized Daily Work trial with delivery history. Keep the same
private state directory. Use a trusted Claude Code executable on PATH with
bare mode, empty tools, strict MCP, one turn, JSON results and CLI budgets.
Check managed settings and plugins independently for hooks or added tools.
The Codex draft runner remains separate. Its read-only sandbox alone does
not provide the empty tool list and per-invocation budget used here.

Set `PILOT_PROPOSAL_PROVIDER=claude`, `PILOT_PROPOSAL_CENTS` (integer 1–100)
and supply an authorized Anthropic key as `PILOT_PROPOSAL_API_KEY` through
a private environment. Confirm provider spending limits first. The CLI budget
can overshoot within a turn. It cannot guarantee a billing ceiling. Restart
without the provider setting to disable. Preview notifications alone do not
disable live drafts, authentication or explicitly enabled proposals.

Only the reviewer's paid button after verification authorizes a request.
It binds the budget and snapshot. The prompt includes W5 milliseconds, the
snapshot digest and fixed policy fields. No issue or draft text, identities,
source references or credentials enter the prompt. The runner receives the
key for authentication, an empty temporary home and PATH. Limits are 2 KiB
application prompt, 60 seconds for the child, 32 KiB per output stream and
4 KiB proposal JSON. The app trusts the local executable and machine.
Validate claims manually. A separate reviewer decision is still required.

One committed `proposalClaim` per baseline run in the same SQLite ledger
allows at most one app launch, including across processes and restarts.
Provider retries and charges are outside that guarantee. A claim without a
valid saved proposal may mean work is running, failed validation, timed out
or stopped even before launch. Refresh to check for completion, inspect
provider usage and reconcile with the claim time. Leave the plan unchanged
if unresolved. Never delete the claim or clone/reset state to retry. A new
independently authorized run has a separate budget and claim.

For a local rehearsal use the Run Review test command above and
`node --test run-review.test.js`. All model execution in these tests is mocked.

## Execution Plan M1 · isolated Orca prototype

The local synthetic sort trial returned `7,19,42`. Orca 1.4.326 reported a `structured` launch with a
`sessionId` and a `chat` history with an `orcaSessionId`. The first parser
expected chat at launch, so the claim became uncertain. The owner reconciled
the original session via `agent show` and `agent read`. That explains the
delay between dispatch and verification. The corrected parser is covered by offline fixtures.

The local CLI requests Codex via `agent launch --surface chat`. Orca can
refuse the request or fall back to a terminal when chat support cannot be
established or becomes unavailable. A terminal may already be running when
the adapter rejects its receipt. Inspect the workspace before reconciliation.
This adapter accepts only a structured chat launch and a matching, untruncated
Codex chat history. It cannot enforce a sandbox or disable tools via this flag.

| CLI result | Trial observation | Offline coverage |
| --- | --- | --- |
| `agent launch` | Observed `outcome.kind=structured`, `outcome.sessionId` and `worktreeId` live. Raw receipt was not archived. | Synthetic success, wrong workspace and terminal fixtures exercise the corrected parser. |
| `agent show` | Recovery used one local `places[]` entry with matching `orcaSessionId` and `worktreeId`. Raw show response was not archived. | Synthetic single, missing, ambiguous, remote and mismatched places. |
| `agent read` | Observed a `result` with `kind=chat`, `state=done`, `limited=false` and two messages. | Synthetic replay and negative cases. |

New recoveries mark the session header in the normalized stream so a refresh
after SQLite rollback restores the recovery source before verification. The
original trial retains its committed recovery row and original stream. Only a
single complete header, final answer and turn completion with no trailing
bytes can be verified.

Exercise the adapter offline on a supported Node version with
`node --test orca-run.test.js`. This replays a synthetic chat, checks the
output revision and regenerates the Markdown from the trace in memory.
It needs no Orca installation, core checkout or provider key.

For a separately authorized live exercise, use a trusted local Orca installation
with Codex chat already signed in. Run from this checkout on a machine where
registering an empty folder is safe. No setup scripts or automatic actions should
be configured. The prompt requests no tools. Workspace isolation is a fresh
directory, not an OS sandbox. Only synthetic data belongs here.

```sh
parent=$(mktemp -d)
run="$parent/sort"
node orca-run.js start "$run"
node orca-run.js refresh "$run"
node orca-run.js plan "$run"
```

Start once. It creates a private run directory, registers its empty workspace
in local Orca and requests one chat. Keep the directory and registered folder
for inspection. Repeat refresh or plan while working. Both reconcile the
same attempt and work offline after completion. Each new directory starts a
separate exercise. Never retry an ambiguous launch. If the launch process
ended without saving its session ID, refresh first. Only if the original UUID
is independently known, use `node orca-run.js recover "$run" UUID`. Recovery
requires an empty stream, local matching workspace and complete matching
single-turn history. Partial streams or ambiguous evidence require manual review.

The standalone CLI uses the resolved-job runner with a fixed synthetic scope.
The task, criteria and claim commit together before any Orca command.
The session ID maps to the runner thread. Completed chat history becomes
normalized runner events in events.jsonl. The delivery ledger records local
observation times and an automated exact-match verdict bound to the output
revision. Dispatch means a durable claim. The thread event mirrors the session
reference. No reviewer, notification, live pilot route or deployment is involved.
