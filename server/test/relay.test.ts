import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { WebsocketProvider } from 'y-websocket'
import { readLog } from '../src/persistence.ts'

const PORT = 20000 + Math.floor(Math.random() * 20000)
const URL = `ws://127.0.0.1:${PORT}`
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nomad-relay-'))
let server: ChildProcess

function startRelay(): Promise<ChildProcess> {
  const child = spawn(process.execPath, ['src/index.ts'], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  return new Promise((resolve, reject) => {
    child.stdout!.on('data', (d) => String(d).includes('listening') && resolve(child))
    child.on('exit', (code) => reject(new Error(`relay exited ${code}`)))
  })
}

function stopRelay(child: ChildProcess, signal: NodeJS.Signals = 'SIGTERM') {
  return new Promise<void>((resolve) => {
    child.removeAllListeners('exit')
    child.once('exit', () => resolve())
    child.kill(signal)
  })
}

const providers: WebsocketProvider[] = []
function client(room: string) {
  const doc = new Y.Doc()
  // disableBc: same-process clients must talk through the relay, not BroadcastChannel.
  const provider = new WebsocketProvider(URL, room, doc, { WebSocketPolyfill: WebSocket as any, disableBc: true })
  providers.push(provider)
  return { doc, provider, text: doc.getText('t') }
}

async function waitFor(cond: () => boolean, ms = 5000) {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('timed out waiting for condition')
    await new Promise((r) => setTimeout(r, 20))
  }
}
const synced = (p: WebsocketProvider) => waitFor(() => p.synced)

beforeAll(async () => { server = await startRelay() })
afterEach(() => { while (providers.length) providers.pop()!.destroy() })
afterAll(async () => {
  await stopRelay(server)
  fs.rmSync(dataDir, { recursive: true, force: true })
})

describe('relay server', () => {
  it('two clients converge on concurrent edits', async () => {
    const a = client('room-converge')
    const b = client('room-converge')
    await Promise.all([synced(a.provider), synced(b.provider)])

    a.text.insert(0, 'hello')
    await waitFor(() => b.text.toString() === 'hello')

    // Concurrent: both edit the same spot before either sees the other.
    a.text.insert(5, ' from A')
    b.text.insert(5, ' from B')
    b.text.delete(0, 1)
    await waitFor(() => a.text.toString() === b.text.toString() && a.text.length === 18)

    expect(a.text.toString()).toBe(b.text.toString())
    expect(a.text.toString()).toContain(' from A')
    expect(a.text.toString()).toContain(' from B')
    expect(a.text.toString().startsWith('ello')).toBe(true)
  })

  it('a late-joining client receives the full state', async () => {
    const a = client('room-late')
    const b = client('room-late')
    await Promise.all([synced(a.provider), synced(b.provider)])
    for (let i = 0; i < 50; i++) (i % 2 ? a : b).text.insert(0, String(i % 10))
    await waitFor(() => a.text.toString() === b.text.toString() && a.text.length === 50)

    const late = client('room-late')
    await synced(late.provider)
    await waitFor(() => late.text.toString() === a.text.toString())
    expect(Y.encodeStateVector(late.doc)).toEqual(Y.encodeStateVector(a.doc))
  })

  it('state survives a hard relay crash and restart', async () => {
    const a = client('room-persist')
    await synced(a.provider)
    a.text.insert(0, 'durable text')
    await waitFor(() => fs.readdirSync(dataDir).some((f) => f.endsWith('.ylog')))
    await new Promise((r) => setTimeout(r, 200)) // let the update reach the relay

    await stopRelay(server, 'SIGKILL') // client still connected: no disconnect compaction, only the log
    a.provider.destroy()
    server = await startRelay()

    const fresh = client('room-persist')
    await synced(fresh.provider)
    await waitFor(() => fresh.text.toString() === 'durable text')
    expect(fresh.text.toString()).toBe('durable text')
  })

  it('compacts the log to one snapshot when the last client leaves', async () => {
    const a = client('room-compact')
    await synced(a.provider)
    for (let i = 0; i < 20; i++) a.text.insert(i, 'x')
    const file = path.join(dataDir, Buffer.from('room-compact').toString('base64url') + '.ylog')
    await waitFor(() => readLog(file).length > 1)

    providers.pop()!.destroy()
    await waitFor(() => readLog(file).length === 1)
    const doc = new Y.Doc()
    Y.applyUpdate(doc, readLog(file)[0])
    expect(doc.getText('t').toString()).toBe('x'.repeat(20))
  })
})
