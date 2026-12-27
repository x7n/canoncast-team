import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DecisionGate, fixture, start } from './server.js'

async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'daily-work-'))
  const path = join(dir, 'decision.sqlite')
  const { server, reviewerKey, viewerKey } = start(path)
  await once(server, 'listening')
  t.after(async () => {
    await new Promise(resolve => server.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  })
  const origin = 'http://' + server.host
  const reviewer = origin + '/' + reviewerKey + '/'
  const viewer = origin + '/' + viewerKey + '/'
  const post = (url, headers = {}) => fetch(url, {
    method: 'POST', headers: { origin, ...headers }, redirect: 'manual',
  })
  return { reviewer, viewer, post, path }
}

test('denied viewer cannot see the card or submit as reviewer', async t => {
  const { reviewer, viewer, post } = await setup(t)
  for (const response of [
    await fetch(viewer),
    await fetch(viewer + '?actor=reviewer-1'),
    await post(viewer + '0', { 'x-actor': 'reviewer-1' }),
    await post(reviewer + '0', { origin: 'https://example.org' }),
  ]) {
    assert.equal(response.status, 403)
    assert.equal(await response.text(), 'Access denied')
  }
  assert.match(await (await fetch(reviewer)).text(), /Needs you/)
})

test('reviewer sees the handoff, chooses once and reads the persisted resume', async t => {
  const { reviewer, viewer, post, path } = await setup(t)
  const page = await fetch(reviewer)
  assert.equal(page.headers.get('cache-control'), 'no-store')
  // A no-referrer policy makes Chromium send a null Origin on form POST.
  assert.equal(page.headers.get('referrer-policy'), 'same-origin')
  const body = await page.text()
  for (const text of [fixture.request.question, 'ticket · v3', 'note · v2', 'draft the export brief',
    'formaction="./0">editors', 'formaction="./1">viewers']) assert.ok(body.includes(text), text)

  assert.equal((await post(reviewer + '9')).status, 409)
  const saved = await post(reviewer + '1')
  assert.equal(saved.status, 303)
  assert.equal(new URL(saved.headers.get('location'), reviewer).href, reviewer)
  assert.equal((await post(reviewer + '1')).status, 409)
  assert.equal((await post(reviewer + '0')).status, 409)
  const resumed = await (await fetch(reviewer)).text()
  assert.match(resumed, /Run resumed/)
  assert.match(resumed, /<strong>viewers<\/strong>/)
  assert.doesNotMatch(resumed, /<form/)
  assert.equal((await fetch(viewer)).status, 403)
  const gate = new DecisionGate(path)
  t.after(() => gate.close())
  const run = gate.view(fixture.request.runId, fixture.request.reviewer)
  assert.equal(run.status, 'resumed')
  assert.equal(run.resolution.option, 'viewers')
})

test('an outstanding form cannot resolve a revised request', async t => {
  const { reviewer, post, path } = await setup(t)
  const gate = new DecisionGate(path)
  t.after(() => gate.close())
  gate.pause({ ...fixture.request, revision: 2 })
  assert.equal((await post(reviewer + '0')).status, 409)
  assert.equal((await fetch(reviewer)).status, 409)
  assert.equal(gate.view(fixture.request.runId, fixture.request.reviewer).status, 'waiting')
})

test('concurrent submissions persist one scope across a Daily Work restart', async t => {
  const { reviewer, post, path } = await setup(t)
  const choices = [0, 0, 1, 1]
  const codes = await Promise.all(choices.map(async i => (await post(reviewer + i)).status))
  const winner = fixture.request.options[choices[codes.indexOf(303)]]
  assert.deepEqual(codes.sort(), [303, 409, 409, 409])
  const reopened = start(path)
  await once(reopened.server, 'listening')
  t.after(() => reopened.server.close())
  const url = 'http://' + reopened.server.host + '/' + reopened.reviewerKey + '/'
  assert.ok((await (await fetch(url)).text()).includes('<strong>' + winner + '</strong>'))
})
