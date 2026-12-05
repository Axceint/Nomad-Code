import http from 'node:http'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { checkSecret, verifyToken } from './auth.ts'
import { filePersistence } from './persistence.ts'
import { isValidRoom } from '../../packages/sync/src/room.ts'

const require = createRequire(import.meta.url)
const { setupWSConnection, setPersistence, docs } = require('y-websocket/bin/utils')
const WebSocket = require('ws')

/** Application close codes (4000-4999 are reserved for applications). The app tells them apart. */
export const CLOSE = { INVALID_ROOM: 1008, TOO_BIG: 1009, UNAUTHORIZED: 4401, LIMIT: 4429 } as const

export type RelayOptions = {
  port?: number
  host?: string
  dataDir?: string
  compactAfterBytes?: number
  /** Signing key for access tokens. Unset = open relay: anyone who can reach it can use every project. */
  secret?: string
  /** Largest single WebSocket message. Must exceed the biggest legitimate sync (a long offline session). */
  maxMessageBytes?: number
  maxConnections?: number
  maxConnectionsPerIp?: number
  /** Projects held in memory at once. Existing ones keep working when the limit is reached. */
  maxRooms?: number
  /** Sustained messages per second per connection, with `burst` allowed on top. */
  messagesPerSecond?: number
  burst?: number
  /** Behind one reverse proxy: take the client address from the last X-Forwarded-For entry. */
  trustProxy?: boolean
}

type Conn = {
  on(event: 'error', cb: (err: Error) => void): void
  on(event: 'message' | 'close', cb: () => void): void
  close(code: number, reason: string): void
}

/** Token bucket: refills at `perSecond`, holds up to `capacity`. */
function bucket(perSecond: number, capacity: number) {
  let tokens = capacity
  let last = Date.now()
  return () => {
    const now = Date.now()
    tokens = Math.min(capacity, tokens + ((now - last) / 1000) * perSecond)
    last = now
    if (tokens < 1) return false
    tokens -= 1
    return true
  }
}

export function startServer({
  port = 1234,
  host = '0.0.0.0',
  dataDir = './data',
  compactAfterBytes = 1 << 20,
  secret,
  maxMessageBytes = 8 << 20,
  maxConnections = 500,
  maxConnectionsPerIp = 20,
  maxRooms = 1000,
  messagesPerSecond = 100,
  burst = 300,
  trustProxy = false,
}: RelayOptions = {}) {
  if (secret) checkSecret(secret)
  else console.warn('WARNING: RELAY_SECRET is not set. Anyone who can reach this relay can read and write every project.')
  setPersistence(filePersistence(dataDir, { compactAfterBytes }))

  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' })
    res.end('nomad relay ok')
  })
  // ws closes a connection that sends a message over maxPayload with code 1009.
  const wss = new WebSocket.Server({ server, maxPayload: maxMessageBytes })

  let total = 0
  const perIp = new Map<string, number>()
  const clientIp = (req: http.IncomingMessage) =>
    (trustProxy && String(req.headers['x-forwarded-for'] ?? '').split(',').pop()?.trim()) || req.socket.remoteAddress || 'unknown'

  wss.on('connection', (conn: Conn, req: http.IncomingMessage) => {
    // A socket error with no listener would throw and take the whole relay down.
    conn.on('error', (err) => console.error('socket error:', err.message))

    // Same parsing as y-websocket's default, but checked first: the name becomes a file name on disk.
    let url: URL
    try {
      url = new URL(req.url ?? '/', 'http://relay') // throws on paths like "//"
    } catch {
      return conn.close(CLOSE.INVALID_ROOM, 'invalid project name')
    }
    // Not percent-decoded: valid names contain no "%", so an encoded name is simply invalid.
    const room = url.pathname.slice(1)
    if (!isValidRoom(room)) return conn.close(CLOSE.INVALID_ROOM, 'invalid project name')

    // Authenticate before spending anything on the connection.
    let expiresAt = Infinity
    if (secret) {
      const check = verifyToken(secret, url.searchParams.get('token'), room)
      if (!check.ok) return conn.close(CLOSE.UNAUTHORIZED, `unauthorized: ${check.reason}`)
      expiresAt = check.expiresAt
    }

    const ip = clientIp(req)
    if (total >= maxConnections) return conn.close(CLOSE.LIMIT, 'server is full')
    if ((perIp.get(ip) ?? 0) >= maxConnectionsPerIp) return conn.close(CLOSE.LIMIT, 'too many connections from this address')
    if (!docs.has(room) && docs.size >= maxRooms) return conn.close(CLOSE.LIMIT, 'too many open projects')

    total++
    perIp.set(ip, (perIp.get(ip) ?? 0) + 1)
    // A connection must not outlive its token. (setTimeout takes at most 2^31 ms; longer waits re-arm.)
    let expiry: NodeJS.Timeout | undefined
    const arm = () => {
      const wait = expiresAt - Date.now()
      if (wait === Infinity) return
      expiry = setTimeout(() => (wait > 2 ** 31 - 1 ? arm() : conn.close(CLOSE.UNAUTHORIZED, 'unauthorized: expired')), Math.min(wait, 2 ** 31 - 1))
    }
    arm()
    conn.on('close', () => {
      clearTimeout(expiry)
      total--
      const n = (perIp.get(ip) ?? 1) - 1
      if (n > 0) perIp.set(ip, n)
      else perIp.delete(ip)
    })

    // Registered before y-websocket's own listener, so a flood is cut off as soon as it starts.
    const allow = bucket(messagesPerSecond, burst)
    conn.on('message', () => {
      if (!allow()) conn.close(CLOSE.LIMIT, 'message rate limit')
    })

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
  const env = process.env
  const num = (name: string) => (env[name] ? Number(env[name]) : undefined)
  const port = Number(env.PORT ?? 1234)
  const dataDir = env.DATA_DIR ?? new URL('../data', import.meta.url).pathname.replace(/^\/(\w:)/, '$1')
  Promise.resolve().then(() => startServer({
    port,
    dataDir,
    compactAfterBytes: num('COMPACT_AFTER_BYTES'),
    secret: env.RELAY_SECRET || undefined,
    maxMessageBytes: num('MAX_MESSAGE_BYTES'),
    maxConnections: num('MAX_CONNECTIONS'),
    maxConnectionsPerIp: num('MAX_CONNECTIONS_PER_IP'),
    maxRooms: num('MAX_ROOMS'),
    messagesPerSecond: num('MESSAGES_PER_SECOND'),
    burst: num('MESSAGE_BURST'),
    trustProxy: env.TRUST_PROXY === '1',
  })).then(
    () => console.log(`relay listening on :${port}, data in ${dataDir}${env.RELAY_SECRET ? ', access tokens required' : ''}`),
    (err) => {
      console.error(err.message)
      process.exit(1)
    },
  )
}
