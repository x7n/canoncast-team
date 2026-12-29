import { proposalModel } from './proposal-model.js'
import { plan } from './delivery.js'
import { fixtureProposal } from './run-review.js'
import { DatabaseSync } from 'node:sqlite'
import { elapsed } from './browser/delivery.js'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { once } from 'node:events'
import { mkdirSync, statSync, mkdtempSync, rmSync, writeSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { issue, promptFor } from './layout.js'
import { briefStatus, dispatch, runLayout } from './dispatch.js'
import { teamPrompt, issueEndpoint, pinTeamIssue } from './team-issue.js'
import { pilot } from './pilot.js'

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
const origin = 'https://pilot.example'
const env = { PILOT_ORIGIN: origin, SLACK_TEAM_ID: 'TTEST', SLACK_REVIEWER_ID: 'UTEST',
  SLACK_CHANNEL_ID: 'CTEST', SLACK_CLIENT_ID: 'client', SLACK_CLIENT_SECRET: 'secret',
  SLACK_BOT_TOKEN: 'xoxb-test' }
const team = 'https://slack.com/team_id'
const user = 'https://slack.com/user_id'

async function setup(t, existing, name, adapters) {
  const dir = existing ?? mkdtempSync(join(tmpdir(), 'alpha-'))
  if (!existing) t.after(() => rmSync(dir, { recursive: true, force: true }))
  const messages = []
  const mock = { [team]: 'TTEST', [user]: 'UTEST', sub: 'UTEST' }
  const { server, announce, dailyURL } = await pilot(adapters ? { ...env, ...adapters.proposalEnv, SLACK_OPERATOR_ID: "UOP", PILOT_ISSUE_URL: adapters.url,
    PILOT_NOTIFICATION_PROVIDER: adapters.notification, PILOT_ISSUE_PROVIDER: adapters.provider } : env, dir, async (url, { headers, body }) => {
    if (url === 'https://slack.com/openid/connect/keys')
      return Response.json({ keys: [{ kid: 'test', ...publicKey.export({ format: 'jwk' }) }] })
    const fields = Object.fromEntries(body)
    const ok = result => Response.json({ ok: true, ...result })
    switch (url) {
      case 'https://slack.com/api/auth.test':
        mock.checked = true
        mock.onCheck?.()
        return ok({ team_id: mock[team] })
      case 'https://slack.com/api/chat.postMessage':
        assert.equal(headers.Authorization, 'Bearer xoxb-test')
        messages.push(fields)
        if (mock.timeout) throw Error("Timed out")
        return ok({})
      case 'https://slack.com/api/openid.connect.token': {
        assert.equal(fields.client_secret, 'secret')
        assert.match(fields.code, /^(test|second)$/)
        if (mock.delay) await new Promise(resolve => setTimeout(resolve, 20))
        assert.equal(fields.redirect_uri, origin + '/callback')
        const claims = { iss: 'https://slack.com', aud: 'client', exp: Date.now()/1000 + 60, ...mock }
        const data = encode({ alg: 'RS256', kid: 'test' }) + '.' + encode(claims)
        const signature = sign('RSA-SHA256', Buffer.from(data), privateKey).toString('base64url')
        return ok({ access_token: 'private', id_token: data + '.' + (mock.signature || signature) })
      }
      case 'https://slack.com/api/openid.connect.userInfo':
        assert.equal(headers.Authorization, 'Bearer private')
        return ok(mock)
      default: assert.fail(url)
    }
  }, name, adapters)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  if (announce) await announce()
  const path = dailyURL ? new URL(dailyURL).pathname : messages[0].text.match(/https:\/\/pilot\.example(\/review\/[a-f0-9-]{36}\/)/)[1]
  if (!dailyURL) assert.deepEqual(messages, [{ channel: 'CTEST', unfurl_links: 'false', unfurl_media: 'false',
    text: (existing ? 'Run resumed. <' : 'Decision waiting. <') + origin + path + '|Review in Daily Work>' }])

  function visit(path, cookie = '', from) {
    return new Promise((resolve, reject) => {
      request({ host: '127.0.0.1', port: server.address().port, path,
        method: from ? 'POST' : 'GET', headers: { host: 'pilot.example', cookie,
          ...(from && { origin: from }) } }, async res => {
        let body = ''
        for await (const chunk of res) body += chunk
        resolve({ policy: res.headers["referrer-policy"], status: res.statusCode, body, location: res.headers.location,
          cookie: res.headers['set-cookie']?.[0].split(';')[0] })
      }).on('error', reject).end()
    })
  }
  const start = await visit(path)
  const auth = new URL(start.location)
  assert.equal(auth.origin + auth.pathname, 'https://slack.com/openid/connect/authorize')
  mock.nonce = auth.searchParams.get('nonce')
  const callback = '/callback?code=test&state=' + auth.searchParams.get('state')
  return { dir, server, mock, path, visit, callback, cookie: start.cookie, messages }
}

test('reviewer session rechecks Slack before submitting, resumes once and reads stored choice', async t => {
  const { mock, path, visit, callback, cookie, messages } = await setup(t)
  assert.equal((await visit(callback)).status, 403)
  const login = await visit(callback, cookie)
  assert.equal(login.location, path)
  assert.ok(login.cookie && login.cookie !== cookie)
  assert.equal((await visit(callback, cookie)).status, 403)
  assert.equal((await visit(path + '0', '', origin)).status, 403)
  const card = await visit(path, login.cookie)
  assert.equal(card.policy, 'same-origin')
  assert.match(card.body, /limits CSV downloads/)
  assert.doesNotMatch(card.body, /reviewer-1/)
  const submit = i => visit(path + i, login.cookie, origin)
  assert.equal((await visit(path + '0', login.cookie, 'https://elsewhere.example')).status, 403)
  mock[team] = 'TOTHER'
  assert.equal((await submit(1)).status, 403)
  mock[team] = 'TTEST'
  mock[user] = mock.sub = 'UOTHER'
  assert.equal((await visit(path, login.cookie)).status, 403)
  assert.equal((await submit(0)).status, 403)
  mock[user] = mock.sub = 'UTEST'
  mock.ok = false
  assert.equal((await submit(1)).status, 503)
  mock.ok = true
  assert.equal(messages.length, 1)
  assert.equal((await submit(1)).status, 303)
  assert.equal((await submit(0)).status, 409)
  assert.match((await visit(path, login.cookie)).body, /Selected scope <strong>viewers/)
  assert.deepEqual(messages.slice(1), [{ channel: 'CTEST', text: 'Run resumed.',
    unfurl_links: 'false', unfurl_media: 'false' }])
})

for (const field of ['signature', 'state', 'nonce', 'aud', 'sub', team]) {
  test('denies mismatched ' + field, async t => {
    const { visit, mock, callback, cookie } = await setup(t)
    mock[field] = 'wrong'
    const result = await visit(callback + (field === 'state' ? 'wrong' : ''), cookie)
    assert.equal(result.status, 403)
    assert.equal(result.cookie, undefined)
  })
}

test('abandoned sign-ins do not exhaust capacity or invalidate a pending login', async t => {
  const { visit, path, callback, cookie } = await setup(t)
  const tab = await visit(path, cookie)
  assert.equal(tab.cookie, undefined)
  assert.equal(new URL(tab.location).searchParams.get('state'), callback.split('state=')[1])
  for (let i = 0; i < 1002; i++) assert.equal((await visit(path)).status, 303)
  assert.equal((await visit(callback, cookie)).location, path)
})

test('only one concurrent callback can consume the shared browser login', async t => {
  const { mock, callback, visit, cookie } = await setup(t)
  mock.delay = true
  const replies = await Promise.all([visit(callback, cookie),
    visit(callback.replace('code=test', 'code=second'), cookie)])
  assert.deepEqual(replies.map(r => r.status).sort(), [303, 403])
  assert.equal(replies.filter(r => r.cookie).length, 1)
})

test('Slack decision survives restart, dispatch retries and private result refresh', async t => {
  const first = await setup(t)
  const { dir, server, path, visit, callback, cookie } = first
  const login = await visit(callback, cookie)
  const replies = await Promise.all([1, 1, 1].map(i => visit(path + i, login.cookie, origin)))
  assert.deepEqual(replies.map(r => r.status).sort(), [303, 409, 409])
  assert.match((await visit(path, login.cookie)).body, /pending dispatch/)
  server.close()
  await once(server, 'close')
  await assert.rejects(pilot({ ...env, SLACK_REVIEWER_ID: 'UOTHER' }, dir), /configuration changed/)
  const next = await setup(t, dir)
  assert.equal((await next.visit(next.path + '0', login.cookie, origin)).status, 403)
  const active = await next.visit(next.callback, next.cookie)
  assert.equal((await next.visit(next.path + '0', active.cookie, origin)).status, 409)
  let calls = 0
  const run = (job, cwd, fd) => {
    calls++
    assert.equal(job.option, 'viewers')
    for (const event of [
      { type: 'thread.started', thread_id: 'test' },
      { type: 'item.completed', item: { type: 'agent_message', phase: 'final_answer', text: '<draft>' } },
      { type: 'turn.completed' },
    ]) writeSync(fd, JSON.stringify(event) + '\n')
  }
  await Promise.all([dispatch(dir, run), dispatch(dir, run)])
  assert.equal(calls, 1)
  const refresh = () => next.visit(next.path, active.cookie)
  assert.match((await refresh()).body, /<strong>viewers[\s\S]*completed[\s\S]*&lt;draft&gt;/)
  next.mock[user] = 'UOTHER'
  assert.equal((await refresh()).body, 'Access denied')
  assert.equal(next.messages.length, 1)
})

test('reject unrecognized pilot input before opening a trial', async () => {
  await assert.rejects(pilot(env, '', assert.fail, '../custom'), /Unknown pilot input/)
})

for (const [index, option, title, fact, excluded] of [
  [0, 'conflicts', 'Overlapping-ID conflict guidance', 'blocks the entire restore', 'v1 to v2'],
  [1, 'migration', 'Older backup migration preview', 'v1 to v2', 'blocks the entire restore'],
]) {
  test('issue 19 privately dispatches only ' + option + ' once', async t => {
    const name = 'offerbound-19'
    const { dir, server, visit, callback, cookie, path, messages } = await setup(t, undefined, name)
    const login = await visit(callback, cookie)
    assert.equal((await visit(path)).status, 303)
    const page = (await visit(path, login.cookie)).body
    for (const text of ['Both are required', 'blocks the entire restore', 'v1 to v2',
      'formaction="./' + index + '">' + title]) assert.ok(page.includes(text), text)
    assert.doesNotMatch(page, /export|Summary unavailable|founder/i)
    assert.equal((await dispatch(dir, assert.fail)).status, 'blocked')
    assert.equal((await visit(path + index, login.cookie, origin)).status, 303)
    assert.equal((await visit(path + (1 - index), login.cookie, origin)).status, 409)
    assert.equal(messages[1].text, 'Run resumed.')
    server.close()
    await once(server, 'close')
    await assert.rejects(pilot(env, dir, assert.fail), /configuration changed/)
    const binding = join(dir, 'pilot.json')
    const original = readFileSync(binding, 'utf8')
    writeFileSync(binding, original.replace(fact, 'run a command'))
    assert.equal((await dispatch(dir, assert.fail)).status, 'blocked')
    await assert.rejects(pilot(env, dir, assert.fail, name), /configuration changed/)
    writeFileSync(binding, original)
    const next = await setup(t, dir, name)
    const active = await next.visit(next.callback, next.cookie)
    let calls = 0
    const run = (job, cwd, fd, prompt) => {
      calls++
      assert.equal(job.id, 'brief:1:offerbound-19:first-draft:1')
      assert.equal(job.option, option)
      for (const text of [title, fact, '150 words', 'three concrete acceptance cases'])
        assert.ok(prompt.includes(text), text)
      assert.ok(!prompt.includes(excluded))
      assert.doesNotMatch(prompt, /export|UTEST|founder|xoxb/)
      writeSync(fd, '{"type":"thread.started","thread_id":"mock"}\n' +
        '{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":"<case>"}}\n' +
        '{"type":"turn.completed"}\n')
    }
    await Promise.all([dispatch(dir, run), dispatch(dir, run)])
    assert.equal(calls, 1)
    const refresh = () => next.visit(next.path, active.cookie)
    const result = (await refresh()).body
    assert.ok(result.includes('First draft <strong>' + title))
    assert.match(result, /Restore specification · completed[\s\S]*&lt;case&gt;/)
    next.mock[user] = 'UOTHER'
    assert.equal((await refresh()).body, 'Access denied')
    assert.equal(next.messages.length, 1)
  })
}

async function dailySetup(t, runner, dir, data, provider, notification, selector = 'team-issue', propose, proposalEnv) {
  const { mock, path, visit, messages, server, dir: root } = await setup(t, dir, data ? selector : 'offerbound-27', {
    runner, propose, proposalEnv, provider, notification, url: data?.html_url, read: url => {
      assert.notEqual(provider, 'fixture', 'fixture must not call GitHub')
      assert.ok(!dir, 'restart must use the pinned snapshot')
      if (data) { assert.equal(url, data.html_url); return data }
      return { html_url: issue, number: 27, updated_at: '2026-01-01T00:00:00Z',
        ...JSON.parse(promptFor('application').split('\n')[1]) }
    },
  })
  assert.deepEqual(messages, [])
  async function login(actor) {
    const start = await visit(path)
    const query = new URL(start.location).searchParams
    mock.nonce = query.get('nonce')
    mock.sub = mock[user] = actor
    const response = await visit('/callback?code=test&state=' + query.get('state'), start.cookie)
    assert.equal(response.status, 303)
    return (action = '', from = origin) => {
      mock.sub = mock[user] = actor
      return visit(path + action, response.cookie, action.endsWith('/') ? undefined : action && from)
    }
  }
  return { operator: await login('UOP'), reviewer: await login('UTEST'), messages, mock, path, dir: root, server }
}

test('expiry during Slack workspace check returns 503 without claiming the notification', async t => {
  const { operator, messages, mock } = await dailySetup(t, () => {})
  const now = Date.now()
  mock.onCheck = () => t.mock.method(Date, 'now', () => now + 601_000)
  const response = await operator('notify')
  assert.equal(response.status, 503)
  assert.equal(response.body, 'Review unavailable')
  assert.deepEqual(messages, [])
  t.mock.restoreAll()
  delete mock.onCheck
  assert.equal((await operator('notify')).status, 303)
  assert.equal(messages.length, 1)
})

test('Daily Work pins separate Slack actors and sends and launches only on explicit operator actions', async t => {
  let jobs = 0
  const runner = (job, cwd, fd) => {
    jobs++
    assert.equal(job.option, 'application')
    writeSync(fd, '{"type":"thread.started","thread_id":"private-thread"}\n' +
      '{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":"<draft>"}}\n' +
      '{"type":"turn.completed"}\n')
  }
  const { operator, reviewer, messages, path, dir, server } = await dailySetup(t, runner)
  await assert.rejects(pilot({ ...env, SLACK_OPERATOR_ID: 'UTEST' }, dir, null, 'offerbound-27'))
  await assert.rejects(pilot({ ...env, SLACK_OPERATOR_ID: 'UOTHER' }, dir, null, 'offerbound-27'))
  assert.equal((await reviewer()).status, 403)
  assert.match((await operator()).body, /Send Slack notification/)
  assert.equal((await operator('notify', 'https://other.example')).status, 403)
  assert.equal((await operator('start')).status, 409)
  assert.deepEqual(messages, [])
  const race = async action => (await Promise.all([operator(action), operator(action)])).map(r => r.status).sort()
  assert.deepEqual(await race('notify'), [303, 409])
  assert.equal(messages.length, 1)
  assert.equal(messages[0].text, 'Decision waiting. <' + origin + path + '|Review in Daily Work>')
  assert.equal((await reviewer('notify')).status, 403)
  assert.equal((await operator('application')).status, 403)
  assert.equal((await reviewer('application')).status, 303)
  assert.equal((await reviewer('interview')).status, 409)
  assert.equal((await reviewer('start')).status, 403)
  assert.match((await operator()).body, /Ready to start/)
  assert.equal(jobs, 0)
  assert.deepEqual(await race('start'), [303, 409])
  assert.equal(messages.length, 1)
  server.close()
  const reopened = await dailySetup(t, runner, dir)
  assert.equal(reopened.path, path)
  assert.equal((await reopened.operator('notify')).status, 409)
  assert.equal((await reopened.operator('start')).status, 409)
  const result = (await reopened.reviewer()).body
  assert.match(result, /&lt;draft&gt;/)
  assert.doesNotMatch(result, /private-thread|brief:|<draft>/)
  assert.equal(jobs, 1)
})

test('ambiguous Slack and Codex attempts survive restart and reconcile late events without retry', async t => {
  let file
  const runner = (job, cwd) => { file = join(cwd, 'events.jsonl') }
  const first = await dailySetup(t, runner)
  first.mock.timeout = true
  assert.equal((await first.operator('notify')).status, 303)
  first.server.close()
  const { operator, reviewer, messages } = await dailySetup(t, runner, first.dir)
  assert.match((await operator()).body, /delivery uncertain/)
  assert.equal((await operator('notify')).status, 409)
  assert.equal((await reviewer('interview')).status, 303)
  assert.equal((await operator('start')).status, 303)
  assert.match((await operator()).body, /Launch uncertain/)
  assert.equal((await operator('start')).status, 409)
  writeFileSync(file, '{"type":"thread.started","thread_id":"late"}\n' +
    '{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":"Late draft"}}\n' +
    '{"type":"turn.completed"}\n')
  const usable = readFileSync(file, 'utf8')
  writeFileSync(file, usable.replace('Late draft', '   '))
  const blank = (await reviewer()).body
  assert.match(blank, /Launch uncertain/)
  assert.doesNotMatch(blank, /Reviewer verification|Accept draft|Unverified draft/)
  writeFileSync(file, usable)
  const page = (await reviewer()).body
  assert.match(page, /Late draft/)
  assert.match(page, /system · uncertain[\s\S]*runner · completed/)
  assert.match(page, /Reported model · unknown/)
  assert.equal((await reviewer(page.match(/rework-[a-f0-9]{64}/)[0])).status, 303)
  assert.match((await operator()).body, /Rework requested/)
  assert.equal((await operator('start')).status, 409)
  assert.deepEqual(messages, [])
})

test('Daily Work rejects a truncated database before initialization can recreate a send', async t => {
  const first = await dailySetup(t, () => assert.fail())
  assert.equal((await first.operator('notify')).status, 303)
  first.server.close()
  await once(first.server, 'close')
  const db = join(first.dir, 'decision.sqlite')
  writeFileSync(db, '')
  await assert.rejects(pilot({ ...env, SLACK_OPERATOR_ID: 'UOP' }, first.dir, null, 'offerbound-27'), /no such table/)
  assert.equal(readFileSync(db).length, 0)
})

const url = 'https://github.com/sample-org/widgets/issues/42'
const data = { html_url: url, number: 42, title: '<widget>', body: 'Add a filter.',
  updated_at: '2026-02-03T04:05:06Z', extra: 'private' }

test('team issue requires a canonical issue and explicit selector', async () => {
  assert.equal(issueEndpoint(url), 'https://api.github.com/repos/sample-org/widgets/issues/42')
  for (const bad of ['', url + '?test', url.replace('widgets', '..'), url.replace('github.com', 'other.example')])
    assert.throws(() => issueEndpoint(bad))
  for (const changed of [{ number: 41 }, { html_url: issue }, { pull_request: {} }, { body: 'x'.repeat(8001) }])
    assert.throws(() => pinTeamIssue(url, { ...data, ...changed }))
  await assert.rejects(pilot({ ...env, PILOT_ISSUE_URL: url }), /selector/)
  await assert.rejects(pilot(env, undefined, null, 'team-issue'), /selector/)
})

for (const provider of [undefined, 'fixture']) {
  const url = provider ? 'fixture://sample/widgets/issues/42' : data.html_url
  const source = { ...data, html_url: url }
  for (const notification of [undefined, 'preview']) for (const option of ['risks', 'criteria']) {
    test('team issue handoff and restart for ' + [provider ?? 'default', notification ?? 'slack', option].join(' '), async t => {
      let jobs = 0
      const runner = (job, cwd, fd) => {
        jobs++
        assert.equal(job.option, option)
        writeSync(fd, '{"type":"thread.started","thread_id":"test"}\n' +
          '{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":"ready"}}\n' +
          '{"type":"turn.completed"}\n')
      }
      const first = await dailySetup(t, runner, undefined, source, provider, notification)
      const { input } = JSON.parse(readFileSync(join(first.dir, 'pilot.json')))
      const { extra, ...snapshot } = source
      assert.deepEqual(input.snapshot, snapshot)
      assert.deepEqual(input.request.evidence, [{
        id: createHash('sha256').update(JSON.stringify(snapshot)).digest('hex'), revision: '2026-02-03T04-05-06Z',
      }])
      const preview = (await first.operator()).body
      assert.equal((await first.reviewer()).status, 403)
      assert.equal((await first.reviewer(option)).status, 403)
      assert.ok(preview.includes(url))
      assert.match(preview, /&lt;widget&gt;/)
      assert.doesNotMatch(preview, /Offerbound|<widget>/)
      assert.equal((await first.operator('notify')).status, 303)
      assert.equal((await first.operator('notify')).status, 409)
      assert.equal((await first.reviewer('notify')).status, 403)
      assert.equal((await first.operator(option)).status, 403)
      const status = (await first.operator()).body
      if (notification === 'preview') {
        assert.match(status, /Local preview saved/)
        assert.equal(first.mock.checked, undefined)
        assert.deepEqual(first.messages, [])
        const file = join(first.dir, 'reviewer-preview.json')
        assert.equal(statSync(file).mode & 0o077, 0)
        assert.deepEqual(JSON.parse(readFileSync(file)), { summary: 'Decision waiting.', url: origin + first.path })
      } else {
        assert.match(status, /Slack notification sent/)
        assert.equal(first.mock.checked, true)
        assert.deepEqual(first.messages.map(m => m.text), ['Decision waiting. <' + origin + first.path + '|Review in Daily Work>'])
      }
      assert.equal((await first.reviewer('application')).status, 403)
      assert.equal((await first.reviewer(option)).status, 303)
      const prompt = teamPrompt(option, source)
      assert.deepEqual(JSON.parse(prompt.split('\n')[1]), { title: data.title, body: data.body })
      const expectedDraft = option === 'risks' ? 'Three risks with mitigations' : 'Three acceptance criteria'
      assert.ok(prompt.split('\n')[0].endsWith(expectedDraft + '.'))
      assert.ok((await first.operator()).body.includes(expectedDraft + '.</p>'))
      assert.equal((await first.operator('start')).status, 303)
      first.server.close()
      await assert.rejects(pilot({ ...env, SLACK_OPERATOR_ID: 'UOP', PILOT_ISSUE_URL: issue },
        first.dir, null, 'team-issue'), /Unexpected issue/)
      const next = await dailySetup(t, runner, first.dir, source, provider, notification)
      assert.equal((await next.operator('notify')).status, 409)
      assert.match((await next.reviewer()).body, /ready/)
      assert.equal((await next.operator('start')).status, 409)
      assert.equal(jobs, 1)
    })
  }
}

test('invalid runner fails closed and explicit live layout runner discloses billing', async t => {
  await assert.rejects(pilot({ ...env, SLACK_OPERATOR_ID: 'UOP' }, undefined, null,
    'offerbound-27', { runner: null }), /Invalid daily runner/)
  const { operator, reviewer } = await dailySetup(t, runLayout)
  await operator('notify')
  await reviewer('application')
  const page = (await operator()).body
  assert.match(page, /Start Codex · live/)
  assert.match(page, /Charges may apply/)
})

test('preview failure stays uncertain across restart and cannot become a Slack send', async t => {
  const runner = () => assert.fail()
  const preview = dir => dailySetup(t, runner, dir, undefined, undefined, 'preview')
  const first = await preview()
  const file = join(first.dir, 'reviewer-preview.json')
  writeFileSync(file, 'existing')
  assert.equal((await first.operator('notify')).status, 303)
  first.server.close()
  await assert.rejects(dailySetup(t, runner, first.dir), /configuration changed/)
  const next = await preview(first.dir)
  assert.match((await next.operator()).body, /Preview write uncertain/)
  assert.equal((await next.operator('notify')).status, 409)
  assert.equal(readFileSync(file, 'utf8'), 'existing')
  assert.equal((await next.reviewer('application')).status, 303)
  assert.match((await next.operator()).body, /Decision saved/)
})

test('reject unknown notification settings and preview outside Daily Work before I/O', async () => {
  const preview = { ...env, PILOT_NOTIFICATION_PROVIDER: 'preview' }
  await assert.rejects(pilot(preview), /Daily Work/)
  for (const value of ['', 'local', 'Preview'])
    await assert.rejects(pilot({ ...env, PILOT_NOTIFICATION_PROVIDER: value }, undefined, null,
      'offerbound-27'), /Unknown notification provider/)
})

test('no-send rehearsal records one mock attempt and reviewer verdict across restart', async t => {
  const source = { ...data, html_url: 'fixture://sample/widgets/issues/42' }
  let calls = 0
  let file
  function runner(job, cwd, fd) {
    calls++
    file = join(cwd, 'events.jsonl')
    writeSync(fd, '{"type":"thread.started","thread_id":"private-thread"}\n' +
      '{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":"<three risks>"}}\n' +
      '{"type":"turn.completed","model":"sample-model","usage":{"input_tokens":12,"output_tokens":5,"other":"hidden"}}\n')
  }
  const open = dir => dailySetup(t, runner, dir, source, 'fixture', 'preview')
  const first = await open()
  assert.doesNotMatch((await first.reviewer()).body, /Delivery|issue-draft/)
  assert.match((await first.operator()).body, /issue-draft\/v1/)
  await first.operator('notify')
  await first.reviewer('risks')
  assert.equal((await first.reviewer('risks')).status, 409)
  await first.operator('start')
  const page = (await first.reviewer()).body
  assert.match(page, /<ol>.*Define[\s\S]*Verify/)
  assert.match(page, /sample-model[\s\S]*12\/5/)
  assert.doesNotMatch(page, /brief:|private-thread|other.*hidden|<three risks>/)
  const { request } = JSON.parse(readFileSync(join(first.dir, 'pilot.json'))).input
  const legacy = briefStatus(first.dir, { request, resolution: { ...request, option: 'risks' } })
  assert.equal('model' in legacy || 'usage' in legacy, false)
  const original = readFileSync(file, 'utf8')
  writeFileSync(file, original.replace('three risks', 'different'))
  const unavailable = (await first.reviewer()).body
  assert.match(unavailable, /Reviewer verification · unavailable/)
  assert.doesNotMatch(unavailable, /Accept draft/)
  writeFileSync(file, '')
  assert.match((await first.reviewer()).body, /Draft evidence unavailable/)
  writeFileSync(file, original)
  const action = page.match(/accept-[a-f0-9]{64}/)[0]
  assert.equal((await first.operator(action)).status, 403)
  assert.equal((await first.reviewer(action, 'https://wrong.example')).status, 403)
  assert.equal((await first.reviewer('accept-' + '0'.repeat(64))).status, 409)
  assert.equal((await first.reviewer(action)).status, 303)
  first.server.close()
  const next = await open(first.dir)
  assert.equal((await next.reviewer(action.replace('accept', 'rework'))).status, 409)
  assert.equal((await next.operator('start')).status, 409)
  const result = (await next.operator()).body
  assert.match(result, /Draft accepted/)
  assert.match(result, /Decision from handoff claim · [\d.]+ s/)
  assert.deepEqual([...first.messages, ...next.messages], [])
  assert.equal(calls, 1)
  const db = new DatabaseSync(join(first.dir, 'decision.sqlite'), { readOnly: true })
  try {
    const rows = db.prepare('SELECT * FROM delivery_events ORDER BY rowid').all()
    assert.deepEqual(rows.map(row => row.kind), ['pinned', 'claimed', 'confirmed', 'decided', 'dispatch', 'thread', 'completed', 'verified'])
    assert.equal(rows.at(-1).attempt, rows[4].attempt)
    assert.doesNotMatch(JSON.stringify(rows), /hidden|private-thread|three risks/)
    t.diagnostic(rows.map(row => row.kind + ' +' + (row.at - rows[0].at) + 'ms').join(', '))
  } finally { db.close() }
  writeFileSync(file, readFileSync(file, 'utf8').replace('three risks', 'different'))
  const changed = (await next.reviewer()).body
  assert.match(changed, /Original draft unavailable/)
  assert.match(changed, /Draft evidence unavailable/)
  assert.doesNotMatch(changed, /Draft accepted|Accept draft|Unverified draft|different/)
  const bindingFile = join(first.dir, 'pilot.json')
  const saved = readFileSync(bindingFile, 'utf8')
  const binding = JSON.parse(saved)
  delete binding.delivery
  writeFileSync(bindingFile, JSON.stringify(binding))
  await assert.rejects(open(first.dir), /Missing delivery binding/)
  writeFileSync(bindingFile, saved)
  const ledger = new DatabaseSync(join(first.dir, 'decision.sqlite'))
  try {
    const originals = ledger.prepare('SELECT * FROM delivery_events ORDER BY rowid').all()
    for (const edit of [
      "SET attempt='other' WHERE kind='dispatch'",
      "SET attempt='other' WHERE kind='verified'",
      "SET detail=json_set(detail,'$.provider','slack') WHERE kind='pinned'",
      "SET detail=json_set(detail,'$.verdict','other') WHERE kind='verified'",
      "SET detail=json_set(detail,'$.revision',lower(hex(zeroblob(32)))) WHERE kind='completed'",
    ]) {
      ledger.exec('UPDATE delivery_events ' + edit)
      assert.equal((await next.reviewer()).status, 503)
      await assert.rejects(open(first.dir), /Inconsistent/)
      for (const { kind, attempt, detail } of originals)
        ledger.prepare('UPDATE delivery_events SET attempt=?, detail=? WHERE kind=?').run(attempt, detail, kind)
    }
  } finally { ledger.close() }
})

test('unavailable and reversed times remain unknown', () => {
  assert.equal(elapsed(null, 200), 'unknown')
  assert.equal(elapsed(0, undefined), 'unknown')
  assert.equal(elapsed(10, 9), 'unknown')
  assert.equal(elapsed(100, 100), '0 s')
})

const catalog = { ...data, html_url: 'https://github.com/x7n/offerbound/issues/17', number: 17 }
const slices = {
  'approval-publication': 'Maintainer approval and explicit publication',
  'stale-history': 'Stale proposal handling and version history',
}

for (const [option, label] of Object.entries(slices)) {
  test('Offerbound 17 pins and dispatches ' + option + ' after restart', async t => {
    const calls = []
    const runner = (job, cwd, fd, prompt) => calls.push({ job, prompt })
    const open = dir => dailySetup(t, runner, dir, catalog, 'github', 'preview', 'offerbound-17')
    const first = await open()
    assert.equal((await first.reviewer(option)).status, 403)
    assert.equal((await first.operator('notify')).status, 303)
    const page = (await first.reviewer()).body
    assert.match(page, /Both remain required/)
    for (const text of Object.values(slices)) assert.ok(page.includes(text))
    assert.equal((await first.operator(option)).status, 403)
    for (const forged of ['criteria', 'risks', option + '-extra'])
      assert.equal((await first.reviewer(forged)).status, 403)
    assert.equal((await first.reviewer(option)).status, 303)
    first.server.close()
    await once(first.server, 'close')
    await assert.rejects(dailySetup(t, runner, first.dir, catalog, 'github', 'preview'), /Original Daily Work/)
    const next = await open(first.dir)
    const other = Object.keys(slices).find(key => key !== option)
    assert.equal((await next.reviewer(other)).status, 409)
    const preview = (await next.operator()).body
    assert.ok(preview.includes('Decision saved · ' + label))
    assert.equal((await next.reviewer('start')).status, 403)
    assert.equal((await next.operator('start')).status, 303)
    assert.equal((await next.operator('start')).status, 409)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].job.option, option)
    const [instruction, payload] = calls[0].prompt.split('\n')
    assert.match(instruction, /at most 180 words.*No tools.*three acceptance criteria only/)
    assert.ok(instruction.endsWith(label + '.'))
    assert.ok(!instruction.includes(slices[other]))
    assert.ok(preview.includes(instruction))
    assert.deepEqual(JSON.parse(payload), { title: catalog.title, body: catalog.body })
    assert.deepEqual([...first.messages, ...next.messages], [])
    const db = new DatabaseSync(join(first.dir, 'decision.sqlite'), { readOnly: true })
    try {
      assert.equal(db.prepare("SELECT detail FROM delivery_events WHERE kind='decided'").get().detail, option)
      assert.equal(db.prepare('SELECT scope FROM brief_jobs').get().scope, option)
    } finally { db.close() }
  })
}

