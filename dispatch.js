import { spawn } from 'node:child_process'
import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { DecisionGate, fixture } from './server.js'

// Only complete, newline-terminated events count, even during a concurrent write.
function reconcile(file, job) {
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
    return { ...receipt, status: 'completed', draft: message.item.text }
  }
  return { ...receipt, status: 'started' }
}

function launch({ id, option }, cwd, stdout) {
  const args = ['exec', '--json', '--ephemeral', '--ignore-user-config',
    '--skip-git-repo-check', '--no-subagents', '--sandbox', 'read-only',
    ...['shell_tool', 'unified_exec', 'apps', 'computer_use', 'image_generation',
      'view_image', 'mcp_connection_sharing'].flatMap(name => ['--disable', name]),
    '-c', 'mcp_servers={}', '-c', 'web_search="disabled"',
    '-c', 'model_provider="openai"', '-c', 'model_reasoning_effort="low"',
    `Synthetic job ${id}. Without tools, draft one short sentence for an export brief ` +
    `for ${option} only. Do not imply permissions changed. Return only the sentence.`]
  const { HOME, PATH, CODEX_HOME } = process.env
  return new Promise(resolve => {
    const child = spawn('codex', args, { cwd, env: { HOME, PATH, CODEX_HOME },
      timeout: 90000, killSignal: 'SIGKILL', stdio: ['ignore', stdout, 'ignore'] })
    child.once('error', resolve)
    child.once('close', resolve)
  })
}

export async function dispatch(dir, run = launch) {
  const path = join(dir, 'decision.sqlite')
  const { runId, reviewer } = fixture.request
  const gate = new DecisionGate(path)
  let view
  try {
    view = gate.view(runId, reviewer)
  } finally {
    gate.close()
  }
  if (view?.status !== 'resumed' || !isDeepStrictEqual(view.request, fixture.request) ||
      !['editors', 'viewers'].includes(view.resolution.option)) return { status: 'blocked' }

  // Core never revises a resumed run. The committed decision doubles as pending work.
  const { version, decisionId, revision, option } = view.resolution
  const id = ['brief', version, runId, decisionId, revision].join(':')
  const job = { id, option }
  const db = new DatabaseSync(path)
  let claimed
  try {
    db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS brief_jobs(id TEXT PRIMARY KEY, scope TEXT NOT NULL) STRICT`)
    claimed = db.prepare('INSERT INTO brief_jobs VALUES (?, ?) ON CONFLICT(id) DO NOTHING')
      .run(id, option).changes
    if (db.prepare('SELECT scope FROM brief_jobs WHERE id=?').get(id).scope !== option)
      throw Error('Conflicting job')
  } finally {
    db.close()
  }

  const cwd = join(dir, id.replaceAll(':', '-'))
  const file = join(cwd, 'events.jsonl')
  if (claimed) {
    mkdirSync(cwd, { mode: 0o700 })
    const fd = openSync(file, 'wx', 0o600)
    try {
      await run(job, cwd, fd)
    } finally {
      closeSync(fd)
    }
  }
  return reconcile(file, job)
}
