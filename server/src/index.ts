import http from 'node:http'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { filePersistence } from './persistence.ts'

const require = createRequire(import.meta.url)
const { setupWSConnection, setPersistence } = require('y-websocket/bin/utils')
const WebSocket = require('ws')

export function startServer({ port = 1234, host = '0.0.0.0', dataDir = './data', compactAfterBytes = 1 << 20 } = {}) {
  setPersistence(filePersistence(dataDir, { compactAfterBytes }))
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' })
    res.end('nomad relay ok')
  })
  const wss = new WebSocket.Server({ server })
  wss.on('connection', (conn: unknown, req: http.IncomingMessage) => setupWSConnection(conn, req))
  return new Promise<http.Server>((resolve) => server.listen(port, host, () => resolve(server)))
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 1234)
  const dataDir = process.env.DATA_DIR ?? new URL('../data', import.meta.url).pathname.replace(/^\/(\w:)/, '$1')
  const compactAfterBytes = Number(process.env.COMPACT_AFTER_BYTES ?? 1 << 20)
  startServer({ port, dataDir, compactAfterBytes }).then(() => console.log(`relay listening on :${port}, data in ${dataDir}`))
}
