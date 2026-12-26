import * as Y from 'yjs'

export type FileEntry = { id: string; path: string }

/**
 * A project is one Y.Doc. `files` maps a random file id to Y.Map { path: string, text: Y.Text }.
 * Keying by id (not path) means two users creating the same path offline get two files, never a
 * last-writer-wins overwrite of one user's content.
 */
export const filesOf = (doc: Y.Doc) => doc.getMap<Y.Map<unknown>>('files')

export function randomId(): string {
  // getRandomValues works in insecure (plain http LAN) contexts, unlike crypto.randomUUID.
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export function createFile(doc: Y.Doc, path: string, content = '', id = randomId()): string {
  doc.transact(() => {
    const entry = new Y.Map<unknown>()
    entry.set('path', path)
    entry.set('text', new Y.Text(content))
    filesOf(doc).set(id, entry)
  })
  return id
}

export const MAX_PATH = 200

/**
 * A path as typed by a user: segments trimmed, empty ones and leading or trailing slashes dropped.
 * Null when nothing usable is left, or it is too long or contains control characters.
 */
export function cleanPath(raw: string): string | null {
  const path = raw.split('/').map((s) => s.trim()).filter(Boolean).join('/')
  return path && path.length <= MAX_PATH && !/[\u0000-\u001f\u007f]/.test(path) ? path : null
}

/** Concurrent renames of one file resolve to the same single path everywhere (last writer wins). */
export function renameFile(doc: Y.Doc, id: string, path: string) {
  filesOf(doc).get(id)?.set('path', path)
}

/**
 * Removes the file for everyone, and lets Yjs garbage-collect its text. Edits someone makes to it
 * while offline are dropped when they reconnect, as there is no file left to put them in.
 */
export function deleteFile(doc: Y.Doc, id: string) {
  filesOf(doc).delete(id)
}

/** Calls `cb` when files are added, renamed or deleted, but not on every keystroke inside one. */
export function onFilesChange(doc: Y.Doc, cb: () => void): () => void {
  const files = filesOf(doc)
  const handler = (events: Array<Y.YEvent<any>>) => {
    if (events.some((e) => e.target instanceof Y.Map)) cb()
  }
  files.observeDeep(handler)
  return () => files.unobserveDeep(handler)
}

export function listFiles(doc: Y.Doc): FileEntry[] {
  const out: FileEntry[] = []
  filesOf(doc).forEach((entry, id) => out.push({ id, path: String(entry.get('path')) }))
  return out.sort((a, b) => a.path.localeCompare(b.path) || a.id.localeCompare(b.id))
}

export function fileText(doc: Y.Doc, id: string): Y.Text | undefined {
  return filesOf(doc).get(id)?.get('text') as Y.Text | undefined
}

const SEED_FILES: Array<[string, string, string]> = [
  ['seed-readme', 'README.md', '# Demo project\n\nOpen this page in several windows and type.\n'],
  ['seed-index', 'src/index.ts', "import { greet } from './greet'\n\nconsole.log(greet('world'))\n"],
  ['seed-greet', 'src/greet.ts', 'export function greet(name: string) {\n  return `Hello, ${name}!`\n}\n'],
]

let seed: Uint8Array | undefined
/**
 * Starter files as a Yjs update authored by the fixed client id 0. Every replica builds the
 * byte-identical update, so applying it everywhere is idempotent: no duplicate starter files.
 */
export function seedUpdate(): Uint8Array {
  if (!seed) {
    const doc = new Y.Doc()
    doc.clientID = 0
    for (const [id, path, content] of SEED_FILES) createFile(doc, path, content, id)
    seed = Y.encodeStateAsUpdate(doc)
  }
  return seed
}
