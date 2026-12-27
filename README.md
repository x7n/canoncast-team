# canoncast-team
Canon Cast team workspace and cross-team coordination

## Simulated Slack → Daily Work · Needs you

This local [handoff pilot](https://github.com/x7n/canoncast-team/issues/1)
uses the synthetic waiting run and SQLite DecisionGate from
[Canon Cast #7](https://github.com/x7n/canoncast/issues/7). The default scenario covers one
export brief decision. Use `npm run demo -- --launch` for the fresh launch-channel scenario. The card supplies illustrative summaries for ticket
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

The server binds only to 127.0.0.1 on an ephemeral port. It prints a local
simulation URL and two temporary private codes. Anyone with the reviewer
code or resulting Daily Work URL can act as the reviewer. Keep the terminal
private, use separate private browser sessions, and never forward, log or
screenshot codes or card URLs. Do not tunnel the server or use real data.
No Slack credentials, SDK, webhook or external messages are involved.

1. Open the simulated Slack URL. Anyone able to reach this local port can see
   the single run's waiting/resumed status. The message contains a generic
   review link without a secret, question, options or evidence.
2. Click **Review in Daily Work** and enter the denied viewer code. Expect
   HTTP 403 and “Access denied”. Close that session.
3. Repeat in a fresh session with the reviewer code. The local access form
   stands in for sign-in. The existing gate checks the actor before opening
   the private card and again when submitting. Each option submits immediately.
4. Choose one option. Expect “Run resumed” and the stored choice on reload.
   Click **Check simulated Slack** or refresh the original notification to see
   “Run resumed”. Status is read on demand. An already open tab needs a refresh.
   A second submission from a stale card returns HTTP 409.
5. Close private windows and stop with Ctrl+C to discard the in-memory run
   and revoke both codes. Relaunch for a fresh run.

### Handoff record

| Step | Performed by | Observation |
| --- | --- | --- |
| Relay fixture, API, build and access instructions | Manual coordination via Orca | Separate repositories and an explicit local build |
| Pause, authorize reads and writes, record resolution, resume | Canon Cast core | Automated HTTP tests use real SQLite, including denied, stale and repeated submissions and a second connection |
| Render permitted evidence, submit a choice and display stored state | Daily Work | Automated Chrome run at 375px verified denial, selection and refresh |
| Recruit teammate, present the card, time the handoff and count follow-ups | Manual, fresh trial pending | Founder Daily Work baseline 73.6 seconds with zero extra explanations (issue #3) |

For the comparison use `npm run demo -- --launch` with a reviewer unfamiliar
with the scenario. Provide the private code separately before timing. Record
time from showing the waiting Slack notification (including entry) to seeing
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
