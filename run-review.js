import { isDeepStrictEqual } from 'node:util'
import { plan, draftRevision as digest } from './delivery.js'

// Exclude issue and draft text, identities, runner traces, paths and arbitrary event details.
export function snapshot(events, job) {
  const { completed, verified } = events
  if (!verified || job?.status !== 'completed' || job.id !== completed.attempt ||
      digest(job.draft) !== JSON.parse(completed.detail).revision) return
  return recordedSnapshot(events)
}

export function observedWaits({ pinned, claimed, decided, dispatch, completed, verified }) {
  const wait = (id, reason, start, end) => ({
    id, reason, from: start.kind, to: end.kind, start: start.at, end: end.at,
    ms: Number.isSafeInteger(start.at) && Number.isSafeInteger(end.at) && end.at >= start.at
      ? end.at - start.at : null,
  })
  return [
    wait('W1', 'Operator handoff', pinned, claimed),
    wait('W2', 'Reviewer decision', claimed, decided),
    wait('W3', 'Operator dispatch', decided, dispatch),
    wait('W4', 'Draft result', dispatch, completed),
    wait('W5', 'Reviewer verification', completed, verified),
  ]
}

function recordedSnapshot({ pinned, claimed, decided, dispatch, completed, verified }) {
  const pin = JSON.parse(pinned.detail)
  const { verdict, revision } = JSON.parse(verified.detail)
  if (!isDeepStrictEqual(pin.plan, plan)) throw Error('Unexpected plan')
  return {
    run: pinned.run, plan: pin.plan, sources: pin.evidence,
    scope: decided.detail, outcome: { verdict, revision },
    waits: observedWaits({ pinned, claimed, decided, dispatch, completed, verified }),
    unknown: 'Cause of delay, queue time, runner runtime and reviewer availability are unknown.',
  }
}

const edit = { step: 'verdict', field: 'checklist', before: null, after: 'scope-and-source/v1' }
const guardrails = ['Keep human verification mandatory', 'Preserve scope, dependencies and read-only dispatch']

// Offline stand-in for a tools-disabled proposal model. Adapter returns JSON text.
export function fixtureProposal(evidence) {
  return JSON.stringify({
    base: evidence.plan.version, snapshot: digest(evidence), edit, evidence: ['W5'],
    hypothesis: 'A checklist may make the scope and source comparison easier.',
    impact: 'Potentially shorter verification wait.',
    uncertainty: 'One observation cannot establish the cause or predict savings.',
    guardrails,
  })
}

export function validate(text, evidence) {
  if (typeof text !== 'string' || text.length > 4096) throw Error('Invalid response')
  const p = JSON.parse(text)
  const { hypothesis, impact, uncertainty } = p
  const allowed = {
    base: plan.version, snapshot: digest(evidence), edit, evidence: ['W5'],
    hypothesis, impact, uncertainty, guardrails,
  }
  if (!isDeepStrictEqual(evidence.plan, plan) || !isDeepStrictEqual(p, allowed) ||
      !evidence.waits.some(w => w.id === 'W5' && w.ms !== null) ||
      [hypothesis, impact, uncertainty].some(s => typeof s !== 'string' || !s.trim() ||
        s.length > 300 || !s.isWellFormed() || /[\p{Cc}\p{Cf}]/u.test(s))) throw Error('Invalid proposal')
  return p
}

// Build from the trusted graph. No model-supplied instructions or graph fragments.
function decisionFor(action, proposal) {
  const id = digest(proposal)
  const candidate = action === 'approve' ? {
    ...plan, version: plan.version + '/candidate/' + id,
    checklists: { verdict: edit.after },
  } : null
  return { action, proposal: id, candidate }
}

export function reviewState(events, job) {
  return validateReview(events, snapshot(events, job))
}

