import * as Y from 'yjs'
import { stopAwarenessEcho } from './awareness-echo'
import { WebsocketProvider } from 'y-websocket'
import { IndexeddbPersistence } from 'y-indexeddb'
import { fileText, seedUpdate } from './project'
import { createUndoManager } from './undo'
import { cleanRemoteStates } from './presence'
import { repoIdOf } from './room'
import { CLOSE_PROJECT_FULL, CLOSE_UNAUTHORIZED, tokenProtocols } from './token'

export type OpenProjectOptions = {
  url: string
  room: string
  /** Node has a global WebSocket; tests pass it explicitly. */
  WebSocketPolyfill?: typeof WebSocket
  /** Same-origin tabs sync over BroadcastChannel by default; tests disable it to force the relay path. */
  disableBc?: boolean
  /** Access token for a relay that requires one; sent in the WebSocket subprotocol header, never in the URL. */
  token?: string
  /** Keep a local copy in IndexedDB so edits survive reloads and offline sessions. Browser only. */
  persist?: boolean
}

export function openProject({ url, room, token, WebSocketPolyfill, disableBc, persist = typeof indexedDB !== 'undefined' }: OpenProjectOptions) {
  const doc = new Y.Doc()
  // A repository brings its own files, and its relay token has to be fetched first: see `authorize`.
  const repo = repoIdOf(room) !== null
  if (!repo) Y.applyUpdate(doc, seedUpdate())
  // Load order doesn't matter for correctness: local and relay state are both CRDT updates and merge either way.
  const local = persist ? new IndexeddbPersistence(`nomad:${room}`, doc) : null
  const provider = new WebsocketProvider(url, room, doc, { WebSocketPolyfill, disableBc, connect: !repo, protocols: token ? tokenProtocols(token) : [] })
  stopAwarenessEcho(provider)
  cleanRemoteStates(provider.awareness)

  // A missing, wrong or expired token, or a full project, won't change by retrying: stop and keep
  // editing locally. `refused` says why; reloading the page (with a new link) tries again.
  let refused: 'unauthorized' | 'full' | null = null
  provider.on('connection-close', (e: CloseEvent | null) => {
    const reason = e?.code === CLOSE_UNAUTHORIZED ? 'unauthorized' : e?.code === CLOSE_PROJECT_FULL ? 'full' : null
    if (!reason) return
    refused = reason
    provider.disconnect()
  })

  // A socket can sit half-open for a long time after the network drops; follow the browser's own signal.
  const goOffline = () => provider.disconnect()
  // Without a token yet there is nothing to connect with.
  const goOnline = () => refused || (repo && !provider.protocols.length) || provider.connect()
  const win = typeof window !== 'undefined' ? window : null
  win?.addEventListener('offline', goOffline)
  win?.addEventListener('online', goOnline)

  // This user's edits are tagged with `origin`; undo managers track only that origin.
  const origin = { user: 'local' }
  // One manager per file, kept across file switches so each file's history survives reopening it.
  const undoManagers = new Map<string, Y.UndoManager>()

  return {
    doc,
    provider,
    origin,
    /** Why the relay turned this client away for good, if it did. Read it on the provider's 'status' event. */
    get refused() {
      return refused
    },
    /** Connects with a new access token, also after the relay refused the previous one. */
    authorize(token: string) {
      refused = null
      provider.protocols = tokenProtocols(token)
      provider.connect()
    },
    undoManagerFor(fileId: string): Y.UndoManager | undefined {
      let um = undoManagers.get(fileId)
      const text = fileText(doc, fileId)
      if (!um && text) undoManagers.set(fileId, (um = createUndoManager(text, origin)))
      return um
    },
    /** Resolves once the IndexedDB copy has been loaded into `doc` (immediately when not persisting). */
    whenLocalLoaded: local ? local.whenSynced.then(() => undefined) : Promise.resolve(),
    destroy() {
      win?.removeEventListener('offline', goOffline)
      win?.removeEventListener('online', goOnline)
      undoManagers.forEach((um) => um.destroy())
      provider.destroy()
      void local?.destroy()
      doc.destroy()
    },
  }
}
