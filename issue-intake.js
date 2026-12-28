import { createHash } from 'node:crypto'
import { githubRead } from './github-issue.js'
import { issueEndpoint, pinTeamIssue } from './team-issue.js'

const fixture = Object.freeze({
  html_url: 'fixture://sample/widgets/issues/42', number: 42,
  title: '<widget>', body: 'Add a filter.', updated_at: '2026-02-03T04:05:06Z',
})

// Bind one authorized source before any I/O. read() and restore(snapshot)
// return the same pinned context. Only read() may contact a provider.
export function issueIntake({ PILOT_ISSUE_PROVIDER: provider = 'github', PILOT_ISSUE_URL: url }, read = githubRead) {
  if (provider === 'github') {
    issueEndpoint(url)
    return source(() => read(url), data => pinTeamIssue(url, data))
  }
  if (provider === 'fixture') {
    if (url !== fixture.html_url) throw Error('Unknown fixture source')
    return source(() => fixture, data => {
      if (!Object.keys(fixture).every(key => data?.[key] === fixture[key]))
        throw Error('Unexpected fixture snapshot')
      return fixture
    })
  }
  throw Error('Unknown issue provider')
}

function source(load, pin) {
  function restore(data) {
    const snapshot = pin(data)
    const id = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')
    const revision = snapshot.updated_at.replaceAll(':', '-')
    return Object.freeze({ snapshot, evidence: Object.freeze({ id, revision }) })
  }
  return { read: async () => restore(await load()), restore }
}
