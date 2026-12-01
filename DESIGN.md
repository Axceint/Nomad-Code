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

The editor is CodeMirror 6, bound to the selected file's `Y.Text` with `y-codemirror.next`. CodeMirror's own `history()` extension is deliberately left out: it records every change to the editor state, including remote ones, so Ctrl+Z would undo other people's typing. Undo goes through the Yjs `UndoManager` that the binding sets up, which tracks only local transactions.

The workspace component is loaded with `next/dynamic` and `ssr: false`. The `Y.Doc` and providers are created inside `useEffect`, so nothing touches `WebSocket` or IndexedDB during server rendering.

## Relay persistence

The relay (`server/`) uses y-websocket's server utilities. Each room has an append-only log on disk: every update is appended synchronously as it arrives, so a relay crash loses nothing the relay had received. The log is rewritten as a single snapshot when the room is loaded and when its last client disconnects. Filenames are the base64url-encoded room name, so a room name can't escape the data directory.

## Known limitations

- No rename or delete for files yet.
- The relay has no authentication: anyone who can reach it can read and write any room.
