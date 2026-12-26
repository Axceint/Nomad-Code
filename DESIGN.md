# Design

Nomad Code has three parts: a Next.js front end, a framework-free sync layer in `packages/sync`, and a small relay in `server/`. The sync layer does the real work. The UI renders what it holds, and the relay only forwards and stores updates. I kept React out of the sync layer so I can test it directly and so the editor is a thin shell around it.

## Why CRDTs prevent lost characters

The classic way to lose characters in a collaborative editor is to describe edits by position. "Insert `x` at index 5" means something different once someone else has typed in front of index 5. Last-writer-wins on whole documents is worse still: one person's save replaces the other's. Operational transformation fixes the index problem by rewriting each operation against the ones it raced with. That needs a central server to agree on an order, and gets subtle once peers can be offline for a long time.

Yjs takes a different route. Every inserted character (in practice every run of characters) is an *item* with a globally unique id, `(clientId, clock)`. Each client counts its own clock up, so two clients can never mint the same id. An item doesn't record an index. It records the ids of the neighbors it was typed between, its *left origin* and *right origin*. A delete doesn't remove anything by position either: it marks specific item ids as deleted, and those items stay behind as tombstones.

That's enough to make lost characters impossible:

- **An insert is never overwritten.** Nothing in the protocol replaces an item. The only way a character disappears is an explicit delete of its id. A concurrent insert, even one made in the middle of a range someone else deleted, has a fresh id that isn't in anyone's delete set, so it survives. The two-replica test checks exactly this case: `abcdef`, A deletes `cd` while B inserts `XY` between `b` and `c`, and both end with `abXYef`.
- **Concurrent inserts at the same spot are ordered deterministically.** When two items share the same left origin, Yjs breaks the tie with a fixed rule based on their origins and client ids. Every replica applies the same rule to the same items and gets the same sequence, so both strings appear, and in the same order everywhere.
- **Merging doesn't depend on order or repetition.** Applying an update is commutative (any order gives the same result), associative (batching doesn't matter) and idempotent (receiving something twice is a no-op). Updates whose dependencies haven't arrived yet are held back until they have. That's why my relay can be a dumb pipe, why IndexedDB and the network can deliver state in either order, and why a reconnect storm can't corrupt anything.
- **Sync sends only what's missing.** Each replica summarizes what it has as a *state vector*, the highest clock seen per client. On reconnect the two sides swap state vectors and each sends the other exactly the items it lacks. Hours of offline work go out as a single update, however long the disconnection.

I didn't write a CRDT. All of the above is Yjs. My job was to wire it up so nothing outside Yjs reintroduces the problems it solves: no position-based edits from the editor (the CodeMirror binding turns editor changes into Yjs operations), no last-writer-wins where data lives (see file ids below), no lost updates in storage (see relay persistence and offline persistence), and no undo that touches other people's work.

The convergence tests check the guarantee rather than taking it on trust. `random-convergence.test.ts` runs 1,500 seeded scenarios. Each has 4–8 replicas making random concurrent inserts and deletes, with random partial one-way syncs between rounds, and every replica must end up identical. So must a fresh replica fed every update in reverse order. The hardening tests repeat this through the real relay, with crashes.

## Document model: one Y.Doc per project

A project is a single `Y.Doc`. It holds one top-level map:

```
files: Y.Map<fileId, Y.Map { path: string, text: Y.Text }>
```

Renaming sets `path` on the file's entry. Two concurrent renames of one file are a last-writer-wins race on that key, which is the right outcome: every replica ends with the same single file under one of the two names, and its text untouched. Deleting removes the entry, and Yjs garbage-collects the text, so a deleted file's content (a pasted secret, say) doesn't linger in the document. The flip side: edits someone makes to a file while offline are dropped if it was deleted in the meantime, as there's no file left to hold them. The app asks before deleting for that reason.

