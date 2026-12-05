import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { WebsocketProvider } from 'y-websocket'
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness'
import { stopAwarenessEcho } from '../src/awareness-echo'

function offlineProvider() {
  const provider = new WebsocketProvider('ws://unused', 'room', new Y.Doc(), { connect: false, disableBc: true })
  const sent: Uint8Array[] = []
  Object.assign(provider, { wsconnected: true, ws: { OPEN: 1, readyState: 1, send: (m: Uint8Array) => sent.push(m), close() {} } })
  return { provider, sent }
}

describe('awareness echo', () => {
  it('sends the local cursor but does not bounce other people\'s cursors back to the server', () => {
    const { provider, sent } = offlineProvider()
    stopAwarenessEcho(provider)

    const other = new Awareness(new Y.Doc())
    other.setLocalState({ user: { name: 'remote' } })
    applyAwarenessUpdate(provider.awareness, encodeAwarenessUpdate(other, [other.clientID]), provider)
    expect(provider.awareness.getStates().has(other.clientID)).toBe(true)
    expect(sent).toHaveLength(0)

    provider.awareness.setLocalStateField('user', { name: 'me' })
    expect(sent).toHaveLength(1)
    provider.destroy()
  })

  it('without the fix the library does echo, which is why the fix exists', () => {
    const { provider, sent } = offlineProvider()
    const other = new Awareness(new Y.Doc())
    other.setLocalState({ user: { name: 'remote' } })
    applyAwarenessUpdate(provider.awareness, encodeAwarenessUpdate(other, [other.clientID]), provider)
    expect(sent.length).toBeGreaterThan(0)
    provider.destroy()
  })

  it('destroy detaches the handler that is actually subscribed', () => {
    const { provider } = offlineProvider()
    stopAwarenessEcho(provider)
    const before = (provider.awareness as any)._observers.get('update').size
    provider.destroy()
    expect((provider.awareness as any)._observers.get('update')?.size ?? 0).toBeLessThan(before)
  })
})
