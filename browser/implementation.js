import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, fsyncSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DecisionGate } from '../server.js'
import { briefJob, dispatchResolved, initializeJobs } from '../dispatch.js'
import { deliverySchema, draftRevision, observe } from '../delivery.js'
import { completion, header, inspect, orca, pendingStatus, reply, session, sessionState } from '../orca-run.js'
import { privateHandoff, question } from './handoff.js'
import { escape, names, options, row } from './views.js'

const issue = { id: 'synthetic.mobile.1', revision: '1', title: 'Set the mobile application row order' }
const criteria = [
  'Add layout.json as a JSON array containing application and interview exactly once.',
  'Place the selected section first. Keep the other section visible.',
]
const stages = ['Pin', 'Share', 'Choose', 'Dispatch', 'Check', 'Review']
const order = choice => [choice, options.find(o => o !== choice)]
const runnerPrompt = choice => [
  'Synthetic task. No tools, files, delegation, network or external actions.',
  'Return only the complete contents of layout.json. Delivery writes the file.',
  ...criteria, 'First section: ' + choice,
].join('\n')

// Deterministic substitute, including after process restart.
const fixture = {
  launch: () => randomUUID(),
  matches: () => true,
  read: (id, choice) => ({ orcaSessionId: id, agent: 'codex', kind: 'chat', limited: false, state: 'done',
    entries: [{ kind: 'message', role: 'user', text: runnerPrompt(choice) },
      { kind: 'message', role: 'assistant', text: JSON.stringify(order(choice)) }] }),
}

function artifact(folder, text, choice, create, initial = false) {
  if (!lstatSync(folder).isDirectory()) throw Error('Changed workspace')
  if (!lstatSync(join(folder, '.git')).isDirectory() ||
      readdirSync(folder).some(name => !['.git', 'layout.json'].includes(name)))
    throw Error('Unexpected workspace contents')
  const path = join(folder, 'layout.json')
  if (create && (initial || !existsSync(path))) writeFileSync(path, text, { flag: 'wx', mode: 0o600, flush: true })
  if (!lstatSync(path).isFile() || !readFileSync(path).equals(Buffer.from(text))) throw Error('Changed artifact')
  let value
  try { value = JSON.parse(text) } catch {}
  const valid = Array.isArray(value) && value.length === 2 && value[0] !== value[1] &&
    value.every(section => options.includes(section))
  const tests = [valid, valid && value[0] === choice]
  return { tests, first: valid ? value[0] : null, revision: draftRevision(text) }
}

