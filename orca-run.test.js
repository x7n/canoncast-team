import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { start, refresh, launchId, matchesWorkspace, render } from './orca-run.js'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'sort-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'run')
  const id = '00000000-0000-0000-0000-000000000001'
  const result = { orcaSessionId: id, kind: 'chat', agent: 'codex', limited: false, state: 'working' }
  const adapter = {
    launch(folder, prompt) {
      const db = new DatabaseSync(join(dir, 'decision.sqlite'), { readOnly: true })
      try {
        const pin = JSON.parse(db.prepare("SELECT detail FROM delivery_events WHERE kind='pinned'").get().detail)
        assert.equal(pin.prompt, prompt)
        assert.equal(pin.expected, '7,19,42')
        assert.equal(db.prepare('SELECT count(*) AS n FROM brief_jobs').get().n, 1)
      } finally { db.close() }
      result.entries = [{ kind: 'message', role: 'user', text: prompt },
        { kind: 'message', role: 'assistant', text: '7,19,42' }]
      return id
    },
    matches: () => true,
    read: () => result,
  }
  return { dir, adapter, result }
}

test('commit before launch, resume once and replay offline', async t => {
  const { dir, adapter, result } = fixture(t)
  assert.ok((await start(dir, adapter)).some(e => e.kind === 'working'))
  await assert.rejects(start(dir, adapter), /EEXIST/)
  result.state = 'done'
  const [earlier, events] = await Promise.all([refresh(dir, adapter), refresh(dir, adapter)])
  assert.equal(events.at(-1).detail.verdict, 'accept')
  assert.deepEqual(earlier, events.slice(0, earlier.length))
  assert.deepEqual(await refresh(dir, {}), events)
})

test('reject unrelated or truncated history and distinguish rework', async t => {
  const { dir, adapter, result } = fixture(t)
  await start(dir, adapter)
  result.state = 'done'
  for (const override of [{ limited: true }, { orcaSessionId: 'different' }, { state: undefined },
    { entries: [{}, result.entries[1]] }]) {
    const events = await refresh(dir, { ...adapter, read: () => ({ ...result, ...override }) })
    assert.ok(!events.some(e => e.kind === 'completed'))
  }
  result.entries[1].text = '42'
  assert.equal((await refresh(dir, adapter)).at(-1).detail.verdict, 'rework')
})

test('ambiguous launch cannot be repeated', async t => {
  const { dir } = fixture(t)
  await assert.rejects(start(dir, { launch() { throw Error('lost') } }), /lost/)
  assert.equal((await refresh(dir, {})).at(-1).kind, 'uncertain')
  await assert.rejects(start(dir, {}), /EEXIST/)
})

test('structured launch receipt differs from chat read surface', () => {
  const outcome = { kind: 'structured', sessionId: 'ref' }
  const response = { outcome, worktreeId: 'repo::/isolated' }
  assert.equal(launchId(response, '/isolated'), 'ref')
  assert.throws(() => launchId(response, '/different'))
  assert.throws(() => launchId({ ...response, outcome: { kind: 'terminal' } }, '/isolated'))
})

test('lost launch receipt requires matching workspace and exact transcript', async t => {
  const { dir, adapter, result } = fixture(t)
  const { orcaSessionId: id } = result
  await assert.rejects(start(dir, { launch(...args) { adapter.launch(...args); throw Error('lost') } }), /lost/)
  await refresh(dir, {})
  await assert.rejects(refresh(dir, { matches: () => false }, id), /Unsafe/)
  adapter.matches = () => true
  await assert.rejects(refresh(dir, adapter, id), /Missing matching/)
  result.state = 'done'
  const events = await refresh(dir, adapter, id)
  assert.match(render(events), /uncertain → recovered → session → thread → completed → verified/)
  await assert.rejects(refresh(dir, adapter, id), /Unsafe/)
  const db = new DatabaseSync(join(dir, 'decision.sqlite'))
  db.exec("UPDATE delivery_events SET detail='{}' WHERE kind='verified'")
  db.close()
  await assert.rejects(refresh(dir, {}), /Inconsistent/)
})

