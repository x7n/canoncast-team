import { intake } from '../layout.js'
import { runLayout } from '../dispatch.js'
import { handoff } from './handoff.js'
import { implementation } from './implementation.js'

const [mode, dir, extra] = process.argv.slice(2)
const delivery = ['--delivery-fixture', '--delivery-orca'].includes(mode)
if ((!delivery && !['--github-mock', '--github-live-codex'].includes(mode)) || !dir ||
    (extra !== undefined && (!delivery || extra !== '--resume')) || process.argv.length > 5 || !process.stdout.isTTY)
  throw Error('Use a private terminal and specify --github-mock, --github-live-codex, --delivery-fixture or --delivery-orca and a private directory.')
const live = mode === '--github-live-codex'
const { server, operator, reviewer } = delivery
  ? await implementation(dir, { live: mode === '--delivery-orca', resume: extra === '--resume' })
  : await handoff(dir, await intake(), live ? runLayout : undefined)
console.log(delivery ? 'Delivery ' + mode : live ? 'LIVE Codex enabled' : 'Mock Codex only')
console.log('Private operator link:', operator)
console.log(delivery ? 'Private reviewer link (after enabling):' : 'Private reviewer link (after mock notification):', reviewer)
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close())
