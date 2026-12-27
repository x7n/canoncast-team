# canoncast-team
Canon Cast team workspace and cross-team coordination

## Daily Work · Needs you

This local [handoff pilot](https://github.com/x7n/canoncast-team/issues/1)
uses the synthetic waiting run and SQLite DecisionGate from
[Canon Cast #7](https://github.com/x7n/canoncast/issues/7). It covers one
export brief decision. The card supplies illustrative summaries for ticket
revision 3 and note revision 2, plus the consequence of resolving the question.
Core supplies the evidence references and restricts the whole view to the reviewer.

### Start on a trusted computer

Use Node 22.17+ on 22.x or Node 24+, npm and a trusted local checkout of
[core PR #8](https://github.com/x7n/canoncast/pull/8) at `a644b95`. The build is loaded as executable code. Review it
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
