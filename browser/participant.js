import { intake } from '../layout.js'
import { runLayout } from '../dispatch.js'
import { handoff } from './handoff.js'

const [mode, dir, extra] = process.argv.slice(2)
if (!['--github-mock', '--github-live-codex'].includes(mode) || !dir || extra !== undefined || !process.stdout.isTTY)
  throw Error('Use a private terminal and specify --github-mock or --github-live-codex and a fresh private directory.')
const live = mode === '--github-live-codex'
const { server, operator, reviewer } = await handoff(dir, await intake(), live ? runLayout : undefined)
console.log(live ? 'LIVE Codex enabled' : 'Mock Codex only')
console.log('Private operator link:', operator)
console.log('Private reviewer link (after mock notification):', reviewer)
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close())
