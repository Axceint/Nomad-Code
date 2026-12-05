// Load test: many simulated users editing through a real relay.
//   npm run loadtest -- --clients=50 --rooms=1 --rate=4 --seconds=20 [--profile] [--json]
//
// The relay runs inside this process so its CPU, event-loop busy time and lag are measured directly.
// The simulated users run in worker threads (worker.ts), so the generator is not the bottleneck.
import fs from 'node:fs'
import inspector from 'node:inspector'
import os from 'node:os'
import path from 'node:path'
import { monitorEventLoopDelay, performance } from 'node:perf_hooks'
import { parseArgs } from 'node:util'
import { Worker } from 'node:worker_threads'
import { startServer } from '../src/index.ts'

const { values: arg } = parseArgs({
  options: {
    clients: { type: 'string', default: '50' },
    rooms: { type: 'string', default: '1' },
    rate: { type: 'string', default: '4' }, // keystrokes per second per user (fast typing is 5-8, average much lower)
    seconds: { type: 'string', default: '20' },
    warmup: { type: 'string', default: '3' },
    workers: { type: 'string' },
    profile: { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
  },
})
const N = Number(arg.clients)
const ROOMS = Math.max(1, Math.min(Number(arg.rooms), N))
const RATE = Number(arg.rate)
const SECONDS = Number(arg.seconds)
const WARMUP = Number(arg.warmup)
const WORKERS = Number(arg.workers ?? Math.max(1, Math.min(os.cpus().length - 3, Math.ceil(N / 25))))
// Progress goes to stderr so stdout carries only the report (or the RESULT line with --json).
const log = (...a: unknown[]) => console.error(...a)
// A saturated relay slows this process's own timers too, so bound the whole run.
setTimeout(() => (console.error('load test exceeded its time limit'), process.exit(2)), 300_000).unref()

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const pct = (sorted: ArrayLike<number>, p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : NaN)
const round = (x: number, d = 1) => (Number.isFinite(x) ? Number(x.toFixed(d)) : null)

// ---- relay, in this process, with the per-address and capacity limits lifted (everything is one address) ----
const port = 20000 + Math.floor(Math.random() * 20000)
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nomad-load-'))
const origWarn = console.warn
console.warn = () => {} // the open-relay warning is not interesting here
const server = await startServer({
  port,
  host: '127.0.0.1',
  dataDir,
  maxConnections: N + 100,
  maxConnectionsPerIp: N + 100,
  maxRooms: ROOMS + 100,
})
console.warn = origWarn
const url = `ws://127.0.0.1:${port}`

// ---- workers ----
type Report = {
  latencies: Float64Array; joinMs: number[]; typed: number; closeCodes: Record<string, number>
  connected: number; elu: number; lagP99: number; lagMax: number
}
const specs = Array.from({ length: N }, (_, id) => ({ id, room: `load-${Math.floor((id * ROOMS) / N)}` }))
const workers = Array.from({ length: WORKERS }, (_, w) =>
  new Worker(new URL('./worker.ts', import.meta.url), { workerData: { url, rate: RATE, specs: specs.filter((_, i) => i % WORKERS === w) } }),
)
let syncedCount = 0
workers.forEach((w) => w.on('message', (m) => m.type === 'synced' && syncedCount++))
workers.forEach((w) => w.on('error', (e) => (console.error('worker error:', e), process.exit(1))))
const once = <T>(w: Worker, type: string) => new Promise<T>((res) => w.on('message', function h(m) { if (m.type === type) (w.off('message', h), res(m)) }))
const all = <T>(msg: { type: string; on?: boolean }, reply: string) => Promise.all(workers.map((w) => { const p = once<T>(w, reply); w.postMessage(msg); return p }))

await Promise.all(workers.map((w) => once(w, 'ready')))
log(`relay on :${port} | ${N} clients in ${ROOMS} room(s) | ${RATE} keys/s each | ${WORKERS} worker thread(s)`)

// ---- connect everyone ----
const joinStart = Date.now()
while (syncedCount < N && Date.now() - joinStart < 60_000) await sleep(100)
log(`connected ${syncedCount}/${N} in ${((Date.now() - joinStart) / 1000).toFixed(1)}s`)

// ---- run the load ----
log('typing started, warming up...')
workers.forEach((w) => w.postMessage({ type: 'start' }))
await sleep(WARMUP * 1000)

const session = new inspector.Session()
if (arg.profile) {
  session.connect()
  await new Promise((r) => session.post('Profiler.enable', r))
  await new Promise((r) => session.post('Profiler.setSamplingInterval', { interval: 500 }, r))
  await new Promise((r) => session.post('Profiler.start', r))
}

log(`measuring for ${SECONDS}s...`)
workers.forEach((w) => w.postMessage({ type: 'measure', on: true }))
const lagHist = monitorEventLoopDelay({ resolution: 10 })
lagHist.enable()
let prevCpu = process.cpuUsage()
let prevElu = performance.eventLoopUtilization()
let prevT = performance.now()
const samples: { cpu: number; elu: number; lagP99: number; lagMax: number; rss: number }[] = []
const sampler = setInterval(() => {
  const t = performance.now()
  const cpu = process.cpuUsage(prevCpu)
  const elu = performance.eventLoopUtilization(prevElu)
  samples.push({
    cpu: ((cpu.user + cpu.system) / 1000 / (t - prevT)) * 100,
    elu: elu.utilization * 100,
    lagP99: lagHist.percentile(99) / 1e6,
    lagMax: lagHist.max / 1e6,
    rss: process.memoryUsage().rss / 1048576,
  })
  prevCpu = process.cpuUsage()
  prevElu = performance.eventLoopUtilization()
  prevT = t
  lagHist.reset()
}, 1000)
await sleep(SECONDS * 1000)
clearInterval(sampler)
workers.forEach((w) => w.postMessage({ type: 'measure', on: false }))

let profile: any
if (arg.profile) profile = await new Promise((r) => session.post('Profiler.stop', (_e, p) => r(p.profile)))

// ---- stop typing and see how long the backlog takes to drain ----
log('typing stopped, waiting for everyone to converge...')
workers.forEach((w) => w.postMessage({ type: 'stop' }))
const drainStart = Date.now()
let converged = false
while (!converged && Date.now() - drainStart < 60_000) {
  await sleep(300)
  const replies = await all<{ digests: { room: string; len: number; hash: number }[] }>({ type: 'digest' }, 'digest')
  const byRoom = new Map<string, Set<string>>()
  for (const d of replies.flatMap((r) => r.digests)) (byRoom.get(d.room) ?? byRoom.set(d.room, new Set()).get(d.room)!).add(`${d.len}:${d.hash}`)
  converged = [...byRoom.values()].every((s) => s.size === 1)
}
const drainMs = Date.now() - drainStart

// ---- collect ----
const reports = await all<Report>({ type: 'report' }, 'report')
const lat = Float64Array.from(reports.flatMap((r) => [...r.latencies])).sort()
const joins = Float64Array.from(reports.flatMap((r) => r.joinMs)).sort()
const typed = reports.reduce((a, r) => a + r.typed, 0)
const connected = reports.reduce((a, r) => a + r.connected, 0)
const closeCodes: Record<string, number> = {}
for (const r of reports) for (const [k, v] of Object.entries(r.closeCodes)) closeCodes[k] = (closeCodes[k] ?? 0) + v
const files = fs.readdirSync(dataDir)
const diskKB = files.reduce((a, f) => a + fs.statSync(path.join(dataDir, f)).size, 0) / 1024

const avg = (k: keyof (typeof samples)[0]) => samples.reduce((a, s) => a + s[k], 0) / Math.max(1, samples.length)
const max = (k: keyof (typeof samples)[0]) => Math.max(0, ...samples.map((s) => s[k]))
const workerLag = Math.max(...reports.map((r) => r.lagP99))
const result = {
  clients: N, rooms: ROOMS, rate: RATE, seconds: SECONDS, workers: WORKERS,
  connected, joinP50: round(pct(joins, 50) / 1000), joinMax: round(Math.max(...joins) / 1000),
  keysPerSec: round(typed / (SECONDS + WARMUP), 0),
  latency: { n: lat.length, p50: round(pct(lat, 50)), p95: round(pct(lat, 95)), p99: round(pct(lat, 99)), max: round(lat[lat.length - 1]) },
  relay: {
    cpuAvg: round(avg('cpu'), 0), cpuMax: round(max('cpu'), 0), busyAvg: round(avg('elu'), 0), busyMax: round(max('elu'), 0),
    lagP99: round(max('lagP99')), lagMax: round(max('lagMax')), rssMB: round(max('rss'), 0),
  },
  workerLagP99: round(workerLag), converged, drainSec: round(drainMs / 1000), closeCodes, diskKB: round(diskKB, 0), files: files.length,
}
const verdict =
  !converged || connected < N ? 'BROKEN'
  : result.relay.busyAvg! > 90 || result.latency.p95! > 1000 ? 'SATURATED'
  : result.relay.busyAvg! > 60 || result.latency.p95! > 250 ? 'STRAINED'
  : 'HEALTHY'
const generatorLimited = workerLag > 200

if (arg.json) console.log('RESULT ' + JSON.stringify({ ...result, verdict, generatorLimited }))
else {
  const r = result
  console.log(`
joined        ${r.connected}/${N}  (join time p50 ${r.joinP50}s, slowest ${r.joinMax}s)
typing        ${r.keysPerSec} keystrokes/s overall  (each also sends a cursor update)
delivery      p50 ${r.latency.p50} ms | p95 ${r.latency.p95} ms | p99 ${r.latency.p99} ms | max ${r.latency.max} ms   (${r.latency.n} samples)
relay         cpu ${r.relay.cpuAvg}% avg / ${r.relay.cpuMax}% max of one core | event loop busy ${r.relay.busyAvg}% avg / ${r.relay.busyMax}% max
              loop lag p99 ${r.relay.lagP99} ms, worst ${r.relay.lagMax} ms | memory ${r.relay.rssMB} MB
generator     worst worker loop lag p99 ${r.workerLagP99} ms${generatorLimited ? '  <- GENERATOR IS THE LIMIT, numbers above are unreliable' : ''}
converged     ${converged ? `yes, ${r.drainSec}s after typing stopped` : 'NO (after 60 s)'}
disk          ${r.files} file(s), ${r.diskKB} KB
closes        ${Object.keys(closeCodes).length ? JSON.stringify(closeCodes) : 'none'}
verdict       ${verdict}`)
}

// ---- where the relay's time went (only with --profile) ----
if (profile) {
  const nodes = new Map<number, any>(profile.nodes.map((n: any) => [n.id, n]))
  const self = new Map<number, number>()
  profile.samples.forEach((id: number, i: number) => self.set(id, (self.get(id) ?? 0) + profile.timeDeltas[i]))
  const category = (n: any) => {
    const { url: u = '', functionName: f = '' } = n.callFrame
    if (f === '(idle)') return 'idle'
    if (f === '(garbage collector)') return 'garbage collection'
    if (f === '(program)' || f === '(root)') return 'native / program'
    if (u.includes('persistence')) return 'persistence (relay log)'
    if (u.startsWith('node:fs') || /Sync$/.test(f) && u.startsWith('node:')) return 'fs (synchronous disk I/O)'
    if (u.includes('/ws/')) return 'ws (socket framing)'
    if (u.includes('y-websocket')) return 'y-websocket relay logic'
    if (u.includes('/yjs/')) return 'yjs (merge, encode)'
    if (u.includes('lib0') || u.includes('y-protocols')) return 'lib0 / y-protocols (encoding)'
    if (u.startsWith('node:')) return 'node internals (net, streams, buffers)'
    return 'other'
  }
  const byCat = new Map<string, number>()
  const byFn = new Map<string, number>()
  let busy = 0
  for (const [id, t] of self) {
    const n = nodes.get(id)
    const c = category(n)
    if (c === 'idle') continue
    busy += t
    byCat.set(c, (byCat.get(c) ?? 0) + t)
    const key = `${n.callFrame.functionName || '(anonymous)'}  ${path.basename(n.callFrame.url || '')}:${n.callFrame.lineNumber}`
    byFn.set(key, (byFn.get(key) ?? 0) + t)
  }
  const top = (m: Map<string, number>, k: number) => [...m].sort((a, b) => b[1] - a[1]).slice(0, k)
  const line = ([k, t]: [string, number]) => `  ${((t / busy) * 100).toFixed(1).padStart(5)}%  ${k}`
  console.log('\nrelay CPU by area (share of time not idle):\n' + top(byCat, 10).map(line).join('\n'))
  console.log('\nhottest functions:\n' + top(byFn, 12).map(line).join('\n'))
}

// ---- shut down ----
workers.forEach((w) => w.postMessage({ type: 'quit' }))
await sleep(300)
server.close()
fs.rmSync(dataDir, { recursive: true, force: true })
process.exit(0)