// Recover lineage for an already pinned child only. New actions still require
// the original draft to match the ledger via reviewState.
export function recordedApproval(events) {
  if (events.followup && events.verified)
    return validateReview(events, recordedSnapshot(events))?.decision
}

function validateReview(events, evidence) {
  if (!evidence) return
  const state = { evidence, id: digest(evidence), measurable: evidence.waits.find(w => w.id === 'W5').ms !== null }
  const { proposed, reviewed, proposalClaim } = events
  if (proposalClaim) state.claimed = true
  if (proposed) {
    const record = JSON.parse(proposed.detail)
    if (!isDeepStrictEqual(record.evidence, evidence)) throw Error('Stale evidence')
    state.proposal = validate(JSON.stringify(record.proposal), evidence)
    state.id = digest(state.proposal)
    state.fixture = record.fixture
  }
  if (reviewed) {
    const decision = JSON.parse(reviewed.detail)
    if (!proposed || !['approve', 'reject'].includes(decision.action) ||
        !isDeepStrictEqual(decision, decisionFor(decision.action, state.proposal)))
      throw Error('Inconsistent review')
    state.decision = decision
  }
  return state
}

// An offline form must never authorize a model call after a configuration change.
export function proposalVerb(provide) {
  if (provide.cents) return 'propose-claude-' + provide.cents + 'c'
  return provide === fixtureProposal ? 'propose-offline' : 'propose-model'
}

// The ledger primary key permits one proposal and one terminal decision per run.
// Approval and the complete candidate are a single atomic insert.
export async function reviewAction(db, action, read, provide, active) {
  const state = read()
  if (!state?.measurable || state.decision) return 409
  const { evidence, proposal, id } = state
  let kind, detail
  if (!proposal && provide && action === 'review-' + proposalVerb(provide) + '-' + id) {
    if (!active()) return 403
    const fixture = provide === fixtureProposal
    if (state.claimed) return 409
    // Autocommit before crossing the provider boundary. A crashed process leaves
    // the claim intact. The run key also blocks a changed budget after restart.
    if (!fixture) {
      const claim = db.prepare(`INSERT INTO delivery_events(run,step,kind,actor,detail)
        SELECT ?,'review','proposalClaim','reviewer',?
        WHERE NOT EXISTS (SELECT 1 FROM delivery_events WHERE run=? AND kind='proposed')
        ON CONFLICT(run,kind) DO NOTHING`).run(evidence.run, action, evidence.run)
      if (!claim.changes) return 409
    }
    let response
    try {
      response = await provide(structuredClone(evidence), {
        base: plan.version, snapshot: id, edit: { ...edit }, evidence: ['W5'], guardrails: [...guardrails],
      })
    } catch {
      return 303 // Refresh into the durable uncertain state. Never expose runner errors.
    }
    if (!active()) return 403
    if (read()?.id !== id) return 409
    let validated
    try {
      validated = validate(response, evidence)
    } catch {
      return 303
    }
    // A concurrent live claim excludes a stale offline form, and vice versa.
    return db.prepare(`INSERT INTO delivery_events(run,step,kind,actor,detail)
      SELECT ?,'review','proposed','reviewer',?
      WHERE (SELECT detail FROM delivery_events WHERE run=? AND kind='proposalClaim') IS ?
      ON CONFLICT(run,kind) DO NOTHING`)
      .run(evidence.run, JSON.stringify({ evidence, proposal: validated, fixture }),
        evidence.run, fixture ? null : action).changes ? 303 : 409
  } else if (proposal && ['review-approve-' + id, 'review-reject-' + id].includes(action)) {
    kind = 'reviewed'
    detail = decisionFor(action.split('-')[1], proposal)
  } else return 409
  return db.prepare(`INSERT INTO delivery_events(run,step,kind,actor,detail)
    VALUES(?,'review',?,'reviewer',?) ON CONFLICT(run,kind) DO NOTHING`)
    .run(evidence.run, kind, JSON.stringify(detail)).changes ? 303 : 409
}
