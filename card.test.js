import { test } from 'node:test'
import assert from 'node:assert/strict'
import { card } from './card.js'

// Synthetic authorized view. No core checkout or credentials in CI.
const request = {
  runId: 'example', revision: 1, question: 'Who needs export access?',
  options: ['editors', 'viewers'], reviewer: 'private-reviewer-id',
  evidence: [{ id: 'ticket', revision: '3' }],
}

test('waiting card shows the supplied evidence, consequence and option order', () => {
  const page = card({ status: 'waiting', request })
  for (const text of ['Needs you', request.question, 'ticket · v3', 'limits CSV downloads',
    'draft the export brief', 'formaction="./0">editors', 'formaction="./1">viewers']) {
    assert.ok(page.includes(text), text)
  }
  assert.doesNotMatch(page, /review note|private-reviewer-id/)
})

test('resumed card displays the stored option without submit controls', () => {
  const page = card({ status: 'resumed', request, resolution: { option: 'viewers' } })
  assert.match(page, /Run resumed/)
  assert.match(page, /<strong>viewers<\/strong>/)
  assert.doesNotMatch(page, /<form|<button|Needs you/)
})

test('escape text and withhold summaries for mismatched evidence revisions', () => {
  const page = card({ status: 'waiting', request: {
    ...request, question: '<script>', evidence: [{ id: 'note', revision: '3' }],
  } })
  assert.match(page, /&lt;script&gt;/)
  assert.match(page, /Summary unavailable/)
  assert.doesNotMatch(page, /include viewers/)
})

import { slack } from './slack.js'
import { launch } from './scenario.js'

test('Slack only links to private entry and launch details stay on the card', () => {
  for (const status of ['waiting', 'resumed']) {
    const page = slack(status)
    assert.match(page, status === 'waiting' ? /Needs you/ : /Run resumed/)
    assert.deepEqual([...page.matchAll(/href="([^"]*)"/g)].map(m => m[1]), ['/review/'])
    assert.doesNotMatch(page, /<form|webinar|newsletter|reviewer-2|run-2|beta/)
  }
  const page = card({ request: launch, status: 'waiting' })
  assert.match(page, /Marketing reserved/)
  assert.match(page, /Pilot customers/)
  assert.doesNotMatch(page, /export brief/)
})
