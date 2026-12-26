import { describe, expect, it } from 'vitest'
import { config, cookie, decodeBlob, parseCommit, seal, unseal } from './github'

const secret = 'unit-test-secret-0123456789-abcdefghij'
const env = { GITHUB_CLIENT_ID: 'id', GITHUB_CLIENT_SECRET: 's', GITHUB_APP_SLUG: 'nomad', RELAY_SECRET: secret }

describe('GitHub server side', () => {
  it('stays off unless fully set up, with a strong relay secret', () => {
    expect(config(env)?.appUrl).toBe('http://localhost:3000')
    expect(config({ ...env, GITHUB_CLIENT_SECRET: '' })).toBeNull()
    expect(config({ ...env, RELAY_SECRET: undefined })).toBeNull()
    expect(config({ ...env, RELAY_SECRET: 'short' })).toBeNull()
  })

  it('opens a cookie only with the same secret and name, unaltered and in time', () => {
    const sealed = seal(secret, 'session', { token: 'ghu_x' }, 60)
    expect(sealed).not.toContain('ghu_x')
    expect(unseal(secret, 'session', sealed)).toEqual({ token: 'ghu_x' })
    expect(unseal(secret, 'oauth', sealed)).toBeNull()
    expect(unseal(secret + '!', 'session', sealed)).toBeNull()
    expect(unseal(secret, 'session', sealed.slice(0, -2) + (sealed.endsWith('AA') ? 'BB' : 'AA'))).toBeNull()
    expect(unseal(secret, 'session', sealed, Date.now() + 61_000)).toBeNull()
    expect(unseal(secret, 'session', undefined)).toBeNull()
    expect(unseal(secret, 'session', 'x')).toBeNull()
  })

  it('marks cookies HttpOnly, and Secure when the app is on https', () => {
    expect(cookie(config(env)!, 'n', 'v', 1)).toMatch(/HttpOnly; SameSite=Lax/)
    expect(cookie(config(env)!, 'n', 'v', 1)).not.toContain('Secure')
    expect(cookie(config({ ...env, APP_URL: 'https://x.test/' })!, 'n', 'v', 1)).toContain('Secure')
  })

  it('accepts only text that survives the editor unchanged', () => {
    const bytes = (s: string) => new TextEncoder().encode(s)
    expect(decodeBlob(bytes('a\nb'))).toEqual({ text: 'a\nb', crlf: false })
    expect(decodeBlob(bytes('a\r\nb\r\n'))).toEqual({ text: 'a\nb\n', crlf: true })
    expect(decodeBlob(bytes('\ufeffa'))).toEqual({ text: '\ufeffa', crlf: false })
    expect(decodeBlob(bytes(''))).toEqual({ text: '', crlf: false })
    for (const s of ['a\r\nb\n', '\n\r\n', 'a\rb', 'a\0b']) expect(decodeBlob(bytes(s))).toBeNull()
    expect(decodeBlob(new Uint8Array([0xe9, 0x74]))).toBeNull() // Latin-1
  })

  it('rejects malformed commits', () => {
    const good = { base: 'a'.repeat(40), message: 'm', files: [{ path: 'a', mode: '100644', content: null }] }
    expect(parseCommit(good)).toEqual(good)
    for (const bad of [null, {}, { ...good, base: 'main' }, { ...good, message: ' ' }, { ...good, files: [] }, { ...good, files: [{ path: 'a', mode: '120000', content: 'x' }] }]) {
      expect(() => parseCommit(bad)).toThrow('Malformed')
    }
  })
})
