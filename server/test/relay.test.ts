import fs from 'node:fs'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { readLog } from '../src/persistence.ts'
import { clients, relayProcess, synced, waitFor } from './helpers'

const relay = relayProcess()
const net = clients(relay.url)
const client = net.open

beforeAll(() => relay.start())
afterEach(() => net.destroyAll())
afterAll(() => relay.dispose())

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
    await waitFor(() => fs.readdirSync(relay.dataDir).some((f) => f.endsWith('.ylog')))
    await new Promise((r) => setTimeout(r, 200)) // let the update reach the relay

    await relay.stop('SIGKILL') // client still connected: no disconnect compaction, only the log
    a.provider.destroy()
    await relay.start()

    const fresh = client('room-persist')
    await synced(fresh.provider)
    await waitFor(() => fresh.text.toString() === 'durable text')
    expect(fresh.text.toString()).toBe('durable text')
  })

  it('compacts the log to one snapshot when the last client leaves', async () => {
    const a = client('room-compact')
    await synced(a.provider)
    for (let i = 0; i < 20; i++) a.text.insert(i, 'x')
    const file = relay.logFile('room-compact')
    await waitFor(() => readLog(file).length > 1)

    net.providers.pop()!.destroy()
    await waitFor(() => readLog(file).length === 1)
    const doc = new Y.Doc()
    Y.applyUpdate(doc, readLog(file)[0])
    expect(doc.getText('t').toString()).toBe('x'.repeat(20))
  })
})
