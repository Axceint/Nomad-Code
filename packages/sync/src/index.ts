import * as Y from 'yjs'

export { Y }
export * from './project'
export * from './provider'
export * from './awareness-echo'
export * from './presence'
export * from './undo'
export * from './room'
export * from './repo'
export * from './token'

/** Apply every update `from` has that `to` lacks. */
export function syncInto(from: Y.Doc, to: Y.Doc): void {
  Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)))
}