test('Offerbound 17 rejects wrong sources, altered pins and inconsistent choice evidence', async t => {
  const runner = assert.fail
  const open = dir => dailySetup(t, runner, dir, catalog, 'github', 'preview', 'offerbound-17')
  await assert.rejects(pilot({ ...env, PILOT_ISSUE_URL: 'https://github.com/other/offerbound/issues/17' }, undefined, null, 'offerbound-17'), /Offerbound #17/)
  assert.throws(() => teamPrompt('stale-history', data), /Unexpected issue/)
  const ordinary = await dailySetup(t, runner, undefined, catalog, 'github', 'preview')
  await ordinary.operator('notify')
  assert.match((await ordinary.reviewer()).body, /Three acceptance criteria/)
  assert.equal((await ordinary.reviewer('stale-history')).status, 403)
  const first = await open()
  await first.operator('notify')
  await first.reviewer('approval-publication')
  const file = join(first.dir, 'pilot.json')
  const original = readFileSync(file, 'utf8')
  for (const mutate of [
    input => { input.snapshot.body += 'changed' },
    input => { input.request.options.reverse() },
    input => { input.request.question = 'changed' },
  ]) {
    const binding = JSON.parse(original)
    mutate(binding.input)
    writeFileSync(file, JSON.stringify(binding))
    await assert.rejects(open(first.dir))
  }
  writeFileSync(file, original)
  const db = new DatabaseSync(join(first.dir, 'decision.sqlite'))
  try {
    db.prepare("UPDATE delivery_events SET detail='stale-history' WHERE kind='decided'").run()
    assert.equal((await first.operator('start')).status, 503)
    await assert.rejects(open(first.dir), /Inconsistent delivery/)
    assert.equal(db.prepare('SELECT count(*) AS n FROM brief_jobs').get().n, 0)
  } finally { db.close() }
})

test('dispatch rejection records uncertainty before refresh only for a committed claim', async t => {
  let calls = 0
  const { operator, reviewer, dir } = await dailySetup(t, async () => {
    calls++
    throw Error('runner unavailable')
  }, undefined, undefined, undefined, 'preview')
  await operator('notify')
  await reviewer('application')
  const db = new DatabaseSync(join(dir, 'decision.sqlite'))
  t.after(() => db.close())
  db.exec(`CREATE TRIGGER reject_claim BEFORE INSERT ON delivery_events
    WHEN new.kind='dispatch' BEGIN SELECT RAISE(ABORT, 'test rollback'); END`)
  assert.equal((await operator('start')).status, 303)
  assert.equal(calls, 0)
  assert.equal(db.prepare('SELECT count(*) AS n FROM brief_jobs').get().n, 0)
  const events = db.prepare("SELECT kind, actor, attempt FROM delivery_events WHERE step='job' ORDER BY rowid")
  assert.deepEqual(events.all(), [])
  db.exec('DROP TRIGGER reject_claim')
  assert.equal((await operator('start')).status, 303)
  const rows = events.all()
  assert.deepEqual(rows.map(row => row.kind), ['dispatch', 'uncertain'])
  assert.equal(rows[1].actor, 'system')
  assert.equal(rows[1].attempt, rows[0].attempt)
  assert.equal((await operator('start')).status, 409)
  assert.equal(calls, 1)
})

test('pre-plan Daily Work restart keeps the original decision, claim and draft', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'legacy-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  // Reconstruct the persisted d200f2f format independently of the current initializer.
  const snapshot = { html_url: 'fixture://sample/widgets/issues/42', number: 42,
    title: '<widget>', body: 'Add a filter.', updated_at: '2026-02-03T04:05:06Z' }
  const runId = '714c8c92-46a3-4417-8952-01418e255310'
  const key = { version: 1, runId, decisionId: 'draft', revision: 1 }
  const request = { ...key, reviewer: 'participant', question: 'Which draft should Codex prepare for this issue?',
    options: ['criteria', 'risks'], evidence: [{ id: createHash('sha256').update(JSON.stringify(snapshot)).digest('hex'),
      revision: '2026-02-03T04-05-06Z' }] }
  const binding = JSON.stringify({ origin, team: 'TTEST', channel: 'CTEST', user: 'UTEST',
    operator: 'UOP', client_id: 'client', input: { snapshot, request }, notification: 'preview' })
  writeFileSync(join(dir, 'pilot.json'), binding)
  const id = 'brief:1:' + runId + ':draft:1'
  const db = new DatabaseSync(join(dir, 'decision.sqlite'))
  try {
    db.exec(`CREATE TABLE decision_runs(run TEXT PRIMARY KEY, request TEXT NOT NULL, resolution TEXT) STRICT;
      CREATE TABLE notifications(run TEXT PRIMARY KEY, sent INTEGER NOT NULL) STRICT;
      CREATE TABLE brief_jobs(id TEXT PRIMARY KEY, scope TEXT NOT NULL) STRICT;`)
    db.prepare('INSERT INTO decision_runs VALUES (?,?,?)').run(runId, JSON.stringify(request),
      JSON.stringify({ ...key, option: 'risks' }))
    db.prepare('INSERT INTO notifications VALUES (?,1)').run(runId)
    db.prepare("INSERT INTO brief_jobs VALUES (?,'risks')").run(id)
  } finally { db.close() }
  const jobDir = join(dir, id.replaceAll(':', '-'))
  mkdirSync(jobDir)
  writeFileSync(join(jobDir, 'events.jsonl'), '{"type":"thread.started","thread_id":"legacy"}\n' +
    '{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":"original draft"}}\n' +
    '{"type":"turn.completed"}\n')
  const next = await dailySetup(t, assert.fail, dir, snapshot, 'fixture', 'preview')
  const page = (await next.reviewer()).body
  assert.match(page, /original draft[\s\S]*Decision saved · Three risks with mitigations/)
  assert.doesNotMatch(page, /issue-draft|Accept draft|Request rework/)
  assert.equal((await next.operator('start')).status, 409)
  assert.equal((await next.operator('notify')).status, 409)
  assert.equal(readFileSync(join(dir, 'pilot.json'), 'utf8'), binding)
})

