import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, readFileSync, rmSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from "node:http"
import { once } from "node:events"
import { intake, issue, pin, promptFor, readIssue } from '../layout.js'
import { handoff } from './handoff.js'

const fixture = {
  html_url: issue, number: 27, updated_at: '2026-01-01T00:00:00Z',
  ...JSON.parse(promptFor('application').split('\n')[1]),
}

test('only reviewed #27 issue data is eligible', () => {
  for (const edit of [{ number: 28 }, { html_url: issue + '0' }, { title: 'Other' },
    { body: fixture.body + 'more' }, { pull_request: {} }, { updated_at: '<script>' }])
    assert.throws(() => pin({ ...fixture, ...edit }))
  assert.throws(() => promptFor('other'))
  assert.match(promptFor('application'), /application status first/)
  assert.match(promptFor('interview'), /interview state and date first/)
  assert.deepEqual(pin({ ...fixture, comments: ['private'] }), fixture)
})

function disposable(t) {
  const root = mkdtempSync(join(tmpdir(), 'span-intake-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return join(root, 'run')
}

function post(url, origin = new URL(url).origin) {
  return fetch(url, { method: 'POST', headers: { origin }, redirect: 'manual' })
}

async function check(t, data) {
  const dir = disposable(t)
  let count = 0
  const { server, operator, reviewer } = await handoff(dir, data, (job, cwd, fd) => {
    count++
    assert.equal(job.option, 'interview')
    const events = [
      { type: 'thread.started', thread_id: 'private-thread' },
      { type: 'log', text: 'private-log' },
      { type: 'item.completed', item: { type: 'agent_message', phase: 'final_answer', text: '<draft>' } },
      { type: 'turn.completed' },
    ]
    writeSync(fd, events.map(e => JSON.stringify(e)).join('\n') + '\n')
  })
  t.after(() => server.close())
  await assert.rejects(handoff(dir, data), { code: 'EEXIST' })
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'issue.json'))), pin(data))
  assert.equal((await fetch(new URL(operator).origin)).status, 403)
  assert.equal((await fetch(reviewer)).status, 403)
  assert.equal((await post(operator + 'notify', 'null')).status, 403)
  assert.equal((await post(operator + 'notify')).status, 303)
  assert.equal((await post(operator + 'notify')).status, 409)
  assert.equal((await post(operator + 'start')).status, 409)
  assert.equal((await post(operator + 'interview')).status, 403)
  assert.equal((await post(reviewer + 'notify')).status, 403)
  assert.match(await (await fetch(reviewer)).text(), new RegExp(data.updated_at))
  assert.equal((await post(reviewer + 'interview')).status, 303)
  assert.equal((await post(reviewer + 'application')).status, 409)
  assert.equal((await post(reviewer + 'start')).status, 403)
  assert.doesNotMatch(await (await fetch(reviewer)).text(), /<button>|Start Codex/)
  assert.match(await (await fetch(operator)).text(), /Start Codex · mock/)
  assert.equal(count, 0)
  const responses = await Promise.all([post(operator + 'start'), post(operator + 'start')])
  assert.deepEqual(responses.map(r => r.status).sort(), [303, 409])
  const result = await (await fetch(reviewer)).text()
  assert.match(result, /&lt;draft&gt;/)
  assert.doesNotMatch(result, /private-thread|private-log|<button>|<draft>|brief:/)
  assert.ok(!result.includes(new URL(operator).pathname))
  assert.equal(count, 1)
}

test('capabilities, decision, single claim and result projection', t => check(t, fixture))
test('GitHub #27 with disposable mock handoff', { skip: process.env.SPAN_READ_27 !== 'yes' },
  async t => check(t, await intake()))

test('partial receipt locks start and keeps the job ID operator-only', async t => {
  const { server, operator, reviewer } = await handoff(disposable(t), fixture,
    (job, cwd, fd) => writeSync(fd, '{"type":"thread.started","thread_id":"private"}\n'))
  t.after(() => server.close())
  await post(operator + 'notify')
  await post(reviewer + 'application')
  await post(operator + 'start')
  assert.equal((await post(operator + 'start')).status, 409)
  assert.match(await (await fetch(operator)).text(), /brief:/)
  const html = await (await fetch(reviewer)).text()
  assert.match(html, /Launch uncertain/)
  assert.doesNotMatch(html, /brief:|private|<button>/)
})

test('an issue transfer cannot trigger a second GET', async t => {
  const requests = []
  const server = createServer((req, res) => {
    requests.push(req.url)
    res.writeHead(301, { Location: '/transferred' })
    res.end()
  }).listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')
  await assert.rejects(readIssue('http://127.0.0.1:' + server.address().port + '/issue', 'dummy'))
  assert.deepEqual(requests, ['/issue'])
})