Paths typed into the app are normalized (`cleanPath`): segments trimmed, empty segments dropped, at most 200 characters, no control characters. Paths from other clients are only ever rendered as text. The UI listens to the files map with `observeDeep` but refreshes only for events on maps (create, rename, delete), not on the text events every keystroke produces.

I picked one doc per project over one doc per file for these reasons:

- **Atomic structure changes.** Creating a file and writing its first content happen in one transaction on one doc, so no replica ever sees a file entry without its text, or text with no entry.
- **One connection, one local store.** Each browser tab opens one WebSocket and one IndexedDB database per project, not one per file. Opening a project with dozens of files doesn't open dozens of sockets.
- **The file tree is shared state too.** The list of files is itself a CRDT, so a file created while offline shows up for everyone on reconnect, through the same sync path as text edits.

The cost is that a client loads the whole project, including files it never opens. For the source trees this editor targets, that's fine. Very large projects would want one subdoc per file, loaded lazily.

### Files are keyed by id, not path

A `Y.Map` resolves concurrent writes to the same key with last-writer-wins. If files were keyed by path, two users who created `notes.txt` while offline would end up with one file, and the other user's `Y.Text` would be dropped along with everything typed into it. Keying by a random id means both files survive. The tree shows both under the same name, and nothing is lost. `packages/sync/test/project.test.ts` covers this case.

### Starter files

New projects get a few starter files. If every client created them on first load, two clients joining an empty room at the same time would produce duplicates. Instead, the starter content is built once as a Yjs update authored by the fixed client id `0` with fixed file ids. Every client builds the byte-identical update and applies it at startup. Yjs identifies content by `(clientId, clock)`, so the second and later copies are no-ops. Applying the seed again after users have edited or deleted starter content doesn't bring the old content back.

## Editor and client-only loading

The editor is CodeMirror 6, bound to the selected file's `Y.Text` with `y-codemirror.next`. CodeMirror's own `history()` extension is deliberately left out: it records every change to the editor state, including remote ones, so Ctrl+Z would undo other people's typing. Undo goes through the scoped `UndoManager` described below.

The workspace component is loaded with `next/dynamic` and `ssr: false`. The `Y.Doc` and both providers are created inside `useEffect`, never at module scope, so nothing touches `WebSocket` or IndexedDB during server rendering.

## Undo scoping

Every Yjs transaction carries an `origin`. `Y.UndoManager` records a transaction only if its origin is in `trackedOrigins`, so who can undo what comes down to which origins each manager tracks:

- Each open project creates one origin object for the local user (`project.origin`). Programmatic local edits are tagged with it.
- The CodeMirror binding tags its transactions with its own config object and registers that as a tracked origin while the editor is mounted. It's created inside this browser tab, so it's local too.
- Remote updates are applied with the WebSocket provider as origin, and IndexedDB loads with the persistence object as origin. Neither is tracked, so they never land on the local undo stack.
- A default `Y.UndoManager` also tracks the `null` origin. That would pick up any update applied without an origin, so the per-user managers don't track it (`createUndoManager` in `packages/sync/src/undo.ts`).

Because undo works on item ids, not positions, it behaves well around other people's edits:

- Undoing an insert deletes exactly the items this user created, wherever they now sit and whatever others typed around or inside them.
- Undoing a delete re-inserts the deleted items at their original CRDT position.
- If another user already deleted some of my characters, undo doesn't bring them back, and redo restores only what my undo removed.

The tests in `packages/sync/test/undo.test.ts` pin these cases down, including a seeded run where four users edit, undo and redo concurrently and still converge. `e2e/undo.spec.ts` checks the same thing through Ctrl+Z in two real browsers.

There's one `UndoManager` per file, kept for the life of the project session, so switching files and back keeps that file's history. Consecutive keystrokes within 500 ms are grouped into one undo step (the `UndoManager` default).

## Presence

Names, colors, cursors and each user's open file travel over the Yjs awareness protocol. That state is ephemeral and never persisted. Everyone shares one awareness instance per project. A cursor is stored as a Yjs relative position, which points at an item id, and the editor draws a remote cursor only when that item belongs to the `Y.Text` it's showing, so cursors never leak into the wrong file. When a user switches files, the editor clears their cursor before unmounting.