for (const choice of ['approve', 'reject']) {
  test('synthetic Offerbound 17 Run Review · ' + choice, async t => {
    let calls = 0
    const runner = (job, cwd, fd) => writeSync(fd,
      '{"type":"thread.started","thread_id":"private-thread"}\n' +
      '{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":"private draft"}}\n' +
      '{"type":"turn.completed"}\n')
    const propose = async evidence => {
      calls++
      assert.doesNotMatch(JSON.stringify(evidence), /private|<script>|UTEST|token/)
      const p = JSON.parse(fixtureProposal(evidence))
      evidence.plan.steps.length = 0
      return JSON.stringify({ ...p, hypothesis: '<script>bad()</script>' })
    }
    const open = dir => dailySetup(t, runner, dir, { ...catalog, body: '<script>private issue</script>' },
      'github', 'preview', 'offerbound-17', choice === 'approve' ? propose : undefined)
    const first = await open()
    await first.operator('notify')
    await first.reviewer('approval-publication')
    await first.operator('start')
    const draft = (await first.reviewer()).body
    assert.doesNotMatch(draft, /Run Review/)
    assert.equal((await first.reviewer('review-propose-offline-' + '0'.repeat(64))).status, 409)
    const verdict = choice === 'approve' ? 'accept' : 'rework'
    assert.equal((await first.reviewer(draft.match(new RegExp(verdict + '-[a-f0-9]{64}'))[0])).status, 303)
    const db = new DatabaseSync(join(first.dir, 'decision.sqlite'))
    t.after(() => db.close())
    db.exec("UPDATE delivery_events SET detail=json_set(detail,'$.extra','private'), at=NULL WHERE kind='verified'")
    const missing = (await first.reviewer()).body
    assert.match(missing, /Verification interval unknown/)
    assert.doesNotMatch(missing, /review-propose-/)
    db.exec("UPDATE delivery_events SET at=(SELECT at FROM delivery_events WHERE kind='completed')+720000 WHERE kind='verified'")
    const original = db.prepare("SELECT * FROM delivery_events WHERE step!='review'")
    const baseline = original.all()
    const page = (await first.reviewer()).body
    assert.match(page, /W5 · Reviewer verification · 12 min 0 s/)
    assert.match(page, /Cause of delay.*unknown/)
    assert.doesNotMatch((await first.operator()).body, /Run Review/)
    const request = page.match(/review-propose-(?:offline|model)-[a-f0-9]{64}/)[0]
    assert.equal((await first.operator(request)).status, 403)
    assert.equal((await first.reviewer(request)).status, 303)
    assert.equal((await first.reviewer(request)).status, 409)
    first.server.close()
    const next = await open(first.dir)
    const review = (await next.reviewer()).body
    assert.doesNotMatch(review, /<script>/)
    assert.match(review, choice === 'approve' ? /&lt;script&gt;bad/ : /Offline fixture/)
    const action = review.match(new RegExp('review-' + choice + '-[a-f0-9]{64}'))[0]
    assert.equal((await next.operator(action)).status, 403)
    assert.equal((await next.reviewer(action, 'https://wrong.example')).status, 403)
    assert.equal((await next.reviewer(action + '0')).status, 409)
    db.exec("UPDATE delivery_events SET at=at+1 WHERE kind='verified'")
    assert.equal((await next.reviewer(action)).status, 503)
    db.exec("UPDATE delivery_events SET at=at-1 WHERE kind='verified'")
    assert.equal((await next.reviewer(action)).status, 303)
    next.server.close()
    const last = await open(first.dir)
    assert.equal((await last.reviewer(action)).status, 409)
    assert.equal((await last.reviewer(action.replace(choice, choice === 'approve' ? 'reject' : 'approve'))).status, 409)
    assert.match((await last.reviewer()).body, choice === 'approve' ? /Candidate saved/ : /No candidate created/)
    assert.deepEqual(original.all(), baseline)
    const rows = db.prepare("SELECT * FROM delivery_events WHERE step='review' ORDER BY rowid").all()
    if (choice === 'approve') assert.equal(rows.shift().kind, 'proposalClaim')
    assert.deepEqual(rows.map(row => row.kind), ['proposed', 'reviewed'])
    const { candidate } = JSON.parse(rows[1].detail)
    if (choice === 'approve') {
      assert.deepEqual(candidate.steps, plan.steps)
      assert.equal(candidate.checklists.verdict, 'scope-and-source/v1')
      assert.notEqual(candidate.version, plan.version)
    } else assert.equal(candidate, null)
    assert.equal(calls, choice === 'approve' ? 1 : 0)
    assert.deepEqual([...first.messages, ...next.messages, ...last.messages], [])
  })
}

