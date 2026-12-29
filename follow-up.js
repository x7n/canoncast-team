import { randomUUID } from 'node:crypto'
import { draftRevision, checklist } from './delivery.js'

// A single link on the baseline is the uniqueness constraint. Publish the
// decision gate, notification and immutable pin in the same commit as the link.
export function createFollowUp(db, request, provider, approval) {
  const run = randomUUID()
  const baseline = request.runId
  const pin = followUpPin(request, provider, approval)
  db.exec('BEGIN IMMEDIATE')
  try {
    const linked = db.prepare(`INSERT INTO delivery_events(run,step,kind,actor,detail)
      VALUES(?,'review','followup','operator',?) ON CONFLICT(run,kind) DO NOTHING`)
      .run(baseline, run)
    if (linked.changes) {
      db.prepare('INSERT INTO decision_runs(run,request) VALUES(?,?)')
        .run(run, JSON.stringify({ ...request, runId: run }))
      db.prepare('INSERT INTO notifications VALUES(?,-1)').run(run)
      db.prepare(`INSERT INTO delivery_events(run,step,kind,actor,detail)
        VALUES(?,'input','pinned','system',?)`).run(run, JSON.stringify(pin))
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function followUpPin(request, provider, approval) {
  if (!approval?.candidate) throw Error('Missing approval')
  return {
    plan: approval.candidate, checklist, provider, evidence: request.evidence,
    baseline: request.runId, proposal: approval.proposal,
  }
}

export function startAction(approval) {
  return 'followup-' + draftRevision(approval)
}
