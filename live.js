import { pathToFileURL } from 'node:url'
import { once } from 'node:events'
import { pilot } from './pilot.js'

export async function listen(env, dir, selector) {
  try {
    const { server, announce, dailyURL } = await pilot(env, dir, fetch, selector)
    server.listen(3100, '127.0.0.1')
    await once(server, 'listening')
    if (dailyURL) console.log('Daily Work · live Slack and Codex enabled', dailyURL)
    else await announce()
    console.log('Pilot listening on loopback port 3100. Stop with Ctrl+C.')
  } catch {
    console.error('Pilot startup failed. Check environment, port and Slack access.')
    process.exit(1)
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href)
  await listen(process.env, process.argv[2], process.argv[3])
