import { teamPrompt } from './team-issue.js'
import { promptFor } from './layout.js'
import { pilotInput, restorePrompt } from './restore.js'
import { spawn } from 'node:child_process'
import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'

// Only complete, newline-terminated events count, even during a concurrent write.
function reconcile(file, job, delivery) {
  let events
  try {
    events = readFileSync(file, 'utf8').split('\n').slice(0, -1).map(line => JSON.parse(line))
  } catch {
    return { ...job, status: 'unknown' }
  }
  const first = events[0]
  if (first?.type !== 'thread.started' || !first.thread_id) return { ...job, status: 'unknown' }
  const receipt = { ...job, thread: first.thread_id }
  const message = events.findLast(e => e?.type === 'item.completed' && e.item?.type === 'agent_message' && e.item.phase === 'final_answer')
  if (events.at(-1)?.type === 'turn.completed' && typeof message?.item.text === 'string') {
    const result = { ...receipt, status: 'completed', draft: message.item.text }
    if (!delivery) return result
    if (!result.draft.trim()) return { ...receipt, status: 'unknown' }
    const { model, usage } = events.at(-1)
    if (typeof model === 'string' && /^[a-zA-Z0-9._-]{1,80}$/.test(model)) result.model = model
    if (Number.isSafeInteger(usage?.input_tokens) && Number.isSafeInteger(usage.output_tokens) &&
        usage.input_tokens >= 0 && usage.output_tokens >= 0)
      result.usage = { input: usage.input_tokens, output: usage.output_tokens }
    return result
  }
  return { ...receipt, status: 'started' }
}

function launch(job, cwd, stdout, prompt) {
  const args = ['exec', '--json', '--ephemeral', '--ignore-user-config',
    '--skip-git-repo-check', '--no-subagents', '--sandbox', 'read-only',
    ...['shell_tool', 'unified_exec', 'apps', 'computer_use', 'image_generation',
      'view_image', 'mcp_connection_sharing'].flatMap(name => ['--disable', name]),
    '-c', 'mcp_servers={}', '-c', 'web_search="disabled"',
    '-c', 'model_provider="openai"', '-c', 'model_reasoning_effort="low"',
    prompt]
  const { HOME, PATH, CODEX_HOME } = process.env
  return new Promise(resolve => {
    const child = spawn('codex', args, { cwd, env: { HOME, PATH, CODEX_HOME },
      timeout: 90000, killSignal: 'SIGKILL', stdio: ['ignore', stdout, 'ignore'] })
    child.once('error', resolve)
    child.once('close', resolve)
  })
}

export function briefJob({ request, resolution }) {
  const { version, decisionId, revision, option } = resolution
  return { id: ['brief', version, request.runId, decisionId, revision].join(':'), option }
}

function jobDir(dir, id) {
  return join(dir, id.replaceAll(':', '-'))
}

// Called only after reviewer authorization. A refresh must never claim work.
export function briefStatus(dir, view, delivery = false) {
  const job = briefJob(view)
  const db = new DatabaseSync(join(dir, 'decision.sqlite'), { readOnly: true })
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='brief_jobs'").get() ||
        !db.prepare('SELECT 1 FROM brief_jobs WHERE id=? AND scope=?').get(job.id, job.option))
      return { status: 'pending dispatch' }
  } finally {
    db.close()
  }
  return reconcile(join(jobDir(dir, job.id), 'events.jsonl'), job, delivery)
}

export async function dispatch(dir, run = launch) {
  const { DecisionGate, fixture } = await import('./server.js')
  const path = join(dir, 'decision.sqlite')
  let input
  try {
    input = JSON.parse(readFileSync(join(dir, 'pilot.json'), 'utf8')).input
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  if (input !== undefined && !isDeepStrictEqual(input, pilotInput('offerbound-19')))
    return { status: 'blocked' }
  const request = input?.request ?? fixture.request
  const { runId, reviewer } = request
  const gate = new DecisionGate(path)
  let view
  try {
    view = gate.view(runId, reviewer)
  } finally {
    gate.close()
  }
  if (view?.status !== 'resumed' || !isDeepStrictEqual(view.request, request) ||
      !(input ? request.options : ['editors', 'viewers']).includes(view.resolution.option)) return { status: 'blocked' }

  // Core never revises a resumed run. The committed decision doubles as pending work.
  const job = briefJob(view)
  const { id, option } = job
  const prompt = input ? restorePrompt(input, option) :
    `Synthetic job ${id}. Without tools, draft one short sentence for an export brief ` +
    `for ${option} only. Do not imply permissions changed. Return only the sentence.`
  return dispatchResolved(dir, view, run, prompt)
}

export function initializeJobs(db) {
  db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS brief_jobs(id TEXT PRIMARY KEY, scope TEXT NOT NULL) STRICT`)
}

// Trusted callers supply a resolved gate view and an explicit runner.
export async function dispatchResolved(dir, view, run, prompt, onClaim) {
  const job = briefJob(view)
  const { id, option } = job
  const db = new DatabaseSync(join(dir, 'decision.sqlite'))
  let claimed
  try {
    initializeJobs(db)
    db.exec('BEGIN IMMEDIATE')
    claimed = db.prepare('INSERT INTO brief_jobs VALUES (?, ?) ON CONFLICT(id) DO NOTHING')
      .run(id, option).changes
    if (db.prepare('SELECT scope FROM brief_jobs WHERE id=?').get(id).scope !== option)
      throw Error('Conflicting job')
    if (claimed) onClaim?.(db, job)
    db.exec('COMMIT')
  } finally {
    db.close()
  }

  const cwd = jobDir(dir, id)
  const file = join(cwd, 'events.jsonl')
  if (claimed) {
    mkdirSync(cwd, { mode: 0o700 })
    const fd = openSync(file, 'wx', 0o600)
    try {
      await run(job, cwd, fd, prompt)
    } finally {
      closeSync(fd)
    }
  }
  return reconcile(file, job, Boolean(onClaim))
}

// Never accept caller-supplied prompt text on the browser path.
export function runTeam(snapshot, job, cwd, fd, runner = launch) {
  return runner(job, cwd, fd, teamPrompt(job.option, snapshot))
}

export function runLayout(job, cwd, fd) {
  return launch(job, cwd, fd, promptFor(job.option))
}
