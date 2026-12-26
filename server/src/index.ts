import http from 'node:http'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { checkSecret, verifyToken } from './auth.ts'
import { filePersistence } from './persistence.ts'
import { isValidRoom, repoIdOf } from '../../packages/sync/src/room.ts'
import { CLOSE_PROJECT_FULL, CLOSE_UNAUTHORIZED, PROTOCOL, tokenFromProtocols } from '../../packages/sync/src/token.ts'

const require = createRequire(import.meta.url)
const { setupWSConnection, setPersistence, docs } = require('y-websocket/bin/utils')
const WebSocket = require('ws')
// The CJS instances y-websocket uses, so documents from `docs` are understood.
const Y = require('yjs') as typeof import('yjs')
const decoding = require('lib0/decoding')

/** Application close codes (4000-4999 are reserved for applications). The app tells them apart. */
export const CLOSE = { INVALID_ROOM: 1008, TOO_BIG: 1009, UNAUTHORIZED: CLOSE_UNAUTHORIZED, FULL: CLOSE_PROJECT_FULL, LIMIT: 4429 } as const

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
  /** Past this many bytes on disk a project takes no new content; reading it and deleting from it still work. */
  maxProjectBytes?: number
  /** Sustained messages per second per connection, with `burst` allowed on top. */
  messagesPerSecond?: number
  burst?: number
  /** Behind one reverse proxy: take the client address from the last X-Forwarded-For entry. */
  trustProxy?: boolean
}

type Conn = {
  on(event: 'error', cb: (err: Error) => void): void
  on(event: 'close', cb: () => void): void
  emit(event: string, ...args: unknown[]): boolean
  close(code: number, reason: string): void
}

/**
 * Whether a client message would add content the document doesn't have yet: a sync step 2 or update
 * (message type 0, sync type 1 or 2) carrying items beyond the document's state vector. Deletions alone
 * don't count. Throws on a malformed message, which y-websocket would reject anyway.
 */
function addsContent(doc: import('yjs').Doc, data: Uint8Array): boolean {
  const decoder = decoding.createDecoder(data)
  if (decoding.readVarUint(decoder) !== 0 || decoding.readVarUint(decoder) === 0) return false
  const { to } = Y.parseUpdateMeta(decoding.readVarUint8Array(decoder))
  const have = Y.decodeStateVector(Y.encodeStateVector(doc))
  for (const [client, clock] of to) if (clock > (have.get(client) ?? 0)) return true
  return false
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
  maxProjectBytes = 64 << 20,
  messagesPerSecond = 100,
  burst = 300,
  trustProxy = false,
}: RelayOptions = {}) {
  if (secret) checkSecret(secret)
  else console.warn('WARNING: RELAY_SECRET is not set. Anyone who can reach this relay can read and write every project.')
  const persistence = filePersistence(dataDir, { compactAfterBytes })
  setPersistence(persistence)

  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' })
    res.end('nomad relay ok')
  })
  // ws closes a connection that sends a message over maxPayload with code 1009.
  // A client that offers the app's subprotocol must get it back, or the browser drops the connection.
  const handleProtocols = (offered: Set<string>) => (offered.has(PROTOCOL) ? PROTOCOL : false)
  const wss = new WebSocket.Server({ server, maxPayload: maxMessageBytes, handleProtocols })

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
      // The header is where the app sends it; the query parameter is for older cached builds and simple tools.
      const token = tokenFromProtocols(req.headers['sec-websocket-protocol']) ?? url.searchParams.get('token')
      const check = verifyToken(secret, token, room)
      if (!check.ok) return conn.close(CLOSE.UNAUTHORIZED, `unauthorized: ${check.reason}`)
      expiresAt = check.expiresAt
    } else if (repoIdOf(room) !== null) {
      // An open relay would hand a private repository's code to anyone who guesses its id.
      return conn.close(CLOSE.UNAUTHORIZED, 'unauthorized: GitHub projects need RELAY_SECRET')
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

    // Every message passes this gate before any listener, y-websocket's included, sees it. A message that
    // trips a limit is dropped, not just answered with a close, and so is everything after it.
    const allow = bucket(messagesPerSecond, burst)
    const emit = conn.emit.bind(conn)
    let cut = false
    const refuse = (code: number, reason: string) => {
      cut = true
      conn.close(code, reason)
      return false
    }
    conn.emit = (event, ...args) => {
      if (event !== 'message') return emit(event, ...args)
      if (cut) return false
      if (!allow()) return refuse(CLOSE.LIMIT, 'message rate limit')
      if (persistence.bytes(room) > maxProjectBytes) {
        const data = args[0] instanceof ArrayBuffer ? new Uint8Array(args[0]) : (args[0] as Uint8Array)
        let adds = false
        try {
          adds = addsContent(docs.get(room), data)
        } catch {} // malformed: let y-websocket reject it as usual
        if (adds) return refuse(CLOSE.FULL, 'project is full')
      }
      return emit(event, ...args)
    }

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
  const dataDir = env.DATA_DIR ?? fileURLToPath(new URL('../data', import.meta.url))
  // Every update is on disk before it is acknowledged, so stopping needs no flush. Without these handlers
  // Node ignores SIGTERM when it runs as PID 1 in a container, and the orchestrator has to kill it.
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => process.exit(0))
  Promise.resolve().then(() => startServer({
    port,
    host: env.HOST,
    dataDir,
    compactAfterBytes: num('COMPACT_AFTER_BYTES'),
    secret: env.RELAY_SECRET || undefined,
    maxMessageBytes: num('MAX_MESSAGE_BYTES'),
    maxConnections: num('MAX_CONNECTIONS'),
    maxConnectionsPerIp: num('MAX_CONNECTIONS_PER_IP'),
    maxRooms: num('MAX_ROOMS'),
    maxProjectBytes: num('MAX_PROJECT_BYTES'),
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
