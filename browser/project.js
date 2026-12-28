import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { escape } from './views.js'

const board = `query {
  user(login:"x7n") { projectV2(number:2) {
    items(first:100) { pageInfo { hasNextPage } nodes {
      isArchived
      status:fieldValueByName(name:"Status") { ... on ProjectV2ItemFieldSingleSelectValue { name } }
      content { ... on Issue {
        repository { nameWithOwner } number title state
        labels(first:100) { pageInfo { hasNextPage } nodes { name } }
        timelineItems(first:100,itemTypes:[CROSS_REFERENCED_EVENT,CONNECTED_EVENT]) {
          pageInfo { hasNextPage } nodes {
            ... on CrossReferencedEvent { source { ...pr } }
            ... on ConnectedEvent { connectedSource:source { ...pr } subject { ...pr } }
          }
        }
      } }
    } }
  } }
}
fragment pr on PullRequest { number repository { nameWithOwner } }`

export async function github(query, run = promisify(execFile)) {
  const { stdout } = await run('gh', ['api', '--hostname', 'github.com', 'graphql', '-f', 'query=' + query],
    { timeout: 15000, maxBuffer: 16 * 1024 * 1024 })
  const { data, errors } = JSON.parse(stdout)
  if (errors) throw Error('Incomplete response')
  return data
}

function all(connection) {
  if (connection.pageInfo.hasNextPage !== false) throw Error('Incomplete page')
  return connection.nodes
}

function key(item) {
  const repo = item?.repository?.nameWithOwner
  if (!['x7n/canoncast', 'x7n/canoncast-team'].includes(repo) ||
      !Number.isSafeInteger(item.number) || item.number < 1) return
  return repo + '#' + item.number
}

export async function snapshot(read = github) {
  const project = (await read(board)).user.projectV2
  const refs = new Map()
  const cards = []
  let omitted = 0
  for (const item of all(project.items)) {
    if (item.isArchived) continue
    const issue = item.content
    if (!key(issue)) {
      omitted++
      continue
    }
    const links = new Set()
    for (const event of all(issue.timelineItems)) {
      const pr = [event.source, event.connectedSource, event.subject].find(key)
      if (!key(pr)) continue
      refs.set(key(pr), pr)
      links.add(key(pr))
    }
    cards.push({ issue, status: item.status?.name ?? 'Unset', labels: all(issue.labels), links })
  }
  // Only look up lifecycle data for references in the two approved repositories.
  const pulls = new Map()
  if (refs.size > 100) throw Error('Too many references')
  if (refs.size) {
    const fields = [...refs.values()].map((pr, i) =>
      `r${i}:repository(owner:"x7n",name:"${pr.repository.nameWithOwner.split('/')[1]}") {
        pullRequest(number:${pr.number}) {
          state isDraft reviewDecision
          commits(last:1) { nodes { commit { statusCheckRollup { state } } } }
        }
      }`)
    const data = await read('query {' + fields.join('\n') + '}')
    for (const [i, id] of [...refs.keys()].entries()) {
      const pr = data['r' + i].pullRequest
      if (!pr) throw Error('Missing PR')
      pulls.set(id, pr)
    }
  }
  return { cards, pulls, omitted, refreshed: new Date().toISOString() }
}

const lanes = ['Planned', 'In progress', 'Needs decision / blocked', 'Shipped', 'Unmapped']
const attention = ['needs decision', 'blocked']
function renderCard({ issue, status, labels, links }, pulls, groups) {
  const state = status.toLowerCase()
  const marker = labels.find(label => attention.includes(label.name.toLowerCase()))
  const lane = marker || attention.includes(state) ? 2 :
    ['todo', 'planned'].includes(state) ? 0 : state === 'in progress' ? 1 :
    ['done', 'shipped'].includes(state) ? 3 : 4
  const done = ['done', 'shipped'].includes(state)
  const flags = []
  if (done && issue.state === 'OPEN') flags.push('Shipped with open issue')
  if (!done && issue.state === 'CLOSED') flags.push('Closed issue outside Done')
  if (done && marker) flags.push('Attention label on shipped item')
  const prs = [...links].map(id => {
    const pr = pulls.get(id)
    if (!done && pr.state === 'MERGED') flags.push('Merged PR outside Done')
    if (done && pr.state === 'OPEN') flags.push('Open PR on shipped item')
    if (lane === 0 && pr.state === 'OPEN') flags.push('Open PR on planned item')
    const ci = pr.commits.nodes[0]?.commit.statusCheckRollup?.state ?? 'unknown'
    return `<div class="row"><a href="https://github.com/${id.replace('#', '/pull/')}">${id.slice(4)}</a>
      · ${escape(pr.state)} · Draft ${pr.isDraft ? 'yes' : 'no'}<br>
      Review ${escape(pr.reviewDecision ?? 'no decision')} · CI ${escape(ci)}</div>`
  })
  const id = key(issue)
  groups[lane].push(`<article><a href="https://github.com/${id.replace('#', '/issues/')}">${id.slice(4)}</a>
    · ${escape(issue.state)}<h3>${escape(issue.title)}</h3>
    Board · ${escape(status)}${marker ? ' · ' + escape(marker.name) : ''}
    ${[...new Set(flags)].map(flag => '<strong>Check · ' + flag + '</strong>').join('')}
    ${prs.join('') || '<div>No linked PR found</div>'}</article>`)
}

export function overview(data) {
  const groups = lanes.map(() => [])
  for (const card of data?.cards ?? []) renderCard(card, data.pulls, groups)
  return `<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Project · Daily Work</title><link rel="stylesheet" href="/style.css">
    <header><nav><b><i>◩</i> Span</b> Daily Work <small>Private · Read only</small></nav></header>
    <main><div class="line"><h1>Project</h1><a href="https://github.com/users/x7n/projects/2">CanonCast ↗</a></div>
    ${data ? `<p>Last refresh · ${data.refreshed} · Reload to refresh<br>
      Board status sets each lane unless an explicit attention label applies. PR references can cover partial work.
      ${data.omitted ? data.omitted + ' unsupported or inaccessible items omitted.' : ''}</p>
      <div class="lanes">${groups.map((cards, i) => i === 4 && !cards.length ? '' :
        `<section><h2>${lanes[i]} · ${cards.length}</h2>${cards.join('') || 'No items'}</section>`).join('')}</div>` :
      '<section><h2>Project unavailable</h2>Refresh failed. Check GitHub access and query limits, then reload.</section>'}
    </main></html>`
}
