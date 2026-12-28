import { issue } from '../layout.js'
export { issue }
export const reviewers = ['Maya', 'Theo']
export const options = ['application', 'interview']
export const names = { application: 'Application first', interview: 'Interview first' }
const defaults = { application: 'Lead with company, role and application status.', interview: 'Lead with interview state and date.' }

export function escape(text) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

function page(title, content, running = false) {
  return `<!doctype html><html lang="en"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  ${running ? '<meta http-equiv="refresh" content="4">' : ''}
  <title>${title} · Span</title><link rel="stylesheet" href="/style.css">
  <script src="/preview.js" defer></script>
  <header><nav><b><i>◩</i> Span</b> Daily Work <small>Local demo · Mock Slack &amp; Codex</small></nav></header>
  <main><div class="line"><h1>${title}</h1>${title === 'New run' ? '' : '<a href="/">+ New run</a>'}</div>
  ${content}</main></html>`
}

const evidence = `<article><small>Offerbound #27 · Pinned snapshot v1</small>
  <h3>Implement the application status list</h3>
  Compact rows need company, role, application status and a separate interview state and date.
  Filter by interview state, link to existing details and preserve schedules and evidence through rescheduling and completion.</article>`

export function row(option) {
  const lines = ['<b>Northstar · Designer</b> <em>Applied</em>', '<span>Interview · Scheduled · Jun 12</span>']
  return `<div class="row">${(option === 'application' ? lines : lines.reverse()).map(line => '<div>' + line + '</div>').join('')}</div>`
}

export function compose() {
  return page('New run', `<form method="post" id="compose">
    <div><section><h2>Issue context</h2>
    <label>GitHub issue URL<input required type="url" name="url" value="${issue}"></label>
    <p id="hint">Only this fixture is available. No GitHub fetch.</p>${evidence}</section>
    <section><h2>Reviewer decision</h2>
    <label>Question<input name="question" maxlength="180" required value="What should lead each mobile row?"></label>
    <div class="choices">${options.map(o => `<label>${names[o]}${row(o)}
      <textarea name="${o}" maxlength="100" required>${defaults[o]}</textarea></label>`).join('')}</div>
    <label>Reviewer<select name="reviewer">${reviewers.map(r => '<option>' + r + '</option>').join('')}</select></label>
    </section></div>
    <aside><section><small>Mock Slack · Direct message</small><h2>Notification preview</h2>
    <article><b id="recipient"></b><p>Offerbound #27 · Mobile layout</p><h3 id="question"></h3>
    ${options.map(o => `<b>${names[o]}</b><p id="${o}"></p>`).join('')}</article>
    <h3>Codex brief</h3>Draft one desktop and mobile spec for the selected hierarchy using only snapshot v1.
    Include three acceptance cases covering filters, links and history. No tools, edits or posting.
    <button>Send mock notification →</button>
    <p>Starting Codex requires a separate step.</p></section></aside>
  </form>`)
}

export function detail(view, labels, job) {
  const { request: { runId, question, reviewer }, resolution } = view
  const action = (route, label) => `<form method="post" action="/${runId}/${route}"><button>${label}</button></form>`
  const status = job?.status
  const saved = resolution && `<article><small>Decision saved · ${reviewer}</small>
    <h3>${names[resolution.option]}</h3>${escape(labels[resolution.option])}</article>`
  let panel
  if (!job) {
    panel = `<small>Reviewer · ${reviewer}</small><h2>${escape(question)}</h2>
      <p>Choose once to unblock the spec. The operator starts Codex separately.</p>
      <div class="choices">${options.map(o => `<article>${row(o)}${escape(labels[o])}
      ${action(o, 'Choose ' + names[o].toLowerCase())}</article>`).join('')}</div>`
  } else if (status === 'pending dispatch') {
    panel = `<small>Operator</small><h2>Ready to start</h2>${saved}
      <p>One mock job will draft a desktop and mobile spec with three acceptance cases.</p>
      ${action('start', 'Start Codex')}
      <details><summary>Demo recovery scenario</summary>${action('uncertain', 'Start with missing receipt')}</details>`
  } else if (status === 'completed') {
    panel = `<small>Completed · Draft only</small><h2>Applications list spec</h2>
      <div class="spec">${escape(job.draft)}</div>${saved}`
  } else if (status === 'started') {
    panel = `<small>Mock Codex</small><h2>Running</h2><progress aria-label="Drafting"></progress>
      <p>Drafting the layout and acceptance cases. This page updates automatically.</p>${saved}`
  } else {
    panel = `<small>Operator · Start locked</small><h2>Launch uncertain</h2>
      <p>The job was claimed without a confirmed receipt. Do not retry. Ask the operator to compare this ID with runner logs and reconcile the original job before proceeding.</p>
      <code>${job.id}</code>${saved}`
  }
  return page(job ? 'Run detail' : 'Waiting for ' + reviewer, `<div class="grid">
    <section>${panel}</section><aside><section><h2>Run context</h2>${evidence}
    <p>Mock notification sent to ${reviewer}. You play both roles in this local walkthrough.</p>
    ${job ? escape(question) : ''}</section></aside></div>`, status === 'started')
}
