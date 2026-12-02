import * as Y from 'yjs'

/**
 * Undo scoped to one user. Only transactions whose origin is `origin` are recorded, so remote
 * updates (origin: the WebSocket provider), IndexedDB loads and un-tagged transactions (origin null,
 * which a default UndoManager would track) never land on this user's stack.
 */
export function createUndoManager(text: Y.Text, origin: object) {
  return new Y.UndoManager(text, { trackedOrigins: new Set([origin]) })
}
