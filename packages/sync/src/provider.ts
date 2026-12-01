import * as Y from 'yjs'
import { WebsocketProvider } from 'y-websocket'
import { seedUpdate } from './project'

export type OpenProjectOptions = {
  url: string
  room: string
  /** Node has a global WebSocket; tests pass it explicitly. */
  WebSocketPolyfill?: typeof WebSocket
  /** Same-origin tabs sync over BroadcastChannel by default; tests disable it to force the relay path. */
  disableBc?: boolean
}

export function openProject({ url, room, WebSocketPolyfill, disableBc }: OpenProjectOptions) {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, seedUpdate())
  const provider = new WebsocketProvider(url, room, doc, { WebSocketPolyfill, disableBc })
  return {
    doc,
    provider,
    destroy() {
      provider.destroy()
      doc.destroy()
    },
  }
}
