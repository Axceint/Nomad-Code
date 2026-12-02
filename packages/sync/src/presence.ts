import type { Awareness } from 'y-protocols/awareness'

export type User = { name: string; color: string }
export type Peer = User & { clientId: number; fileId: string | null; self: boolean }

export const PALETTE = ['#e06c75', '#e5c07b', '#98c379', '#56b6c2', '#61afef', '#c678dd', '#d19a66', '#be5046']
const FALLBACK_COLOR = '#8a909c'
const MAX_NAME = 40

export function randomUser(): User {
  const [n] = crypto.getRandomValues(new Uint32Array(1))
  return { name: `Guest ${1000 + (n % 9000)}`, color: PALETTE[n % PALETTE.length] }
}

/** Remote awareness is untrusted input: clamp the name and allow only #rrggbb colors (they end up in style attributes). */
export function cleanUser(raw: unknown): User {
  const u = (raw ?? {}) as Partial<User>
  const name = typeof u.name === 'string' && u.name.trim() ? u.name.trim().slice(0, MAX_NAME) : 'Anonymous'
  const color = typeof u.color === 'string' && /^#[0-9a-f]{6}$/i.test(u.color) ? u.color : FALLBACK_COLOR
  return { name, color }
}

/** Publish who we are. `colorLight` is what y-codemirror.next uses for remote selection highlights. */
export function setLocalUser(awareness: Awareness, user: User) {
  const clean = cleanUser(user)
  awareness.setLocalStateField('user', { ...clean, colorLight: clean.color + '33' })
}

/** Publish which file we have open, so others can see where everyone is. */
export function setLocalFile(awareness: Awareness, fileId: string | null) {
  awareness.setLocalStateField('file', fileId)
}

export function listPeers(awareness: Awareness): Peer[] {
  const peers: Peer[] = []
  awareness.getStates().forEach((state, clientId) => {
    const fileId = typeof state.file === 'string' ? state.file : null
    peers.push({ ...cleanUser(state.user), clientId, fileId, self: clientId === awareness.clientID })
  })
  // Self first, then stable by client id so the list doesn't jump around.
  return peers.sort((a, b) => Number(b.self) - Number(a.self) || a.clientId - b.clientId)
}
