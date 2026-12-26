import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

// Same CJS Yjs instance that y-websocket's server utilities use.
const require = createRequire(import.meta.url)
const Y = require('yjs') as typeof import('yjs')

/**
 * Append-only update log per document: [u32 length][update bytes]...
 * Every update is appended synchronously as it arrives, so a crash loses nothing that was acknowledged.
 * The log is compacted into a single snapshot when the doc is loaded, when the last client leaves, and
 * whenever the bytes appended since the last snapshot exceed max(compactAfterBytes, snapshot size).
 * The second bound keeps compaction amortized O(1) per byte for large documents.
 */
export function filePersistence(dir: string, { compactAfterBytes = 1 << 20 } = {}) {
  fs.mkdirSync(dir, { recursive: true })
  // base64url keeps arbitrary room names from escaping `dir`.
  const fileFor = (docName: string) => path.join(dir, Buffer.from(docName).toString('base64url') + '.ylog')
  // Bytes on disk per open document: the last snapshot plus everything appended since.
  const sizes = new Map<string, number>()

  const compact = (file: string, doc: import('yjs').Doc) => {
    const snapshot = Y.encodeStateAsUpdate(doc)
    const tmp = file + '.tmp'
    fs.writeFileSync(tmp, frame(snapshot))
    fs.renameSync(tmp, file) // atomic: a crash leaves either the old log or the new snapshot
    return snapshot.length + 4
  }

  return {
    bindState(docName: string, doc: import('yjs').Doc) {
      const file = fileFor(docName)
      for (const update of readLog(file)) Y.applyUpdate(doc, update)
      let snapshotBytes = compact(file, doc)
      let appended = 0
      sizes.set(docName, snapshotBytes)
      doc.on('update', (update: Uint8Array) => {
        fs.appendFileSync(file, frame(update))
        appended += 4 + update.length
        if (appended > Math.max(compactAfterBytes, snapshotBytes)) {
          snapshotBytes = compact(file, doc)
          appended = 0
        }
        sizes.set(docName, snapshotBytes + appended)
      })
    },
    async writeState(docName: string, doc: import('yjs').Doc) {
      // Called when the last client leaves, just before the document is dropped from memory.
      compact(fileFor(docName), doc)
      sizes.delete(docName)
    },
    /** Size on disk of an open document's log, which compaction keeps under about twice the document itself. */
    bytes: (docName: string) => sizes.get(docName) ?? 0,
  }
}

function frame(update: Uint8Array): Buffer {
  const out = Buffer.allocUnsafe(4 + update.length)
  out.writeUInt32LE(update.length, 0)
  out.set(update, 4)
  return out
}

export function readLog(file: string): Uint8Array[] {
  if (!fs.existsSync(file)) return []
  const buf = fs.readFileSync(file)
  const updates: Uint8Array[] = []
  let off = 0
  // A torn final record (crash mid-append) is skipped; everything before it is intact.
  while (off + 4 <= buf.length) {
    const len = buf.readUInt32LE(off)
    if (off + 4 + len > buf.length) break
    updates.push(buf.subarray(off + 4, off + 4 + len))
    off += 4 + len
  }
  return updates
}
