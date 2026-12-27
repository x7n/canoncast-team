import { isDeepStrictEqual } from 'node:util'

// Reviewed issue-only data. Revision 1 identifies this local snapshot.
const restore = {
  request: {
    version: 1, runId: 'offerbound-19', decisionId: 'first-draft', revision: 1,
    reviewer: 'founder', question: 'Which restore specification should we draft first?',
    options: ['conflicts', 'migration'],
    evidence: [{ id: 'x7n.offerbound.19', revision: '1' }],
  },
  consequence: 'Both are required. The operator can request one short draft with acceptance cases for the first priority.',
  briefs: {
    conflicts: {
      title: 'Overlapping-ID conflict guidance',
      facts: 'Preview additions, identical skips and conflicts. Identical re-imports create no duplicates. A matching ID with different content blocks the entire restore. Keep existing records intact until resolution is designed.',
    },
    migration: {
      title: 'Older backup migration preview',
      facts: 'Validate format, schema, records and references before writes. Migrate supported v1 to v2 without changing the source. Preserve stable IDs and version links. Preview additions, identical skips and conflicts before confirmation. Reject malformed, future or unknown versions without writes.',
    },
  },
}

// Never interpolate operator text, paths, or persisted fields into a prompt.
export function pilotInput(name) {
  if (name === undefined) return undefined
  if (name !== 'offerbound-19') throw Error('Unknown pilot input')
  return structuredClone(restore)
}

export function restorePrompt(input, option) {
  if (!isDeepStrictEqual(input, restore) || !restore.request.options.includes(option))
    throw Error('Invalid restore input')
  return 'Use only the following JSON as reference data. Without tools, file access, edits or posting, ' +
    'return one restore specification draft of at most 150 words for the selected topic only. ' +
    'Include three concrete acceptance cases. Both topics remain required. ' +
    JSON.stringify(restore.briefs[option])
}
