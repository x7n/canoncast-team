import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { proposalModel } from './proposal-model.js'

import test from 'node:test'
import assert from 'node:assert/strict'
import { plan } from './delivery.js'
import { fixtureProposal, proposalVerb, validate, reviewAction } from './run-review.js'

const evidence = { run: 'private', plan, waits: [{ id: 'W5', ms: 720000 }] }
const valid = JSON.parse(fixtureProposal(evidence))

test('only a bounded checklist change against the exact snapshot is valid', () => {
  assert.deepEqual(validate(JSON.stringify(valid), evidence), valid)
  for (const patch of [
    { base: 'issue-draft/v2' }, { snapshot: 'other' }, { evidence: ['W1'] },
    { evidence: ['W5', 'fake'] }, { guardrails: [] }, { impact: '' },
    { hypothesis: 'x'.repeat(301) }, { uncertainty: {} }, { strategy: 'live' },
    { edit: { ...valid.edit, after: 'skip' } }, { edit: { ...valid.edit, step: 'job' } },
    { edit: { ...valid.edit, dependency: 'verdict' } }, { steps: [] },
  ]) assert.throws(() => validate(JSON.stringify({ ...valid, ...patch }), evidence))
  for (const text of ['null', '[]', '{', {}, ' '.repeat(4097)]) assert.throws(() => validate(text, evidence))
  for (const data of [
    { plan, waits: [] }, { plan, waits: [{ id: 'W5', ms: null }] },
    { ...evidence, plan: { ...plan, steps: [['verdict', 'verdict']] } },
  ]) assert.throws(() => validate(fixtureProposal(data), data))
})

test('late, invalid or stale provider replies never publish', async t => {
  const state = { evidence, measurable: true, id: valid.snapshot }
  const request = (read, provide, active) => reviewAction(db,
    'review-' + proposalVerb(provide) + '-' + state.id, read, provide, active)
  const db = ledger(':memory:')
  t.after(() => db.close())
  assert.equal(await request(() => state, fixtureProposal, () => false), 403)
  let current = state
  assert.equal(await request(() => current, () => { current = undefined }, () => true), 409)
  db.exec('DELETE FROM delivery_events')
  assert.equal(await request(() => state, () => '{}', () => true), 303)
  assert.deepEqual(db.prepare('SELECT kind FROM delivery_events').all().map(r => r.kind), ['proposalClaim'])
})

test('provider prose must survive ledger serialization and revalidation', () => {
  const response = character => JSON.stringify({
    ...valid, hypothesis: character.repeat(300), impact: character.repeat(300), uncertainty: character.repeat(300),
  })
  const malformed = response('x').replaceAll('x', '\ud800')
  assert.throws(() => validate(malformed, evidence), /Invalid proposal/)
  const accepted = validate(response('"'), evidence)
  assert.deepEqual(validate(JSON.stringify(accepted), evidence), accepted)
})

test('verification changes with run, draft, graph and checklist and compares rework explicitly', async () => {
  const { verdictToken, draftRevision } = await import('./delivery.js')
  const { comparison } = await import('./browser/delivery.js')
  const candidate = { ...plan, version: 'candidate', checklists: { verdict: 'scope-and-source/v1' } }
  const events = (run, pinned, draft) => ({
    pinned: { run, at: 1000, detail: JSON.stringify({ plan: pinned }) },
    completed: { attempt: 'job', at: 2000, detail: JSON.stringify({ revision: draftRevision(draft) }) },
    verified: { at: 1000, detail: JSON.stringify({ verdict: 'rework' }) },
  })
  const child = events('b', candidate, 'same')
  for (const other of [
    events('a', candidate, 'same'), events('b', candidate, 'different'),
    events('b', { ...candidate, strategy: 'other' }, 'same'),
    events('b', { ...candidate, checklists: { verdict: 'other' } }, 'same'),
  ]) assert.notEqual(verdictToken(child), verdictToken(other))
  const html = comparison(events('a', plan, 'same'), { candidate }, child,
    { status: 'completed', draft: 'same' }, true)
  assert.match(html, /Verification wait<\/th><td>unknown<\/td><td>unknown/)
  assert.match(html, /Rework requests<\/th><td>1<\/td><td>1/)
  assert.match(html, /No acceptance observed/)
  assert.match(html, /Different or unknown scope, runner, reported model/)
})

