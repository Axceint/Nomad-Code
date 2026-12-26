import { describe, expect, it } from 'vitest'
import { Y, cleanPath, createFile, deleteFile, fileText, listFiles, onFilesChange, renameFile, seedUpdate, syncInto } from '../src/index'

function replica(id: number) {
  const d = new Y.Doc()
  d.clientID = id
  return d
}

describe('project file model', () => {
  it('seed applied on every replica yields one copy of each starter file', () => {
    const docs = [1, 2, 3, 4].map(replica)
    for (const d of docs) Y.applyUpdate(d, seedUpdate())
    for (const a of docs) for (const b of docs) if (a !== b) syncInto(a, b)
    for (const d of docs) {
      expect(listFiles(d).map((f) => f.path)).toEqual(['README.md', 'src/greet.ts', 'src/index.ts'])
    }
  })

  it('edits to seed text are not undone by re-applying the seed', () => {
    const a = replica(1)
    Y.applyUpdate(a, seedUpdate())
    const readme = fileText(a, 'seed-readme')!
    readme.delete(0, readme.length)
    readme.insert(0, 'mine')
    Y.applyUpdate(a, seedUpdate())
    expect(fileText(a, 'seed-readme')!.toString()).toBe('mine')
  })

  it('concurrent creation of the same path keeps both files and their content', () => {
    const a = replica(1)
    const b = replica(2)
    createFile(a, 'notes.txt', 'from A')
    createFile(b, 'notes.txt', 'from B')
    syncInto(a, b)
    syncInto(b, a)
    for (const d of [a, b]) {
      const files = listFiles(d)
      expect(files.map((f) => f.path)).toEqual(['notes.txt', 'notes.txt'])
      expect(files.map((f) => fileText(d, f.id)!.toString()).sort()).toEqual(['from A', 'from B'])
    }
  })

  it('a rename keeps the file id and its text; concurrent renames agree on one path', () => {
    const a = replica(1)
    const b = replica(2)
    const id = createFile(a, 'old.ts', 'body')
    syncInto(a, b)
    renameFile(a, id, 'from-a.ts')
    renameFile(b, id, 'from-b.ts')
    fileText(b, id)!.insert(0, 'edited ')
    syncInto(a, b)
    syncInto(b, a)
    expect(listFiles(a)).toEqual(listFiles(b))
    expect(listFiles(a)).toHaveLength(1)
    expect(['from-a.ts', 'from-b.ts']).toContain(listFiles(a)[0].path)
    expect(fileText(a, id)!.toString()).toBe('edited body')
  })

  it('a delete removes the file everywhere, and its text is garbage-collected', () => {
    const a = replica(1)
    const b = replica(2)
    const id = createFile(a, 'secret.env', 'TOKEN=' + 'x'.repeat(5000))
    syncInto(a, b)
    deleteFile(b, id)
    syncInto(b, a)
    for (const d of [a, b]) expect(listFiles(d)).toEqual([])
    expect(Y.encodeStateAsUpdate(a).length).toBeLessThan(200)
  })

  it('file listeners fire on create, rename and delete, not on typing', () => {
    const d = replica(1)
    let calls = 0
    const stop = onFilesChange(d, () => calls++)
    const id = createFile(d, 'a.ts')
    fileText(d, id)!.insert(0, 'typing')
    expect(calls).toBe(1)
    renameFile(d, id, 'b.ts')
    expect(calls).toBe(2)
    deleteFile(d, id)
    expect(calls).toBe(3)
    stop()
    createFile(d, 'c.ts')
    expect(calls).toBe(3)
  })

  it('cleanPath normalizes slashes and spaces and refuses unusable paths', () => {
    expect(cleanPath(' /src//app/ index.ts/ ')).toBe('src/app/index.ts')
    expect(cleanPath('README.md')).toBe('README.md')
    for (const bad of ['', '  ', '///', 'a\nb', 'x'.repeat(201)]) expect(cleanPath(bad)).toBeNull()
  })

  it('concurrent edits to different files stay in their own file', () => {
    const a = replica(1)
    const b = replica(2)
    Y.applyUpdate(a, seedUpdate())
    Y.applyUpdate(b, seedUpdate())
    fileText(a, 'seed-index')!.insert(0, '// A\n')
    fileText(b, 'seed-greet')!.insert(0, '// B\n')
    syncInto(a, b)
    syncInto(b, a)
    for (const d of [a, b]) {
      expect(fileText(d, 'seed-index')!.toString().startsWith('// A\n')).toBe(true)
      expect(fileText(d, 'seed-greet')!.toString().startsWith('// B\n')).toBe(true)
    }
  })
})
