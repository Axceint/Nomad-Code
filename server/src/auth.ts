import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * Access tokens: `<payload>.<signature>`, both base64url. The payload names one project and an
 * expiry; the signature is HMAC-SHA256 over the payload with the relay's secret. Whoever holds a
 * valid token can read and write that project until it expires, and nothing else. The relay keeps
 * no per-token state, so rotating the secret revokes every token at once.
 */

export const MIN_SECRET_LENGTH = 32
const MAX_TOKEN_LENGTH = 1024

const mac = (secret: string, data: string) => createHmac('sha256', secret).update(data).digest()

export function signToken(secret: string, room: string, ttlSeconds: number, now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ r: room, e: Math.floor(now / 1000) + ttlSeconds })).toString('base64url')
  return `${payload}.${mac(secret, payload).toString('base64url')}`
}

export type TokenCheck =
  | { ok: true; expiresAt: number }
  | { ok: false; reason: 'missing' | 'malformed' | 'signature' | 'room' | 'expired' }

export function verifyToken(secret: string, token: string | null | undefined, room: string, now = Date.now()): TokenCheck {
  if (!token) return { ok: false, reason: 'missing' }
  const parts = token.split('.')
  if (token.length > MAX_TOKEN_LENGTH || parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: 'malformed' }
  const [payload, signature] = parts

  const expected = mac(secret, payload)
  const given = Buffer.from(signature, 'base64url')
  // Constant-time compare, after the length check timingSafeEqual requires.
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: 'signature' }

  let claims: { r?: unknown; e?: unknown } | null
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString())
  } catch {
    return { ok: false, reason: 'malformed' }
  }
  if (!claims || typeof claims !== 'object') return { ok: false, reason: 'malformed' }
  if (typeof claims.r !== 'string' || typeof claims.e !== 'number') return { ok: false, reason: 'malformed' }
  if (claims.r !== room) return { ok: false, reason: 'room' }
  if (claims.e * 1000 <= now) return { ok: false, reason: 'expired' }
  return { ok: true, expiresAt: claims.e * 1000 }
}

/** Fails fast on a weak secret: a short one can be brute-forced offline from a single token. */
export function checkSecret(secret: string) {
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `RELAY_SECRET must be at least ${MIN_SECRET_LENGTH} characters. Generate one with: ` +
        `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`,
    )
  }
}
