import { initializeDelivery, history, observe, claimAttempt, verify } from '../delivery.js'
import { reviewState, reviewAction, fixtureProposal } from '../run-review.js'
import { deliveryView, runReview } from './delivery.js'
import { catalogPriority } from '../team-issue.js'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { briefJob, briefStatus, dispatchResolved, initializeJobs, runLayout, runTeam } from '../dispatch.js'
import { intake, pin } from '../layout.js'
import { options } from './views.js'
import { question, render } from './handoff.js'

// Reuse the exact reviewed snapshot and link even if the provider is unavailable.
export async function dailyInput(dir, read, source, decision) {
  const file = join(dir, 'pilot.json')
  const saved = existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).input
  const team = source !== undefined
  const context = team && (saved ? source.restore(saved.snapshot) : await source.read())
  const snapshot = team ? context.snapshot : pin(saved ? saved.snapshot : await (read ?? intake)())
  const evidence = team ? context.evidence : { id: 'x7n.offerbound.27', revision: snapshot.updated_at.replaceAll(':', '-') }
  const runId = saved ? saved.request.runId : randomUUID()
  if (!/^[0-9a-f-]{36}$/.test(runId)) throw Error('Invalid run')
  const input = { snapshot, request: { version: 1, runId, decisionId: decision?.id ?? 'mobile', revision: 1,
    reviewer: 'participant', question: decision?.question ?? question,
    options: decision?.options ?? options,
    evidence: [evidence] } }
  if (saved) {
    // Validate before DecisionGate or any schema initializer can recreate lost state.
    const db = new DatabaseSync(join(dir, 'decision.sqlite'), { readOnly: true })
    try {
      const row = db.prepare('SELECT request FROM decision_runs WHERE run=?').get(runId)
      const notice = db.prepare('SELECT sent FROM notifications WHERE run=?').get(runId)
      db.prepare('SELECT id, scope FROM brief_jobs').get()
      if (row?.request !== JSON.stringify(input.request) || ![-1, 0, 1].includes(notice?.sent))
        throw Error('Original Daily Work state missing')
    } finally {
      db.close()
    }
  }
  return input
}

export function dailyActions(dir, input, gate, runner, delivery, fresh, provider, decision, propose) {
  const provide = propose ?? (provider === 'preview' && runner ? fixtureProposal : undefined)
  const db = new DatabaseSync(join(dir, 'decision.sqlite'))
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS notifications(run TEXT PRIMARY KEY, sent INTEGER NOT NULL) STRICT`)
  const { runId, version, decisionId, revision, reviewer } = input.request
  const run = decision && (!runner || decision === catalogPriority)
    ? (job, cwd, fd) => runTeam(input.snapshot, job, cwd, fd, runner)
    : runner ?? runLayout
  const live = runner === undefined || runner === runLayout
  initializeJobs(db)
  db.prepare('INSERT OR IGNORE INTO notifications VALUES (?, -1)').run(runId)
  function checkedHistory(view, sent) {
    const choice = view.resolution?.option
    const claim = db.prepare('SELECT id, scope FROM brief_jobs').get()
    if (claim && (claim.scope !== choice || claim.id !== briefJob(view).id))
      throw Error('Unexpected draft claim')
    return history(db, input.request, provider, sent, choice, claim?.id)
  }
  try {
    if (delivery && fresh) initializeDelivery(db, input.request, provider)
    if (delivery) {
      const { sent } = db.prepare('SELECT sent FROM notifications WHERE run=?').get(runId)
      checkedHistory(gate.view(runId, reviewer), sent)
    } else if (decision === catalogPriority ||
        db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='delivery_events'").get()) {
      throw Error('Missing delivery binding')
    }
  } catch (error) {
    db.close()
    throw error
  }
  let proposing = false
  let running = false
  let closed = false
  return {
    close() { closed = true; if (!running) db.close() },
    async handle({ operator, get, action, view, send, redirect, path, notification, active }) {
      const record = db.prepare('SELECT sent FROM notifications WHERE run=?').get(runId)
      if (!record) return send(503)
      const notice = record.sent === -1 ? undefined : record
      if (!operator && !notice) return send(403)
      const choice = view.resolution?.option
      if (delivery) checkedHistory(view, record.sent)
      const job = choice && briefStatus(dir, view, delivery)
      if (!get && action.startsWith('review-')) {
        if (!delivery || operator) return send(403)
        if (!choice || proposing) return send(409)
        const readReview = () => reviewState(checkedHistory(view, record.sent), briefStatus(dir, view, delivery))
        proposing = true
        try {
          const status = await reviewAction(db, action, readReview, provide, () => !closed && active())
          return status === 303 ? redirect(path) : send(status)
        } finally {
          proposing = false
        }
      }
      if (delivery) observe(db, runId, job, running)
      if (get) {
        if (action) return send(404)
        const result = running && job?.status !== 'completed' ? { ...job, status: 'running' } : job
        const events = delivery && checkedHistory(view, record.sent)
        const progress = events && deliveryView(events, result, operator)
        if (events && !operator && progress.verdict)
          progress.html += runReview(reviewState(events, result), provide, provide === fixtureProposal)
        return send(200, render(operator ? 'operator' : 'reviewer', input.snapshot, notice, choice,
          result, live, notification, decision, progress), { 'Content-Type': 'text/html; charset=utf-8' })
      }
      if (operator && action === 'notify') {
        if (notice) return send(409)
        await notification.check()
        if (!active()) throw Error('Session unavailable')
        // Once a POST might have left this process, never retry automatically or manually.
        if (!db.prepare('UPDATE notifications SET sent=0 WHERE run=? AND sent=-1').run(runId).changes)
          return send(409)
        try {
          await notification.deliver()
        } catch {
          // Delivery may have succeeded. Show the durable uncertainty.
          return redirect(path)
        }
        db.prepare('UPDATE notifications SET sent=1 WHERE run=?').run(runId)
      } else if (!operator && input.request.options.includes(action)) {
        if (gate.resolve({ version, runId, decisionId, revision, option: action }, reviewer) !== 'resumed')
          return send(409)
      } else if (operator && action === 'start') {
        if (!notice || job?.status !== 'pending dispatch' || running) return send(409)
        running = true
        const claim = delivery ? (conn, job) => claimAttempt(conn, runId, job, live) : undefined
        void dispatchResolved(dir, view, run, undefined, claim).catch(() => {
          console.error('Check the original dispatch claim.')
          // Reconcile immediately. A rolled-back claim has no receipt ID.
          return delivery ? briefStatus(dir, view, delivery) : undefined
        }).then(receipt => {
          if (delivery) observe(db, runId, receipt)
        }).catch(() => {
          console.error('Could not record dispatch evidence.')
        }).finally(() => {
          running = false
          if (closed) db.close()
        })
      } else if (delivery && !operator) {
        const status = verify(db, runId, job, action)
        if (status !== 'saved') return send(status === 'unsupported' ? 403 : 409)
      } else return send(403)
      redirect(path)
    },
  }
}
