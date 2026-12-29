import { fixtureProposal, proposalVerb } from '../run-review.js'
import { plan, draftRevision } from '../delivery.js'
import { escape } from './views.js'

export function elapsed(start, end) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) return 'unknown'
  const seconds = (end - start) / 1000
  return seconds < 60 ? seconds + ' s' : Math.floor(seconds / 60) + ' min ' + Math.floor(seconds % 60) + ' s'
}

export function deliveryView(events, result, operator) {
  const { pinned, claimed, confirmed, decided, dispatch, completed, verified } = events
  const { provider, evidence } = JSON.parse(pinned.detail)
  const receipt = completed && JSON.parse(completed.detail)
  const matches = receipt && result?.status === 'completed' && receipt.revision === draftRevision(result.draft)
  const verdict = matches && verified ? (JSON.parse(verified.detail).verdict === 'accept'
    ? 'Draft accepted' : 'Rework requested') : undefined
  const states = {
    input: 'Pinned',
    notice: confirmed ? 'Confirmed' : claimed ? 'Delivery uncertain' : 'Waiting for operator',
    choice: decided ? escape(decided.detail) : claimed ? 'Waiting for reviewer' : 'Waiting for handoff',
    job: completed ? matches ? 'Completed' : 'Check evidence' : dispatch ?
      result?.status === 'running' ? 'Running' : 'Reconcile launch' : decided ? 'Waiting for operator' : 'Waiting for decision',
    verdict: verdict ?? (verified ? 'Check evidence' : matches ? 'Waiting for reviewer' : 'Waiting for draft'),
  }
  const names = Object.fromEntries(plan.steps.map(([id,, name]) => [id, name]))
  const graph = plan.steps.map(([id,, name]) =>
    `<div class="${eventsFor(id).length ? 'observed' : ''}"><b>${name}</b><br>${states[id]}</div>`).join('')
  function eventsFor(id) {
    return Object.values(events).filter(row => row.step === id)
  }
  function observation(row) {
    const time = Number.isSafeInteger(row.at) ? new Date(row.at).toISOString() : 'unknown'
    return `<div>${time} · ${row.actor} · ${row.kind}</div>`
  }
  const list = plan.steps.map(([id, dependency, name, expected]) =>
    `<li><b>${name} · ${states[id]}</b> — ${expected}${dependency ? ' (after ' + names[dependency] + ')' : ''}
      ${eventsFor(id).map(observation).join('')}</li>`).join('')
  const usage = receipt?.usage
  const attempt = dispatch ? `<p>Recorded attempt 1 · ${escape(dispatch.detail)} · ${plan.strategy}
    ${operator ? ' · ' + escape(dispatch.attempt) : ''}<br>
    Requested model · runner default (ID unknown) · Reported model · ${escape(receipt?.model ?? 'unknown')}<br>
    Tokens in/out · ${usage ? usage.input + '/' + usage.output : 'unknown'} · Cost, queue, runtime and fallback · unknown</p>` : ''
  const now = Date.now()
  const intervals = [
    ['Operator handoff', pinned, claimed],
    ['Decision from handoff claim', claimed, decided],
    ['Operator dispatch', decided, dispatch],
    ['Claim to observed result', dispatch, completed],
  ]
  if (verified || matches) intervals.push(['Reviewer verification', completed, verified])
  const waits = intervals.filter(([, from]) => from).map(([label, from, to]) =>
    label + ' · ' + elapsed(from.at, to ? to.at : now) + (to ? '' : ' so far'))
  if (completed && !verified && !matches) waits.push('Reviewer verification · unavailable (check evidence)')
  const controls = matches && !verified && !operator ?
    `<h3>Does this draft match the issue and selected scope?</h3>
     <p>Record one final verdict. Rework requires a new run.</p>
     <form method="post" action="./accept-${receipt.revision}"><button>Accept draft</button></form>
     <form method="post" action="./rework-${receipt.revision}"><button>Request rework</button></form>` : ''
  return { unavailable: receipt && !matches, verdict, controls, html: `<section aria-label="Delivery">
    <small>Delivery · ${plan.version} · ${escape(provider)}</small>
    <h2>Plan and progress</h2>
    <div class="flow" aria-hidden="true">${graph}</div>
    <details><summary>Steps, observed times and evidence</summary>
      <p>Run ${escape(pinned.run)} · <a href="#issue">Pinned issue</a> · ${escape(evidence[0].id)} @ ${escape(evidence[0].revision)}</p>
      <ol>${list}</ol><h3>Elapsed between observations</h3><p>${waits.join('<br>')}</p>${attempt}
      ${receipt ? `<p>${matches ? '<a href="#draft">Draft evidence</a>' : 'Original draft unavailable'} · SHA-256 of JSON string · ${receipt.revision}</p>` : ''}
    </details></section>` }
}

export function runReview(state, provider) {
  if (!state) return ''
  const { evidence, proposal, decision, id } = state
  const button = (verb, label) =>
    `<form method="post" action="./review-${verb}-${id}"><button>${label}</button></form>`
  const waits = evidence.waits.map(w =>
    `<li>${w.id} · ${w.reason} · ${w.ms === null ? 'unknown' : elapsed(0, w.ms)}</li>`).join('')
  const diff = proposal ? `<h3>${state.fixture ? 'Offline fixture' : 'Model proposal'} · ${escape(proposal.base)}</h3>
    <p>Verify · Checklist<br>− None<br>+ Compare the draft with the selected scope, then check the pinned issue
    (${proposal.edit.after})</p>
    <p>Evidence · ${proposal.evidence.join(', ')}<br>Hypothesis · ${escape(proposal.hypothesis)}
    <br>Predicted impact · ${escape(proposal.impact)}<br>Uncertainty · ${escape(proposal.uncertainty)}</p>
    <p>Guardrails · ${proposal.guardrails.join(' · ')}</p>
    ${decision ? (decision.candidate ? 'Reviewer approved · Candidate saved for a subsequent run · ' +
      escape(decision.candidate.version) : 'Reviewer rejected · No candidate created')
    : button('approve', 'Approve candidate') + button('reject', 'Reject proposal')}`
    : !state.measurable ? 'Verification interval unknown. Proposal unavailable.'
    : !provider ? 'Proposal provider unavailable' : button(proposalVerb(provider), provider === fixtureProposal ? 'Request offline fixture' : 'Request model proposal')
  return `<section aria-label="Run Review"><h2>Run Review</h2>
    <p>${escape(evidence.plan.version)} · ${escape(evidence.scope)} · ${escape(evidence.outcome.verdict)}
    <br>${evidence.sources.map(s => escape(s.id) + ' @ ' + escape(s.revision)).join(', ')}
    <br>Draft · ${escape(evidence.outcome.revision)}</p>
    <h3>Observed intervals</h3><ul>${waits}</ul><p>${evidence.unknown}</p>
    <p>The original plan stays pinned. Candidates require separate adoption.</p>${diff}</section>`
}
