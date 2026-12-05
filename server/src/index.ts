import http from 'node:http'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { filePersistence } from './persistence.ts'
import { isValidRoom } from '../../packages/sync/src/room.ts'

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
  wss.on('connection', (conn: { on(event: 'error', cb: (err: Error) => void): void; close(code: number, reason: string): void }, req: http.IncomingMessage) => {
    // A socket error with no listener would throw and take the whole relay down.
    conn.on('error', (err) => console.error('socket error:', err.message))
    // Same parsing as y-websocket's default, but checked first: the name becomes a file name on disk.
    const room = (req.url ?? '').slice(1).split('?')[0]
    if (!isValidRoom(room)) return conn.close(1008, 'invalid project name')
    try {
      setupWSConnection(conn, req, { docName: room })
    } catch (err) {
      // e.g. the project's log can't be read or written: fail this connection, keep serving the others.
      console.error(`could not open "${room}":`, (err as Error).message)
      conn.close(1011, 'server error')
    }
  })
  wss.on('error', (err: Error) => console.error('server error:', err.message))
  return new Promise<http.Server>((resolve) => server.listen(port, host, () => resolve(server)))
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 1234)
  const dataDir = process.env.DATA_DIR ?? new URL('../data', import.meta.url).pathname.replace(/^\/(\w:)/, '$1')
  const compactAfterBytes = Number(process.env.COMPACT_AFTER_BYTES ?? 1 << 20)
  startServer({ port, dataDir, compactAfterBytes }).then(() => console.log(`relay listening on :${port}, data in ${dataDir}`))
}
