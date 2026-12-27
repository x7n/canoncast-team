import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { slack, entry } from './slack.js'
import { card } from './card.js'

if (!process.env.CORE_DIR) throw new Error('Set CORE_DIR to the built Canon Cast checkout')
const core = resolve(process.env.CORE_DIR)
export const { DecisionGate } = await import(pathToFileURL(resolve(core, 'dist/src/decision.js')))
export const fixture = JSON.parse(readFileSync(resolve(core, 'fixtures/waiting-run.json'), 'utf8'))

export function start(dbPath, request = fixture.request) {
  const gate = new DecisionGate(dbPath)
  const { version, runId, decisionId, revision, reviewer, options } = request
  try {
    gate.pause(request)
  } catch (error) {
    gate.close()
    throw error
  }
  const reviewerKey = randomUUID()
  const viewerKey = randomUUID()
  const actors = new Map([[reviewerKey, reviewer], [viewerKey, reviewer + '-denied']])

  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'same-origin')
    res.setHeader('Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
    function send(code, body, type = 'text/plain') {
      res.writeHead(code, { 'Content-Type': type + '; charset=utf-8' })
      res.end(body)
    }
    try {
      if (req.headers.host !== server.host) return send(403, 'Access denied')
      if (req.method === 'GET' && req.url === '/slack/') {
        // The local simulator publishes only status for this one configured request.
        const run = gate.view(runId, reviewer)
        if (!run || run.request.revision !== revision) return send(409, 'Decision unavailable')
        return send(200, slack(run.status), 'text/html')
      }
      if (req.method === 'GET' && req.url === '/review/') return send(200, entry(), 'text/html')
      if (req.method === 'POST' && req.headers.origin !== 'http://' + server.host)
        return send(403, 'Access denied')
      if (req.method === 'POST' && req.url === '/review/') {
        let body = ''
        for await (const chunk of req) {
          body += chunk
          if (body.length > 64) return send(403, 'Access denied')
        }
        const key = /^code=([a-f0-9-]{36})$/.exec(body)?.[1]
        const actor = actors.get(key)
        if (!actor || !gate.view(runId, actor)) return send(403, 'Access denied')
        res.writeHead(303, { Location: '/' + key + '/' })
        return res.end()
      }
      const route = /^\/([a-f0-9-]+)\/(\d*)$/.exec(req.url)
      const actor = route && actors.get(route[1])
      if (!actor) return send(403, 'Access denied')
      if (req.method === 'GET' && !route[2]) {
        const view = gate.view(runId, actor)
        if (!view) return send(403, 'Access denied')
        if (view.request.revision !== revision) return send(409, 'Request changed. Restart the demo.')
        return send(200, card(view), 'text/html')
      }
      if (req.method !== 'POST' || !route[2]) return send(404, 'Unknown route')

      // Each capability belongs to one paused request. Never rebind a stale page
      // to a newer revision, or take an actor or decision ID from the browser.
      const option = options[route[2]]
      const result = gate.resolve({ version, runId, decisionId, revision, option }, actor)
      if (result === 'unauthorized') return send(403, 'Access denied')
      if (result !== 'resumed') return send(409, 'Decision unavailable. Reload the card.')
      res.writeHead(303, { Location: '/' + route[1] + '/' })
      res.end()
    } catch {
      send(500, 'Decision unavailable')
    }
  })
  server.once('close', () => gate.close())
  server.listen(0, '127.0.0.1', () => {
    server.host = '127.0.0.1:' + server.address().port
  })
  return { server, reviewerKey, viewerKey }
}
