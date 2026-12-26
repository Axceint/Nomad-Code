'use client'

import type { FileEntry, Peer } from '@nomad/sync'

/** Up to two initials from the name's words, skipping ones that don't start with a letter ("Guest 4821" → "G"). */
function initials(name: string) {
  const letters = name.split(/\s+/).filter((w) => /^\p{L}/u.test(w)).map((w) => w[0])
  return (letters.slice(0, 2).join('') || name[0] || '?').toUpperCase()
}

/** White or ink text, whichever reads better on the user's color. */
function textOn(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.3 ? '#18191b' : '#ffffff'
}

export function Avatar({ peer, className = '' }: { peer: Peer; className?: string }) {
  return (
    <span className={`avatar ${className}`} style={{ background: peer.color, color: textOn(peer.color) }} title={peer.name} aria-hidden>
      {initials(peer.name)}
    </span>
  )
}

type Props = { peers: Peer[]; files: FileEntry[]; onRename: () => void }

export default function PresenceList({ peers, files, onRename }: Props) {
  const pathOf = (id: string | null) => files.find((f) => f.id === id)?.path
  return (
    <section className="presence" aria-label="People in this project">
      <div className="section-head">
        <span>
          People here<span className="count">{peers.length}</span>
        </span>
      </div>
      <ul>
        {peers.map((p) => (
          <li key={p.clientId} className="peer" data-testid="peer">
            <Avatar peer={p} className="dot" />
            {p.self ? (
              <button type="button" className="name" onClick={onRename} title="Change your name and color">
                {p.name}
                <span className="you"> (you)</span>
              </button>
            ) : (
              <span className="name">{p.name}</span>
            )}
            <span className="where">{pathOf(p.fileId) ?? 'No file open'}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}
