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
