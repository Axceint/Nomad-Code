import * as Y from 'yjs'

export { Y }
export * from './project'
export * from './provider'
export * from './presence'
export * from './undo'

/** Apply every update `from` has that `to` lacks. */
export function syncInto(from: Y.Doc, to: Y.Doc): void {
  Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)))
}