test('offline synthetic replay preserves session, revision and rendered plan', async t => {
  const { dir, adapter, result } = fixture(t)
  result.state = 'done'
  const events = await start(dir, adapter)
  const plan = render(events)
  assert.equal(events.find(e => e.kind === 'session').detail.id, result.orcaSessionId)
  assert.deepEqual(events.at(-1).detail, {
    output: '7,19,42', revision: '5c6b5792448150d074d106f89ce533e4ebd7c389bc31e0de92c81ccaade4bdb5', verdict: 'accept',
  })
  assert.match(plan, /pinned → dispatch → session → thread → completed → verified/)
  assert.equal(render(await refresh(dir, {})), plan)
})

test('failed read retains reference and can reconcile without launch', async t => {
  const { dir, adapter, result } = fixture(t)
  const events = await start(dir, { ...adapter, read() { throw Error('offline') } })
  assert.equal(events.find(e => e.kind === 'unverified').detail.state, 'unavailable')
  assert.equal(events.at(-1).kind, 'uncertain')
  result.state = 'done'
  assert.equal((await refresh(dir, { matches: adapter.matches, read: adapter.read })).at(-1).detail.verdict, 'accept')
})

const stream = dir => join(dir, 'brief-1-synthetic-sort-sort-1', 'events.jsonl')

