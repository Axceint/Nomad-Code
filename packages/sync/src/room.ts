// No imports: the relay loads this file directly, so the client and the server enforce the same rule.

/**
 * Project (room) names. They become URL paths, IndexedDB names and, on the relay, file names,
 * so they are restricted to a small safe alphabet and a length that fits every file system.
 */
export const ROOM_PATTERN = /^[A-Za-z0-9._-]{1,64}$/

export const isValidRoom = (room: string) => ROOM_PATTERN.test(room) && room !== '.' && room !== '..'

/**
 * Projects opened from GitHub are named after the repository's id, which survives renames. The relay
 * never serves these without an access token, and only people with write access to the repository get one.
 */
export const repoRoom = (id: number | string) => `gh-${id}`
export const repoIdOf = (room: string) => /^gh-(\d+)$/.exec(room)?.[1] ?? null

/**
 * Where the relay lives. `configured` is the build-time NEXT_PUBLIC_RELAY_URL, the only way to point
 * the app at another relay: a URL parameter would let a crafted link send a visitor's project anywhere.
 * Without it, assume the relay runs on port 1234 of the same host, with TLS when the page uses it
 * (browsers block plain ws:// from an https:// page).
 */
export function resolveRelayUrl(page: { protocol: string; hostname: string }, configured?: string): string {
  if (configured) return configured
  return `${page.protocol === 'https:' ? 'wss' : 'ws'}://${page.hostname}:1234`
}
