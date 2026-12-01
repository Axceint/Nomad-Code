import { describe, expect, it } from 'vitest'
import { Y, createFile, fileText, listFiles, seedUpdate, syncInto } from '../src/index'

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
