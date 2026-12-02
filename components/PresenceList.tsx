'use client'

import type { FileEntry, Peer } from '@nomad/sync'

type Props = { peers: Peer[]; files: FileEntry[]; onRename: () => void }

export default function PresenceList({ peers, files, onRename }: Props) {
  const pathOf = (id: string | null) => files.find((f) => f.id === id)?.path
  return (
    <section className="presence" aria-label="People in this project">
      <div className="sidebar-head">
        <span>Online · {peers.length}</span>
      </div>
      <ul>
        {peers.map((p) => (
          <li key={p.clientId} data-testid="peer">
            <span className="dot" style={{ background: p.color }} aria-hidden />
            {p.self ? (
              <button type="button" className="name" onClick={onRename} title="Change your name">
                {p.name} (you)
              </button>
            ) : (
              <span className="name">{p.name}</span>
            )}
            {pathOf(p.fileId) && <span className="where">{pathOf(p.fileId)}</span>}
          </li>
        ))}
      </ul>
    </section>
  )
}