Awareness state comes from other clients, so I treat it as untrusted input. Names are trimmed and capped at 40 characters. Colors must be `#rrggbb`, because they end up in style attributes, and anything else falls back to grey. `y-codemirror.next` copies a remote user's `color` and `colorLight` straight into the style attribute of their cursor, so cleaning only the presence list isn't enough: `cleanRemoteStates` rewrites every remote state in place as it arrives, in an awareness listener registered before the editor's, so the editor only ever reads cleaned values. As a second layer, the production Content-Security-Policy allows images only from the app itself, so injected CSS couldn't load anything from elsewhere.

## Offline persistence

Each browser keeps a full copy of the project in IndexedDB through `y-indexeddb`, in a database named `nomad:<room>`. Every local transaction is written there as it happens. When the page loads, the IndexedDB copy and the relay's state are both just Yjs updates, so they merge regardless of which arrives first. Edits made while offline are in IndexedDB, and on reconnect the WebSocket provider exchanges state vectors with the relay and sends only what the other side is missing.

The provider also listens for the browser's `offline` and `online` events and disconnects or reconnects immediately. Otherwise a socket can stay half-open for a long time after the network drops, and the UI would claim to be connected.

The workspace isn't shown until the IndexedDB copy has loaded, so nobody types into a view that's missing their own earlier offline edits.

`e2e/offline.spec.ts` covers the full flow: user A goes offline and edits while user B keeps editing; A reloads with the relay still unreachable (only IndexedDB can bring the edit back), edits again, then reconnects; both end with identical text containing every edit.

### Opening the app with no network

Offline editing only helps if the app itself opens offline. A hand-written service worker (`public/sw.js`) caches the app shell. It is registered from the workspace component after the editor has mounted, in production builds only: dev chunks change on every save, and in dev the code unregisters any worker left over from a production run.

- **Strategy:** network-first for same-origin GET requests. Online users always get the current build; the cache answers only when the network fails. Pages are cached by path, because every page is the same static shell and the project is chosen by the `?project=` query string.
- **Filling the cache:** on a first visit, everything loads before the worker controls the page, so none of it passes through the worker's fetch handler. Once the worker is active, the page sends it the list of same-origin URLs it loaded (from `performance.getEntriesByType('resource')`) and the worker caches them.
- **Evicting old builds:** the app is one screen, so the page loads all of its own build chunks before it reports. Any cached `/_next/static/` file not in its report belongs to an older build and is deleted then.
- **Scope:** only same-origin GET requests. The WebSocket and all project data are untouched. Data lives in IndexedDB, so a cold start offline loads the shell from the cache and the project from IndexedDB, then syncs when the network returns.
- **Failure handling:** a failed cache write never breaks a response, and a failed registration leaves the editor working as before, without the offline cold start.

`e2e/offline-shell.spec.ts` covers it: load online and type, wait for the worker to cache the shell, then cut the network entirely (the app server and the relay), reload, and check that the editor opens with the earlier text. It then types more, restores the network, and a second user sees everything.

## Relay persistence

The relay (`server/`) uses y-websocket's server utilities. Each room has an append-only log on disk: every update is appended synchronously as it arrives, so a relay crash loses nothing the relay had received. A record cut short by a crash mid-write is skipped on load, and everything before it is intact.

The log is rewritten as a single snapshot (`Y.encodeStateAsUpdate`) at three points:

- when the room is loaded;
- when its last client disconnects;
- whenever the bytes appended since the last snapshot exceed `max(COMPACT_AFTER_BYTES, snapshot size)` (1 MiB by default).

The second part of that bound keeps compaction cheap for large documents: an N-byte snapshot is rewritten only after at least N bytes of new log. The snapshot goes to a temp file that is then renamed over the log, so a crash mid-compaction leaves either the old log or the new snapshot. Filenames are the base64url-encoded room name, so a room name can't escape the data directory.

