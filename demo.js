import { start } from './server.js'

const { server, reviewerKey, viewerKey } = start(':memory:')
server.once('listening', () => {
  console.log('Local demo only. Keep these temporary access links private.')
  console.log('Reviewer', `http://${server.host}/${reviewerKey}/`)
  console.log('Denied viewer', `http://${server.host}/${viewerKey}/`)
})
