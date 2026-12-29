import { initializeDelivery, history, observe, claimAttempt, verify } from '../delivery.js'
import { recordedApproval, reviewState, reviewAction, fixtureProposal } from '../run-review.js'
import { isDeepStrictEqual } from 'node:util'
import { createFollowUp, followUpPin, startAction } from '../follow-up.js'
import { deliveryView, runReview, comparison } from './delivery.js'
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
  const db = new DatabaseSync(join(dir, 'decision.sqlite'))
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS notifications(run TEXT PRIMARY KEY, sent INTEGER NOT NULL) STRICT`)
  const { runId, version, decisionId, revision, reviewer } = input.request
  const run = decision && (!runner || decision === catalogPriority)
    ? (job, cwd, fd) => runTeam(input.snapshot, job, cwd, fd, runner)
    : runner ?? runLayout
  const live = runner === undefined || runner === runLayout
  const provide = propose ?? (provider === 'preview' && !live ? fixtureProposal : undefined)
  initializeJobs(db)
  db.prepare('INSERT OR IGNORE INTO notifications VALUES (?, -1)').run(runId)
  function checkedHistory(view, sent, pin) {
    const choice = view.resolution?.option
    const id = choice && briefJob(view).id
    const claim = db.prepare('SELECT id, scope FROM brief_jobs WHERE id=?').get(id || '')
    if (claim && claim.scope !== choice) throw Error('Unexpected draft claim')
    return history(db, view.request, provider, sent, choice, claim?.id, pin)
  }

  function followUp(events, job) {
    const current = events.reviewed && reviewState(events, job)?.decision
    const child = events.followup?.detail
    if (!events.followup) return { approval: current }
    const approval = current ?? recordedApproval(events)
    const pin = followUpPin(input.request, provider, approval)
    const view = gate.view(child, reviewer)
    const record = db.prepare('SELECT sent FROM notifications WHERE run=?').get(child)
    if (child === runId || !isDeepStrictEqual(view?.request, { ...input.request, runId: child }) ||
        ![-1, 0, 1].includes(record?.sent)) throw Error('Missing follow-up state')
    return { approval, readOnly: !current, view, record, pin, events: checkedHistory(view, record.sent, pin) }
  }
  try {
    if (delivery && fresh) initializeDelivery(db, input.request, provider)
    if (delivery) {
      const { sent } = db.prepare('SELECT sent FROM notifications WHERE run=?').get(runId)
      const view = gate.view(runId, reviewer)
      const events = checkedHistory(view, sent)
      const child = events.followup && followUp(events, briefStatus(dir, view, true)).view
      const expected = child ? [view, child] : [view]
      const ids = expected.filter(v => v.resolution).map(v => briefJob(v).id)
      if (db.prepare('SELECT run FROM decision_runs').all().length !== expected.length ||
          db.prepare('SELECT id FROM brief_jobs').all().some(row => !ids.includes(row.id)))
        throw Error('Unexpected run or draft claim')
    } else if (decision === catalogPriority ||
        db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='delivery_events'").get()) {
      throw Error('Missing delivery binding')
    }
  } catch (error) {
    db.close()
    throw error
  }
  let proposing = false
  let runningRun
  let closed = false
  return {
    close() { closed = true; if (!runningRun) db.close() },
    async handle({ operator, get, action, view: original, send, redirect, path, candidate, notification, active }) {
      const root = db.prepare('SELECT sent FROM notifications WHERE run=?').get(input.request.runId)
      if (!root || (!operator && root.sent === -1)) return send(403)
      const baseline = delivery && checkedHistory(original, root.sent)
      const baseJob = original.resolution && briefStatus(dir, original, delivery)
      const next = baseline && followUp(baseline, baseJob)
      if (candidate && !next.view) return send(403)
      const view = candidate ? next.view : original
      const record = candidate ? next.record : root
      const { runId } = view.request
      const running = runningRun === runId
      const notice = record.sent === -1 ? undefined : record
      if (!operator && !notice) return send(403)
      if (!get && next?.readOnly) return send(409)
      const choice = view.resolution?.option
      const job = candidate ? choice && briefStatus(dir, view, delivery) : baseJob
      if (!get && action.startsWith('followup-')) {
        if (!operator || candidate || !delivery) return send(403)
        if (!next.approval?.candidate || action !== startAction(next.approval)) return send(409)
        if (!next.view) createFollowUp(db, input.request, provider, next.approval)
        return redirect(path + 'candidate/')
      }
      if (!get && action.startsWith('review-')) {
        if (!delivery || operator || candidate) return send(403)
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
      if (delivery && !next?.readOnly) observe(db, runId, job, running)
      if (get) {
        if (action) return send(404)
        const result = running && job?.status !== 'completed' ? { ...job, status: 'running' } : job
        const events = delivery && checkedHistory(view, record.sent, candidate ? next.pin : undefined)
        const progress = events && deliveryView(events, result, operator)
        if (events && !candidate && !operator && progress.verdict)
          progress.html += runReview(reviewState(events, result), provide)
        if (next?.approval?.candidate && (operator || next.record?.sent >= 0)) {
          const childJob = candidate ? result : next.view?.resolution && briefStatus(dir, next.view, true)
          progress.html += comparison(baseline, next.approval, candidate ? events : next.events, childJob, candidate, !next.readOnly)
        }
        if (next?.readOnly) {
          progress.html += '<section>Read only · Restore the original baseline draft evidence to continue.</section>'
          progress.readOnly = true
          progress.controls = ''
        }
        return send(200, render(operator ? 'operator' : 'reviewer', input.snapshot, notice, choice,
          result, live, notification, decision, progress), { 'Content-Type': 'text/html; charset=utf-8' })
      }
      if (operator && action === 'notify') {
        if (notice) return send(409)
        await notification.check()
        if (!active()) throw Error('Session unavailable')
        // Workspace validation yielded control. Recheck the linked run and
        // original evidence immediately before claiming the notification.
        if (candidate) {
          const latest = followUp(checkedHistory(original, root.sent), briefStatus(dir, original, true))
          if (latest.readOnly || latest.view?.request.runId !== runId ||
              !isDeepStrictEqual(latest.pin, next.pin)) return send(409)
        }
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
        runningRun = runId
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
          runningRun = undefined
          if (closed) db.close()
        })
      } else if (delivery && !operator) {
        const status = verify(db, checkedHistory(view, record.sent, candidate ? next.pin : undefined), job, action)
        if (status !== 'saved') return send(status === 'unsupported' ? 403 : 409)
      } else return send(403)
      redirect(path)
    },
  }
}
