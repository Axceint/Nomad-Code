import fs from 'node:fs'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { readLog } from '../src/persistence.ts'
import { clients, relayProcess, synced, waitFor } from './helpers'

// Seeded so a failing run can be replayed exactly.
function rng(seed: number) {
  let s = seed >>> 0
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return { next, int: (n: number) => Math.floor(next() * n) }
}

function randomEdit(text: Y.Text, r: ReturnType<typeof rng>, tag: string) {
  const len = text.length
  if (len < 20 || r.next() < 0.7) text.insert(r.int(len + 1), tag.repeat(1 + r.int(4)))
  else {
    const at = r.int(len)
    text.delete(at, 1 + r.int(Math.min(4, len - at)))
  }
}

/** What a lossless merge of everyone's work looks like, computed in memory without the relay. */
function referenceText(docs: Y.Doc[]) {
  const ref = new Y.Doc()
  for (const d of docs) Y.applyUpdate(ref, Y.encodeStateAsUpdate(d))
  return ref.getText('t').toString()
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('hardening: offline periods and reconnect storms', () => {
  const relay = relayProcess()
  const net = clients(relay.url)
  beforeAll(() => relay.start())
  afterEach(() => net.destroyAll())
  afterAll(() => relay.dispose())

  it('4 clients each make 400 edits offline, reconnect, and lose nothing', async () => {
    const room = 'long-offline'
    const cs = [0, 1, 2, 3].map(() => net.open(room))
    await Promise.all(cs.map((c) => synced(c.provider)))
    cs[0].text.insert(0, 'shared base text\n')
    await waitFor(() => cs.every((c) => c.text.length === 17))

    for (const c of cs) c.provider.disconnect()
    const r = rng(7)
    for (const [i, c] of cs.entries()) for (let k = 0; k < 400; k++) randomEdit(c.text, r, String(i))
    // Every replica diverged on its own.
    expect(new Set(cs.map((c) => c.text.toString())).size).toBe(4)
    const expected = referenceText(cs.map((c) => c.doc))

    for (const c of cs) c.provider.connect()
    await waitFor(() => cs.every((c) => c.text.toString() === expected), 15_000, 'convergence')
    for (const c of cs) expect(c.text.toString()).toBe(expected)

    const late = net.open(room)
    await synced(late.provider)
    await waitFor(() => late.text.toString() === expected, 5000, 'late joiner')
  }, 30_000)

  it('5 clients dropping and rejoining repeatedly, with a relay crash mid-storm, converge', async () => {
    const room = 'storm'
    const cs = [0, 1, 2, 3, 4].map(() => net.open(room))
    await Promise.all(cs.map((c) => synced(c.provider)))

    const r = rng(11)
    let toggles = 0
    for (let round = 0; round < 40; round++) {
      for (const [i, c] of cs.entries()) {
        if (r.next() < 0.4) {
          toggles++
          if (c.provider.shouldConnect) c.provider.disconnect()
          else c.provider.connect()
        }
        for (let k = r.int(5); k > 0; k--) randomEdit(c.text, r, String(i))
      }
      if (round === 20) {
        await relay.stop('SIGKILL')
        await relay.start()
      }
      await sleep(r.int(40))
    }
    expect(toggles).toBeGreaterThan(50)

    for (const c of cs) c.provider.connect()
    const expected = referenceText(cs.map((c) => c.doc))
    await waitFor(() => cs.every((c) => c.text.toString() === expected), 20_000, 'convergence after storm')

    // Everyone leaves, the relay crashes again: a newcomer must still get everything from disk alone.
    await sleep(300)
    net.destroyAll()
    await relay.stop('SIGKILL')
    await relay.start()
    const late = net.open(room)
    await synced(late.provider)
    await waitFor(() => late.text.toString() === expected, 5000, 'state from disk')
  }, 60_000)
})

describe('hardening: relay log compaction', () => {
  const COMPACT_AFTER = 4096
  const relay = relayProcess({ COMPACT_AFTER_BYTES: String(COMPACT_AFTER) })
  const net = clients(relay.url)
  beforeAll(() => relay.start())
  afterEach(() => net.destroyAll())
  afterAll(() => relay.dispose())

  it('keeps the log bounded in a room that never empties, without losing data', async () => {
    const room = 'busy-room'
    const writer = net.open(room)
    const watcher = net.open(room) // keeps the room open so the disconnect compaction never runs
    await Promise.all([synced(writer.provider), synced(watcher.provider)])

    let emitted = 0
    writer.doc.on('update', (u: Uint8Array) => (emitted += 4 + u.length))
    let maxLog = 0
    for (let i = 0; i < 3000; i++) {
      writer.text.insert(writer.text.length, 'abcdefghij'[i % 10]) // one keystroke = one update
      if (i % 100 === 0) {
        await sleep(5)
        maxLog = Math.max(maxLog, fs.statSync(relay.logFile(room)).size)
      }
    }
    await waitFor(() => watcher.text.length === 3000, 10_000, 'watcher caught up')
    const finalLog = fs.statSync(relay.logFile(room)).size
    maxLog = Math.max(maxLog, finalLog)

    // Without compaction the log would hold every keystroke update.
    expect(emitted).toBeGreaterThan(50_000)
    // Bound: snapshot (~3 KB) + at most max(COMPACT_AFTER, snapshot) of appended updates.
    expect(maxLog).toBeLessThan(12_000)
    expect(readLog(relay.logFile(room)).length).toBeGreaterThanOrEqual(1)

    // The compacted log still holds everything.
    net.destroyAll()
    await relay.stop('SIGKILL')
    await relay.start()
    const fresh = net.open(room)
    await synced(fresh.provider)
    await waitFor(() => fresh.text.length === 3000, 5000, 'restore from compacted log')
    expect(fresh.text.toString()).toBe('abcdefghij'.repeat(300))
  }, 60_000)
})

describe('hardening: hostile input', () => {
  const relay = relayProcess()
  const net = clients(relay.url)
  beforeAll(() => relay.start())
  afterEach(() => net.destroyAll())
  afterAll(() => relay.dispose())

  const httpUrl = relay.url.replace('ws:', 'http:')
  const alive = () => fetch(httpUrl).then((r) => r.status, () => 'dead')

  /** Raw socket to an arbitrary path; resolves with how it ended. */
  function rawSocket(path: string, send?: (ws: WebSocket) => void) {
    return new Promise<{ opened: boolean; code: number | null }>((resolve) => {
      const ws = new WebSocket(`${relay.url}/${path}`)
      let opened = false
      const done = (code: number | null) => resolve({ opened, code })
      ws.onopen = () => {
        opened = true
        send?.(ws)
        setTimeout(() => ws.close(), 300)
      }
      ws.onclose = (e) => done(e.code)
      ws.onerror = () => {}
      setTimeout(() => done(null), 3000)
    })
  }

  it.each([
    ['300 characters', 'a'.repeat(300)],
    ['65 characters', 'a'.repeat(65)],
    ['path traversal', '..%2F..%2Fescape'],
    ['spaces and symbols', 'bad%20name%22'],
    ['empty', ''],
  ])('a %s project name is refused and the relay keeps running', async (_label, room) => {
    const result = await rawSocket(room)
    expect(result.code).toBe(1008)
    expect(await alive()).toBe(200)
    expect(fs.readdirSync(relay.dataDir)).toEqual([]) // nothing was created on disk
  })

  it('a refused connection does not disturb a legitimate one', async () => {
    const good = net.open('still-works')
    await synced(good.provider)
    await rawSocket('x'.repeat(500))
    good.text.insert(0, 'ok')
    const peer = net.open('still-works')
    await synced(peer.provider)
    await waitFor(() => peer.text.toString() === 'ok', 5000, 'peer sees text')
    expect(await alive()).toBe(200)
  })

  it('malformed frames close that connection only', async () => {
    const good = net.open('garbage-room')
    await synced(good.provider)
    good.text.insert(0, 'before')
    await rawSocket('garbage-room', (ws) => {
      ws.send(new Uint8Array([255, 255, 255, 255, 1, 2, 3]))
      ws.send(new Uint8Array([0, 0, 200, 1]))
      ws.send('not binary at all')
    })
    expect(await alive()).toBe(200)
    good.text.insert(good.text.length, '+after')
    const peer = net.open('garbage-room')
    await synced(peer.provider)
    await waitFor(() => peer.text.toString() === 'before+after', 5000, 'text intact after garbage')
  })
})
