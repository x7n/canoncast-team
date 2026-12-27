import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { card } from './card.js'

if (!process.env.CORE_DIR) throw new Error('Set CORE_DIR to the built Canon Cast checkout')
const core = resolve(process.env.CORE_DIR)
export const { DecisionGate } = await import(pathToFileURL(resolve(core, 'dist/src/decision.js')))
export const fixture = JSON.parse(readFileSync(resolve(core, 'fixtures/waiting-run.json'), 'utf8'))

export function start(dbPath) {
  const gate = new DecisionGate(dbPath)
  const { version, runId, decisionId, revision, reviewer, options } = fixture.request
  try {
    gate.pause(fixture.request)
  } catch (error) {
    gate.close()
    throw error
  }
  const reviewerKey = randomUUID()
  const viewerKey = randomUUID()
  const actors = new Map([[reviewerKey, reviewer], [viewerKey, reviewer + '-denied']])

  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'same-origin')
    res.setHeader('Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
    function send(code, body, type = 'text/plain') {
      res.writeHead(code, { 'Content-Type': type + '; charset=utf-8' })
      res.end(body)
    }
    try {
      const route = /^\/([a-f0-9-]+)\/(\d*)$/.exec(req.url)
      const actor = route && actors.get(route[1])
      if (!actor || req.headers.host !== server.host) return send(403, 'Access denied')
      if (req.method === 'GET' && !route[2]) {
        const view = gate.view(runId, actor)
        if (!view) return send(403, 'Access denied')
        if (view.request.revision !== revision) return send(409, 'Request changed. Restart the demo.')
        return send(200, card(view), 'text/html')
      }
      if (req.method !== 'POST' || !route[2]) return send(404, 'Unknown route')
      if (req.headers.origin !== 'http://' + server.host) return send(403, 'Access denied')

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
