import test from 'node:test'
import assert from 'node:assert/strict'
import { github, snapshot, overview } from './project.js'
import { preview } from './project-server.js'

const page = (...nodes) => ({ nodes, pageInfo: { hasNextPage: false } })
const ref = (number, nameWithOwner = 'x7n/canoncast') => ({ number, repository: { nameWithOwner } })
function item(name, label) {
  return { status: { name }, content: { ...ref(1), state: 'OPEN', title: '<script>',
    labels: label ? page({ name: label }) : page(),
    timelineItems: page({ source: ref(2) }, { subject: ref(2) }, { source: ref(3, 'other/private') }) } }
}
function fixture(items, state = 'MERGED') {
  return snapshot(async query => {
    if (query.includes('projectV2')) return { user: { projectV2: { items } } }
    assert.doesNotMatch(query, /private|r1:/)
    return { r0: { pullRequest: { state, isDraft: state === 'OPEN', reviewDecision: 'CHANGES_REQUESTED',
      commits: page({ commit: { statusCheckRollup: { state: 'FAILURE' } } }) } } }
  })
}

test('board and explicit labels control lanes independently of PR evidence', async () => {
  const html = overview(await fixture(page(item('Todo'), item('In Progress'), item('Done'),
    item('Todo', 'Blocked'), item('Needs decision'), item('Future'), { content: null })))
  for (const text of ['Planned · 1', 'In progress · 1', 'Shipped · 1', 'Needs decision / blocked · 2',
    'Unmapped · 1', '1 unsupported', 'Merged PR outside Done', 'Shipped with open issue',
    'canoncast/issues/1', 'canoncast/pull/2', '&lt;script&gt;', 'Last refresh']) assert.ok(html.includes(text), text)
  assert.doesNotMatch(html, /<script>/)
  const open = overview(await fixture(page(item('Done')), 'OPEN'))
  assert.match(open, /Open PR on shipped item/)
  assert.match(open, /Draft yes/)
  assert.match(open, /Review CHANGES_REQUESTED · CI FAILURE/)
  await assert.rejects(fixture({ pageInfo: { hasNextPage: true } }))
})

test('private preview restricts requests and hides upstream errors', async t => {
  let calls = 0
  const ready = Promise.withResolvers()
  const server = preview(async () => {
    if (++calls > 1) throw Error('secret')
    return fixture(page())
  }, ready.resolve)
  t.after(() => server.close())
  const url = await ready.promise
  assert.equal((await fetch(new URL('/', url))).status, 404)
  assert.equal((await fetch(url, { method: 'POST' })).status, 403)
  const ok = await fetch(url)
  assert.equal(ok.status, 200)
  assert.equal(ok.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(ok.headers.get('cache-control'), 'no-store')
  const failed = await fetch(url)
  assert.equal(failed.status, 503)
  const html = await failed.text()
  assert.match(html, /Project unavailable/)
  assert.doesNotMatch(html, /secret/)
})

test('GitHub adapter budgets for multi-byte labels beyond the process default', async () => {
  const labels = Array(10000).fill({ name: '界'.repeat(40) })
  const result = await github('query {}', async (cmd, args, options) => {
    const stdout = JSON.stringify({ data: labels })
    assert.ok(Buffer.byteLength(stdout) > 1024 * 1024)
    assert.ok(Buffer.byteLength(stdout) <= options.maxBuffer)
    return { stdout }
  })
  assert.equal(result.length, labels.length)
})

test('a connected PR can appear on either endpoint', async () => {
  for (const endpoint of ['connectedSource', 'subject']) {
    const issue = item('Todo')
    issue.content.timelineItems = page({ connectedSource: {}, subject: {}, [endpoint]: ref(9) })
    assert.match(overview(await fixture(page(issue))), /canoncast\/pull\/9/)
  }
})
