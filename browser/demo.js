import { start } from './server.js'

const server = start()
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close())