// Only the trusted terminal can choose a runner or directory. Restart rotates both links.
export async function implementation(path, { live = false, resume = false, adapter = live ? orca : fixture } = {}) {
  if (!resume) mkdirSync(path, { mode: 0o700 })
  if (!lstatSync(path).isDirectory() || (lstatSync(path).mode & 0o077)) throw Error('Private directory required')
  const dir = realpathSync(path)
  const folder = join(dir, 'workspace')
  const file = join(dir, 'decision.sqlite')
  if (resume && !lstatSync(file).isFile()) throw Error('Missing ledger')
  // A separate SQLite lock survives concurrent opens and releases on process exit.
  const owner = new DatabaseSync(join(dir, 'participant-lock.sqlite'))
  let db, gate
  const close = () => { gate?.close(); db?.close(); owner.close() }
  try {
    owner.exec('BEGIN EXCLUSIVE')
    db = new DatabaseSync(file)
    gate = new DecisionGate(file)
    db.exec('PRAGMA busy_timeout=5000')
    const runId = resume ? db.prepare('SELECT run FROM delivery_events WHERE kind=?').get('pinned')?.run : randomUUID()
    const key = { version: 1, runId, decisionId: 'mobile', revision: 1 }
    const request = { ...key, reviewer: 'participant', question, options, evidence: [{ id: issue.id, revision: issue.revision }] }
    const pin = { version: 'delivery-layout/v1', issue, criteria, stages, request, runner: live ? 'Orca · live' : 'Orca · fixture' }
    const add = (conn, kind, actor, detail, attempt = null) =>
      conn.prepare('INSERT INTO delivery_events(run,step,kind,actor,attempt,detail) VALUES(?,?,?,?,?,?)')
        .run(runId, kind, kind, actor, attempt, JSON.stringify(detail))
    if (!resume) {
      gate.pause(request)
      initializeJobs(db)
      db.exec(deliverySchema + `
        CREATE TRIGGER implementation_choice AFTER UPDATE OF resolution ON decision_runs BEGIN
          INSERT INTO delivery_events(run,step,kind,actor,detail)
          VALUES(new.run,'choice','decided','reviewer',json_extract(new.resolution,'$.option'));
        END;`)
      add(db, 'pinned', 'system', pin)
    }

    function state() {
      const view = gate.view(runId, request.reviewer)
      const choice = view?.resolution?.option
      const rows = db.prepare('SELECT * FROM delivery_events WHERE run=? ORDER BY rowid').all(runId)
      const events = Object.fromEntries(rows.map(e => [e.kind, e]))
      const { pinned, shared, decided, dispatch, completed, checked, verified } = events
      const claims = db.prepare('SELECT * FROM brief_jobs').all()
      const id = choice && briefJob(view).id
      const intent = choice && { scope: choice, prompt: runnerPrompt(choice), pin: draftRevision(pin) }
      if (pinned?.detail !== JSON.stringify(pin) || JSON.stringify(view?.request) !== JSON.stringify(request) ||
          choice !== decided?.detail || (choice && !shared) || claims.length !== Number(Boolean(dispatch)) ||
          (dispatch && (!choice || claims[0].id !== id || claims[0].scope !== choice ||
            dispatch.attempt !== id || dispatch.detail !== JSON.stringify(intent))) ||
          rows.some(e => ['pinned', 'shared', 'decided'].includes(e.kind)
            ? e.attempt !== null : !dispatch || e.attempt !== id) ||
          Boolean(completed) !== Boolean(checked) || (verified && !checked)) throw Error('Inconsistent Delivery ledger')
      if (!dispatch && existsSync(folder)) throw Error('Orphan workspace')
      const stream = id && join(dir, id.replaceAll(':', '-'), 'events.jsonl')
      const receipt = dispatch && existsSync(stream) ? inspect(dir, stream, [], view) : undefined
      const ref = events.session && JSON.parse(events.session.detail).id
      if (events.session && (!ref || receipt?.thread !== ref)) throw Error('Changed session')
      let evidence, token, verdict
      if (completed) {
        if (!ref || receipt.status !== 'completed') throw Error('Missing output')
        evidence = artifact(folder, receipt.draft, choice, false)
        if (evidence.revision !== JSON.parse(completed.detail).revision ||
            checked.detail !== JSON.stringify(evidence)) throw Error('Changed evidence')
        token = draftRevision({ id, intent, ref, evidence })
        if (verified) {
          const saved = JSON.parse(verified.detail)
          if (saved.token !== token || !['accept', 'rework'].includes(saved.verdict) ||
              verified.actor !== 'reviewer' ||
              saved.binding !== draftRevision([token, saved.verdict]) ||
              (saved.verdict === 'accept' && !evidence.tests.every(Boolean))) throw Error('Changed verdict')
          verdict = saved.verdict
        }
      }
      return { view, choice, rows, events, intent, id, stream, receipt, ref, evidence, token, verdict }
    }

    function uncertain(reason) {
      const { rows, events, id } = state()
      if (events.completed || observedStatus(rows) === 'uncertain') return
      const kind = events.uncertain ? 'status:' + rows.length : 'uncertain'
      add(db, kind, 'system', { status: 'uncertain', reason }, id)
    }

    let latestCheck = 0
    async function collect() {
      const { receipt, choice, ref } = state()
      if (!receipt?.thread) return
      const check = ++latestCheck
      let result
      let matches = receipt.status === 'completed' && receipt.thread === ref
      if (!matches) {
        try { matches = await adapter.matches(receipt.thread, folder) } catch {}
      }
      if (check !== latestCheck) return
      if (!matches) {
        uncertain('Workspace or session could not be verified')
        return
      }
      if (receipt.status === 'started') {
        try { result = await adapter.read(receipt.thread, choice) } catch {}
        if (check !== latestCheck) return
      }
      db.exec('BEGIN IMMEDIATE')
      try {
        const current = state()
        const { id, stream, events } = current
        if (current.receipt.thread !== receipt.thread) throw Error('Changed session')
        if (!events.session) add(db, 'session', 'runner', { id: receipt.thread }, id)
        const text = reply(result, receipt.thread, runnerPrompt(choice))
        const initial = current.receipt.status === 'started' && text
        if (initial) {
          // Only a previously flushed completion can justify reusing a file
          // after rollback. A runner-created file cannot become our output.
          if (readdirSync(folder).includes('layout.json')) throw Error('Pre-existing layout')
          appendFileSync(stream, completion(text), { flush: true })
        }
        const job = inspect(dir, stream, [], current.view)
        const working = sessionState(result, receipt.thread) === 'working'
        if (!events.completed) {
          observe(db, runId, job, working)
          if (job.status === 'completed') add(db, 'checked', 'system', artifact(folder, job.draft, choice, true, Boolean(initial)), id)
          else {
            if (working && !events.working) add(db, 'working', 'runner', { reason: 'Waiting for reply' }, id)
            const status = working ? 'working' : 'uncertain'
            const rows = state().rows
            if (observedStatus(rows) !== status) add(db, 'status:' + rows.length, 'system', { status }, id)
          }
        }
        db.exec('COMMIT')
      } finally {
        if (db.isTransaction) db.exec('ROLLBACK')
      }
    }

    state()
    return await privateHandoff(() => Boolean(state().events.shared), close, async ({ operator, get, action, send }) => {
      const s = state()
      if (get) return action ? send(404) : send(200, page(pin, s, operator, live), 'text/html')
      if (operator && action === 'share') {
        if (s.events.shared) return send(409)
        add(db, 'shared', 'operator', { local: true })
      } else if (!operator && options.includes(action)) {
        if (gate.resolve({ ...key, option: action }, request.reviewer) !== 'resumed') return send(409)
      } else if (operator && action === 'dispatch') {
        if (!s.choice || s.events.dispatch) return send(409)
        try {
          await dispatchResolved(dir, s.view, async (job, cwd, fd, prompt) => {
            mkdirSync(folder, { mode: 0o700 })
            execFileSync('git', ['init', '-q', '--template=', folder], {
              env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } })
            const id = await adapter.launch(folder, prompt, 'git')
            if (typeof id !== 'string' || !session.test(id)) throw Error('Missing session')
            writeFileSync(fd, header(id))
            fsyncSync(fd)
            add(db, 'session', 'runner', { id }, s.id)
          }, s.intent.prompt, conn => add(conn, 'dispatch', 'operator', s.intent, s.id))
          await collect()
        } catch {
          if (!state().events.dispatch) throw Error('Dispatch unavailable')
          uncertain('Setup, launch or reconciliation did not return a verified result')
        }
      } else if (operator && action === 'check') {
        if (!s.receipt?.thread || s.events.completed) return send(409)
        try {
          await collect()
        } catch {
          uncertain('Reconciliation failed. Inspect the original session and workspace.')
        }
      } else if (!operator && /^(accept|rework)-/.test(action)) {
        if (!s.token || s.verdict || !['accept-' + s.token, 'rework-' + s.token].includes(action)) return send(409)
        const verdict = action.split('-')[0]
        if (verdict === 'accept' && !s.evidence.tests.every(Boolean)) return send(409)
        add(db, 'verified', 'reviewer', { verdict, token: s.token, binding: draftRevision([s.token, verdict]) }, s.id)
      } else return send(403)
    })
  } catch (error) {
    close()
    throw error
  }
}

