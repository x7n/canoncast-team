import { createHash } from 'node:crypto'

// Published with the application. Keep this definition immutable for pinned runs.
export const plan = {
  version: 'issue-draft/v1',
  strategy: 'runner-default/v1',
  steps: [
    ['input', null, 'Define', 'Pin the issue and revision'],
    ['notice', 'input', 'Notify', 'Operator initiates the reviewer handoff'],
    ['choice', 'notice', 'Decide', 'Reviewer selects one scope'],
    ['job', 'choice', 'Draft', 'Operator starts one read-only draft'],
    ['verdict', 'job', 'Verify', 'Reviewer checks the draft against the selected scope and issue'],
  ],
}

export const deliverySchema = `CREATE TABLE delivery_events(
      run TEXT NOT NULL, step TEXT NOT NULL, kind TEXT NOT NULL,
      at INTEGER DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
      actor TEXT NOT NULL, attempt TEXT, detail TEXT,
      PRIMARY KEY(run,kind)
    ) STRICT;`

export function initializeDelivery(db, request, provider) {
  // The existing decision and notification writers use separate connections.
  // Triggers couple their observations to the authoritative commits.
  db.exec(`BEGIN IMMEDIATE;
${deliverySchema}
    CREATE TRIGGER delivery_notice AFTER UPDATE OF sent ON notifications BEGIN
      INSERT INTO delivery_events(run, step, kind, actor)
      VALUES(new.run,'notice',CASE new.sent WHEN 0 THEN 'claimed' ELSE 'confirmed' END,
        CASE new.sent WHEN 0 THEN 'operator' ELSE 'provider' END);
    END;
    CREATE TRIGGER delivery_choice AFTER UPDATE OF resolution ON decision_runs BEGIN
      INSERT INTO delivery_events(run, step, kind, actor, detail)
      VALUES(new.run,'choice','decided','reviewer',json_extract(new.resolution,'$.option'));
    END;`)
  db.prepare("INSERT INTO delivery_events(run,step,kind,actor,detail) VALUES(?,'input','pinned','system',?)")
    .run(request.runId, JSON.stringify({ plan, provider, evidence: request.evidence }))
  db.exec('COMMIT')
}

export function history(db, request, provider, sent, choice, attempt, pin) {
  const { runId, evidence } = request
  const rows = db.prepare('SELECT * FROM delivery_events WHERE run=? ORDER BY rowid').all(runId)
  const events = Object.fromEntries(rows.map(row => [row.kind, row]))
  const { pinned, claimed, confirmed, decided, dispatch, completed, verified } = events
  if (pinned?.detail !== JSON.stringify(pin ?? { plan, provider, evidence }) ||
      Boolean(claimed) !== (sent >= 0) || Boolean(confirmed) !== (sent === 1) ||
      decided?.detail !== choice || (choice && !claimed) ||
      dispatch?.attempt !== attempt || (dispatch && !choice) ||
      rows.some(row => ['job', 'verdict'].includes(row.step) && (!attempt || row.attempt !== attempt)))
    throw Error('Inconsistent delivery history')
  const result = completed && JSON.parse(completed.detail)
  const review = verified && JSON.parse(verified.detail)
  if ((completed && !/^[a-f0-9]{64}$/.test(result.revision)) ||
      (verified && (!completed || review.revision !== result.revision ||
        !['accept', 'rework'].includes(review.verdict) ||
        ((pin || review.binding !== undefined) &&
         JSON.stringify(review.binding) !== JSON.stringify(binding(events))))))
    throw Error('Inconsistent draft verification')
  return events
}

export function claimAttempt(db, runId, job, live) {
  db.prepare(`INSERT INTO delivery_events(run,step,kind,actor,attempt,detail)
    VALUES(?,'job','dispatch','operator',?,?)`).run(runId, job.id, live ? 'Codex · OpenAI · low effort' : 'Mock')
}

export function draftRevision(draft) {
  return createHash('sha256').update(JSON.stringify(draft)).digest('hex')
}

// Observation time can lag completion after a restart. Never infer provider time.
export function observe(db, runId, receipt, running = false) {
  if (!receipt?.id) return
  const record = db.prepare(`INSERT INTO delivery_events(run,step,kind,actor,attempt,detail)
    SELECT ?, 'job', ?, ?, ?, ?
    WHERE NOT EXISTS (SELECT 1 FROM delivery_events WHERE run=? AND kind='completed')
    ON CONFLICT(run,kind) DO NOTHING`)
  if (receipt.thread) record.run(runId, 'thread', 'runner', receipt.id, null, runId)
  if (receipt.status === 'completed') {
    record.run(runId, 'completed', 'runner', receipt.id, JSON.stringify({
      revision: draftRevision(receipt.draft), model: receipt.model, usage: receipt.usage,
    }), runId)
  } else if (!running) record.run(runId, 'uncertain', 'system', receipt.id, null, runId)
}

// Historic baseline verdicts predate bindings. Every new form commits to the
// exact run, graph, checklist text and completed attempt, even for equal drafts.
export const checklist = [
  'Compare the draft with the selected scope.',
  'Check the draft against the pinned issue and revision.',
]

function binding({ pinned, completed }) {
  const { plan } = JSON.parse(pinned.detail)
  const version = plan.checklists?.verdict ?? null
  return {
    run: pinned.run, attempt: completed.attempt,
    revision: JSON.parse(completed.detail).revision,
    plan: draftRevision(plan), checklist: version, checklistRevision: version && draftRevision(checklist),
  }
}

export function verdictToken(events) {
  return draftRevision(binding(events))
}

export function verify(db, events, job, action) {
  const match = /^(accept|rework)-([a-f0-9]{64})$/.exec(action)
  if (!match) return 'unsupported'
  const [, verdict, token] = match
  if (!events.completed || job?.status !== 'completed' || token !== verdictToken(events))
    return 'conflict'
  const revision = draftRevision(job.draft)
  const runId = events.pinned.run
  return db.prepare(`INSERT INTO delivery_events(run,step,kind,actor,attempt,detail)
    SELECT run,'verdict','verified','reviewer',attempt,? FROM delivery_events
    WHERE run=? AND kind='completed' AND attempt=? AND json_extract(detail,'$.revision')=?
    ON CONFLICT(run,kind) DO NOTHING`).run(JSON.stringify({ verdict, revision, binding: binding(events) }), runId, job.id, revision).changes ? 'saved' : 'conflict'
}
