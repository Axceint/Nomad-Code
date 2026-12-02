import { describe, expect, it } from 'vitest'
import { Y, syncInto } from '../src/index'

// mulberry32: tiny seeded PRNG so any failing iteration can be replayed from its seed.
function rng(seed: number) {
  let s = seed >>> 0
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (n: number) => Math.floor(next() * n)
  return { next, int }
}

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789 \n{}();'

function randomEdit(doc: Y.Doc, r: ReturnType<typeof rng>) {
  const text = doc.getText('t')
  const len = text.length
  if (len === 0 || r.next() < 0.6) {
    let s = ''
    for (let i = 1 + r.int(5); i > 0; i--) s += ALPHABET[r.int(ALPHABET.length)]
    text.insert(r.int(len + 1), s)
  } else {
    const at = r.int(len)
    text.delete(at, 1 + r.int(Math.min(5, len - at)))
  }
}

function runScenario(seed: number) {
  const r = rng(seed)
  const n = 4 + r.int(5) // 4..8 replicas
  const docs = Array.from({ length: n }, (_, i) => {
    const d = new Y.Doc()
    d.clientID = i + 1
    return d
  })

  const rounds = 3 + r.int(6)
  for (let round = 0; round < rounds; round++) {
    // Concurrent phase: each replica edits without seeing the others.
    for (const d of docs) for (let k = r.int(6); k > 0; k--) randomEdit(d, r)
    // Partial, randomly ordered gossip: some pairs sync one way, others not at all.
    for (let k = r.int(n * 2); k > 0; k--) {
      const a = r.int(n)
      const b = r.int(n)
      if (a !== b) syncInto(docs[a], docs[b])
    }
  }

  // Final anti-entropy in random order until every replica has everything.
  const order = docs.map((_, i) => i).sort(() => r.next() - 0.5)
  for (const i of order) for (const j of order) if (i !== j) syncInto(docs[i], docs[j])

  return docs
}

describe('random multi-replica convergence', () => {
  const ITERATIONS = 1500

  it(`${ITERATIONS} seeded scenarios with 4-8 replicas all converge`, () => {
    for (let seed = 1; seed <= ITERATIONS; seed++) {
      const docs = runScenario(seed)
      const expected = docs[0].getText('t').toString()
      for (const d of docs) {
        expect(d.getText('t').toString(), `seed ${seed}, client ${d.clientID}`).toBe(expected)
      }
      // A fresh replica fed every update in reverse order must land in the same state.
      const fresh = new Y.Doc()
      for (const d of [...docs].reverse()) Y.applyUpdate(fresh, Y.encodeStateAsUpdate(d))
      expect(fresh.getText('t').toString(), `seed ${seed}, fresh`).toBe(expected)
      expect(Y.encodeStateVector(fresh), `seed ${seed}, state vector`).toEqual(
        Y.encodeStateVector(docs[0]),
      )
    }
  }, 60_000) // CPU-bound: ~5s alone, longer when test files run in parallel

  it('same seed reproduces the same document', () => {
    const a = runScenario(42)[0].getText('t').toString()
    const b = runScenario(42)[0].getText('t').toString()
    expect(a).toBe(b)
    expect(a.length).toBeGreaterThan(0)
  })
})