test('Run Review binds offline requests to fixture mode across restarts', async t => {
  const mock = (job, cwd, fd) => writeSync(fd,
    '{"type":"thread.started","thread_id":"sample"}\n' +
    '{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":"draft"}}\n' +
    '{"type":"turn.completed"}\n')
  const open = (runner, dir, propose) =>
    dailySetup(t, runner, dir, undefined, undefined, 'preview', 'offerbound-27', propose)
  const first = await open(mock)
  await first.operator('notify')
  await first.reviewer('application')
  await first.operator('start')
  const draft = (await first.reviewer()).body
  await first.reviewer(draft.match(/accept-[a-f0-9]{64}/)[0])
  const request = (await first.reviewer()).body.match(/review-propose-offline-[a-f0-9]{64}/)[0]
  first.server.close()

  const live = await open(runLayout, first.dir)
  assert.match((await live.reviewer()).body, /Proposal provider unavailable/)
  assert.equal((await live.reviewer(request)).status, 409)
  live.server.close()

  let calls = 0
  const changed = await open(mock, first.dir, () => { calls++ })
  assert.match((await changed.reviewer()).body, /Request model proposal/)
  assert.equal((await changed.reviewer(request)).status, 409)
  assert.equal(calls, 0)
  changed.server.close()

  const proposalEnv = { PILOT_PROPOSAL_PROVIDER: 'claude', PILOT_PROPOSAL_CENTS: '10',
    PILOT_PROPOSAL_API_KEY: 'test' }
  const configured = propose => dailySetup(t, mock, first.dir, undefined, undefined, 'preview',
    'offerbound-27', propose, proposalEnv)
  await assert.rejects(configured(fixtureProposal), /Unexpected proposal provider/)
  const wired = await configured()
  // Inspect only. All paid POSTs below use an injected mock executable.
  assert.match((await wired.reviewer()).body, /Request paid Claude proposal · 10¢/)
  wired.server.close()

  const model = proposalModel(proposalEnv, async () => { calls++; throw Error('private error') })
  const paid = await open(mock, first.dir, model)
  const page = (await paid.reviewer()).body
  assert.match(page, /Request paid Claude proposal · 10¢/)
  const action = page.match(/review-propose-claude-10c-[a-f0-9]{64}/)[0]
  assert.equal((await paid.operator(action)).status, 403)
  assert.equal((await paid.reviewer(action, 'https://wrong.example')).status, 403)
  assert.equal((await paid.reviewer(request)).status, 409)
  assert.equal(calls, 0)
  assert.equal((await paid.reviewer(action)).status, 303)
  paid.server.close()
  const restart = await open(mock, first.dir, model)
  const uncertain = (await restart.reviewer()).body
  assert.match(uncertain, /outcome uncertain/)
  assert.doesNotMatch(uncertain, /private error|review-propose-|review-approve-/)
  assert.equal((await restart.reviewer(action)).status, 409)
  assert.equal(calls, 1)
})

