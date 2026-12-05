import type { WebsocketProvider } from 'y-websocket'

/**
 * y-websocket sends every awareness change back to the server, including cursors it just received from
 * other people. The server already has them, so each client ends up uploading everyone's cursor traffic:
 * a room of N people typing makes every client send N times its own awareness rate, which for a busy room
 * is both a pile of pointless work for the relay and enough to trip its per-connection message limit.
 * Changes applied from the socket are tagged with the provider as their origin; skip those.
 */
export function stopAwarenessEcho(provider: WebsocketProvider): void {
  const p = provider as unknown as {
    _awarenessUpdateHandler: (changes: unknown, origin: unknown) => void
    awareness: { off(e: string, f: unknown): void; on(e: string, f: unknown): void }
  }
  const original = p._awarenessUpdateHandler
  const filtered = (changes: unknown, origin: unknown) => {
    if (origin !== provider) original(changes, origin)
  }
  p.awareness.off('update', original)
  p.awareness.on('update', filtered)
  // destroy() unsubscribes whatever this field holds, so it must hold the handler that is subscribed now.
  p._awarenessUpdateHandler = filtered
}
