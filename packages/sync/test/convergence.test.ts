import { describe, expect, it } from 'vitest'
import { Y, syncInto } from '../src/index'

function replica(clientID: number): Y.Doc {
  const doc = new Y.Doc()
  doc.clientID = clientID
  return doc
}

function exchange(a: Y.Doc, b: Y.Doc) {
  syncInto(a, b)
  syncInto(b, a)
}

describe('two-replica convergence', () => {
  it('concurrent inserts at the same index keep every character', () => {
    const a = replica(1)
    const b = replica(2)
    a.getText('t').insert(0, 'hello')
    exchange(a, b)

    a.getText('t').insert(5, 'AAA')
    b.getText('t').insert(5, 'BBB')
    exchange(a, b)

    const ta = a.getText('t').toString()
    expect(ta).toBe(b.getText('t').toString())
    expect(ta).toHaveLength(11)
    expect(ta).toContain('AAA')
    expect(ta).toContain('BBB')
    expect(ta.startsWith('hello')).toBe(true)
  })

  it('concurrent delete and insert at the same index converge', () => {
    const a = replica(1)
    const b = replica(2)
    a.getText('t').insert(0, 'abcdef')
    exchange(a, b)

    a.getText('t').delete(2, 2) // removes "cd"
    b.getText('t').insert(2, 'XY') // inserts between b and c
    exchange(a, b)

    expect(a.getText('t').toString()).toBe(b.getText('t').toString())
    expect(a.getText('t').toString()).toBe('abXYef')
  })

  it('overlapping concurrent deletes converge without double-deleting', () => {
    const a = replica(1)
    const b = replica(2)
    a.getText('t').insert(0, '0123456789')
    exchange(a, b)

    a.getText('t').delete(2, 4) // 2345
    b.getText('t').delete(4, 4) // 4567
    exchange(a, b)

    expect(a.getText('t').toString()).toBe(b.getText('t').toString())
    expect(a.getText('t').toString()).toBe('0189')
  })

  it('updates applied in either order give the same result', () => {
    const a = replica(1)
    const b = replica(2)
    a.getText('t').insert(0, 'x')
    b.getText('t').insert(0, 'y')
    const ua = Y.encodeStateAsUpdate(a)
    const ub = Y.encodeStateAsUpdate(b)

    const c = replica(3)
    const d = replica(4)
    Y.applyUpdate(c, ua); Y.applyUpdate(c, ub)
    Y.applyUpdate(d, ub); Y.applyUpdate(d, ua)

    expect(c.getText('t').toString()).toBe(d.getText('t').toString())
    expect(c.getText('t').toString()).toHaveLength(2)
  })
})
