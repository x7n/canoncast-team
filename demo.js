import { start } from './server.js'
import { launch } from './scenario.js'

const { server, reviewerKey, viewerKey } = start(':memory:', process.argv.includes('--launch') ? launch : undefined)
server.once('listening', () => {
  console.log('Simulated Slack', `http://${server.host}/slack/`)
  console.log('Local demo only. Keep these codes and card URLs private.')
  console.log('Reviewer code', reviewerKey)
  console.log('Denied viewer code', viewerKey)
})
