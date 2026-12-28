import { once } from 'node:events'
import { pilot } from './pilot.js'

try {
  const { server, announce, dailyURL } = await pilot(process.env, process.argv[2], fetch, process.argv[3])
  server.listen(3100, '127.0.0.1')
  await once(server, 'listening')
  if (dailyURL) console.log('Daily Work · Slack sign-in · live Codex · notifications', process.env.PILOT_NOTIFICATION_PROVIDER ?? 'slack', dailyURL)
  else await announce()
  console.log('Pilot listening on loopback port 3100. Stop with Ctrl+C.')
} catch {
  console.error('Pilot startup failed. Check environment, port and Slack access.')
  process.exit(1)
}
