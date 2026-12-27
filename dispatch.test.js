import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { appendFileSync, readFileSync, mkdtempSync, rmSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DecisionGate, fixture } from './server.js'
import { dispatch } from './dispatch.js'

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'brief-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const gate = new DecisionGate(join(dir, 'decision.sqlite'))
  const { version, runId, decisionId, revision, reviewer } = fixture.request
  gate.pause(fixture.request)
  const choice = { version, runId, decisionId, revision, option: 'viewers' }
  return { dir, gate, choice, reviewer }
}

test('denied, waiting and revised decisions cannot launch', async t => {
  const { dir, gate, choice, reviewer } = setup(t)
  t.after(() => gate.close())
  assert.equal(gate.resolve(choice, 'other'), 'unauthorized')
  assert.equal((await dispatch(dir, assert.fail)).status, 'blocked')
  gate.pause({ ...fixture.request, revision: 2 })
  assert.equal(gate.resolve({ ...choice, revision: 2 }, reviewer), 'resumed')
  assert.equal((await dispatch(dir, assert.fail)).status, 'blocked')
})

const accepted = '{"type":"thread.started","thread_id":"test-thread"}\n'
const completed = '{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":"draft"}}\n' +
  '{"type":"turn.completed"}\n'

// Leave the dispatcher before it can acknowledge the child. Count actual
// invocations independently of SQLite and the event stream.
async function race(dir, output) {
  const code = `
    import { writeSync, appendFileSync } from 'node:fs'
    import { dispatch } from './dispatch.js'
    await dispatch(process.argv[1], (job, cwd, fd) => {
      appendFileSync(process.argv[1] + '/calls', job.id + '\\n')
      writeSync(fd, process.argv[2])
      process.exit(0)
    })
  `
  await Promise.all(Array.from({ length: 4 }, () =>
    promisify(execFile)(process.execPath, ['--input-type=module', '-e', code, dir, output])))
}

test('restart after commit, race four processes, reconcile late completion after acceptance', async t => {
  const { dir, gate, choice, reviewer } = setup(t)
  assert.equal(gate.resolve(choice, reviewer), 'resumed')
  gate.close()
  await race(dir, accepted)
  const id = 'brief:1:run-1:scope:1'
  const receipt = { id, option: 'viewers', thread: 'test-thread' }
  assert.deepEqual(await dispatch(dir, assert.fail), { ...receipt, status: 'started' })
  const file = join(dir, 'brief-1-run-1-scope-1', 'events.jsonl')
  appendFileSync(file, completed)
  assert.deepEqual(await dispatch(dir, assert.fail), { ...receipt, status: 'completed', draft: 'draft' })
  unlinkSync(file)
  assert.equal((await dispatch(dir, assert.fail)).status, 'unknown')
  assert.equal(readFileSync(join(dir, 'calls'), 'utf8'), id + '\n')
})

test('an interrupted receipt never authorizes a retry', async t => {
  const { dir, gate, choice, reviewer } = setup(t)
  gate.resolve(choice, reviewer)
  gate.close()
  await race(dir, accepted.slice(0, -2))
  assert.equal((await dispatch(dir, assert.fail)).status, 'unknown')
})
