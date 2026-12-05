import fs from 'node:fs'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { signToken } from '../src/auth.ts'
import { clients, rawSocket, relayProcess, synced, waitFor } from './helpers'

const SECRET = 'relay-test-secret-0123456789-abcdefghij'
const token = (room: string, ttl = 3600, now = Date.now()) => signToken(SECRET, room, ttl, now)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('authentication', () => {
  const relay = relayProcess({ RELAY_SECRET: SECRET })
  const net = clients(relay.url)
  const alive = () => fetch(relay.url.replace('ws:', 'http:')).then((r) => r.status, () => 'dead')
  beforeAll(() => relay.start())
  afterEach(() => net.destroyAll())
  afterAll(() => relay.dispose())

  it.each([
    ['no token', 'auth-room', 'missing'],
    ['garbage token', 'auth-room?token=nonsense', 'malformed'],
    ['token for a different project', `auth-room?token=${token('other-room')}`, 'room'],
    ['expired token', `auth-room?token=${token('auth-room', 60, Date.now() - 120_000)}`, 'expired'],
    ['tampered signature', `auth-room?token=${token('auth-room').slice(0, -2)}AA`, 'signature'],
  ])('%s is refused before any data is exchanged', async (_label, path, reason) => {
    const r = await rawSocket(relay.url, path)
    expect(r.code).toBe(4401)
    expect(r.reason).toContain(reason)
    expect(r.messages).toBe(0)
    expect(await alive()).toBe(200)
  })

  it('refused connections create nothing on disk', async () => {
    await rawSocket(relay.url, 'never-created')
    expect(fs.readdirSync(relay.dataDir).some((f) => f.includes(Buffer.from('never-created').toString('base64url')))).toBe(false)
  })

  it('clients with a valid token converge; the token is only good for its own project', async () => {
    const a = net.open('team-a', { token: token('team-a') })
    const b = net.open('team-a', { token: token('team-a') })
    await Promise.all([synced(a.provider), synced(b.provider)])
    a.text.insert(0, 'hello')
    await waitFor(() => b.text.toString() === 'hello', 5000, 'b sees a')

    const intruder = await rawSocket(relay.url, `team-b?token=${token('team-a')}`)
    expect(intruder.code).toBe(4401)
  })

  it('a client with a bad token is told so (close code 4401) and never syncs', async () => {
    const c = net.open('auth-client', { token: 'bad' })
    const closed = new Promise<number>((resolve) => c.provider.on('connection-close', (e: CloseEvent | null) => resolve(e?.code ?? -1)))
    expect(await closed).toBe(4401)
    c.provider.disconnect() // what the app does, so it does not retry forever
    c.text.insert(0, 'still editable locally')
    expect(c.provider.synced).toBe(false)
  })

  it('a connection is cut when its token expires', async () => {
    const start = Date.now()
    const r = await rawSocket(relay.url, `short-lived?token=${token('short-lived', 2)}`, undefined, 6000)
    expect(r.opened).toBe(true)
    expect(r.code).toBe(4401)
    expect(r.reason).toContain('expired')
    expect(Date.now() - start).toBeLessThan(4500)
  })
})