test('approved follow-up rehearses a matched pair with separate claims and bound verdicts', async t => {
  const jobs = []
  const runner = (job, cwd, fd, prompt) => {
    jobs.push({ job, cwd, prompt })
    writeSync(fd, '{"type":"thread.started","thread_id":"sample"}\n' +
      '{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":"Same draft"}}\n' +
      '{"type":"turn.completed","model":"mock-v1"}\n')
  }
  const open = dir => dailySetup(t, runner, dir, catalog, 'github', 'preview', 'offerbound-17')
  const first = await open()
  const db = new DatabaseSync(join(first.dir, 'decision.sqlite'))
  t.after(() => db.close())
  const action = async (actor, verb, prefix = '') =>
    (await actor(prefix)).body.match(new RegExp(verb + '-[a-f0-9]{64}'))[0]
  const scope = 'approval-publication'
  const child = 'candidate/'
  const stale = 'followup-' + '0'.repeat(64)
  assert.equal((await first.operator(child)).status, 403)
  assert.equal((await first.operator(stale)).status, 409)
  await first.operator('notify')
  await first.reviewer(scope)
  await first.operator('start')
  const accept = await action(first.reviewer, 'accept')
  await first.reviewer(accept)
  // Simulate a historic v1 baseline and fixed observation intervals.
  db.exec(`UPDATE delivery_events SET at=1700000000000 WHERE kind NOT IN ('verified','proposed','reviewed');
    UPDATE delivery_events SET detail=json_remove(detail,'$.binding'),
    at=(SELECT at FROM delivery_events WHERE kind='completed')+720000 WHERE kind='verified'`)
  await first.reviewer(await action(first.reviewer, 'review-propose-offline'))
  await first.reviewer(await action(first.reviewer, 'review-approve'))
  const start = await action(first.operator, 'followup')
  assert.equal((await first.reviewer(start)).status, 403)
  assert.equal((await first.operator(start, 'https://other.example')).status, 403)
  assert.equal((await first.operator(stale)).status, 409)
  const file = join(jobs[0].cwd, 'events.jsonl')
  const receipt = readFileSync(file)
  writeFileSync(file, '')
  assert.equal((await first.operator(start)).status, 409)
  writeFileSync(file, receipt)
  db.exec("CREATE TRIGGER failpin BEFORE INSERT ON delivery_events WHEN new.kind='pinned' BEGIN SELECT RAISE(ABORT,'test'); END")
  assert.equal((await first.operator(start)).status, 503)
  assert.equal(db.prepare('SELECT count(*) AS n FROM decision_runs').get().n, 1)
  db.exec('DROP TRIGGER failpin')
  for (const response of await Promise.all([first.operator(start), first.operator(start)]))
    assert.equal(response.location, first.path + child)
  assert.equal((await first.reviewer(child)).status, 403)
  assert.equal((await first.operator(child + 'start')).status, 409)
  first.server.close()
  const next = await open(first.dir)
  assert.equal((await next.operator(start)).location, next.path + child)
  assert.equal(db.prepare('SELECT count(*) AS n FROM decision_runs').get().n, 2)
  assert.equal(jobs.length, 1)
  writeFileSync(file, '')
  const locked = (await next.operator(child)).body
  assert.match(locked, /Read only/)
  assert.doesNotMatch(locked, /<form/)
  assert.equal((await next.operator(child + 'notify')).status, 409)
  writeFileSync(file, receipt)
  assert.equal((await next.operator(child)).policy, 'same-origin')
  assert.equal((await next.operator(child + 'notify', 'null')).status, 403)
  assert.equal((await next.operator(child + 'notify')).status, 303)
  assert.equal((await next.operator(child + 'notify')).status, 409)
  assert.equal((await next.reviewer(child + scope)).status, 303)
  assert.equal((await next.operator(child + 'start')).status, 303)
  assert.equal((await next.operator(child + 'start')).status, 409)
  assert.equal(jobs.length, 2)
  assert.notEqual(jobs[0].cwd, jobs[1].cwd)
  assert.equal(jobs[0].prompt, jobs[1].prompt)
  const draft = (await next.reviewer(child)).body
  assert.match(draft, /Verification checklist · scope-and-source\/v1/)
  assert.match(draft, /Compare the draft with the selected scope/)
  assert.equal((await next.reviewer(child + accept)).status, 409)
  const verdict = await action(next.reviewer, 'accept', child)
  assert.equal((await next.operator(child + verdict)).status, 403)
  assert.equal((await next.reviewer(child + verdict)).status, 303)
  assert.equal((await next.reviewer(child + verdict)).status, 409)
  const id = db.prepare("SELECT detail FROM delivery_events WHERE kind='followup'").get().detail
  const record = db.prepare("SELECT detail FROM delivery_events WHERE run=? AND kind='verified'").get(id)
  const { binding } = JSON.parse(record.detail)
  assert.equal(binding.run, id)
  assert.equal(binding.checklist, 'scope-and-source/v1')
  assert.equal(binding.plan.length, 64)
  assert.equal(binding.checklistRevision.length, 64)
  const change = sql => db.prepare('UPDATE delivery_events SET ' + sql + " WHERE run=? AND kind='verified'").run(id)
  db.prepare("UPDATE delivery_events SET at=1700001000000 WHERE run=?").run(id)
  change('at=NULL')
  assert.match((await next.operator()).body, /Verification wait<\/th><td>12 min 0 s<\/td><td>unknown/)
  change("at=(SELECT at FROM delivery_events AS e WHERE e.run=delivery_events.run AND e.kind='completed')+480000")
  next.server.close()
  const last = await open(first.dir)
  const page = (await last.reviewer(child)).body
  assert.match(page, /Preliminary · One run per arm/)
  assert.match(page, /12 min 0 s<\/td><td>8 min 0 s/)
  assert.match(page, /Time to acceptance<\/th><td>12 min 0 s<\/td><td>8 min 0 s/)
  assert.match(page, /mock-v1<\/td><td>mock-v1/)
  assert.match(page, /Accepted<\/td><td>Accepted/)
  assert.match(page, /Rework requests<\/th><td>0<\/td><td>0/)
  assert.doesNotMatch(page, /Run Review|Start follow-up/)
  assert.deepEqual([...first.messages, ...next.messages, ...last.messages], [])
  writeFileSync(file, '')
  assert.match((await last.operator()).body, /Original draft unavailable/)
  assert.match((await last.reviewer(child)).body, /Evidence unavailable<\/td><td>Accepted/)
  last.server.close()
  const recovered = await open(first.dir)
  assert.match((await recovered.operator()).body, /Verification wait<\/th><td>unknown<\/td><td>8 min 0 s/)
  assert.match((await recovered.reviewer(child)).body, /Draft accepted/)
  assert.equal((await recovered.operator(start)).status, 409)
  assert.equal(jobs.length, 2)
  change("detail=json_set(detail,'$.binding.checklistRevision','stale')")
  assert.equal((await recovered.operator(child)).status, 503)
  recovered.server.close()
  await assert.rejects(open(first.dir), /Inconsistent draft verification/)
})

