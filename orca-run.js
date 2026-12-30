import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { appendFileSync, existsSync, fstatSync, fsyncSync, mkdirSync, readFileSync, realpathSync, writeSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { briefJob, briefStatus, dispatchResolved } from './dispatch.js'
import { deliverySchema, draftRevision, observe } from './delivery.js'

const runId = 'synthetic-sort'
const view = { request: { runId }, resolution: {
  version: 1, decisionId: 'sort', revision: 1, option: 'ascending',
} }
const job = briefJob(view)
const pin = {
  version: 'synthetic-sort/v1',
  runner: 'Orca / codex chat',
  prompt: 'Synthetic exercise. Without tools, files, network, delegation or any external action, sort 42, 7, 19 numerically ascending. Reply only with the numbers separated by commas without spaces.',
  expected: '7,19,42',
  check: 'Exact text equality',
  steps: ['Pin task', 'Launch one chat', 'Observe reply', 'Verify output'],
}

const execute = promisify(execFile)

async function cli(...args) {
  const { HOME, PATH } = process.env
  const { stdout } = await execute('orca', [...args, '--environment', 'local', '--json'],
    { env: { HOME, PATH }, timeout: 30000, encoding: 'utf8' })
  const response = JSON.parse(stdout)
  if (!response.ok) throw Error('Orca command failed')
  return response.result
}

function sameWorkspace(worktreeId, folder) {
  if (typeof worktreeId !== 'string') return false
  // Only the first delimiter separates the repository ID from the full path.
  const separator = worktreeId.indexOf('::')
  return separator > 0 && worktreeId.slice(separator + 2) === folder
}

export function launchId({ outcome, worktreeId }, folder) {
  if (outcome?.kind !== 'structured' || !sameWorkspace(worktreeId, folder))
    throw Error('Unexpected Orca workspace or surface')
  return outcome.sessionId
}

export function matchesWorkspace({ places }, id, folder) {
  const place = places?.[0]
  return Array.isArray(places) && places.length === 1 && place?.hostId === 'local' &&
    place.orcaSessionId === id && sameWorkspace(place.worktreeId, folder)
}

export const orca = {
  async launch(folder, prompt, kind = 'folder') {
    await cli('repo', 'add', '--kind', kind, '--path', folder)
    const response = await cli('agent', 'launch', '--worktree', 'path:' + folder,
      '--agent', 'codex', '--surface', 'chat', '--prompt', prompt)
    return launchId(response, folder)
  },
  async matches(id, folder) {
    return matchesWorkspace(await cli('agent', 'show', 'orca_session_id:' + id), id, folder)
  },
  read(id) {
    return cli('agent', 'read', 'orca_session_id:' + id, '--limit', '100')
  },
}

function record(db, kind, detail, step = 'job', actor = 'system') {
  db.prepare('INSERT INTO delivery_events(run,step,kind,actor,attempt,detail) VALUES(?,?,?,?,?,?)')
    .run(runId, step, kind, actor, step === 'input' ? null : job.id, JSON.stringify(detail))
}

const line = event => JSON.stringify(event) + '\n'
export const session = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/

export function header(id, recovered = false) {
  return line({ type: 'thread.started', thread_id: id, recovered: recovered || undefined })
}

export function completion(text) {
  return line({ type: 'item.completed', item: {
    type: 'agent_message', phase: 'final_answer', text,
  } }) + line({ type: 'turn.completed' })
}

// The generic runner tolerates partial writes and arbitrary intermediate events.
// This adapter emits only one canonical sequence. Compare every byte, including
// any unterminated suffix, before reading Orca or publishing a verdict.
export function inspect(dir, file, events, resolved = view) {
  const job = briefJob(resolved)
  const receipt = briefStatus(dir, resolved, true)
  const bytes = readFileSync(file)
  const { thread: id, status, draft } = receipt
  const prior = events.find(e => e.kind === 'session')
  const recovery = events.find(e => e.kind === 'recovered')
  if (receipt.id !== job.id || (prior && prior.detail?.id !== id) ||
      (recovery && (recovery.detail?.id !== id || recovery.detail?.source !== 'agent show + read')))
    throw Error('Inconsistent session')
  const completed = events.find(e => e.kind === 'completed')
  const verified = events.find(e => e.kind === 'verified')
  if (completed || verified) {
    if (!prior || status !== 'completed' || completed?.detail?.revision !== draftRevision(draft) ||
        verified?.detail?.revision !== completed.detail.revision || verified.detail.output !== draft ||
        verified.detail.verdict !== (draft === pin.expected ? 'accept' : 'rework'))
      throw Error('Inconsistent evidence')
  }
  if (!bytes.length && status === 'unknown' && !prior && !recovery) return receipt
  if (typeof id !== 'string' || !session.test(id)) throw Error('Invalid session')
  const tail = status === 'completed' ? completion(draft) : ''
  if (status === 'completed' && bytes.equals(Buffer.from(header(id, true) + tail))) {
    if (!events.some(e => e.kind === 'uncertain') || (prior && !recovery))
      throw Error('Inconsistent recovery')
    return { ...receipt, recovered: true }
  }
  if (!['started', 'completed'].includes(status) || !bytes.equals(Buffer.from(header(id) + tail)))
    throw Error('Invalid normalized stream')
  return receipt
}

// A new directory is a new authorization. No launch path exists on resume.
export async function start(dir, adapter = orca) {
  mkdirSync(dir, { mode: 0o700 })
  dir = realpathSync(dir)
  const folder = join(dir, 'workspace')
  mkdirSync(folder, { mode: 0o700 })
  await dispatchResolved(dir, view, async (job, cwd, fd, prompt) => {
    const id = await adapter.launch(folder, prompt)
    if (typeof id !== 'string' || !session.test(id)) throw Error('Missing Orca session reference')
    const db = new DatabaseSync(join(dir, 'decision.sqlite'))
    try {
      db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE')
      if (fstatSync(fd).size) throw Error('Session already recorded')
      writeSync(fd, header(id))
      fsyncSync(fd)
      db.exec('COMMIT')
    } finally {
      db.close()
    }
  }, pin.prompt, db => {
    db.exec(deliverySchema)
    record(db, 'pinned', pin, 'input')
    record(db, 'dispatch', { runner: pin.runner }, 'job', 'operator')
  })
  return refresh(dir, adapter)
}

function trace(db) {
  return db.prepare('SELECT * FROM delivery_events WHERE run=? ORDER BY rowid').all(runId)
    .map(row => ({ ...row, detail: JSON.parse(row.detail) }))
}

function checked(db) {
  const events = trace(db)
  if (JSON.stringify(events[0]?.detail) !== JSON.stringify(pin) ||
      events[0].kind !== 'pinned' || events[1]?.kind !== 'dispatch' ||
      events.slice(1).some(e => e.attempt !== job.id)) throw Error('Invalid synthetic ledger')
  return events
}

export function sessionState(result, id) {
  if (result?.orcaSessionId === id && result?.kind === 'chat' && result.agent === 'codex') return result.state
}

export function reply(result, id, prompt = pin.prompt) {
  if (sessionState(result, id) !== 'done' ||
      result.limited !== false || result.entries?.length !== 2) return
  if (!Array.isArray(result.entries)) return
  const [input, output] = result.entries
  if (input?.kind === 'message' && input.role === 'user' && input.text === prompt &&
      output?.kind === 'message' && output.role === 'assistant' &&
      typeof output.text === 'string' && output.text.trim()) return output.text
}

export async function refresh(dir, adapter = orca, recoverId) {
  dir = realpathSync(dir)
  const db = new DatabaseSync(join(dir, 'decision.sqlite'), { readOnly: false })
  try {
    // Keep both reads of the initial stream under the writer lock. Release it
    // before calling Orca and inspect again under lock before appending.
    db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE')
    const before = checked(db)
    const file = join(dir, job.id.replaceAll(':', '-'), 'events.jsonl')
    const receipt = inspect(dir, file, before)
    // A sequence shared by CLI processes orders pending polls, even when the
    // latest poll repeats the previous state and adds no new trace event.
    let poll
    if (receipt.status === 'started' && !recoverId) {
      db.exec('CREATE TABLE IF NOT EXISTS orca_poll(run TEXT PRIMARY KEY, seq INTEGER NOT NULL) STRICT')
      db.exec('CREATE TABLE IF NOT EXISTS orca_applied(run TEXT PRIMARY KEY, seq INTEGER NOT NULL) STRICT')
      poll = db.prepare(`INSERT INTO orca_poll VALUES(?, 1)
        ON CONFLICT(run) DO UPDATE SET seq=seq+1 RETURNING seq`).get(runId).seq
    }
    db.exec('COMMIT')
    if (recoverId && (typeof recoverId !== 'string' || !session.test(recoverId) || receipt.status !== 'unknown' ||
        !before.some(e => e.kind === 'uncertain') || before.some(e => e.kind === 'session') ||
        !await adapter.matches(recoverId, join(dir, 'workspace')))) throw Error('Unsafe recovery')
    const id = recoverId || receipt.thread
    let result
    if (recoverId || (receipt.status === 'started' && session.test(id))) {
      try {
        if (recoverId || await adapter.matches(id, join(dir, 'workspace')))
          result = await adapter.read(id)
      } catch {
        // A failed read is uncertain. Keep the reference and allow another read.
        result = { orcaSessionId: id, state: 'unavailable' }
      }
    }
    const draft = reply(result, id)
    if (recoverId && !draft) throw Error('Missing matching reply')
    // Serialize concurrent readers and recover a completed stream after a crash.
    db.exec('BEGIN IMMEDIATE')
    const ledger = checked(db)
    const current = inspect(dir, file, ledger)
    if (current.thread !== receipt.thread) throw Error('Changed session')
    if (poll && current.status === 'started' &&
        !db.prepare(`INSERT INTO orca_applied VALUES(?, ?)
          ON CONFLICT(run) DO UPDATE SET seq=excluded.seq WHERE seq < excluded.seq`).run(runId, poll).changes) {
      db.exec('COMMIT')
      return ledger
    }
    if ((recoverId || current.status === 'started') && draft !== undefined) {
      // Keep provenance in the same durable stream as the recovered answer.
      // A rollback can then replay both together without another Orca call.
      const prefix = recoverId ? header(id, true) : ''
      appendFileSync(file, prefix + completion(draft), { flush: true })
    }
    const state = result?.state === 'unavailable' ? 'unavailable' : sessionState(result, id)
    const events = finish(db, inspect(dir, file, ledger), state)
    db.exec('COMMIT')
    return events
  } finally {
    db.close()
  }
}

export function pendingStatus(events) {
  const last = events.findLast(e => ['working', 'uncertain'].includes(e.kind) || e.kind.startsWith('status:'))
  return last?.detail?.status ?? last?.kind ?? 'unknown'
}

function finish(db, receipt, state) {
  const events = checked(db)
  const prior = Object.fromEntries(events.map(e => [e.kind, e.detail]))
  if (receipt.recovered && !prior.recovered)
    record(db, 'recovered', { id: receipt.thread, source: 'agent show + read' }, 'job', 'operator')
  if (receipt.thread && !prior.session)
    record(db, 'session', { id: receipt.thread }, 'job', 'runner')
  if (receipt.status === 'started' && state === 'working' && !prior.working)
    record(db, 'working', { reason: 'Waiting for Orca reply' })
  if (receipt.status === 'started' && state !== 'working' && !prior.unverified)
    record(db, 'unverified', { state: ['done', 'failed', 'cancelled', 'unavailable'].includes(state) ? state : 'unknown',
      reason: 'No complete matching single-turn reply' })
  observe(db, runId, receipt, state === 'working')
  // The ledger stores the first working and uncertain observations once each.
  // Append later transitions without overwriting history or logging every poll.
  if (receipt.status === 'started') {
    const status = state === 'working' ? 'working' : 'uncertain'
    const rows = trace(db)
    if (pendingStatus(rows) !== status) record(db, 'status:' + rows.length, { status })
  }
  if (receipt.status === 'completed' && !events.some(e => e.kind === 'verified'))
    record(db, 'verified', { output: receipt.draft, revision: draftRevision(receipt.draft),
      verdict: receipt.draft === pin.expected ? 'accept' : 'rework' }, 'verdict')
  return checked(db)
}

export function render(events) {
  const byKind = Object.fromEntries(events.map(e => [e.kind, e]))
  const intent = byKind.pinned.detail
  const verdict = byKind.verified?.detail
  const status = verdict ? 'completed / ' + verdict.verdict : pendingStatus(events)
  const elapsed = events.at(-1).at - events[0].at
  return [
    '# Canon Cast · ' + intent.version + ' · ' + status,
    '', '## Pre-run intent', '', intent.steps.join(' → '), '', intent.prompt,
    '', intent.check + ' against `' + intent.expected + '`.',
    '', '## Observed trace', '',
    events.map(e => e.kind).join(' → '), '',
    'Attempt `' + byKind.dispatch.attempt + '` · ' + intent.runner, '',
    ...events.map(e => '- ' + new Date(e.at).toISOString() + ' · ' + e.actor + ' · ' + e.kind +
      (e.detail && !['pinned', 'dispatch'].includes(e.kind) ? ' `' + JSON.stringify(e.detail).replaceAll('`', '\\u0060') + '`' : '')),
    '', 'Canon Cast observation window ' + elapsed + ' ms, including any restart or reconciliation delay.',
    '', '## Inference and limits', '',
    'No inferred execution steps. Internal scheduling, model, tokens, cost and provider timing are unknown.',
  ].join('\n')
}

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [, , mode, path, id] = process.argv
  if (!path || !['start', 'refresh', 'recover', 'plan'].includes(mode) ||
      (mode === 'recover' ? !id : id !== undefined))
    throw Error('Use start NEW_DIR, refresh DIR, recover DIR UUID or plan DIR')
  const dir = resolve(path)
  const events = mode === 'start' ? await start(dir) : await refresh(dir, orca, id)
  console.log(mode === 'plan' ? render(events) : JSON.stringify(events, null, 2))
}