describe('limits', () => {
  describe('connections per address and in total', () => {
    const relay = relayProcess({ MAX_CONNECTIONS_PER_IP: '3', MAX_CONNECTIONS: '5' })
    beforeAll(() => relay.start())
    afterAll(() => relay.dispose())

    function hold(path: string) {
      const ws = new WebSocket(`${relay.url}/${path}`)
      const closed = new Promise<number>((r) => (ws.onclose = (e) => r(e.code)))
      const opened = new Promise<void>((r) => (ws.onopen = () => r()))
      ws.onerror = () => {}
      return { ws, closed, opened }
    }

    it('the 4th connection from one address is refused, and freed slots are reusable', async () => {
      const held = [1, 2, 3].map((i) => hold(`ip-room-${i}`))
      await Promise.all(held.map((h) => h.opened))
      await sleep(200) // let the relay finish counting
      const fourth = hold('ip-room-4')
      expect(await fourth.closed).toBe(4429)

      held[0].ws.close()
      await held[0].closed
      let freed = false
      for (let i = 0; i < 20 && !freed; i++) {
        await sleep(100)
        const retry = hold('ip-room-5')
        freed = await Promise.race([retry.opened.then(() => true), retry.closed.then(() => false)])
        retry.ws.close()
      }
      expect(freed).toBe(true)
      held.forEach((h) => h.ws.close())
    })
  })

  describe('X-Forwarded-For behind a proxy', () => {
    const relay = relayProcess({ MAX_CONNECTIONS_PER_IP: '1', TRUST_PROXY: '1' })
    beforeAll(() => relay.start())
    afterAll(() => relay.dispose())

    it('counts clients by the forwarded address, not the proxy', async () => {
      // @ts-expect-error ws ships no types and a dev dependency just for this one import isn't worth it
      const { default: WS } = await import('ws')
      const open = (xff: string, room: string) =>
        new Promise<number | 'open'>((resolve) => {
          const ws = new WS(`${relay.url}/${room}`, { headers: { 'x-forwarded-for': xff } })
          ws.on('open', () => setTimeout(() => resolve('open'), 200))
          ws.on('close', (code: number) => resolve(code))
          ws.on('error', () => {})
          ;(open as any).sockets = [...((open as any).sockets ?? []), ws]
        })
      // Same proxy address, two different real clients, one slot each.
      expect(await open('203.0.113.1', 'xff-a')).toBe('open')
      expect(await open('203.0.113.2', 'xff-b')).toBe('open')
      // A client claiming an extra, spoofed hop in front is still counted by the last entry.
      expect(await open('198.51.100.9, 203.0.113.1', 'xff-c')).toBe(4429)
      ;(open as any).sockets.forEach((s: { close(): void }) => s.close())
    })
  })

  describe('open projects', () => {
    const relay = relayProcess({ MAX_ROOMS: '2' })
    const net = clients(relay.url)
    beforeAll(() => relay.start())
    afterEach(() => net.destroyAll())
    afterAll(() => relay.dispose())

    it('a new project beyond the limit is refused; existing ones keep working', async () => {
      const a = net.open('room-a')
      const b = net.open('room-b')
      await Promise.all([synced(a.provider), synced(b.provider)])

      expect((await rawSocket(relay.url, 'room-c')).code).toBe(4429)

      const a2 = net.open('room-a') // joining an already-open project is not a new project
      await synced(a2.provider)
      a.text.insert(0, 'ok')
      await waitFor(() => a2.text.toString() === 'ok', 5000, 'room-a still syncs')
    })
  })

  describe('message size', () => {
    const relay = relayProcess({ MAX_MESSAGE_BYTES: '65536' })
    const net = clients(relay.url)
    beforeAll(() => relay.start())
    afterEach(() => net.destroyAll())
    afterAll(() => relay.dispose())

    it('an oversized message closes that connection with 1009; others are unaffected', async () => {
      const good = net.open('size-room')
      await synced(good.provider)
      good.text.insert(0, 'x'.repeat(30_000)) // a big but legitimate edit still goes through

      const r = await rawSocket(relay.url, 'size-room', (ws) => ws.send(new Uint8Array(200_000)))
      expect(r.code).toBe(1009)

      const peer = net.open('size-room')
      await synced(peer.provider)
      await waitFor(() => peer.text.length === 30_000, 5000, 'legit data intact')
      expect(await fetch(relay.url.replace('ws:', 'http:')).then((x) => x.status)).toBe(200)
    })
  })

  describe('message rate', () => {
    const relay = relayProcess({ MESSAGES_PER_SECOND: '10', MESSAGE_BURST: '30' })
    const net = clients(relay.url)
    beforeAll(() => relay.start())
    afterEach(() => net.destroyAll())
    afterAll(() => relay.dispose())

    it('a flood is cut off with 4429, while a normal typist is not', async () => {
      const typist = net.open('rate-room')
      await synced(typist.provider)

      const flood = await rawSocket(relay.url, 'rate-room', (ws) => {
        for (let i = 0; i < 300; i++) ws.send(new Uint8Array([1, 0]))
      }, 2000)
      expect(flood.code).toBe(4429)

      for (let i = 0; i < 10; i++) typist.text.insert(typist.text.length, 'k') // ordinary typing
      const peer = net.open('rate-room')
      await synced(peer.provider)
      await waitFor(() => peer.text.toString() === 'k'.repeat(10), 5000, 'typist unaffected')
      expect(typist.provider.wsconnected).toBe(true)
    })
  })
})
