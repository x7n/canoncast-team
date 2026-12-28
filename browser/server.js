import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { DecisionGate } from '../server.js'
import { briefStatus, dispatchResolved } from '../dispatch.js'
import { compose, detail, issue, reviewers, options } from './views.js'

function event(fd, value) {
  writeSync(fd, JSON.stringify(value) + '\n')
}

async function simulate(job, cwd, fd) {
  event(fd, { type: 'thread.started', thread_id: 'mock-' + job.id })
  await delay(3000)
  const mobile = job.option === 'application'
    ? 'Lead with company, role and application status. Put interview state and date below.'
    : 'Lead with interview state and date. Put company, role and application status below.'
  const text = [
    'Desktop · Use a compact table with company, role, application status, interview status and date.',
    'Mobile · ' + mobile,
    '01   Filter mixed records by interview state. Clearing the filter restores every application.',
    '02   Open company or role for the matching application. Link an existing interview separately. Show “No interview” without a link when absent.',
    '03   Reschedule, then complete an interview. Confirm the prior schedule and linked evidence remain accessible and the application status stays independent.',
  ].join('\n\n')
  event(fd, { type: 'item.completed', item: { type: 'agent_message', phase: 'final_answer', text } })
  event(fd, { type: 'turn.completed' })
}

export function start() {
  const root = mkdtempSync(join(tmpdir(), 'span-demo-'))
  const runs = new Map()
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'same-origin')
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'")
    function send(code, body, type = 'text/plain') {
      res.writeHead(code, { 'Content-Type': type + '; charset=utf-8' })
      res.end(body)
    }
    function redirect(id) {
      res.writeHead(303, { Location: '/' + id })
      res.end()
    }
    try {
      const host = '127.0.0.1:' + server.address().port
      const get = req.method === 'GET'
      if (req.headers.host !== host || (!get && (req.method !== 'POST' || req.headers.origin !== 'http://' + host)))
        return send(403, 'Access denied')
      if (get && req.url === "/favicon.ico") return send(204, "")
      if (get && ['/style.css', '/preview.js'].includes(req.url))
        return send(200, readFileSync(new URL('.' + req.url, import.meta.url)), req.url.endsWith('css') ? 'text/css' : 'text/javascript')
      if (req.url === '/') {
        if (get) return send(200, compose(), 'text/html')
        let body = ''
        for await (const chunk of req.setEncoding('utf8')) {
          body += chunk
          if (body.length > 8192) return send(413, 'Form too large')
        }
        const data = new URLSearchParams(body)
        const [url, reviewer, question, application, interview] =
          ['url', 'reviewer', 'question', ...options].map(key => data.get(key)?.replace(/\r\n?/g, '\n').trim())
        if (url !== issue || !reviewers.includes(reviewer) || !question || question.length > 180 ||
            [application, interview].some(s => !s || s.length > 100) || application === interview)
          return send(400, 'Check the pinned URL, reviewer, question and two distinct descriptions. Go back to edit.')
        const runId = randomUUID()
        const dir = mkdtempSync(join(root, 'run-'))
        const gate = new DecisionGate(join(dir, 'decision.sqlite'))
        const key = { version: 1, runId, decisionId: 'mobile', revision: 1 }
        gate.pause({ ...key, reviewer, question, options, evidence: [{ id: 'x7n.offerbound.27', revision: '1' }] })
        runs.set('/' + runId, { gate, key, dir, reviewer, labels: { application, interview } })
        return redirect(runId)
      }
      const [, id, action, extra] = req.url.split('/')
      const run = runs.get('/' + id)
      if (!run || extra !== undefined) return send(404, 'Run unavailable')
      const { gate, key, dir, reviewer } = run
      const view = gate.view(id, reviewer)
      const job = view.resolution && briefStatus(dir, view)
      if (get && !action) return send(200, detail(view, run.labels, job), 'text/html')
      if (!get && options.includes(action) && gate.resolve({ ...key, option: action }, reviewer) === 'resumed')
        return redirect(id)
      if (!get && ['start', 'uncertain'].includes(action) && job?.status === 'pending dispatch') {
        // Claim synchronously before redirecting. Missing receipt simulates an uncertain launch.
        void dispatchResolved(dir, view, action === 'start' ? simulate : async () => {}).catch(() => {
          console.error('Mock dispatch failed. Inspect the local receipt.')
        })
        return redirect(id)
      }
      send(409, 'Action unavailable. Return to the run and refresh.')
    } catch {
      send(500, 'Run unavailable')
    }
  })
  server.once('close', () => {
    for (const { gate } of runs.values()) gate.close()
    rmSync(root, { recursive: true, force: true })
  })
  return server.listen(0, '127.0.0.1', () => console.log('http://127.0.0.1:' + server.address().port))
}