function observedStatus(rows) {
  return pendingStatus(rows.map(e => e.kind.startsWith('status:') ? { ...e, detail: JSON.parse(e.detail) } : e))
}

function page(pin, s, operator, live) {
  const { events, choice, evidence, verdict, receipt, token, rows } = s
  const button = (action, label) => `<form method="post" action="./${action}"><button>${label}</button></form>`
  const status = verdict ? (verdict === 'accept' ? 'Accepted' : 'Rework requested')
    : evidence ? 'Awaiting reviewer' : events.dispatch ? (observedStatus(rows) === 'working' ? 'Working' : 'Reconcile claim')
    : choice ? 'Ready to dispatch' : events.shared ? 'Awaiting scope' : 'Private'
  let controls = ''
  if (!events.shared) controls = button('share', 'Enable private reviewer link')
  else if (!choice && !operator) controls = `<h3>${question}</h3><div class="choices">${options.map(o =>
    '<article>' + row(o) + button(o, names[o]) + '</article>').join('')}</div>`
  else if (choice && !events.dispatch && operator) controls =
    (live ? '<p>Requests a local Codex chat. Charges may apply. Terminal fallback is possible. Use only on a confined host.</p>' : '') +
    button('dispatch', live ? 'Dispatch once to Orca' : 'Dispatch once · offline fixture')
  else if (events.dispatch && !evidence) controls = '<p>Only the original session can be checked. Never dispatch again.</p>' +
    (operator && receipt?.thread ? button('check', 'Check original session') : '')
  else if (evidence && !verdict && !operator) controls =
    (evidence.tests.every(Boolean) ? button('accept-' + token, 'Accept this revision') : '') +
    button('rework-' + token, 'Request rework')
  const done = [events.pinned, events.shared, events.decided, events.dispatch, events.checked, events.verified]
  const graph = stages.map((label, i) => `<div class="${done[i] ? 'observed' : ''}">${label} · ${done[i] ? 'done' : 'pending'}</div>`).join('')
  const trace = rows.map(e => {
    const detail = e.kind === 'decided' ? { scope: e.detail } : JSON.parse(e.detail)
    const note = detail?.reason ?? detail?.status ?? detail?.verdict ?? detail?.scope
    return `<li>${new Date(e.at).toISOString()} · ${escape(e.actor)} · ${escape(e.kind)}${note ? ' · ' + escape(note) : ''}</li>`
  }).join('')
  const diff = evidence && ['--- /dev/null', '+++ b/layout.json', ...receipt.draft.split('\n').map(l => '+' + l)].join('\n')
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Delivery · ${status}</title><link rel="stylesheet" href="/style.css">
    <header><nav><b>Delivery</b> ${pin.runner}<small>${operator ? 'Operator' : 'Reviewer'}</small></nav></header>
    <main><div class="line"><h1>${issue.title}</h1><a href="./">Refresh</a></div>
    <section><h2>${status}</h2><div class="flow">${graph}</div></section>
    <div class="grid"><div><section><small>Pre-run intent · ${pin.version}</small>
    <h2>${issue.id} @ ${issue.revision}</h2><p>Implement only the mobile layout configuration in a fresh Git working tree.
    Delivery writes the returned data and checks it locally.</p>
    <h3>${choice ? names[choice] : 'Reviewer selects scope'}</h3>
    <ol>${criteria.map((c,i) => '<li>' + (evidence ? (evidence.tests[i] ? 'PASS · ' : 'FAIL · ') : '') + c + '</li>').join('')}</ol>
    ${s.intent ? '<details><summary>Pinned instructions</summary><div class="spec">' + escape(s.intent.prompt) + '</div></details>' : ''}
    </section>${evidence ? `<section><h2>Implementation · local checks</h2>
    ${evidence.first ? row(evidence.first) : ''}<pre class="spec">${escape(diff)}</pre>
    <p>Output revision · ${evidence.revision}</p>
    <h3>Human verdict · ${verdict ?? 'pending'}</h3>${verdict ? '<p>Review binding · ' + token + '</p>' : ''}</section>` : ''}
    <section>${controls || '<p>' + (verdict ? 'Review recorded.' : 'Waiting for the other participant.') + '</p>'}</section></div>
    <section><h2>Observed trace</h2><p>Run · ${pin.request.runId}</p>
    ${operator && events.dispatch ? '<p>Attempt · ' + escape(s.id) + '<br>Session · ' + escape(receipt?.thread ?? 'unknown') + '</p>' : ''}
    <ol>${trace}</ol><p>Times show local observations. Model, tokens, scheduling, runtime and cost are unknown.
    No internal steps inferred.</p></section></div></main></html>`
}
