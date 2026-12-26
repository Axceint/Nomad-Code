import type { Awareness } from 'y-protocols/awareness'

export type User = { name: string; color: string }
export type Peer = User & { clientId: number; fileId: string | null; self: boolean }

// Mid-tone colors: each holds white text at 4.5:1 (cursor name flags) and stays visible on light and dark editors.
export const PALETTE = ['#c4352d', '#b2560f', '#23804a', '#137485', '#2f5fc4', '#7a45c8', '#b23370', '#6b6a1f']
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

/**
 * Clean every remote state as it arrives. y-codemirror.next copies a remote user's `color` and
 * `colorLight` straight into style attributes when it draws their cursor, so unchecked values would let
 * anyone inject CSS into everyone's editor. Call before anything else listens to `awareness` (the editor
 * does, later): listeners run in order, so later ones only ever see cleaned states.
 */
export function cleanRemoteStates(awareness: Awareness) {
  awareness.on('change', ({ added, updated }: { added: number[]; updated: number[] }) => {
    for (const id of [...added, ...updated]) {
      const state = awareness.states.get(id)
      if (id === awareness.clientID || !state) continue
      const user = cleanUser(state.user)
      awareness.states.set(id, { ...state, user: { ...user, colorLight: user.color + '33' } })
    }
  })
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
