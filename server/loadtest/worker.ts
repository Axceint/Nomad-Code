// A worker thread hosting a share of the simulated users. Run by run.ts, not directly.
import { monitorEventLoopDelay, performance } from 'node:perf_hooks'
import { parentPort, workerData } from 'node:worker_threads'
import * as Y from 'yjs'
import { WebsocketProvider } from 'y-websocket'
import { stopAwarenessEcho } from '../../packages/sync/src/awareness-echo.ts'

type Spec = { id: number; room: string }
const { url, specs, rate } = workerData as { url: string; specs: Spec[]; rate: number }
const port = parentPort!
// The y-websocket client adds one process 'exit' listener per provider when run under Node (and removes it on
// destroy). A worker hosts dozens of them on purpose, so lift the default warning threshold of 10.
process.setMaxListeners(0)

/** Milliseconds on a clock that agrees across worker threads (needed to time delivery between them). */
const now = () => performance.timeOrigin + performance.now()
const CHARS = 'abcdefghijklmnopqrstuvwxyz (){};\n'
const randInt = (n: number) => Math.floor(Math.random() * n)

let measuring = false
let typing = false
let typed = 0
const latencies: number[] = []
const joinMs: number[] = []
const closeCodes: Record<string, number> = {}

const lag = monitorEventLoopDelay({ resolution: 10 })
lag.enable()
const elu0 = performance.eventLoopUtilization()
const startedAt = now()

const clients = specs.map(({ id, room }) => {
  const doc = new Y.Doc()
  const provider = new WebsocketProvider(url, room, doc, { WebSocketPolyfill: WebSocket as any, disableBc: true })
  stopAwarenessEcho(provider)
  const text = doc.getText('t')
  const probes = doc.getMap<{ t: number }>('probe')
  const me = String(id)

  let joined = false
  provider.on('sync', (isSynced: boolean) => {
    if (!isSynced || joined) return
    joined = true
    joinMs.push(now() - startedAt)
    port.postMessage({ type: 'synced' })
  })
  provider.on('connection-close', (e: CloseEvent | null) => {
    const code = String(e?.code ?? 'none')
    closeCodes[code] = (closeCodes[code] ?? 0) + 1
  })

  // Delivery latency: every client stamps `probe[id]` about once a second; the others time its arrival.
  probes.observe((ev) => {
    if (ev.transaction.local || !measuring) return
    for (const k of ev.keysChanged) {
      const v = probes.get(k)
      if (k !== me && v) latencies.push(now() - v.t)
    }
  })

  provider.awareness.setLocalStateField('user', { name: `load-${id}`, color: '#61afef', colorLight: '#61afef33' })
  return { id, room, doc, provider, text, probes, timers: [] as NodeJS.Timeout[] }
})

type Client = (typeof clients)[number]

function startTyping(c: Client) {
  const tick = () => {
    if (!typing) return
    const len = c.text.length
    // Mostly inserts, some deletes, like real editing; origin null is fine, nobody undoes here.
    if (len > 200 && Math.random() < 0.15) c.text.delete(randInt(len), 1)
    else c.text.insert(randInt(len + 1), CHARS[randInt(CHARS.length)])
    typed++
    // The editor binding publishes the caret on every keystroke, so each one is two messages on the wire.
    const rel = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(c.text, randInt(c.text.length + 1)))
    c.provider.awareness.setLocalStateField('cursor', { anchor: rel, head: rel })
    c.timers.push(setTimeout(tick, (1000 / rate) * (0.5 + Math.random())))
  }
  c.timers.push(setTimeout(tick, Math.random() * (1000 / rate)))
  c.timers.push(
    setInterval(() => {
      if (typing) c.probes.set(String(c.id), { t: now() })
    }, 1000),
  )
}

const hash = (s: string) => {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h >>> 0
}

port.on('message', (m: { type: string; on?: boolean }) => {
  switch (m.type) {
    case 'start':
      typing = true
      clients.forEach(startTyping)
      break
    case 'measure':
      measuring = !!m.on
      break
    case 'stop':
      typing = false
      clients.forEach((c) => c.timers.forEach((t) => (clearTimeout(t), clearInterval(t))))
      break
    case 'digest':
      port.postMessage({ type: 'digest', digests: clients.map((c) => ({ room: c.room, len: c.text.length, hash: hash(c.text.toString()) })) })
      break
    case 'report': {
      const elu = performance.eventLoopUtilization(elu0)
      const data = Float64Array.from(latencies)
      port.postMessage(
        {
          type: 'report',
          latencies: data,
          joinMs,
          typed,
          closeCodes,
          connected: clients.filter((c) => c.provider.wsconnected).length,
          elu: elu.utilization,
          lagP99: lag.percentile(99) / 1e6,
          lagMax: lag.max / 1e6,
        },
        [data.buffer],
      )
      break
    }
    case 'quit':
      clients.forEach((c) => c.provider.destroy())
      process.exit(0)
  }
})

port.postMessage({ type: 'ready' })
