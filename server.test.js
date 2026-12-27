import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DecisionGate, fixture, start } from './server.js'

async function setup(t, request) {
  const dir = mkdtempSync(join(tmpdir(), 'daily-work-'))
  const path = join(dir, 'decision.sqlite')
  const { server, reviewerKey, viewerKey } = start(path, request)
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
  return { reviewer, viewer, post, path, origin, reviewerKey, viewerKey }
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

import { launch } from './scenario.js'

test('Slack shares only status and routes a private reviewer to one gate', async t => {
  const { reviewer, reviewerKey, viewerKey, origin, post, path } = await setup(t, launch)
  const slack = origin + '/slack/'
  const entry = origin + '/review/'
  const login = (code, source = origin) => fetch(entry, {
    method: 'POST', body: new URLSearchParams({ code }), redirect: 'manual', headers: { origin: source },
  })
  async function publicPage(url) {
    const response = await fetch(url)
    assert.equal(response.status, 200)
    const body = await response.text()
    for (const secret of [reviewerKey, viewerKey, launch.question, launch.reviewer,
      launch.runId, ...launch.options, 'Marketing reserved', 'Pilot customers']) {
      assert.ok(!body.includes(secret))
    }
    return body
  }
  assert.match(await publicPage(slack), /Needs you[\s\S]*href="\/review\/"/)
  assert.match(await publicPage(entry), /type="password"/)
  for (const denied of [await login(viewerKey), await login('invalid'), await login(reviewerKey, 'null'),
    await post(slack), await fetch(entry + '?actor=reviewer-2')]) {
    assert.equal(denied.status, 403)
    assert.equal(await denied.text(), 'Access denied')
  }
  const access = await login(reviewerKey)
  assert.equal(access.status, 303)
  const url = new URL(access.headers.get('location'), origin).href
  assert.equal(url, reviewer)
  assert.match(await (await fetch(url)).text(), /Marketing reserved/)
  const results = await Promise.all([post(url + '1'), post(reviewer + '1')])
  assert.deepEqual(results.map(r => r.status).sort(), [303, 409])
  assert.equal((await post(url + '0')).status, 409)
  assert.match(await publicPage(slack), /Run resumed/)
  assert.match(await (await fetch(reviewer)).text(), /Run resumed[\s\S]*<strong>webinar/)
  assert.equal((await login(viewerKey)).status, 403)
  const gate = new DecisionGate(path)
  t.after(() => gate.close())
  assert.equal(gate.view(launch.runId, launch.reviewer).resolution.option, 'webinar')
})
