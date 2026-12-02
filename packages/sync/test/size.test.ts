import { describe, expect, it } from 'vitest'
import { Y, syncInto } from '../src/index'

/** A long session: type 200 characters one keystroke at a time, delete 180 of them, repeat. */
function longSession(text: Y.Text, rounds: number, tag: string) {
  for (let round = 0; round < rounds; round++) {
    for (let i = 0; i < 200; i++) text.insert(text.length, tag)
    text.delete(Math.max(0, text.length - 180), 180)
  }
}

describe('document size after many edits', () => {
  it('a 10k-edit session snapshots to a few KB because deleted content is garbage-collected', () => {
    const doc = new Y.Doc()
    longSession(doc.getText('t'), 50, 'a')
    expect(doc.getText('t').length).toBe(1000)
    // Measured ~2.2 KB with gc vs ~11 KB without: deleted characters collapse to tombstone ranges.
    expect(Y.encodeStateAsUpdate(doc).length).toBeLessThan(4096)

    const noGc = new Y.Doc({ gc: false })
    longSession(noGc.getText('t'), 50, 'a')
    expect(Y.encodeStateAsUpdate(noGc).length).toBeGreaterThan(4 * Y.encodeStateAsUpdate(doc).length)
  })

  it('4 replicas with 10k concurrent edits each converge to a compact shared snapshot', () => {
    const docs = [1, 2, 3, 4].map((id) => {
      const d = new Y.Doc()
      d.clientID = id
      longSession(d.getText('t'), 50, String(id))
      return d
    })
    for (const a of docs) for (const b of docs) if (a !== b) syncInto(a, b)

    const expected = docs[0].getText('t').toString()
    for (const d of docs) expect(d.getText('t').toString()).toBe(expected)
    expect(expected).toHaveLength(4000)
    // 40k edits in total; the snapshot a new client downloads stays proportional to the live text.
    for (const d of docs) expect(Y.encodeStateAsUpdate(d).length).toBeLessThan(16_384)
  })
})