test('approved follow-up rechecks baseline evidence after the mock workspace check', async t => {
  let receipt
  const runner = (job, cwd, fd) => {
    receipt = join(cwd, 'events.jsonl')
    writeSync(fd, '{"type":"thread.started","thread_id":"sample"}\n' +
      '{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":"draft"}}\n' +
      '{"type":"turn.completed"}\n')
  }
  const { operator, reviewer, messages, mock, dir } = await dailySetup(t, runner, undefined,
    catalog, 'github', 'slack', 'offerbound-17', fixtureProposal)
  await operator('notify')
  await reviewer('approval-publication')
  await operator('start')
  for (const verb of ['accept', 'review-propose-offline', 'review-approve', 'followup']) {
    const actor = verb === 'followup' ? operator : reviewer
    const action = (await actor()).body.match(new RegExp(verb + '-[a-f0-9]{64}'))[0]
    assert.equal((await actor(action)).status, 303)
  }
  assert.equal(messages.length, 1)
  mock.onCheck = () => writeFileSync(receipt, '')
  assert.equal((await operator('candidate/notify')).status, 409)
  assert.equal(messages.length, 1)
  const db = new DatabaseSync(join(dir, 'decision.sqlite'), { readOnly: true })
  t.after(() => db.close())
  assert.equal(db.prepare("SELECT sent FROM notifications WHERE run=(SELECT detail FROM delivery_events WHERE kind='followup')").get().sent, -1)
})
