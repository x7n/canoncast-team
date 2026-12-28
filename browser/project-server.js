import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { overview, snapshot } from './project.js'

export function preview(load = snapshot, ready = console.log) {
  const path = '/project/' + randomUUID()
  const css = readFileSync(new URL('./style.css', import.meta.url))
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'")
    if (req.headers.host !== '127.0.0.1:' + server.address().port || req.method !== 'GET')
      return res.writeHead(403).end()
    if (req.url === '/style.css') return res.writeHead(200, { 'Content-Type': 'text/css' }).end(css)
    if (req.url !== path) return res.writeHead(404).end()
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    try {
      res.end(overview(await load()))
    } catch {
      res.writeHead(503).end(overview(null))
    }
  })
  return server.listen(0, '127.0.0.1', () => ready('http://127.0.0.1:' + server.address().port + path))
}
