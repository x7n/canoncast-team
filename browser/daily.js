import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { briefStatus, dispatchResolved, runLayout } from '../dispatch.js'
import { intake, pin } from '../layout.js'
import { options } from './views.js'
import { question, render } from './handoff.js'

// Reuse the exact reviewed snapshot and link even if GitHub is unavailable.
export async function dailyInput(dir, read = intake) {
  const file = join(dir, 'pilot.json')
  const saved = existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).input
  if (saved && !existsSync(join(dir, 'decision.sqlite'))) throw Error('Original decision database missing')
  const snapshot = pin(saved ? saved.snapshot : await read())
  const runId = saved ? saved.request.runId : randomUUID()
  if (!/^[0-9a-f-]{36}$/.test(runId)) throw Error('Invalid run')
  return { snapshot, request: { version: 1, runId, decisionId: 'mobile', revision: 1,
    reviewer: 'participant', question, options,
    evidence: [{ id: 'x7n.offerbound.27', revision: snapshot.updated_at.replaceAll(':', '-') }] } }
}

export function dailyActions(dir, input, gate, runner = runLayout) {
  const db = new DatabaseSync(join(dir, 'decision.sqlite'))
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS notifications(run TEXT PRIMARY KEY, sent INTEGER NOT NULL) STRICT`)
  const { runId, version, decisionId, revision, reviewer } = input.request
  let running = false
  return {
    close: () => db.close(),
    async handle({ operator, get, action, view, send, redirect, path, checkWorkspace, post, destination }) {
      const notice = db.prepare('SELECT sent FROM notifications WHERE run=?').get(runId)
      if (!operator && !notice) return send(403)
      const choice = view.resolution?.option
      const job = choice && briefStatus(dir, view)
      if (get) {
        if (action) return send(404)
        const result = running && job?.status !== 'completed' ? { ...job, status: 'running' } : job
        return send(200, render(operator ? 'operator' : 'reviewer', input.snapshot, notice, choice,
          result, runner === runLayout, destination), { 'Content-Type': 'text/html; charset=utf-8' })
      }
      if (operator && action === 'notify') {
        if (notice) return send(409)
        await checkWorkspace()
        // Once a POST might have left this process, never retry automatically or manually.
        if (!db.prepare('INSERT OR IGNORE INTO notifications VALUES (?, 0)').run(runId).changes)
          return send(409)
        try {
          await post()
        } catch {
          // The original link may already be in Slack. Show the durable uncertainty.
          return redirect(path)
        }
        db.prepare('UPDATE notifications SET sent=1 WHERE run=?').run(runId)
      } else if (!operator && options.includes(action)) {
        if (gate.resolve({ version, runId, decisionId, revision, option: action }, reviewer) !== 'resumed')
          return send(409)
      } else if (operator && action === 'start') {
        if (!notice || job?.status !== 'pending dispatch' || running) return send(409)
        running = true
        void dispatchResolved(dir, view, runner).catch(() => {
          console.error('Check the original dispatch claim.')
        }).finally(() => { running = false })
      } else return send(403)
      redirect(path)
    },
  }
}
