import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { implementation } from './implementation.js'

function directory(t) {
  const root = mkdtempSync(join(tmpdir(), 'delivery-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return join(root, 'run')
}

async function open(t, dir, config) {
  const result = await implementation(dir, config)
  t.after(() => result.server.close())
  return result
}

async function post(link, action, origin = new URL(link).origin) {
  return (await fetch(link + action, { method: 'POST', headers: { origin }, redirect: 'manual' })).status
}
const html = async link => (await fetch(link)).text()
const action = (page, verb) => page.match(new RegExp(verb + '-[0-9a-f]{64}'))[0]

test('private participant links gate a single implementation and exact review across restart', async t => {
  const dir = directory(t)
  const { operator, reviewer, server } = await open(t, dir)
  assert.equal((await fetch(reviewer)).status, 403)
  assert.equal(await post(operator, 'share', 'http://untrusted.invalid'), 403)
  assert.equal(await post(operator, 'dispatch'), 409)
  assert.equal(await post(operator, 'share'), 303)
  assert.equal(await post(operator, 'interview'), 403)
  assert.equal(await post(reviewer, 'interview'), 303)
  assert.equal(await post(reviewer, 'application'), 409)
  assert.equal(await post(reviewer, 'dispatch'), 403)
  assert.equal((await fetch(operator + 'dispatch')).status, 404)
  assert.match(await html(operator), /First section: interview/)
  assert.ok(!existsSync(join(dir, 'workspace')))
  assert.deepEqual((await Promise.all([post(operator, 'dispatch'), post(operator, 'dispatch')])).sort(), [303, 409])
  const review = await html(reviewer)
  assert.match(review, /PASS · Place the selected/)
  assert.match(review, /\+\+\+ b\/layout.json/)
  assert.doesNotMatch(review, /Session ·|Dispatch once/)
  const accept = action(review, 'accept')
  assert.equal(await post(operator, accept), 403)
  assert.equal(await post(reviewer, 'accept-' + '0'.repeat(64)), 409)
  await new Promise(resolve => server.close(resolve))
  await assert.rejects(implementation(dir, { resume: true, live: true }), /Inconsistent/)
  const next = await open(t, dir, { resume: true })
  assert.equal(await post(next.operator, 'dispatch'), 409)
  assert.equal(await post(next.reviewer, accept), 303)
  assert.equal(await post(next.reviewer, accept.replace('accept', 'rework')), 409)
  assert.match(await html(next.operator), /Human verdict · accept/)
  const file = join(dir, 'workspace/layout.json')
  assert.equal(readFileSync(file, 'utf8'), '["interview","application"]')
  writeFileSync(file, '[]')
  assert.equal((await fetch(next.reviewer)).status, 500)
  await new Promise(resolve => next.server.close(resolve))
  await assert.rejects(implementation(dir, { resume: true }), /Changed artifact/)
})

test('read only original session after restart and reject invalid content without executing it', async t => {
  const dir = directory(t)
  let launches = 0, prompt
  const id = '00000000-0000-0000-0000-000000000001'
  const adapter = {
    matches: () => true,
    launch(folder, text, kind) {
      launches++
      assert.equal(kind, 'git')
      assert.ok(existsSync(join(folder, '.git')))
      const db = new DatabaseSync(join(dir, 'decision.sqlite'), { readOnly: true })
      const events = db.prepare('SELECT kind,detail FROM delivery_events ORDER BY rowid').all()
      db.close()
      assert.equal(JSON.parse(events[0].detail).criteria.length, 2)
      assert.equal(JSON.parse(events.at(-1).detail).prompt, text)
      prompt = text
      return id
    },
    read: () => ({ orcaSessionId: id, kind: 'chat', agent: 'codex', state: 'working' }),
  }
  const run = await open(t, dir, { adapter })
  await post(run.operator, 'share')
  await post(run.reviewer, 'application')
  await post(run.operator, 'dispatch')
  assert.match(await html(run.reviewer), /Working/)
  await new Promise(resolve => run.server.close(resolve))
  adapter.read = ref => ({ orcaSessionId: ref, kind: 'chat', agent: 'codex', limited: false, state: 'done',
    entries: [{ kind: 'message', role: 'user', text: prompt },
      { kind: 'message', role: 'assistant', text: '<script>bad()</script>' }] })
  const next = await open(t, dir, { adapter, resume: true })
  assert.equal(await post(next.reviewer, 'check'), 403)
  assert.equal(await post(next.operator, 'check'), 303)
  const review = await html(next.reviewer)
  assert.match(review, /FAIL · Add layout/)
  assert.match(review, /&lt;script&gt;/)
  assert.doesNotMatch(review, /accept-|<script>/)
  const rework = action(review, 'rework')
  assert.equal(await post(next.reviewer, rework.replace('rework', 'accept')), 409)
  assert.equal(await post(next.reviewer, rework), 303)
  assert.equal(launches, 1)
  const db = new DatabaseSync(join(dir, 'decision.sqlite'))
  db.exec("UPDATE delivery_events SET detail=json_set(detail,'$.verdict','accept') WHERE kind='verified'")
  db.close()
  assert.equal((await fetch(next.operator)).status, 500)
})

test('ambiguous launch stays claimed after restart', async t => {
  const dir = directory(t)
  const run = await open(t, dir, { adapter: { launch() { throw Error('lost') } } })
  await post(run.operator, 'share')
  await post(run.reviewer, 'application')
  assert.equal(await post(run.operator, 'dispatch'), 303)
  await new Promise(resolve => run.server.close(resolve))
  const next = await open(t, dir, { resume: true })
  assert.match(await html(next.operator), /Reconcile claim/)
  assert.equal(await post(next.operator, 'dispatch'), 409)
  assert.equal(await post(next.operator, 'check'), 409)
})

test('only one server owns a run and mismatched sessions cannot be read', async t => {
  const dir = directory(t)
  let reads = 0
  const adapter = {
    launch: () => '00000000-0000-0000-0000-000000000001',
    matches: () => false,
    read(id) {
      reads++
      if (reads === 1) throw Error('offline')
      return { orcaSessionId: id, kind: 'chat', agent: 'codex', state: 'working' }
    },
  }
  const run = await open(t, dir, { adapter })
  await assert.rejects(implementation(dir, { resume: true }), /locked/)
  await post(run.operator, 'share')
  await post(run.reviewer, 'application')
  await post(run.operator, 'dispatch')
  assert.equal(reads, 0)
  assert.match(await html(run.operator), /Reconcile claim/)
  adapter.matches = () => true
  await post(run.operator, 'check')
  assert.match(await html(run.operator), /Reconcile claim/)
  await post(run.operator, 'check')
  assert.equal(reads, 2)
  assert.match(await html(run.operator), /Working/)
  adapter.read = id => ({ orcaSessionId: id, kind: 'terminal', agent: 'codex', state: 'working' })
  await post(run.operator, 'check')
  assert.match(await html(run.operator), /Reconcile claim/)
})

test('restart rejects unbound pending observations', async t => {
  const dir = directory(t)
  const adapter = {
    launch: () => '00000000-0000-0000-0000-000000000001',
    matches: () => true,
    read: id => ({ orcaSessionId: id, kind: 'chat', agent: 'codex', state: 'working' }),
  }
  const run = await open(t, dir, { adapter })
  await post(run.operator, 'share')
  await post(run.reviewer, 'application')
  await post(run.operator, 'dispatch')
  await new Promise(resolve => run.server.close(resolve))
  const db = new DatabaseSync(join(dir, 'decision.sqlite'))
  assert.equal(db.prepare("UPDATE delivery_events SET attempt=NULL WHERE kind='working'").run().changes, 1)
  db.close()
  await assert.rejects(implementation(dir, { resume: true }), /Inconsistent Delivery ledger/)
})

test('slow Orca read leaves reviewer responsive and a long valid answer remains reviewable', async t => {
  const { orca } = await import('../orca-run.js')
  const { dirname } = await import('node:path')
  const { setTimeout: delay } = await import('node:timers/promises')
  const dir = directory(t)
  const root = dirname(dir)
  const ready = join(root, 'reading')
  const release = join(root, 'release')
  const id = '00000000-0000-0000-0000-000000000001'
  const output = ' '.repeat(4097) + '["application","interview"]'
  const adapter = {
    launch(folder, prompt) {
      const chat = { orcaSessionId: id, kind: 'chat', agent: 'codex', state: 'done', limited: false,
        entries: [{ kind: 'message', role: 'user', text: prompt }, { kind: 'message', role: 'assistant', text: output }] }
      writeFileSync(join(root, 'orca'), `#!/usr/bin/env node
        const fs = require('node:fs')
        fs.writeFileSync(${JSON.stringify(ready)}, '')
        const timer = setInterval(() => {
          if (fs.existsSync(${JSON.stringify(release)})) {
            clearInterval(timer)
            console.log(JSON.stringify(${JSON.stringify({ ok: true, result: chat })}))
          }
        }, 10)
        setTimeout(() => process.exit(1), 5000).unref()
      `, { mode: 0o700 })
      return id
    },
    matches: () => true,
    read: orca.read,
  }
  const { operator, reviewer } = await open(t, dir, { adapter })
  await post(operator, 'share')
  await post(reviewer, 'application')
  const path = process.env.PATH
  process.env.PATH = root + ':' + path
  try {
    const dispatch = post(operator, 'dispatch')
    for (let i = 0; i < 200 && !existsSync(ready); i++) await delay(10)
    assert.ok(existsSync(ready))
    assert.match(await html(reviewer), /Observed trace/)
    assert.equal(await post(operator, 'dispatch'), 409)
    writeFileSync(release, '')
    assert.equal(await dispatch, 303)
    assert.match(await html(reviewer), /Accept this revision/)
    assert.equal(readFileSync(join(dir, 'workspace/layout.json'), 'utf8'), output)
  } finally {
    process.env.PATH = path
  }
})

test('deeply nested JSON fails both checks and remains reviewable on restart', async t => {
  const dir = directory(t)
  let prompt
  const adapter = {
    launch(folder, text) { prompt = text; return '00000000-0000-0000-0000-000000000001' },
    matches: () => true,
    read: id => ({ orcaSessionId: id, kind: 'chat', agent: 'codex', limited: false, state: 'done',
      entries: [{ kind: 'message', role: 'user', text: prompt },
        { kind: 'message', role: 'assistant', text: '['.repeat(20000) + ']'.repeat(20000) }] }),
  }
  const run = await open(t, dir, { adapter })
  await post(run.operator, 'share')
  await post(run.reviewer, 'application')
  assert.equal(await post(run.operator, 'dispatch'), 303)
  await new Promise(resolve => run.server.close(resolve))
  const next = await open(t, dir, { resume: true, adapter })
  const review = await html(next.reviewer)
  assert.equal(review.match(/FAIL · /g)?.length, 2)
  assert.equal(await post(next.reviewer, action(review, 'rework')), 303)
})

test('restart reconciles a flushed session-bound answer after SQLite rollback offline', async t => {
  const dir = directory(t)
  const run = await open(t, dir)
  await post(run.operator, 'share')
  await post(run.reviewer, 'application')
  const db = new DatabaseSync(join(dir, 'decision.sqlite'))
  db.exec(`CREATE TRIGGER fail BEFORE INSERT ON delivery_events WHEN new.kind='checked'
    BEGIN SELECT RAISE(ROLLBACK, 'forced rollback'); END`)
  assert.equal(await post(run.operator, 'dispatch'), 303)
  await new Promise(resolve => run.server.close(resolve))
  assert.equal(db.prepare("SELECT count(*) AS n FROM delivery_events WHERE kind='completed'").get().n, 0)
  db.exec('DROP TRIGGER fail')
  db.close()
  let calls = 0
  const offline = () => { calls++; throw Error('offline') }
  const next = await open(t, dir, { resume: true, adapter: { matches: offline, launch: offline, read: offline } })
  assert.equal(await post(next.operator, 'check'), 303)
  assert.equal(calls, 0)
  assert.match(await html(next.reviewer), /Accept this revision/)
})

for (const state of ['working', 'done']) test('delayed ' + state + ' cannot hide a newer failed session', async t => {
  const dir = directory(t)
  const pending = Promise.withResolvers()
  const entered = Promise.withResolvers()
  let prompt
  const adapter = {
    launch(folder, text) { prompt = text; return '00000000-0000-0000-0000-000000000001' },
    matches: () => true,
    read: id => ({ orcaSessionId: id, kind: 'chat', agent: 'codex', state: 'working' }),
  }
  const run = await open(t, dir, { adapter })
  await post(run.operator, 'share')
  await post(run.reviewer, 'application')
  await post(run.operator, 'dispatch')
  adapter.read = id => { entered.resolve(id); return pending.promise }
  const first = post(run.operator, 'check')
  const id = await entered.promise
  adapter.read = () => ({ orcaSessionId: id, state: 'failed' })
  assert.equal(await post(run.operator, 'check'), 303)
  pending.resolve({ orcaSessionId: id, state, kind: 'chat', agent: 'codex', limited: false,
    entries: [{ kind: 'message', role: 'user', text: prompt },
      { kind: 'message', role: 'assistant', text: '["application","interview"]' }] })
  assert.equal(await first, 303)
  assert.match(await html(run.reviewer), /Reconcile claim/)
})

test('additional workspace files invalidate review and block a stale acceptance', async t => {
  const dir = directory(t)
  const run = await open(t, dir)
  await post(run.operator, 'share')
  await post(run.reviewer, 'application')
  await post(run.operator, 'dispatch')
  const accept = action(await html(run.reviewer), 'accept')
  writeFileSync(join(dir, 'workspace', 'other.txt'), 'unexpected')
  assert.equal(await post(run.reviewer, accept), 500)
  assert.equal((await fetch(run.operator)).status, 500)
})

test('disconnected launch retains ownership until its handler settles', async t => {
  const dir = directory(t)
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const run = await open(t, dir, { adapter: {
    launch() { entered.resolve(); return release.promise },
    matches: () => false,
  } })
  await post(run.operator, 'share')
  await post(run.reviewer, 'application')
  const controller = new AbortController()
  const request = fetch(run.operator + 'dispatch', { method: 'POST', signal: controller.signal,
    headers: { origin: new URL(run.operator).origin } }).catch(e => e.name)
  await entered.promise
  controller.abort()
  assert.equal(await request, 'AbortError')
  await new Promise(resolve => run.server.close(resolve))
  try {
    await assert.rejects(implementation(dir, { resume: true }), /locked/)
  } finally {
    release.resolve('00000000-0000-0000-0000-000000000001')
  }
  await new Promise(resolve => setImmediate(resolve))
  const next = await open(t, dir, { resume: true })
  assert.equal(await post(next.operator, 'dispatch'), 409)
})

test('a failed workspace check after completion supersedes Working across restart', async t => {
  const dir = directory(t)
  let prompt
  const adapter = {
    launch(folder, text) { prompt = text; return '00000000-0000-0000-0000-000000000001' },
    matches: () => true,
    read: id => ({ orcaSessionId: id, kind: 'chat', agent: 'codex', state: 'working' }),
  }
  const run = await open(t, dir, { adapter })
  await post(run.operator, 'share')
  await post(run.reviewer, 'application')
  await post(run.operator, 'dispatch')
  assert.match(await html(run.operator), /Working/)
  writeFileSync(join(dir, 'workspace', 'extra'), 'unexpected')
  adapter.read = id => ({ orcaSessionId: id, kind: 'chat', agent: 'codex', limited: false, state: 'done',
    entries: [{ kind: 'message', role: 'user', text: prompt },
      { kind: 'message', role: 'assistant', text: '["application","interview"]' }] })
  assert.equal(await post(run.operator, 'check'), 303)
  await new Promise(resolve => run.server.close(resolve))
  const next = await open(t, dir, { resume: true, adapter })
  assert.match(await html(next.operator), /Reconcile claim/)
  assert.doesNotMatch(await html(next.reviewer), /Accept this revision/)
})

for (const name of ['layout.json', 'layout.json.tmp']) test('reject runner-created ' + name, async t => {
  const dir = directory(t)
  let prompt
  const text = '["application","interview"]'
  const adapter = {
    launch(folder, message) {
      prompt = message
      writeFileSync(join(folder, name), text)
      return '00000000-0000-0000-0000-000000000001'
    },
    matches: () => true,
    read: id => ({ orcaSessionId: id, kind: 'chat', agent: 'codex', state: 'done', limited: false,
      entries: [{ kind: 'message', role: 'user', text: prompt }, { kind: 'message', role: 'assistant', text }] }),
  }
  const run = await open(t, dir, { adapter })
  await post(run.operator, 'share')
  await post(run.reviewer, 'application')
  await post(run.operator, 'dispatch')
  if (name !== 'layout.json') {
    const { renameSync } = await import('node:fs')
    renameSync(join(dir, 'workspace', name), join(dir, 'workspace/layout.json'))
  }
  await post(run.operator, 'check')
  assert.match(await html(run.operator), /Reconcile claim/)
  assert.doesNotMatch(await html(run.reviewer), /Accept this revision/)
})

test('a newer unfinished check cannot starve browser completion', async t => {
  const dir = directory(t)
  let prompt
  const adapter = {
    launch(folder, text) { prompt = text; return '00000000-0000-0000-0000-000000000001' },
    matches: () => true,
    read: id => ({ orcaSessionId: id, kind: 'chat', agent: 'codex', state: 'working' }),
  }
  const run = await open(t, dir, { adapter })
  await post(run.operator, 'share')
  await post(run.reviewer, 'application')
  await post(run.operator, 'dispatch')
  const checks = []
  for (let n = 0; n < 3; n++) {
    const entered = Promise.withResolvers()
    const release = Promise.withResolvers()
    adapter.read = id => { entered.resolve(id); return release.promise }
    const response = post(run.operator, 'check')
    checks.push({ response, release, id: await entered.promise })
  }
  for (const { response, release, id } of checks) {
    release.resolve({ orcaSessionId: id, kind: 'chat', agent: 'codex', state: 'done', limited: false,
      entries: [{ kind: 'message', role: 'user', text: prompt },
        { kind: 'message', role: 'assistant', text: '["application","interview"]' }] })
    assert.equal(await response, 303)
    assert.match(await html(run.reviewer), /Accept this revision/)
  }
})
