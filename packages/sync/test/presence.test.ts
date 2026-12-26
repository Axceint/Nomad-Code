import { describe, expect, it } from 'vitest'
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness'
import { Y, cleanRemoteStates, listPeers, setLocalFile, setLocalUser } from '../src/index'

function peer(clientID: number) {
  const doc = new Y.Doc()
  doc.clientID = clientID
  return new Awareness(doc)
}

/** Ship every known awareness state from one replica to another, like the relay does. */
function relay(from: Awareness, to: Awareness) {
  applyAwarenessUpdate(to, encodeAwarenessUpdate(from, [...from.getStates().keys()]), 'remote')
}

describe('presence', () => {
  it('names, colors and open file reach other users', () => {
    const a = peer(1)
    const b = peer(2)
    setLocalUser(a, { name: 'Alice', color: '#e06c75' })
    setLocalFile(a, 'seed-readme')
    setLocalUser(b, { name: 'Bob', color: '#61afef' })
    relay(a, b)

    expect(listPeers(b)).toEqual([
      { clientId: 2, name: 'Bob', color: '#61afef', fileId: null, self: true },
      { clientId: 1, name: 'Alice', color: '#e06c75', fileId: 'seed-readme', self: false },
    ])
    expect(b.getStates().get(1)!.user.colorLight).toBe('#e06c7533')
  })

  it('treats remote state as untrusted', () => {
    const a = peer(1)
    const b = peer(2)
    a.setLocalStateField('user', { name: 'x'.repeat(500), color: 'red; background:url(//evil)' })
    a.setLocalStateField('file', { not: 'a string' })
    relay(a, b)
    const alice = listPeers(b).find((p) => p.clientId === 1)!
    expect(alice.name).toHaveLength(40)
    expect(alice.color).toBe('#8a909c')
    expect(alice.fileId).toBeNull()

    const c = peer(3)
    c.setLocalState({})
    relay(c, b)
    expect(listPeers(b).find((p) => p.clientId === 3)!.name).toBe('Anonymous')
  })

  it('remote states are cleaned in place, before the editor reads them for cursor styles', () => {
    const a = peer(1)
    const b = peer(2)
    cleanRemoteStates(b)
    let seenByLaterListener: unknown
    b.on('change', () => (seenByLaterListener = b.getStates().get(1)!.user))
    a.setLocalStateField('user', { name: ' Mallory ', color: 'red', colorLight: 'red; background:url(//evil)' })
    a.setLocalStateField('cursor', { anchor: 1 })
    relay(a, b)
    expect(seenByLaterListener).toEqual({ name: 'Mallory', color: '#8a909c', colorLight: '#8a909c33' })
    expect(b.getStates().get(1)!.cursor).toEqual({ anchor: 1 })

    setLocalUser(a, { name: 'Mallory', color: '#61afef' }) // a later valid update still gets through
    relay(a, b)
    expect(b.getStates().get(1)!.user.colorLight).toBe('#61afef33')
  })

  it('a user who leaves disappears from the list', () => {
    const a = peer(1)
    const b = peer(2)
    setLocalUser(a, { name: 'Alice', color: '#e06c75' })
    relay(a, b)
    expect(listPeers(b).map((p) => p.name)).toContain('Alice')
    removeAwarenessStates(b, [1], 'disconnect')
    expect(listPeers(b).map((p) => p.clientId)).toEqual([2])
  })
})
