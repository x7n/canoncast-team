import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { start } from './server.js'
import { issue } from './views.js'

test('browser demo gates one local claim and never retries a missing receipt', async t => {
  const server = start()
  t.after(() => server.close())
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  const form = new URLSearchParams({ url: issue, reviewer: 'Maya', question: '<script>?',
    application: 'A'.repeat(50) + '\r\n' + 'B'.repeat(49), interview: 'Schedule first' })
  const post = (path, body, from = origin) => fetch(origin + path, {
    method: 'POST', headers: { origin: from }, body, redirect: 'manual',
  })
  assert.equal((await post('/', form, 'null')).status, 403)
  assert.equal((await post('/', 'url=anything')).status, 400)
  const run = (await post('/', form)).headers.get('location')
  assert.ok(run)
  const read = async () => (await fetch(origin + run)).text()
  assert.match(await read(), /&lt;script&gt;/)
  assert.match(await read(), /A{50}\nB{49}/)
  assert.equal((await post(run + '/start')).status, 409)
  assert.equal((await post(run + '/application')).status, 303)
  assert.equal((await post(run + '/interview')).status, 409)
  assert.match(await read(), /Ready to start/)
  assert.equal((await post(run + '/uncertain')).status, 303)
  assert.match(await read(), /Launch uncertain/)
  assert.equal((await post(run + '/start')).status, 409)
  assert.doesNotMatch(await read(), /<button>/)
})

test('mock start produces the selected spec once', async t => {
  const server = start()
  t.after(() => server.close())
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  const post = (url, body) => fetch(url, { method: 'POST', headers: { origin }, body })
  const { url } = await post(origin, new URLSearchParams({
    url: issue, reviewer: 'Theo', question: 'Which?', application: 'A', interview: 'B',
  }))
  await post(url + '/interview')
  const jobs = await Promise.all([post(url + '/start'), post(url + '/start')])
  assert.deepEqual(jobs.map(r => r.status).sort(), [200, 409])
  assert.match(await jobs.find(r => r.ok).text(), /Running/)
  await new Promise(resolve => setTimeout(resolve, 3100))
  assert.match(await (await fetch(url)).text(), /Lead with interview state/)
  assert.equal((await post(url + '/start')).status, 409)
})
