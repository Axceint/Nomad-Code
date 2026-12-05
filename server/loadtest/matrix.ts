// Runs a series of load-test scenarios, each in a fresh process, and prints one comparison table.
//   npm run loadtest:matrix [-- "10x1,25x1,50x1,100x4"]    (clients x rooms)
import { execFileSync } from 'node:child_process'

const spec = process.argv[2] ?? '10x1,25x1,50x1,100x1,150x1,400x100'
const rows: string[][] = []

for (const s of spec.split(',')) {
  const [clients, rooms] = s.split('x')
  console.error(`\n=== ${clients} clients in ${rooms} room(s) ===`)
  try {
    const out = execFileSync(process.execPath, ['server/loadtest/run.ts', `--clients=${clients}`, `--rooms=${rooms}`, '--json'], {
      encoding: 'utf8',
      timeout: 400_000,
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    const r = JSON.parse(out.split('\n').find((l) => l.startsWith('RESULT '))!.slice(7))
    console.error(JSON.stringify(r))
    rows.push([
      `${r.clients}`, `${r.rooms}`, `${r.connected}/${r.clients}`, `${r.keysPerSec}`,
      `${r.latency.p50} / ${r.latency.p95} / ${r.latency.max}`, `${r.relay.busyAvg}%`, `${r.relay.lagP99}`, `${r.relay.rssMB}`,
      r.converged ? `${r.drainSec}s` : 'NO', `${r.workerLagP99}`, r.verdict + (r.generatorLimited ? ' (generator-limited)' : ''),
    ])
  } catch {
    // One scenario failing (usually: the relay was too overloaded to finish) must not hide the others.
    console.error('did not finish')
    rows.push([clients, rooms, '-', '-', '-', '-', '-', '-', '-', '-', 'DID NOT FINISH'])
  }
}

const head = ['clients', 'rooms', 'joined', 'keys/s', 'delivery p50/p95/max ms', 'relay busy', 'loop lag p99', 'MB', 'drain', 'gen lag', 'verdict']
const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)))
const fmt = (r: string[]) => r.map((c, i) => c.padEnd(w[i])).join('  ')
console.log('\n' + fmt(head) + '\n' + w.map((n) => '-'.repeat(n)).join('  ') + '\n' + rows.map(fmt).join('\n'))
