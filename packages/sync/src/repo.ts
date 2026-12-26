import * as Y from 'yjs'
import { createFile, deleteFile, fileText, filesOf, listFiles, randomId } from './project'

/**
 * A project opened from a GitHub repository. Its files are ordinary project files; beside them the
 * shared doc remembers what GitHub had when they were last read or committed, so every client
 * computes the same list of uncommitted changes.
 */
export type RemoteFile = { path: string; sha: string; mode: string }
export type RemoteTree = { commit: string; files: RemoteFile[]; skipped: string[] }
/** A file's text with \n line ends; `crlf` says GitHub has it with \r\n. Null: not editable text. */
export type Blob = { text: string; crlf: boolean } | null

type Base = RemoteFile & { crlf: boolean }

const metaOf = (doc: Y.Doc) => doc.getMap<unknown>('repo')
/** File id -> that file on GitHub at `repoCommit`. An entry whose file is gone is an uncommitted delete. */
const baseOf = (doc: Y.Doc) => doc.getMap<Base>('repoBase')

/** The commit the project is based on; undefined until the repository has been imported. */
export const repoCommit = (doc: Y.Doc) => metaOf(doc).get('commit') as string | undefined

const withLineEnds = (text: string, crlf: boolean) => (crlf ? text.replace(/\n/g, '\r\n') : text)

/** The id Git gives this content. Needs a secure context (https or localhost), as signing in does. */
export async function blobSha(content: string): Promise<string> {
  const body = new TextEncoder().encode(content)
  const head = new TextEncoder().encode(`blob ${body.length}\0`)
  const bytes = new Uint8Array(head.length + body.length)
  bytes.set(head)
  bytes.set(body, head.length)
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-1', bytes))
  return Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('')
}

export type Change = {
  kind: 'added' | 'edited' | 'renamed' | 'deleted'
  id: string
  path: string
  /** Where GitHub has it, when that differs from `path`. */
  from?: string
  mode: string
  sha: string
  crlf: boolean
  /** Exactly what to write to GitHub; null for a delete. */
  content: string | null
}

/** Everything that differs from GitHub. `skipped` files are never in it, so a commit leaves them alone. */
export async function repoChanges(doc: Y.Doc): Promise<Change[]> {
  if (!repoCommit(doc)) return []
  const base = baseOf(doc)
  // Read everything before the first await, so the result describes one moment.
  const files = listFiles(doc).map((f) => ({ ...f, base: base.get(f.id), text: fileText(doc, f.id)!.toString() }))
  const out: Change[] = []
  base.forEach((b, id) => {
    if (!filesOf(doc).has(id)) out.push({ ...b, kind: 'deleted', id, content: null })
  })
  await Promise.all(
    files.map(async ({ id, path, base: b, text }) => {
      const crlf = b?.crlf ?? false
      const content = withLineEnds(text, crlf)
      const sha = await blobSha(content)
      if (b && b.sha === sha && b.path === path) return
      const renamed = b && b.path !== path
      out.push({ kind: !b ? 'added' : renamed ? 'renamed' : 'edited', id, path, from: renamed ? b.path : undefined, mode: b?.mode ?? '100644', sha, crlf, content })
    }),
  )
  return out.sort((a, b) => a.path.localeCompare(b.path))
}

/** Why these changes can't be committed as they are, or null. */
export function commitProblem(doc: Y.Doc, changes: Change[]): string | null {
  const skipped = new Set((metaOf(doc).get('skipped') as string[] | undefined) ?? [])
  const count = new Map<string, number>()
  for (const { path } of listFiles(doc)) count.set(path, (count.get(path) ?? 0) + 1)
  for (const c of changes) {
    if (c.content === null) continue
    if (count.get(c.path)! > 1) return `Two files are named ${c.path}. Rename one first.`
    if (skipped.has(c.path)) return `${c.path} already exists on GitHub as a file this editor can’t open. Rename yours first.`
  }
  return null
}

/** The commit's file operations. A path that is both vacated and written again is only written. */
export function commitFiles(changes: Change[]): Array<{ path: string; mode: string; content: string | null }> {
  const writes = changes.filter((c) => c.content !== null).map(({ path, mode, content }) => ({ path, mode, content }))
  const written = new Set(writes.map((w) => w.path))
  const gone = changes.map((c) => (c.content === null ? c.path : c.from)).filter((p) => p !== undefined && !written.has(p)) as string[]
  return [...writes, ...gone.map((path) => ({ path, mode: '100644', content: null }))]
}

/** Records that `changes` are now on GitHub in `commit`. Edits made since they were computed stay uncommitted. */
export function markCommitted(doc: Y.Doc, commit: string, changes: Change[]) {
  doc.transact(() => {
    for (const { id, path, sha, mode, crlf, content } of changes) {
      if (content === null) baseOf(doc).delete(id)
      else baseOf(doc).set(id, { path, sha, mode, crlf })
    }
    metaOf(doc).set('commit', commit)
  })
}

