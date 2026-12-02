# Design

## Document model: one Y.Doc per project

A project is a single `Y.Doc`. It holds one top-level map:

```
files: Y.Map<fileId, Y.Map { path: string, text: Y.Text }>
```

I picked one doc per project over one doc per file for these reasons:

- **Atomic structure changes.** Creating a file and writing its first content happen in one transaction on one doc, so no replica ever sees a file entry without its text, or text with no entry.
- **One connection, one local store.** Each browser tab opens one WebSocket and one IndexedDB database per project, not one per file. Opening a project with dozens of files doesn't open dozens of sockets.
- **The file tree is shared state too.** The list of files is itself a CRDT, so a file created while offline shows up for everyone on reconnect, through the same sync path as text edits.

The cost is that a client loads the whole project, including files it never opens. For the source trees this editor targets, that's fine. Very large projects would want one subdoc per file, loaded lazily.

### Files are keyed by id, not path

A `Y.Map` resolves concurrent writes to the same key with last-writer-wins. If files were keyed by path, two users who created `notes.txt` while offline would end up with one file, and the other user's `Y.Text` would be dropped along with everything typed into it. Keying by a random id means both files survive. The tree shows both under the same name, and nothing is lost. `packages/sync/test/project.test.ts` covers this case.

### Starter files

New projects get a few starter files. If every client created them on first load, two clients joining an empty room at the same time would produce duplicates. Instead, the starter content is built once as a Yjs update authored by the fixed client id `0` with fixed file ids. Every client builds the byte-identical update and applies it at startup. Yjs identifies content by `(clientId, clock)`, so the second and later copies are no-ops. Applying the seed again after users have edited or deleted starter content doesn't bring the old content back.

## Editor binding

The editor is CodeMirror 6, bound to the selected file's `Y.Text` with `y-codemirror.next`. CodeMirror's own `history()` extension is deliberately left out: it records every change to the editor state, including remote ones, so Ctrl+Z would undo other people's typing.

## Undo scoping

Every Yjs transaction carries an `origin`. `Y.UndoManager` records a transaction only if its origin is in `trackedOrigins`, so who can undo what comes down to which origins each manager tracks:

- Each open project creates one origin object for the local user (`project.origin`). Programmatic local edits are tagged with it.
- The CodeMirror binding tags its transactions with its own config object and registers that as a tracked origin while the editor is mounted. It's created inside this browser tab, so it's local too.
- Remote updates are applied with the WebSocket provider as origin, and IndexedDB loads with the persistence object as origin. Neither is tracked, so they never land on the local undo stack.
- A default `Y.UndoManager` also tracks the `null` origin. That would pick up any update applied without an origin, so the per-user managers don't track it (`createUndoManager` in `packages/sync/src/undo.ts`).

Undoing an insert deletes exactly the items this user created, wherever they now sit and whatever others typed around or inside them. Undoing a delete re-inserts the deleted items at their original CRDT position. If another user already deleted some of my characters, undo doesn't bring them back, and redo restores only what my undo removed. The undo tests in `packages/sync/test/undo.test.ts` pin these cases down, including a seeded run where four users edit, undo and redo concurrently and still converge.

There's one `UndoManager` per file, kept for the life of the project session, so switching files and back keeps that file's history. Consecutive keystrokes within 500 ms are grouped into one undo step (the `UndoManager` default).

The workspace component is loaded with `next/dynamic` and `ssr: false`. The `Y.Doc` and providers are created inside `useEffect`, so nothing touches `WebSocket` or IndexedDB during server rendering.

## Relay persistence

The relay (`server/`) uses y-websocket's server utilities. Each room has an append-only log on disk: every update is appended synchronously as it arrives, so a relay crash loses nothing the relay had received. The log is rewritten as a single snapshot (`Y.encodeStateAsUpdate`) when the room is loaded, when its last client disconnects, and whenever the bytes appended since the last snapshot exceed `max(COMPACT_AFTER_BYTES, snapshot size)` (1 MiB by default). The second bound keeps compaction cheap for large documents: an N-byte snapshot is rewritten only after at least N bytes of new log. The snapshot goes to a temp file that is then renamed over the log, so a crash mid-compaction leaves either the old log or the new snapshot. Filenames are the base64url-encoded room name, so a room name can't escape the data directory.

## Size and memory over long sessions

Yjs garbage-collects deleted content: a run of deleted characters collapses into a tombstone range that records only its ids, not its text. A 10,000-edit session that ends with 1,000 characters snapshots to about 2 KB, against 11 KB with GC off. Four replicas with 10,000 concurrent edits each converge to a snapshot under 16 KB (`packages/sync/test/size.test.ts`). The snapshot a new client downloads therefore tracks the live text, not the edit history.

The remaining growth is in update logs, which store each keystroke as a separate update:

- **Relay:** handled by the size-triggered compaction above. In a room that never empties, 3,000 keystrokes produce over 50 KB of updates, but the log stays under 12 KB (`server/test/hardening.test.ts`).
- **IndexedDB:** `y-indexeddb` merges its stored updates into one once 500 have accumulated, so the local copy stays bounded too.

The hardening tests also cover two failure modes end to end through the real relay. Four clients make 400 edits each while disconnected, then reconnect. Five clients toggle their connections more than 50 times while editing, with the relay killed and restarted mid-storm. Each run is checked against a reference merge computed in memory without the relay: every client must match it exactly, and so must a client that joins afterwards from a relay restarted with nothing but its disk.

## Offline persistence

Each browser keeps a full copy of the project in IndexedDB through `y-indexeddb`, in a database named `nomad:<room>`. Every local transaction is written there as it happens. When the page loads, the IndexedDB copy and the relay's state are both just Yjs updates, so they merge regardless of which arrives first. Edits made while offline are in IndexedDB, and on reconnect the WebSocket provider exchanges state vectors with the relay and sends only what the other side is missing.

The provider also listens for the browser's `offline` and `online` events and disconnects or reconnects immediately. Otherwise a socket can stay half-open for a long time after the network drops, and the UI would claim to be connected.

The workspace isn't shown until the IndexedDB copy has loaded, so nobody types into a view that's missing their own earlier offline edits.

`e2e/offline.spec.ts` covers the full flow: user A goes offline and edits while user B keeps editing; A reloads with the relay still unreachable (only IndexedDB can bring the edit back), edits again, then reconnects; both end with identical text containing every edit.

## Known limitations

- Loading the page while the machine is fully offline needs the app shell cached by a service worker, which isn't there yet. An already-open tab keeps working offline and a reload works as soon as the Next.js server is reachable, even if the relay isn't.
- IndexedDB writes are asynchronous. Closing the tab within a few milliseconds of a keystroke can drop that keystroke from the local copy if the tab is also offline.

- No rename or delete for files yet.
- The relay has no authentication: anyone who can reach it can read and write any room.
