/** Close codes the relay uses that the app reacts to (see CLOSE in server/src/index.ts). */
export const CLOSE_UNAUTHORIZED = 4401

const TOKEN_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
const MAX_TOKEN_LENGTH = 1024

/** Reads `#token=...` from a link. Anything that doesn't look like a token is ignored, never trusted. */
export function tokenFromHash(hash: string): string | null {
  const t = new URLSearchParams(hash.replace(/^#/, '')).get('token')
  return t && t.length <= MAX_TOKEN_LENGTH && TOKEN_SHAPE.test(t) ? t : null
}
