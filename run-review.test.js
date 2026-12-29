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