test('working status is independent of the trailing thread observation', async t => {
  const { dir, adapter } = fixture(t)
  const events = await start(dir, adapter)
  assert.equal(events.at(-1).kind, 'thread')
  assert.match(render(events), /^# .* · working\n/)
})

test('only a complete single-session stream can produce or replay a verdict', async t => {
  const { dir, adapter, result } = fixture(t)
  await start(dir, adapter)
  const file = stream(dir)
  const head = readFileSync(file, 'utf8')
  const answer = JSON.stringify({ type: 'item.completed', item: {
    type: 'agent_message', phase: 'final_answer', text: '7,19,42',
  } }) + '\n'
  const end = '{"type":"turn.completed"}\n'
  const valid = head + answer + end
  const other = head.replace(result.orcaSessionId, '00000000-0000-0000-0000-000000000002')
  result.state = 'done'
  for (const data of [head + other + answer + end, other + answer + end,
    head + answer + answer + end, head + end, head + answer, valid.trimEnd(),
    valid + '{', valid + end, valid + valid, valid.replace(result.orcaSessionId, 'bad'),
    head + end + answer + end, valid.replace('7,19,42', ' ')]) {
    writeFileSync(file, data)
    await assert.rejects(refresh(dir, adapter), /Invalid|Inconsistent/)
    assert.equal(readFileSync(file, 'utf8'), data)
  }
  const db = new DatabaseSync(join(dir, 'decision.sqlite'), { readOnly: true })
  assert.equal(db.prepare("SELECT count(*) AS n FROM delivery_events WHERE kind IN ('verified','completed')").get().n, 0)
  db.close()
  writeFileSync(file, valid)
  assert.equal((await refresh(dir, {})).at(-1).detail.verdict, 'accept')
  writeFileSync(file, valid + '{')
  await assert.rejects(refresh(dir, {}), /Invalid normalized stream/)
})

test('recovery provenance survives rollback after the normalized answer is flushed', async t => {
  const { dir, adapter, result } = fixture(t)
  const id = result.orcaSessionId
  await assert.rejects(start(dir, { launch(...args) { adapter.launch(...args); throw Error('lost') } }), /lost/)
  await refresh(dir, {})
  adapter.matches = () => true
  result.state = 'done'
  const db = new DatabaseSync(join(dir, 'decision.sqlite'))
  db.exec(`CREATE TRIGGER fail BEFORE INSERT ON delivery_events WHEN new.kind='verified'
    BEGIN SELECT RAISE(ROLLBACK, 'forced rollback'); END`)
  await assert.rejects(refresh(dir, adapter, id), /forced rollback/)
  assert.match(readFileSync(stream(dir), 'utf8'), /turn.completed/)
  assert.equal(db.prepare("SELECT count(*) AS n FROM delivery_events WHERE kind='recovered'").get().n, 0)
  db.exec('DROP TRIGGER fail')
  db.close()
  const events = await refresh(dir, {})
  assert.deepEqual(events.map(e => e.kind), ['pinned', 'dispatch', 'uncertain', 'recovered',
    'session', 'thread', 'completed', 'verified'])
  assert.deepEqual(events[3].detail, { id, source: 'agent show + read' })
  assert.deepEqual(await refresh(dir, {}), events)
})

test('show requires one matching local place', () => {
  const place = { hostId: 'local', worktreeId: 'repo::/isolated', orcaSessionId: 'ref' }
  const matches = places => matchesWorkspace({ places }, 'ref', '/isolated')
  assert.equal(matches([place]), true)
  for (const places of [[], [place, place], [{ ...place, hostId: 'remote' }],
    [{ ...place, worktreeId: 'repo::/wrong' }], [{ ...place, orcaSessionId: 'other' }]])
    assert.equal(matches(places), false)
})

test('latest read controls pending status while preserving initial uncertainty', async t => {
  const { dir, adapter } = fixture(t)
  const offline = { ...adapter, read() { throw Error('offline') } }
  await start(dir, offline)
  for (const source of [adapter, offline, adapter]) {
    const events = await refresh(dir, source)
    assert.ok(events.some(e => e.kind === 'uncertain'))
    assert.ok(render(events).split('\n')[0].endsWith(source === adapter ? '· working' : '· uncertain'))
    assert.deepEqual(await refresh(dir, source), events)
  }
})

test('refresh waits for another process to finish a partial stream write', async t => {
  const { spawn } = await import('node:child_process')
  const { once } = await import('node:events')
  const { completion } = await import('./orca-run.js')
  const { dir, adapter } = fixture(t)
  await start(dir, adapter)
  const writer = spawn(process.execPath, ['--input-type=module', '-e', `
    import { DatabaseSync } from 'node:sqlite'
    import { appendFileSync } from 'node:fs'
    const [dbPath, file, tail] = process.argv.slice(1)
    const db = new DatabaseSync(dbPath)
    db.exec('BEGIN IMMEDIATE')
    appendFileSync(file, tail.slice(0, 5))
    console.log('writing')
    setTimeout(() => {
      appendFileSync(file, tail.slice(5))
      db.exec('COMMIT')
      db.close()
    }, 250)
  `, join(dir, 'decision.sqlite'), stream(dir), completion('7,19,42')])
  const exit = once(writer, 'exit')
  await Promise.race([once(writer.stdout, 'data'), exit.then(() => { throw Error('Early exit') })])
  const events = await refresh(dir, {})
  assert.equal((await exit)[0], 0)
  assert.equal(events.at(-1).detail.verdict, 'accept')
})

test('truncated verified stream cannot trigger a read or replace durable evidence', async t => {
  const { dir, adapter, result } = fixture(t)
  await start(dir, adapter)
  const file = stream(dir)
  const header = readFileSync(file)
  result.state = 'done'
  await refresh(dir, adapter)
  writeFileSync(file, header)
  result.entries[1].text = 'different'
  let reads = 0
  await assert.rejects(refresh(dir, { ...adapter, read() { reads++; return result } }), /Inconsistent evidence/)
  assert.equal(reads, 0)
  assert.deepEqual(readFileSync(file), header)
})

test('ordinary refresh cannot read or verify a session in a different workspace', async t => {
  const { dir, adapter, result } = fixture(t)
  await start(dir, adapter)
  result.state = 'done'
  let reads = 0
  const events = await refresh(dir, { matches: () => false, read() { reads++; return result } })
  assert.equal(reads, 0)
  assert.equal(events.at(-1).kind, 'uncertain')
  assert.ok(!events.some(e => e.kind === 'verified'))
  const completed = await refresh(dir, adapter)
  assert.equal(completed.at(-1).detail.verdict, 'accept')
  assert.deepEqual(await refresh(dir, {}), completed)
})

for (const state of ['working', 'done']) test('delayed ' + state + ' cannot supersede a newer failed poll', async t => {
  const { dir, adapter, result } = fixture(t)
  await start(dir, adapter)
  const pending = Promise.withResolvers()
  const first = refresh(dir, { ...adapter, read: () => pending.promise })
  const latest = await refresh(dir, { ...adapter, read: () => ({ ...result, state: 'failed' }) })
  pending.resolve({ ...result, state })
  assert.deepEqual(await first, latest)
  assert.match(render(latest), /^# .* · uncertain\n/)
})

test('workspace checks use the physical run path through symlinks', async t => {
  const { realpathSync, symlinkSync } = await import('node:fs')
  const { dir, adapter, result } = fixture(t)
  const alias = dir + '-alias'
  symlinkSync(dir, alias, 'dir')
  const launch = adapter.launch
  let workspace
  adapter.launch = (folder, prompt) => { workspace = folder; return launch(folder, prompt) }
  adapter.matches = (id, folder) => folder === workspace
  await start(dir, adapter)
  assert.equal(workspace, join(realpathSync(dir), 'workspace'))
  result.state = 'done'
  assert.equal((await refresh(alias, adapter)).at(-1).detail.verdict, 'accept')
})

test('array launch ID leaves an empty recoverable claim', async t => {
  const { dir, adapter, result } = fixture(t)
  await assert.rejects(start(dir, { launch: (...args) => [adapter.launch(...args)] }), /Missing Orca session/)
  assert.equal(readFileSync(stream(dir)).length, 0)
  await refresh(dir, {})
  result.state = 'done'
  await assert.rejects(refresh(dir, adapter, [result.orcaSessionId]), /Unsafe/)
  const events = await refresh(dir, adapter, result.orcaSessionId)
  assert.equal(events.at(-1).detail.verdict, 'accept')
})

test('a different agent or terminal cannot report a working chat', async t => {
  const { dir, adapter, result } = fixture(t)
  await start(dir, adapter)
  for (const change of [{ agent: 'other' }, { kind: 'terminal' }]) {
    const events = await refresh(dir, { ...adapter, read: () => ({ ...result, ...change }) })
    assert.match(render(events), /^# .* · uncertain\n/)
  }
})

test('CLI plan works through a symlink to the executable module', async t => {
  const { execFileSync } = await import('node:child_process')
  const { symlinkSync } = await import('node:fs')
  const { dir, adapter, result } = fixture(t)
  result.state = 'done'
  const events = await start(dir, adapter)
  const alias = dir + '-cli.js'
  symlinkSync(new URL('./orca-run.js', import.meta.url), alias)
  assert.equal(execFileSync(process.execPath, [alias, 'plan', dir], { encoding: 'utf8' }), render(events) + '\n')
})

test('workspace IDs cannot hide a different prefix behind a second delimiter', () => {
  const worktreeId = 'repo::/tmp/other::/tmp/run/workspace'
  const folder = '/tmp/run/workspace'
  assert.throws(() => launchId({ outcome: { kind: 'structured' }, worktreeId }, folder))
  assert.equal(matchesWorkspace({ places: [{ hostId: 'local', orcaSessionId: 'ref', worktreeId }] }, 'ref', folder), false)
})

test('a literal delimiter inside the expected directory is part of the path', () => {
  const folder = '/tmp/trial::1/run/workspace'
  const worktreeId = 'repo::' + folder
  assert.equal(launchId({ outcome: { kind: 'structured', sessionId: 'ref' }, worktreeId }, folder), 'ref')
  assert.ok(matchesWorkspace({ places: [{ hostId: 'local', orcaSessionId: 'ref', worktreeId }] }, 'ref', folder))
})

test('a newer unfinished poll cannot starve successful CLI reconciliation', async t => {
  const { dir, adapter, result } = fixture(t)
  await start(dir, adapter)
  result.state = 'done'
  const pending = Promise.withResolvers()
  const first = refresh(dir, adapter)
  const later = refresh(dir, { ...adapter, read: () => pending.promise })
  const events = await first
  pending.resolve(result)
  assert.deepEqual(await later, events)
  assert.equal(events.at(-1).detail.verdict, 'accept')
})
