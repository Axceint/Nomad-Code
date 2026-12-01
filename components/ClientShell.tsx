'use client'

import dynamic from 'next/dynamic'

// Yjs, IndexedDB and WebSocket only exist in the browser: never render the workspace on the server.
const Workspace = dynamic(() => import('./Workspace'), {
  ssr: false,
  loading: () => <p className="loading">Loading editor…</p>,
})

export default function ClientShell() {
  return <Workspace />
}
