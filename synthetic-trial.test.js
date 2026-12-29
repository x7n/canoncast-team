import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, mkdirSync, symlinkSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

function setup(t, indirect = false) {
  const root = mkdtempSync(join(tmpdir(), 'trial-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  let dir = join(root, 'state')
  if (indirect) {
    mkdirSync(join(root, 'actual', 'nested'), { recursive: true })
    symlinkSync(join(root, 'actual', 'nested'), join(root, 'link'))
    mkdirSync(dir)
    dir = root + '/link/../state'
  }
  function call(...args) {
    const result = spawnSync(process.execPath, ['synthetic-trial.js', dir, ...args],
      { env: { PATH: root }, encoding: 'utf8' })
    if (result.status === 0) return JSON.parse(result.stdout)
    assert.match(result.stderr, /action refused/)
    return null
  }
  return { dir, call, root }
}

test('mock proposal persists across processes pending an explicit owner disposition', t => {
  const { call } = setup(t)
  const { request, snapshot } = call('init', 'mock')
  assert.equal(call('init', 'mock'), null)
  assert.equal(call('owner-decision', snapshot, 'reject'), null)
  assert.equal(call(request.replace('mock', 'claude-10c')), null)
  const result = call(request)
  assert.equal(result.proposal.snapshot, snapshot)
  assert.equal(result.evidence.waits.at(-1).ms, 720000)
  assert.ok(result.claim.at)
  assert.equal(result.disposition, null)
  assert.equal(call(request), null)
  const reopened = call('show')
  assert.equal(reopened.fixture, true)
  assert.deepEqual(reopened, result)
  assert.equal(call('owner-decision', snapshot, 'reject'), null)
  assert.equal(call('owner-decision', result.proposalId, 'reject').disposition.choice, 'reject')
  assert.equal(call('owner-decision', result.proposalId, 'reject'), null)
  assert.equal(call('show').disposition.proposal, result.proposalId)
  assert.equal(call('pin', result.proposalId), null)
})

test('incomplete claim survives restart and blocks another request', t => {
  const { call, dir } = setup(t)
  const { request, run } = call('init', 'mock')
  const db = new DatabaseSync(join(dir, 'trial.sqlite'))
  db.prepare("INSERT INTO delivery_events(run,kind) VALUES(?,'proposalClaim')").run(run)
  db.close()
  assert.match(call('show').status, /Uncertain/)
  assert.equal(call(request), null)
  chmodSync(dir, 0o755)
  assert.equal(call('show'), null)
})

test('offline CLI refuses paid initialization and can only inspect historic paid state', t => {
  const { call, dir } = setup(t)
  assert.equal(call('init', 'claude-10c'), null)
  const { request } = call('init', 'mock')
  const db = new DatabaseSync(join(dir, 'trial.sqlite'))
  db.exec("UPDATE trial SET mode='claude-10c'")
  db.close()
  assert.equal(call('show').request, undefined)
  assert.equal(call(request.replace('mock', 'claude-10c')), null)
  assert.equal(call(request), null)
  assert.equal(call('show').claim, undefined)
})

function pinned(t) {
  const { call, dir } = setup(t)
  const { request, run } = call('init', 'mock')
  const proposal = call(request)
  const id = proposal.proposalId
  assert.equal(call('pin', id), null)
  const owner = call('owner-decision', id, 'approve').disposition
  assert.equal(call('pin', proposal.snapshot), null)
  const result = call('pin', id)
  assert.equal(result.candidate.pin.baseline, run)
  assert.equal(result.candidate.pin.proposal, id)
  assert.deepEqual(result.candidate.pin.evidence, proposal.evidence.sources)
  assert.equal(result.candidate.pin.plan.checklists.verdict, 'scope-and-source/v1')
  assert.equal(call('pin', id), null)
  assert.equal(call(request), null)
  assert.deepEqual(call('show'), result)
  assert.deepEqual(result.disposition, owner)
  return { call, dir, runId: result.candidate.runId }
}

for (const verdict of ['accept', 'rework']) test('durable mock comparison after ' + verdict, t => {
  const { call, runId, dir } = pinned(t)
  assert.equal(call('draft', 'wrong'), null)
  const draft = call('draft', runId)
  assert.deepEqual(call('show'), draft)
  assert.equal(call('draft', runId), null)
  assert.equal(call('verdict', runId, verdict + '-' + draft.snapshot), null)
  const action = verdict + '-' + draft.candidate.review.token
  const result = call('verdict', runId, action)
  assert.equal(call('verdict', runId, action), null)
  assert.deepEqual(call('show'), result)
  const { baseline, candidate } = result.candidate.comparison
  assert.equal(baseline.verificationWait, '12 min 0 s')
  for (const arm of [baseline, candidate]) {
    assert.equal(arm.runner, 'Mock')
    assert.equal(arm.model, 'mock-v1')
    assert.equal(arm.scope, 'approval-publication')
  }
  assert.equal(candidate.verdict, verdict === 'accept' ? 'Accepted' : 'Rework requested')
  assert.equal(candidate.rework, verdict === 'accept' ? '0' : '1')
  assert.match(candidate.verificationWait, / s$/)
  if (verdict === 'rework') assert.equal(candidate.timeToAcceptance, 'No acceptance observed')
  const db = new DatabaseSync(join(dir, 'trial.sqlite'))
  db.exec("UPDATE delivery_events SET at=NULL WHERE kind='completed'")
  assert.equal(call('show').candidate.comparison.candidate.verificationWait, 'unknown')
  assert.equal(call('show').candidate.comparison.candidate.waits.at(-1).ms, null)
  db.exec("UPDATE delivery_events SET detail='{}' WHERE kind='pinned'")
  db.close()
  assert.equal(call('show'), null)
})

test('failed observation leaves a terminal dispatch claim across restart', t => {
  const { call, runId, dir } = pinned(t)
  const db = new DatabaseSync(join(dir, 'trial.sqlite'))
  db.exec(`CREATE TRIGGER crash BEFORE INSERT ON delivery_events
    WHEN NEW.kind='completed' BEGIN SELECT RAISE(ABORT,'test'); END`)
  assert.equal(call('draft', runId), null)
  db.exec('DROP TRIGGER crash')
  db.close()
  assert.match(call('show').candidate.status, /Uncertain/)
  assert.equal(call('draft', runId), null)
  assert.equal(call('show').candidate.comparison.candidate.rework, 'unknown')
})

test('SQLite follows the same directory as filesystem validation through symlink parents', t => {
  const { root, call } = setup(t, true)
  const trial = call('init', 'mock')
  assert.ok(existsSync(join(root, 'actual', 'state', 'trial.sqlite')))
  assert.equal(existsSync(join(root, 'state', 'trial.sqlite')), false)
  assert.deepEqual(call('show'), trial)
})