function ledger(path) {
  const db = new DatabaseSync(path)
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS delivery_events(run TEXT,step TEXT,kind TEXT,actor TEXT,
      detail TEXT, PRIMARY KEY(run,kind))`)
  return db
}

const config = { PILOT_PROPOSAL_PROVIDER: 'claude', PILOT_PROPOSAL_CENTS: '25',
  PILOT_PROPOSAL_API_KEY: 'secret', SLACK_BOT_TOKEN: 'private' }

test('only explicit bounded opt-in enables the isolated proposal CLI', async t => {
  assert.equal(proposalModel({ PILOT_PROPOSAL_API_KEY: 'secret' }), undefined)
  for (const cents of [undefined, '0', '-1', '101', 'Infinity', '10.5', '01'])
    assert.throws(() => proposalModel({ ...config, PILOT_PROPOSAL_CENTS: cents }))
  assert.throws(() => proposalModel({ ...config, PILOT_PROPOSAL_PROVIDER: 'unknown' }))
  assert.throws(() => proposalModel({ ...config, PILOT_PROPOSAL_API_KEY: '' }))
  const db = ledger(':memory:')
  t.after(() => db.close())
  let calls = 0
  const model = proposalModel(config, async (name, args, options) => {
    calls++
    assert.equal(name, 'claude')
    assert.equal(options.timeout, 60000)
    assert.equal(options.maxBuffer, 32768)
    assert.deepEqual(Object.keys(options.env).sort(), ['ANTHROPIC_API_KEY', 'HOME', 'PATH'])
    assert.equal(options.cwd, options.env.HOME)
    assert.doesNotMatch(JSON.stringify(args), /private|secret/)
    assert.deepEqual(JSON.parse(args.at(-1)).evidence, { W5: 720000 })
    for (const flag of ['--bare', '--strict-mcp-config', '--no-session-persistence']) assert.ok(args.includes(flag))
    assert.equal(args[args.indexOf('--tools') + 1], '')
    assert.equal(args[args.indexOf('--max-budget-usd') + 1], '0.25')
    assert.equal(db.prepare('SELECT kind FROM delivery_events').get().kind, 'proposalClaim')
    return { stdout: JSON.stringify({ type: 'result', subtype: 'success', is_error: false,
      num_turns: 1, result: fixtureProposal(evidence) }) }
  })
  const request = (verb, active = true) => reviewAction(db, 'review-' + verb + '-' + valid.snapshot,
    () => ({ evidence, measurable: true, id: valid.snapshot }), model, () => active)
  for (const verb of ['propose-offline', 'propose-model', 'propose-claude-10c'])
    assert.equal(await request(verb), 409)
  assert.equal(await request(proposalVerb(model), false), 403)
  assert.equal(calls, 0)
  assert.equal(await request(proposalVerb(model)), 303)
  assert.equal(calls, 1)
  assert.equal(db.prepare("SELECT count(*) AS n FROM delivery_events WHERE kind='proposed'").get().n, 1)
  await assert.rejects(model(evidence, 'x'.repeat(2048)))
  assert.equal(calls, 1)
})

test('independent processes race once and a crash leaves no retry after restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'review-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'events.db')
  ledger(path).close()
  const script = `
    import { DatabaseSync } from 'node:sqlite'
    import { reviewAction } from './run-review.js'
    const db = (${ledger.toString()})(process.argv[1])
    const state = ${JSON.stringify({ evidence, measurable: true, id: valid.snapshot })}
    const status = await reviewAction(db, 'review-propose-model-' + state.id, () => state,
      async () => { console.log('invoked'); await new Promise(r => setTimeout(r, 100)); process.exit(0) },
      () => true)
    console.log(status)`
  const run = async () => (await promisify(execFile)(process.execPath,
    ['--input-type=module', '-e', script, path])).stdout.trim()
  assert.deepEqual((await Promise.all([run(), run()])).sort(), ['409', 'invoked'])
  assert.equal(await run(), '409')
})
