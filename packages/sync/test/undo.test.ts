import { describe, expect, it } from 'vitest'
import { Y, createUndoManager, openProject, syncInto } from '../src/index'

/** A user with their own replica, origin and scoped undo manager. */
function user(clientID: number) {
  const doc = new Y.Doc()
  doc.clientID = clientID
  const text = doc.getText('t')
  const origin = { user: clientID }
  const um = createUndoManager(text, origin)
  const edit = (fn: (t: Y.Text) => void) => {
    doc.transact(() => fn(text), origin)
    um.stopCapturing() // each edit is its own undo step
  }
  return { doc, text, um, edit }
}
type User = ReturnType<typeof user>

function syncAll(...users: User[]) {
  for (const a of users) for (const b of users) if (a !== b) syncInto(a.doc, b.doc)
}

describe('per-user undo', () => {
  it('A inserts "foo", B inserts "bar" after it, A undoes: "foo" goes, "bar" stays', () => {
    const a = user(1)
    const b = user(2)
    a.edit((t) => t.insert(0, 'foo'))
    syncAll(a, b)
    b.edit((t) => t.insert(3, 'bar'))
    syncAll(a, b)
    expect(a.text.toString()).toBe('foobar')

    expect(a.um.undoStack).toHaveLength(1) // B's remote insert is not on A's stack
    a.um.undo()
    syncAll(a, b)
    expect(a.text.toString()).toBe('bar')
    expect(b.text.toString()).toBe('bar')
  })

  it('undo after a remote user deleted part of your text neither crashes nor resurrects it', () => {
    const a = user(1)
    const b = user(2)
    a.edit((t) => t.insert(0, 'hello world'))
    syncAll(a, b)
    b.edit((t) => t.delete(6, 5)) // B removes "world"
    syncAll(a, b)
    expect(a.text.toString()).toBe('hello ')

    expect(() => a.um.undo()).not.toThrow()
    syncAll(a, b)
    expect(a.text.toString()).toBe('')
    expect(b.text.toString()).toBe('')

    // Redo brings back only what A's undo removed; B's deletion of "world" still stands.
    a.um.redo()
    syncAll(a, b)
    expect(a.text.toString()).toBe('hello ')
    expect(b.text.toString()).toBe('hello ')
  })

  it('undo after a remote user replaced all of your text leaves their text alone', () => {
    const a = user(1)
    const b = user(2)
    a.edit((t) => t.insert(0, 'abc'))
    syncAll(a, b)
    b.edit((t) => {
      t.delete(0, 3)
      t.insert(0, 'xyz')
    })
    syncAll(a, b)

    expect(() => a.um.undo()).not.toThrow()
    syncAll(a, b)
    expect(a.text.toString()).toBe('xyz')
    expect(b.text.toString()).toBe('xyz')
  })

  it('undo removes only your characters when a remote user typed in the middle of them', () => {
    const a = user(1)
    const b = user(2)
    a.edit((t) => t.insert(0, 'aaaa'))
    syncAll(a, b)
    b.edit((t) => t.insert(2, 'BB'))
    syncAll(a, b)
    expect(a.text.toString()).toBe('aaBBaa')
    a.um.undo()
    syncAll(a, b)
    expect(b.text.toString()).toBe('BB')
  })

  it('undoing your own delete restores it even after remote edits around it', () => {
    const a = user(1)
    const b = user(2)
    b.edit((t) => t.insert(0, 'one two three'))
    syncAll(a, b)
    a.edit((t) => t.delete(4, 4)) // A removes "two "
    syncAll(a, b)
    b.edit((t) => t.insert(0, '> '))
    syncAll(a, b)
    a.um.undo()
    syncAll(a, b)
    expect(a.text.toString()).toBe('> one two three')
    expect(b.text.toString()).toBe('> one two three')
  })

  it('a default UndoManager would undo remote edits too (why trackedOrigins matters)', () => {
    const a = user(1)
    const b = user(2)
    const naive = new Y.UndoManager(a.text) // tracks origin null, which is what applyUpdate uses here
    b.edit((t) => t.insert(0, 'remote'))
    syncAll(a, b)
    expect(naive.undoStack.length).toBeGreaterThan(0)
    expect(a.um.undoStack).toHaveLength(0)
  })

  it('4 users editing and undoing concurrently at random still converge (200 seeds)', () => {
    for (let seed = 1; seed <= 200; seed++) {
      let s = seed
      const rand = (n: number) => {
        s = (Math.imul(s, 1103515245) + 12345) >>> 0
        return (s >>> 8) % n
      }
      const users = [1, 2, 3, 4].map(user)
      for (let round = 0; round < 6; round++) {
        for (const u of users) {
          for (let k = rand(4); k > 0; k--) {
            const len = u.text.length
            const r = rand(10)
            if (r < 5 || len === 0) u.edit((t) => t.insert(rand(len + 1), 'xyz'.slice(rand(3))))
            else if (r < 8) u.edit((t) => t.delete(rand(len), 1))
            else if (r < 9) u.um.undo()
            else u.um.redo()
          }
        }
        // Partial gossip between rounds.
        for (let k = rand(6); k > 0; k--) syncInto(users[rand(4)].doc, users[rand(4)].doc)
      }
      for (const u of users) while (u.um.undo()) {}
      syncAll(...users)
      const expected = users[0].text.toString()
      for (const u of users) expect(u.text.toString(), `seed ${seed}`).toBe(expected)
    }
  })
})

describe('openProject undo wiring', () => {
  it('tracks edits tagged with the project origin and ignores remote ones', () => {
    // Unreachable relay: this test only needs the doc, not a connection.
    const p = openProject({ url: 'ws://127.0.0.1:9', room: 'undo-wiring', persist: false, disableBc: true })
    try {
      const um = p.undoManagerFor('seed-readme')!
      expect(p.undoManagerFor('seed-readme')).toBe(um) // cached per file
      expect(p.undoManagerFor('no-such-file')).toBeUndefined()

      const readme = p.doc.getMap<Y.Map<unknown>>('files').get('seed-readme')!.get('text') as Y.Text
      const before = readme.toString()

      // A remote update arriving through the provider is not undoable here.
      const remote = new Y.Doc()
      Y.applyUpdate(remote, Y.encodeStateAsUpdate(p.doc))
      ;(remote.getMap<Y.Map<unknown>>('files').get('seed-readme')!.get('text') as Y.Text).insert(0, 'REMOTE ')
      Y.applyUpdate(p.doc, Y.encodeStateAsUpdate(remote, Y.encodeStateVector(p.doc)), p.provider)
      expect(um.undoStack).toHaveLength(0)

      p.doc.transact(() => readme.insert(readme.length, ' LOCAL'), p.origin)
      expect(um.undoStack).toHaveLength(1)
      um.undo()
      expect(readme.toString()).toBe('REMOTE ' + before)
    } finally {
      p.destroy()
    }
  })
})
