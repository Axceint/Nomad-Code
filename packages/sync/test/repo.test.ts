import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import {
  Y, blobSha, commitFiles, commitProblem, createFile, deleteFile, fileText, listFiles, markCommitted, missingBlobs,
  pullRepo, renameFile, repoChanges, repoCommit, replaceText, syncInto, type Blob, type RemoteTree,
} from '../src'

/** A GitHub commit made of `files`; a null is a file the editor can't open. */
async function remote(commit: string, files: Record<string, string | null>) {
  const tree: RemoteTree = { commit, files: [], skipped: [] }
  const blobs = new Map<string, Blob>()
  for (const [path, content] of Object.entries(files)) {
    if (content === null) {
      tree.skipped.push(path)
      continue
    }
    const sha = await blobSha(content)
    tree.files.push({ path, sha, mode: '100644' })
    blobs.set(sha, { text: content.replace(/\r\n/g, '\n'), crlf: content.includes('\r\n') })
  }
  return { tree, blobs }
}

async function imported(files: Record<string, string | null>) {
  const doc = new Y.Doc()
  const r = await remote('c1', files)
  expect(await pullRepo(doc, r.tree, r.blobs)).toEqual([])
  return doc
}

const idOf = (doc: Y.Doc, path: string) => listFiles(doc).find((f) => f.path === path)!.id
const read = (doc: Y.Doc) => Object.fromEntries(listFiles(doc).map((f) => [f.path, fileText(doc, f.id)!.toString()]))
const append = (doc: Y.Doc, path: string, s: string) => {
  const t = fileText(doc, idOf(doc, path))!
  t.insert(t.length, s)
}
const kinds = async (doc: Y.Doc) => (await repoChanges(doc)).map((c) => `${c.kind} ${c.path}`)

