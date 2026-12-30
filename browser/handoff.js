import { teamPrompt } from '../team-issue.js'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DecisionGate } from '../server.js'
import { briefStatus, dispatchResolved, runLayout } from '../dispatch.js'
import { pin, promptFor } from '../layout.js'
import { escape, options, names, row } from './views.js'
import { simulate } from './simulate.js'

export const question = 'What should lead each mobile row?'
const reviewer = 'participant'

export function render(role, snapshot, notified, choice, result, live, notification, team = false, delivery) {
  const heading = team ? escape(snapshot.html_url) : 'Offerbound #27'
  const decisionSpec = team || { question, options, names, row }
  const { question: ask, options: choices, names: labels, row: preview } = decisionSpec
  const operator = role === 'operator'
  const button = (action, label) =>
    delivery?.readOnly ? '' : `<form method="post" action="./${action}"><button>${label}</button></form>`
  const decision = choice ? `<article>Decision saved · ${labels[choice]}${preview(choice)}</article>` : ''
  let panel
  if (!notified) {
    const summary = notification
      ? escape(notification.destination) + ' · Decision waiting. Review in Daily Work (link only)'
      : `To participant · ${heading}<h3>${ask}</h3>${choices.map(o => labels[o]).join(' or ')}?`
    panel = `<h2>Notification preview</h2><article>${summary}</article>
      ${button('notify', notification?.button ?? 'Send mock notification')}`
  } else if (!choice) {
    const status = !notification ? 'Mock notification recorded.' : notified.sent ? notification.confirmed
      : notification.uncertain
    panel = operator ? `<h2>Waiting for reviewer</h2><p>${status} Refresh after the decision.</p>`
      : `<h2>${ask}</h2><p>Choose once. Only the operator can start the draft.</p>
        <div class="choices">${choices.map(o => `<article>${preview(o)}${button(o, labels[o])}</article>`).join('')}</div>`
  } else if (delivery?.unavailable) {
    panel = `<h2>Draft evidence unavailable</h2><p>Check the original job and event file. Do not retry.</p>${decision}`
  } else if (result.status === 'pending dispatch') {
    panel = operator
      ? `<h2>Ready to start</h2>${decision}<h3>Brief preview</h3>
        <p>${escape((team ? teamPrompt(choice, snapshot) : promptFor(choice)).split('\n')[0])}</p>
        ${live ? '<p>This sends the pinned issue title, body and selected option to OpenAI. Charges may apply.</p>' : ''}
        ${button('start', live ? 'Start Codex · live' : 'Start Codex · mock')}`
      : `<h2>Waiting for operator</h2>${decision}<p>Refresh to check for a draft.</p>`
  } else if (result.status === 'completed') {
    panel = `<h2>Completed · ${delivery?.verdict ?? 'Unverified draft'}</h2><div class="spec">${escape(result.draft)}</div>${decision}`
  } else if (result.status === 'running') {
    panel = `<h2>Running</h2><p>Refresh to check for a draft.</p>${decision}`
  } else {
    panel = `<h2>Launch uncertain</h2>${decision}` + (operator
      ? `<p>Do not retry. Reconcile this claim with the original events and runner before proceeding.</p><code>${escape(result.id)}</code>`
      : '<p>Ask the operator to check the original job.</p>')
  }
  return `<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Span · ${role}</title><link rel="stylesheet" href="/style.css">
    <header><nav><b>◩ Span</b> Daily Work <small>${notification ? "Slack sign-in" : "Mock Slack"} · ${live ? 'Live' : 'Mock'} Codex</small></nav></header>
    <main><div class="line"><h1>${heading}</h1><small>${role}</small></div>
    ${delivery?.html ?? ''}
    <div class="grid"><section id="draft">${panel}${delivery?.controls ?? ''}
    ${operator && notification && result?.id && ['completed', 'running'].includes(result.status) ? `<p>Job <code>${escape(result.id)}</code></p>` : ''}
    ${notification ? '<a href="./">Refresh status</a>' : ''}</section><section id="issue">
    <small>Pinned · ${snapshot.updated_at}</small><h2>${escape(snapshot.title)}</h2>
    <div class="spec">${escape(snapshot.body)}</div></section></div></main></html>`
}

