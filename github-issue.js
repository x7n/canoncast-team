import { issueEndpoint } from './team-issue.js'
import { execFileSync } from 'node:child_process'

// No redirect may turn the authorized read into a request to another issue.
export async function readIssue(url, token) {
  const response = await fetch(url, {
    redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { Authorization: 'Bearer ' + token, 'User-Agent': 'Span-local-participant' },
  })
  if (response.status !== 200) throw Error('GitHub read failed')
  const chunks = []
  let length = 0
  for await (const chunk of response.body) {
    length += chunk.length
    if (length > 131072) throw Error('Issue response too large')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export async function githubRead(url) {
  const endpoint = issueEndpoint(url)
  let data
  try {
    // Keep GitHub CLI authentication settings without passing pilot credentials.
    const env = Object.fromEntries(Object.entries(process.env)
      .filter(([name]) => !/^(PILOT_|SLACK_)/i.test(name)))
    const token = execFileSync('gh', ['auth', 'token', '--hostname', 'github.com'],
      { env, encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    if (!token) throw Error()
    data = await readIssue(endpoint, token)
  } catch {
    throw Error('Could not read issue. Check GitHub CLI access.')
  }
  return data
}