/** The blobs `pullRepo` needs from GitHub to bring the project to `tree`. */
export function missingBlobs(doc: Y.Doc, tree: RemoteTree): string[] {
  const have = new Set<string>()
  baseOf(doc).forEach((b) => have.add(`${b.path}\0${b.sha}`))
  return [...new Set(tree.files.filter((f) => !have.has(`${f.path}\0${f.sha}`)).map((f) => f.sha))]
}

/**
 * Brings the project to `tree`, for the first import and for every later pull. Files nobody touched
 * here follow GitHub. A file changed on both sides is a conflict: unless its path is in `replace`,
 * nothing at all is applied and the conflicting paths are returned, so someone can decide first.
 * A changed file that GitHub deleted is kept, as a new file.
 */
export async function pullRepo(doc: Y.Doc, tree: RemoteTree, blobs: Map<string, Blob>, replace: ReadonlySet<string> = new Set()): Promise<string[]> {
  for (;;) {
    // Hashing is async, so note the text it was based on and start over if anyone typed meanwhile.
    const local = new Map<string, { path: string; text: string; sha: string }>()
    await Promise.all(
      listFiles(doc).map(async ({ id, path }) => {
        const text = fileText(doc, id)!.toString()
        local.set(id, { path, text, sha: await blobSha(withLineEnds(text, baseOf(doc).get(id)?.crlf ?? false)) })
      }),
    )
    const now = listFiles(doc)
    if (now.length !== local.size || now.some((f) => local.get(f.id)?.path !== f.path || local.get(f.id)?.text !== fileText(doc, f.id)!.toString())) continue

    const base = baseOf(doc)
    const idByBasePath = new Map<string, string>()
    base.forEach((b, id) => idByBasePath.set(b.path, id))
    const skipped = [...tree.skipped]
    const remotePaths = new Set<string>()
    const conflicts: string[] = []
    const apply: Array<() => void> = []

    for (const file of tree.files) {
      const id = idByBasePath.get(file.path)
      const old = id === undefined ? undefined : base.get(id)
      if (old?.sha === file.sha) {
        remotePaths.add(file.path)
        if (old.mode !== file.mode) apply.push(() => base.set(id!, { ...old, mode: file.mode }))
        continue
      }
      const blob = blobs.get(file.sha)
      // Not fetched, which is not the same as "not text": someone else pulled or committed since `missingBlobs`.
      if (blob === undefined) throw new Error('The project changed while pulling. Try again.')
      if (!blob) {
        skipped.push(file.path)
        continue
      }
      remotePaths.add(file.path)
      const next: Base = { path: file.path, sha: file.sha, mode: file.mode, crlf: blob.crlf }
      // A file created here under the same path is the same file as far as GitHub is concerned.
      const target = id ?? [...local].find(([fid, f]) => f.path === file.path && !base.has(fid))?.[0]
      const mine = target === undefined ? undefined : local.get(target)
      const untouched = old ? mine?.sha === old.sha : target === undefined
      if (!untouched && mine?.text !== blob.text && !replace.has(file.path)) {
        conflicts.push(file.path)
        continue
      }
      apply.push(() => {
        // The id comes from the path, so two people importing at the same moment make one file, not two.
        const free = filesOf(doc).has(`gh:${file.path}`) || base.has(`gh:${file.path}`) ? randomId() : `gh:${file.path}`
        const fileId = target ?? free
        if (mine) replaceText(fileText(doc, fileId)!, blob.text)
        else createFile(doc, file.path, blob.text, fileId)
        base.set(fileId, next)
      })
    }
    for (const [path, id] of idByBasePath) {
      if (remotePaths.has(path)) continue
      apply.push(() => {
        const mine = local.get(id)
        if (mine?.sha === base.get(id)!.sha && mine.path === path) deleteFile(doc, id)
        base.delete(id)
      })
    }
    if (conflicts.length) return conflicts.sort()
    doc.transact(() => {
      apply.forEach((f) => f())
      metaOf(doc).set('commit', tree.commit)
      metaOf(doc).set('skipped', skipped)
    })
    return []
  }
}

/** Rewrites only the part that differs, so carets elsewhere in the file stay where they are. */
export function replaceText(text: Y.Text, next: string) {
  const prev = text.toString()
  if (prev === next) return
  const max = Math.min(prev.length, next.length)
  let start = 0
  while (start < max && prev[start] === next[start]) start++
  let end = 0
  while (end < max - start && prev[prev.length - 1 - end] === next[next.length - 1 - end]) end++
  // Never cut a surrogate pair in half: Yjs would replace both halves with U+FFFD.
  if (start > 0 && /[\ud800-\udbff]/.test(prev[start - 1])) start--
  if (end > 0 && /[\udc00-\udfff]/.test(prev[prev.length - end])) end--
  text.doc!.transact(() => {
    text.delete(start, prev.length - start - end)
    text.insert(start, next.slice(start, next.length - end))
  })
}
