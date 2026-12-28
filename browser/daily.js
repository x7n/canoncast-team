import { pinTeamIssue, teamDecision } from '../team-issue.js'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { briefStatus, dispatchResolved, initializeJobs, runLayout, runTeam } from '../dispatch.js'
import { githubRead, intake, pin } from '../layout.js'
import { options } from './views.js'
import { question, render } from './handoff.js'

// Reuse the exact reviewed snapshot and link even if GitHub is unavailable.
export async function dailyInput(dir, read, url) {
  const file = join(dir, 'pilot.json')
  const saved = existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).input
  const team = url !== undefined
  const snapshot = team
    ? pinTeamIssue(url, saved ? saved.snapshot : await (read ?? githubRead)(url))
    : pin(saved ? saved.snapshot : await (read ?? intake)())
  const evidenceId = team ? createHash('sha256').update(JSON.stringify(snapshot)).digest('hex') : 'x7n.offerbound.27'
  const runId = saved ? saved.request.runId : randomUUID()
  if (!/^[0-9a-f-]{36}$/.test(runId)) throw Error('Invalid run')
  const input = { snapshot, request: { version: 1, runId, decisionId: team ? 'draft' : 'mobile', revision: 1,
    reviewer: 'participant', question: team ? teamDecision.question : question,
    options: team ? teamDecision.options : options,
    evidence: [{ id: evidenceId, revision: snapshot.updated_at.replaceAll(':', '-') }] } }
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

export function dailyActions(dir, input, gate, runner) {
  const db = new DatabaseSync(join(dir, 'decision.sqlite'))
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS notifications(run TEXT PRIMARY KEY, sent INTEGER NOT NULL) STRICT`)
  const { runId, version, decisionId, revision, reviewer } = input.request
  const team = decisionId === 'draft'
  const run = runner === undefined ? (team ? runTeam.bind(null, input.snapshot) : runLayout) : runner
  const live = runner === undefined || runner === runLayout
  initializeJobs(db)
  db.prepare('INSERT OR IGNORE INTO notifications VALUES (?, -1)').run(runId)
  let running = false
  return {
    close: () => db.close(),
    async handle({ operator, get, action, view, send, redirect, path, checkWorkspace, post, destination }) {
      const record = db.prepare('SELECT sent FROM notifications WHERE run=?').get(runId)
      if (!record) return send(503)
      const notice = record.sent === -1 ? undefined : record
      if (!operator && !notice) return send(403)
      const choice = view.resolution?.option
      const job = choice && briefStatus(dir, view)
      if (get) {
        if (action) return send(404)
        const result = running && job?.status !== 'completed' ? { ...job, status: 'running' } : job
        return send(200, render(operator ? 'operator' : 'reviewer', input.snapshot, notice, choice,
          result, live, destination, team), { 'Content-Type': 'text/html; charset=utf-8' })
      }
      if (operator && action === 'notify') {
        if (notice) return send(409)
        await checkWorkspace()
        // Once a POST might have left this process, never retry automatically or manually.
        if (!db.prepare('UPDATE notifications SET sent=0 WHERE run=? AND sent=-1').run(runId).changes)
          return send(409)
        try {
          await post()
        } catch {
          // The original link may already be in Slack. Show the durable uncertainty.
          return redirect(path)
        }
        db.prepare('UPDATE notifications SET sent=1 WHERE run=?').run(runId)
      } else if (!operator && input.request.options.includes(action)) {
        if (gate.resolve({ version, runId, decisionId, revision, option: action }, reviewer) !== 'resumed')
          return send(409)
      } else if (operator && action === 'start') {
        if (!notice || job?.status !== 'pending dispatch' || running) return send(409)
        running = true
        void dispatchResolved(dir, view, run).catch(() => {
          console.error('Check the original dispatch claim.')
        }).finally(() => { running = false })
      } else return send(403)
      redirect(path)
    },
  }
}
