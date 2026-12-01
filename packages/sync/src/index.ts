import * as Y from 'yjs'

export { Y }

/** Apply every update `from` has that `to` lacks. */
export function syncInto(from: Y.Doc, to: Y.Doc): void {
  Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)))
}