describe('GitHub projects', () => {
  it('hashes content the way Git does', async () => {
    const text = 'héllo 👋\n'
    expect(await blobSha(text)).toBe(execFileSync('git', ['hash-object', '--stdin'], { input: text }).toString().trim())
  })

  it('imports once: a fresh import has no changes, and two people importing at once get one copy', async () => {
    const files = { 'README.md': '# hi\n', 'src/a.ts': 'a\r\nb\r\n', 'logo.png': null }
    const a = await imported(files)
    const b = await imported(files)
    syncInto(a, b)
    syncInto(b, a)
    expect(read(a)).toEqual({ 'README.md': '# hi\n', 'src/a.ts': 'a\nb\n' })
    expect(read(b)).toEqual(read(a))
    expect(repoCommit(a)).toBe('c1')
    expect(await kinds(a)).toEqual([])
  })

  it('lists edits, new files, renames and deletes, and turns them into a commit', async () => {
    const doc = await imported({ 'a.txt': 'a\r\n', 'b.txt': 'b\n', 'c.txt': 'c\n', 'd.txt': 'd\n' })
    append(doc, 'a.txt', 'more\n')
    renameFile(doc, idOf(doc, 'b.txt'), 'c2.txt')
    deleteFile(doc, idOf(doc, 'c.txt'))
    renameFile(doc, idOf(doc, 'd.txt'), 'c.txt')
    createFile(doc, 'new.txt', 'n')
    const changes = await repoChanges(doc)
    expect(changes.map((c) => c.kind).sort()).toEqual(['added', 'deleted', 'edited', 'renamed', 'renamed'])
    expect(Object.fromEntries(commitFiles(changes).map((f) => [f.path, f.content]))).toEqual({
      'a.txt': 'a\r\nmore\r\n', // keeps the file's own line ends
      'b.txt': null,
      'c2.txt': 'b\n',
      'c.txt': 'd\n', // deleted and written again: only the write
      'd.txt': null,
      'new.txt': 'n',
    })
    append(doc, 'new.txt', '!') // typed while the commit was on its way
    markCommitted(doc, 'c2', changes)
    expect(repoCommit(doc)).toBe('c2')
    expect(await kinds(doc)).toEqual(['edited new.txt'])
  })

  it('refuses to commit two files with one path, or over a file it could not open', async () => {
    const doc = await imported({ 'logo.svgz': null, 'a.txt': 'a' })
    const extra = createFile(doc, 'a.txt', 'b')
    expect(commitProblem(doc, await repoChanges(doc))).toContain('Two files are named a.txt')
    renameFile(doc, extra, 'logo.svgz')
    expect(commitProblem(doc, await repoChanges(doc))).toContain('already exists on GitHub')
    renameFile(doc, extra, 'b.txt')
    expect(commitProblem(doc, await repoChanges(doc))).toBeNull()
  })

  it('pulls what changed on GitHub and keeps what changed only here', async () => {
    const doc = await imported({ 'both.txt': 'x\n', 'mine.txt': 'm\n', 'theirs.txt': 't\n', 'gone.txt': 'g\n', 'gone-edited.txt': 'g\n' })
    append(doc, 'mine.txt', 'local\n')
    append(doc, 'both.txt', 'same edit\n')
    append(doc, 'gone-edited.txt', 'local\n')
    const r = await remote('c2', { 'both.txt': 'x\nsame edit\n', 'mine.txt': 'm\n', 'theirs.txt': 't\nremote\n', 'fresh.txt': 'f\n' })
    expect(missingBlobs(doc, r.tree)).toHaveLength(3)
    expect(await pullRepo(doc, r.tree, r.blobs)).toEqual([])
    expect(read(doc)).toEqual({ 'both.txt': 'x\nsame edit\n', 'mine.txt': 'm\nlocal\n', 'theirs.txt': 't\nremote\n', 'fresh.txt': 'f\n', 'gone-edited.txt': 'g\nlocal\n' })
    expect(await kinds(doc)).toEqual(['added gone-edited.txt', 'edited mine.txt'])
  })

  it('a pull that conflicts changes nothing until each conflict is approved', async () => {
    const doc = await imported({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'c.txt': 'c\n' })
    append(doc, 'a.txt', 'local\n')
    deleteFile(doc, idOf(doc, 'c.txt'))
    const before = read(doc)
    const r = await remote('c2', { 'a.txt': 'a\nremote\n', 'b.txt': 'b2\n', 'c.txt': 'c2\n' })
    expect(await pullRepo(doc, r.tree, r.blobs)).toEqual(['a.txt', 'c.txt'])
    expect(await pullRepo(doc, r.tree, r.blobs, new Set(['a.txt']))).toEqual(['c.txt'])
    expect(read(doc)).toEqual(before)
    expect(repoCommit(doc)).toBe('c1')
    expect(await pullRepo(doc, r.tree, r.blobs, new Set(['a.txt', 'c.txt']))).toEqual([])
    expect(read(doc)).toEqual({ 'a.txt': 'a\nremote\n', 'b.txt': 'b2\n', 'c.txt': 'c2\n' })
    expect(await kinds(doc)).toEqual([])
  })

  it('refuses a pull whose content was not fetched, rather than treating the file as gone', async () => {
    const doc = await imported({ 'a.txt': 'a\n' })
    const r = await remote('c2', { 'a.txt': 'a2\n' })
    await expect(pullRepo(doc, r.tree, new Map())).rejects.toThrow('changed while pulling')
    expect(read(doc)).toEqual({ 'a.txt': 'a\n' })
  })

  it('keeps typing that lands while a pull is being worked out', async () => {
    const doc = await imported({ 'a.txt': 'a\n', 'b.txt': 'b\n' })
    const r = await remote('c2', { 'a.txt': 'a\n', 'b.txt': 'b2\n' })
    const pulling = pullRepo(doc, r.tree, r.blobs)
    append(doc, 'b.txt', 'typed\n')
    expect(await pulling).toEqual(['b.txt'])
    expect(read(doc)['b.txt']).toBe('b\ntyped\n')
  })

  it('replaces only the part of a text that differs, without splitting emoji', () => {
    for (const [from, to] of [['abcdef', 'abXYef'], ['👋', '👍'], ['a👋b', 'a👍b'], ['aaa', 'aa'], ['', 'x'], ['x', '']]) {
      const text = new Y.Doc().getText('t')
      text.insert(0, from)
      replaceText(text, to)
      expect(text.toString()).toBe(to)
    }
  })
})