// One fresh private directory, two unguessable capabilities and one immutable decision.
export async function handoff(dir, data, runner = simulate) {
  const snapshot = pin(data)
  mkdirSync(dir, { mode: 0o700 })
  writeFileSync(join(dir, 'issue.json'), JSON.stringify(snapshot), { mode: 0o600, flag: 'wx' })
  const gate = new DecisionGate(join(dir, 'decision.sqlite'))
  const key = { version: 1, runId: randomUUID(), decisionId: 'mobile', revision: 1 }
  const revision = snapshot.updated_at.replaceAll(':', '-')
  gate.pause({ ...key, reviewer, question, options, evidence: [{ id: 'x7n.offerbound.27', revision }] })
  let notified = false
  let running = false
  return privateHandoff(() => notified, () => gate.close(), ({ get, action, operator, send }) => {
    const view = gate.view(key.runId, reviewer)
    const choice = view.resolution?.option
    if (get) {
      if (action) return send(404)
      const receipt = choice && briefStatus(dir, view)
      // Project only the final message, never event logs, thread IDs or operator controls.
      let result
      if (receipt?.status === 'completed') result = { status: 'completed', draft: receipt.draft }
      else if (running) result = { status: 'running' }
      else if (receipt?.status === 'pending dispatch') result = { status: receipt.status }
      else if (receipt) result = { status: 'unknown', id: operator ? receipt.id : undefined }
      return send(200, render(operator ? 'operator' : 'reviewer', snapshot, notified, choice, result, runner === runLayout), 'text/html')
    }
    if (operator && action === 'notify') {
      if (notified) return send(409)
      notified = true
    } else if (!operator && options.includes(action)) {
      if (gate.resolve({ ...key, option: action }, reviewer) !== 'resumed') return send(409)
    } else if (operator && action === 'start') {
      if (!choice || running || briefStatus(dir, view).status !== 'pending dispatch') return send(409)
      running = true
      void dispatchResolved(dir, view, runner).catch(() => {
        console.error('Dispatch failed. Inspect the original local claim before proceeding.')
      }).finally(() => { running = false })
    } else return send(403)
  })
}

export async function privateHandoff(enabled, close, handle) {
  const operatorKey = randomUUID()
  const reviewerKey = randomUUID()
  // A disconnected request can outlive its socket. Keep the run lock until
  // every handler has settled, including an outstanding launch.
  let active = 0
  let closed = false
  const server = createServer(async (req, res) => {
    active++
    function send(status, text = '', type = 'text/plain') {
      res.writeHead(status, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store',
        'Referrer-Policy': 'same-origin', 'Content-Security-Policy':
          "default-src 'none'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" })
      res.end(text)
    }
    try {
      const get = req.method === 'GET'
      if (req.headers.host !== host || (!get && (req.method !== 'POST' || req.headers.origin !== origin)))
        return send(403)
      if (get && req.url === '/style.css') return send(200, readFileSync(new URL('./style.css', import.meta.url)), 'text/css')
      const route = /^\/([a-f0-9-]+)\/([a-z0-9-]*)$/.exec(req.url)
      const operator = route?.[1] === operatorKey
      if (!operator && (route?.[1] !== reviewerKey || !enabled())) return send(403)
      const action = route[2]
      await handle({ get, action, operator, send })
      if (res.writableEnded) return
      res.setHeader('Location', './')
      send(303)
    } catch {
      send(500, 'Run unavailable')
    } finally {
      active--
      if (closed && !active) close()
    }
  })
  server.once('close', () => {
    closed = true
    if (!active) close()
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const host = '127.0.0.1:' + server.address().port
  const origin = 'http://' + host
  return { server, operator: origin + '/' + operatorKey + '/', reviewer: origin + '/' + reviewerKey + '/' }
}