That name comes straight from the connection URL, so it is validated before anything touches the disk: 1–64 characters from `A-Z a-z 0-9 . _ -`, and not `.` or `..` (`packages/sync/src/room.ts`, shared by the app and the relay). Without the length limit, a name of a few hundred characters made the encoded file name too long for the file system, the write threw, and one connection took down the whole relay. Invalid names are refused with close code 1008. Connection setup is also wrapped, so a failure for one project (say its log can't be read) closes that connection and nothing else, and socket errors are handled instead of being left to crash the process. Malformed frames close only the connection that sent them; `server/test/hardening.test.ts` sends garbage and oversized names and checks the relay stays up and other clients are unaffected.

## Access control

The relay can require a signed token per project (`server/src/auth.ts`). A token is `<payload>.<signature>`: the payload names one project and an expiry, and the signature is an HMAC-SHA256 of the payload under the relay's secret. The relay verifies it with a constant-time comparison and keeps no state per token, so there is nothing to look up and nothing to leak.

- **Scope.** A token is valid for exactly one project name, so a link for one project can't open another. It expires, and the relay also cuts an open connection at expiry, so a long-lived tab can't outlive its link.
- **Checked first.** Authentication happens before the relay creates anything: a refused client gets no data, and no file or in-memory project is made for it.
- **Weak secrets are refused** at startup (under 32 characters). A short secret could be brute-forced offline from a single token.
- **Where the token travels.** In the link's fragment (`#token=`), which browsers don't send in HTTP requests, so it stays out of the app server's logs. The app stores it in `localStorage` per project and removes the fragment from the address bar. To the relay it goes as a second entry in the WebSocket handshake's `Sec-WebSocket-Protocol` header, next to the app's own protocol name `nomad`, which the relay echoes back. Browsers have no other way to set a header on a WebSocket, and unlike the URL, proxies don't log it by default. The relay still accepts `?token=` in the URL, for builds an offline cache may still be running and for simple tools.
- **Denial is final for that connection.** The relay closes with code 4401. A retry can't fix a missing or expired token, so the client (`openProject`) stops reconnecting instead of hammering the relay, and the app shows "access denied". Edits made meanwhile stay in IndexedDB and sync later, so denial never discards work.
- **Open mode is explicit.** With no `RELAY_SECRET` the relay runs open and prints a warning at startup. I kept it for local development; it is not safe anywhere else.

What this is not: there is no user identity. Anyone holding a link has the same access as everyone else with it, and names in the presence list are self-declared. There are no read-only links, and individual links can't be revoked (rotating the secret revokes all of them).

## Limits

Each limit closes only the offending connection and is configurable (see the README). They exist so one client can't exhaust the relay:

- **Message size** (`MAX_MESSAGE_BYTES`, default 8 MiB), enforced by the WebSocket library while the message is received, so an oversized message is never buffered whole. It has to exceed the largest legitimate sync, which is a client's whole offline backlog sent as one update.
- **Message rate**, a token bucket per connection (100 per second sustained, 300 burst). Typing, cursor movement and sync traffic stay well under it. A flood is cut off after the burst.
- **Connections**: 20 per address and 500 in total. Behind a proxy every client shares the proxy's address, so `TRUST_PROXY=1` makes the relay count by the last `X-Forwarded-For` entry, the one the proxy itself added. That setting trusts the header, so it must only be on when a proxy really is in front of the relay: otherwise a client could claim any address.
- **Open projects** (`MAX_ROOMS`, default 1,000). Each open project holds its document in memory. Projects already open keep working at the limit, and a project is freed when its last client leaves.
- **Project size** (`MAX_PROJECT_BYTES`, default 64 MiB, measured as the project's log on disk). Past it, a sync message that carries items the project doesn't have yet closes the connection with 4413. The check compares the update's per-client clock ranges (`Y.parseUpdateMeta`) with the document's state vector, so readers, reconnecting clients with nothing new, and pure deletions still get through: a full project can be read and trimmed. The client stops retrying, as for 4401, and keeps its edits locally. The log is at most about twice the document between compactions, so the effective cap on content is between half and all of the setting.

Each message passes these checks before any listener sees it: the relay wraps the socket's `emit`, so a message over a limit is dropped, not only answered with a close, and nothing after it is processed either. `server/test/auth.test.ts` checks each limit, and I confirmed each test fails when its guard is removed.

## Security headers

In production the app sends a Content-Security-Policy, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` and a `Permissions-Policy` that turns off camera, microphone and location (`next.config.ts`). The policy limits WebSocket connections to the relay, images to the app's own origin, and forbids framing. Scripts are `'self' 'unsafe-inline'`: Next.js inlines its bootstrap data, and nonces would make every page dynamic, losing the static shell the offline cache relies on. All user content reaches the page through React text nodes or CodeMirror, never as HTML.

## Size and memory over long sessions

Yjs garbage-collects deleted content: a run of deleted characters collapses into a tombstone range that records only its ids, not its text. A 10,000-edit session that ends with 1,000 characters snapshots to about 2 KB, against 11 KB with GC off. Four replicas with 10,000 concurrent edits each converge to a snapshot under 16 KB (`packages/sync/test/size.test.ts`). The snapshot a new client downloads therefore tracks the live text, not the edit history.

The remaining growth is in update logs, which store each keystroke as a separate update:

- **Relay:** handled by the size-triggered compaction above. In a room that never empties, 3,000 keystrokes produce over 50 KB of updates, but the log stays under 12 KB (`server/test/hardening.test.ts`).
- **IndexedDB:** `y-indexeddb` merges its stored updates into one once 500 have accumulated, so the local copy stays bounded too.

The hardening tests also cover two failure modes end to end through the real relay. Four clients make 400 edits each while disconnected, then reconnect. Five clients toggle their connections more than 50 times while editing, with the relay killed and restarted mid-storm. Each run is checked against a reference merge computed in memory without the relay: every client must match it exactly, and so must a client that joins afterwards from a relay restarted with nothing but its disk.

## Load testing and capacity

`npm run loadtest -- --clients=50 --rooms=1` runs the relay in-process and drives it with simulated users spread over worker threads. Each user types about four characters a second with a cursor update per keystroke. Delivery latency is measured by timing a probe value written by one client and observed by another. `npm run loadtest:matrix` runs a list of scenarios in separate processes, and `--profile` attributes the relay's CPU to areas.

The first run found a real bug. y-websocket sends every awareness change back to the server, including cursors it has just received, so each client uploaded N times its own cursor traffic. In a busy room that tripped the per-connection message limit and the relay disconnected honest users. `stopAwarenessEcho` skips changes that arrived from the socket, and a test covers it.

Results on one development machine, loopback, relay and simulated users sharing the CPU (relative figures, not a network benchmark):

| clients | rooms | delivery p50 / p95 / max | relay event loop busy | result |
|---|---|---|---|---|
| 10 | 1 | 4.7 / 15.8 / 25 ms | 7% | healthy |
| 25 | 1 | 11 / 27 / 47 ms | 17% | healthy |
| 50 | 1 | 45 / 111 / 170 ms | 57% | healthy (one repeat run saturated at 97% busy, so this is the edge) |
| 75 | 1 | saturated, converges 25 s after typing stops | ~100% | saturated |
| 100+ | 1 | did not converge within 300 s | | saturated |
| 400 | 100 | 312 of 400 joined in 60 s | 100% | broken on this machine |

The 400-client run is limited by the machine as much as the relay, since the simulated users compete for the same cores. Treat it as an upper bound on what this setup can test, not a measured capacity.

A profile of the relay at 75 clients in one room puts about 62% of its busy time in socket writes (`writev`), the fan-out of every update and cursor message to every peer. Yjs merging and encoding is about 5% and the on-disk log under 1%. Cost per room grows with the square of its active users, so one busy room is limited by one thread's write rate and many small rooms are limited by total connections.

Where to go next, in order of expected gain: coalesce updates and cursor messages per room per tick so a peer receives one write for several changes, throttle cursor updates to about 10 per second, and run several relay processes with rooms assigned by hashing the project name. Persistence is not the bottleneck.

## GitHub projects

A repository opens as the project `gh-<repository id>`; the id survives renames. There is no user table and no list of who may enter. The app's server asks GitHub, with the person's own token, whether they can write to that repository, and if so signs a one-hour relay token for that one project. The relay only checks the signature, as for any project. An open relay (no `RELAY_SECRET`) refuses `gh-` projects outright, because ids are guessable and code may be private.

It uses a GitHub App rather than an OAuth App: the token then reaches only the repositories the app was installed on, where an OAuth App would need the `repo` scope and with it every private repository. The token lives in an AES-GCM encrypted, HttpOnly, SameSite=Lax cookie limited to `/api/github`. The service worker never touches `/api/`.

Beside the files, the shared document records for each file the path, blob id, mode and line ends GitHub had, and the commit they came from. A file has changed when Git's hash of its current text differs from that blob id. Everyone computes this from the same document, so everyone sees the same list.

- **Import and pull are the same operation.** File ids come from the path, so two people importing at once converge on one copy.
- **A commit's parent is always the recorded commit,** never the branch's current one, and the branch only moves by fast-forward. A push made elsewhere is therefore refused, not reverted.
- **Pull merges by file, not by line.** A file changed on both sides is a conflict with one choice, GitHub's version. For a line-by-line merge, commit to a new branch and merge it on GitHub.
- **Line ends:** the editor counts a line end as one character, so files are held with `\n` and written back with `\r\n` where the repository had it. Files with mixed line ends are left out, since they would come back changed throughout.

## Known limitations

- **A GitHub project follows the default branch only.** There is no switching branches.
- **Commits carry one name.** Whoever presses Commit is the author, whoever typed the changes. Names in the presence list start as the GitHub login but can still be changed.
- **The relay address is a build-time setting.** There is no URL parameter for it, since a crafted link could point a visitor's project at someone else's server. The cost is one build per relay address.
- **Outside GitHub projects, access is link-based.** Anyone with a valid link has full read and write access. There are no accounts, no read-only links, and no revoking a single link (rotating the secret revokes all). Names in the presence list are self-declared, so anyone can claim any name.
- **The project size cap bounds each project, not the disk.** Someone with links to many projects, or anyone at all on an open relay, can still fill the disk one project at a time. Watch disk usage.
- **Limits are per relay process.** Counters are in memory, so running several relays would multiply every limit by the number of relays.
- **The first visit needs the network.** The app can only open offline after it has been loaded once online, because that's when the service worker caches it. In dev mode the worker is disabled.
- **A new deploy can show the old build once.** The shell cache is network-first, so online users always get the current build, but someone who opens the app offline gets whatever was cached last.
- **A narrow window for the last keystroke.** IndexedDB writes are asynchronous. Closing an offline tab within a few milliseconds of a keystroke can drop that keystroke from the local copy.
- **Undo history is in memory.** It survives switching files but not reloading the page. The edits themselves are persisted, only the ability to undo them is lost.
- **Two files can share a path.** Files are keyed by id, so two created offline with the same path both appear under that name; rename one. The app refuses to create a duplicate path itself, opening the existing file instead.
- **Deleting is final.** There's no trash, and offline edits to a file someone deleted are dropped on reconnect (see the document model).
- **The whole project loads at once,** including files nobody has open. Subdocs per file would fix that for very large projects.
- **Tombstones are never fully reclaimed.** GC drops deleted text but keeps compact id ranges, so a document's metadata grows slowly with its total edit history. It's small in practice (see above), but it doesn't shrink.
- **One relay process.** The relay keeps each open project in memory and writes to a local disk. Running several relay instances behind a load balancer would need a shared store and pub/sub between them.
