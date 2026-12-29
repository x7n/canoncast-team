import test from 'node:test'
import assert from 'node:assert/strict'
import { plan } from './delivery.js'
import { fixtureProposal, proposalVerb, validate, reviewAction } from './run-review.js'

const evidence = { plan, waits: [{ id: 'W5', ms: 720000 }] }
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

test('late, invalid or stale provider replies never write', async () => {
  const state = { evidence, measurable: true, id: valid.snapshot }
  const request = (read, provide, active) => reviewAction({ prepare: assert.fail },
    'review-' + proposalVerb(provide) + '-' + state.id, read, provide, active)
  assert.equal(await request(() => state, fixtureProposal, () => false), 403)
  let current = state
  assert.equal(await request(() => current, () => { current = undefined }, () => true), 409)
  await assert.rejects(request(() => state, () => '{}', () => true), /Invalid proposal/)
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
