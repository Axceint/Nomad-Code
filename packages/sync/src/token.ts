// No imports: the relay loads this file directly.

/** Close codes the relay uses that the app reacts to (see CLOSE in server/src/index.ts). */
export const CLOSE_UNAUTHORIZED = 4401
export const CLOSE_PROJECT_FULL = 4413

/**
 * WebSocket subprotocol the app offers. The access token rides along as a second "protocol" entry,
 * in the Sec-WebSocket-Protocol header, so it stays out of URLs that proxies and servers log.
 */
export const PROTOCOL = 'nomad'
export const tokenProtocols = (token: string) => [PROTOCOL, token]
/** The token from a Sec-WebSocket-Protocol header: whichever entry isn't PROTOCOL. */
export const tokenFromProtocols = (header: string | undefined) =>
  header?.split(',').map((p) => p.trim()).find((p) => p && p !== PROTOCOL) ?? null

const TOKEN_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
const MAX_TOKEN_LENGTH = 1024

/** Reads `#token=...` from a link. Anything that doesn't look like a token is ignored, never trusted. */
export function tokenFromHash(hash: string): string | null {
  const t = new URLSearchParams(hash.replace(/^#/, '')).get('token')
  return t && t.length <= MAX_TOKEN_LENGTH && TOKEN_SHAPE.test(t) ? t : null
}
