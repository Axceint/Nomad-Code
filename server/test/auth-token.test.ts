import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { checkSecret, signToken, verifyToken } from '../src/auth.ts'

const SECRET = 's'.repeat(40)
const NOW = 1_700_000_000_000

describe('access tokens', () => {
  it('a fresh token verifies for its own project and reports its expiry', () => {
    const t = signToken(SECRET, 'demo', 3600, NOW)
    expect(verifyToken(SECRET, t, 'demo', NOW + 1000)).toEqual({ ok: true, expiresAt: NOW + 3_600_000 })
  })

  it('is refused for another project', () => {
    const t = signToken(SECRET, 'demo', 3600, NOW)
    expect(verifyToken(SECRET, t, 'other', NOW)).toEqual({ ok: false, reason: 'room' })
  })

  it('expires', () => {
    const t = signToken(SECRET, 'demo', 60, NOW)
    expect(verifyToken(SECRET, t, 'demo', NOW + 59_000).ok).toBe(true)
    expect(verifyToken(SECRET, t, 'demo', NOW + 60_000)).toEqual({ ok: false, reason: 'expired' })
  })

  it('a different secret invalidates it (rotating the secret revokes every token)', () => {
    const t = signToken(SECRET, 'demo', 3600, NOW)
    expect(verifyToken('x'.repeat(40), t, 'demo', NOW)).toEqual({ ok: false, reason: 'signature' })
  })

  it('rejects a tampered payload even when the signature is untouched', () => {
    const [, sig] = signToken(SECRET, 'demo', 60, NOW).split('.')
    const forged = Buffer.from(JSON.stringify({ r: 'demo', e: 9_999_999_999 })).toString('base64url')
    expect(verifyToken(SECRET, `${forged}.${sig}`, 'demo', NOW)).toEqual({ ok: false, reason: 'signature' })
  })

  it('rejects a tampered signature', () => {
    const t = signToken(SECRET, 'demo', 3600, NOW)
    const flipped = t.slice(0, -1) + (t.endsWith('A') ? 'B' : 'A')
    expect(verifyToken(SECRET, flipped, 'demo', NOW).ok).toBe(false)
  })

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['empty', ''],
  ])('treats %s as missing', (_l, t) => {
    expect(verifyToken(SECRET, t, 'demo', NOW)).toEqual({ ok: false, reason: 'missing' })
  })

  it.each(['abc', 'a.b.c', '.', 'a.', '.b', 'x'.repeat(2000)])('treats %j as malformed', (t) => {
    expect(verifyToken(SECRET, t, 'demo', NOW)).toMatchObject({ ok: false })
  })

  it('a correctly signed but structurally wrong payload is malformed, not a crash', () => {
    for (const body of ['not json', JSON.stringify({ r: 1, e: 'x' }), JSON.stringify([]), 'null']) {
      const payload = Buffer.from(body).toString('base64url')
      const sig = createHmac('sha256', SECRET).update(payload).digest('base64url')
      expect(verifyToken(SECRET, `${payload}.${sig}`, 'demo', NOW)).toEqual({ ok: false, reason: 'malformed' })
    }
  })

  it('refuses a weak secret', () => {
    expect(() => checkSecret('short')).toThrow(/at least 32/)
    expect(() => checkSecret(SECRET)).not.toThrow()
  })
})
