# Nomad Code

A collaborative code editor that runs in the browser and keeps working offline. Several people edit the same project live, each with their own cursor, name and color. Anyone can drop offline, keep typing, and have their work merge cleanly when they reconnect. Ctrl+Z undoes only your own changes, never someone else's.

Sync is built on [Yjs](https://yjs.dev), a CRDT library: no edit is ever overwritten or dropped, whatever order the updates arrive in. [DESIGN.md](DESIGN.md) explains how and lists the known limitations.

## How it fits together

```
browser ── Next.js app (app/, components/)
   │         └─ packages/sync   Y.Doc, file model, providers, undo, presence (no React)
   │              ├─ y-indexeddb   local copy for offline work and reloads
   │              └─ y-websocket ──────────────┐
   │                                           ▼
   └──────────────────────────────────  server/  relay: y-websocket server + on-disk log per project
```

| Path | What it is |
| --- | --- |
| `app/`, `components/` | Next.js App Router UI: file tree, CodeMirror 6 editor, presence list |
| `packages/sync/` | The sync layer. Framework-free, so it's tested directly with Vitest |
| `server/` | The relay. Rebroadcasts updates between clients and persists each project to disk |
| `e2e/` | Playwright tests that drive real browsers (offline, cold start, presence, undo) |

## Requirements

- Node.js 22.18 or newer. The relay runs its TypeScript directly with Node's built-in type stripping.
- npm 10
- Google Chrome, only for the Playwright tests

## Setup

```sh
npm install
```

## Running it

Start the relay and the app in two terminals:

```sh
npm run relay   # ws://localhost:1234, data in server/data/
npm run dev     # http://localhost:3000
```

Then open <http://localhost:3000>. The URL picks the project with `?project=<name>` (default `demo`). Names are 1–64 letters, digits, dots, dashes or underscores; anything else is refused. Every new project starts with the same few files.

### Relay settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `1234` | Port the relay listens on (all interfaces) |
| `DATA_DIR` | `server/data` | Where per-project logs are stored |
| `COMPACT_AFTER_BYTES` | `1048576` | Compact a project's log once this much has been appended (see DESIGN.md) |
| `RELAY_SECRET` | unset | Signing key for access tokens, at least 32 characters. **Unset means open: anyone who can reach the relay can read and write every project.** See [Access control](#access-control). |
| `MAX_MESSAGE_BYTES` | `8388608` | Largest single WebSocket message; a bigger one closes that connection |
| `MESSAGES_PER_SECOND` | `100` | Sustained messages per second per connection |
| `MESSAGE_BURST` | `300` | Extra messages allowed in a burst on top of the sustained rate |
| `MAX_CONNECTIONS_PER_IP` | `20` | Simultaneous connections from one address |
| `MAX_CONNECTIONS` | `500` | Simultaneous connections in total |
| `MAX_ROOMS` | `1000` | Projects held open at once; projects already open keep working |
| `TRUST_PROXY` | unset | Set to `1` behind one reverse proxy, so limits count the real client (last `X-Forwarded-For` entry) instead of the proxy |

Over a limit, the relay closes just that connection with code 4429 (1009 for an oversized message) and keeps serving everyone else.

### Access control

Without `RELAY_SECRET` the relay is open, which is fine on your own machine and nowhere else. With it set, a client needs a signed access link for each project. A link grants read and write access to that one project until it expires, and nothing else. There are no accounts.

Generate a secret once and start the relay with it:

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"   # prints a secret
RELAY_SECRET=<that secret> npm run relay
```

In PowerShell, set the variable first: `$env:RELAY_SECRET = "<that secret>"; npm run relay`.

Mint a link for a project (7 days by default, up to 365), and share it:

```sh
RELAY_SECRET=<that secret> APP_URL=https://edit.example.com npm run token -- my-team 30
# https://edit.example.com/?project=my-team#token=eyJy...
```

`APP_URL` is where the app is served (default `http://localhost:3000`). The token sits in the part of the link after `#`, which browsers never send to the app's server or its logs. The app saves it for that project, removes it from the address bar, and uses it on later visits. When it expires, the relay disconnects the client, the app shows "access denied: edits stay on this device" and stops retrying, and nothing typed is lost: it syncs once the person opens a fresh link.

To revoke every link at once, change `RELAY_SECRET` and restart the relay. There is no way to revoke a single link yet.

### App settings

By default the app connects to the relay on port 1234 of the same host: `ws://<hostname>:1234`, or `wss://<hostname>:1234` when the page is served over HTTPS. To use a different address, set `NEXT_PUBLIC_RELAY_URL` when you build the app. It's a build-time setting on purpose: there is no URL parameter for it, because a crafted link could then send a visitor's project to someone else's server.

```sh
NEXT_PUBLIC_RELAY_URL=wss://edit.example.com/relay npm run build
```

### Serving over HTTPS

Browsers refuse plain `ws://` connections from an HTTPS page, so a deployed app needs `wss://`. The relay itself speaks plain WebSocket. Put a reverse proxy that terminates TLS in front of both, and build the app with `NEXT_PUBLIC_RELAY_URL` pointing at the proxy. The proxy must forward WebSocket upgrades. Also note that service workers, and with them offline start, only work on HTTPS or `localhost`.

## Demo with four clients

Each client needs its own browser storage, because tabs in one browser profile share an identity and a local copy. Any of these gives you separate users on one machine:

- a normal window and a private window, in different browsers (Chrome, Edge, Firefox…)
- `http://localhost:3000` and `http://127.0.0.1:3000`, which count as two different sites to the browser
- other machines on the same network

For other machines, run a production build. The dev server refuses requests from origins it doesn't know.

```sh
npm run relay
npm run build
npm start          # serves on port 3000, all interfaces
```

On each machine, open `http://<your-ip>:3000/?project=demo` (add the `#token=...` part from `npm run token` if the relay has a secret). The app finds the relay at `<your-ip>:1234`, so port 1234 needs to be reachable too.

Things to try:

1. **Live editing.** Type in one window and watch the others. Remote cursors show the user's name and color, and the **Online** list in the sidebar shows who is in which file. Click your own name to rename yourself.
2. **Concurrent edits.** Type in the same line from two windows at once. Every character from both survives.
3. **Offline.** Load the app once while online. After that it opens with no network at all, because a service worker caches it (production builds only: `npm run build && npm start`). In one window, open DevTools → Network → set throttling to **Offline**. The status in the top right changes to `disconnected`. Keep typing there while others type too, then switch back to **No throttling**. Within a second or two everyone sees the merged text.
4. **Offline and reload.** Stop the relay (Ctrl+C), type in a window, and reload it. Your text is still there, loaded from IndexedDB. Start the relay again and it syncs.
5. **Per-user undo.** Type something, let someone else type next to it, then press Ctrl+Z. Only your text disappears, in every window. Ctrl+Y or Ctrl+Shift+Z redoes it.

## Load test

`npm run loadtest -- --clients=50 --rooms=1 [--rate=4 --seconds=20 --profile]` drives the relay with simulated typists and reports delivery latency, relay CPU and whether everyone converged. `npm run loadtest:matrix` runs several sizes. Results and what they mean are in DESIGN.md.

## Tests

```sh
npm test           # Vitest: sync layer and relay (about 5 s)
npm run test:e2e   # Playwright: offline, cold start, presence and undo in real Chrome
```

`npm test` covers:

- `packages/sync/test/convergence.test.ts`: two replicas, concurrent inserts and deletes at the same position
- `packages/sync/test/random-convergence.test.ts`: 1,500 seeded scenarios with 4–8 replicas making random concurrent edits, synced partially in random order; every replica must end identical. A failure prints its seed, so it can be replayed.
- `packages/sync/test/undo.test.ts`: per-user undo, including undo after another user deleted or replaced your text, and 200 seeded runs of four users editing, undoing and redoing at the same time
- `packages/sync/test/project.test.ts`, `presence.test.ts` and `size.test.ts`: the file model, presence, and document size after long sessions
- `server/test/relay.test.ts`: convergence through the relay, late joiners, crash recovery from the on-disk log, and compaction
- `server/test/hardening.test.ts`: four clients making 400 edits each offline, a reconnect storm with a relay crash in the middle, and log compaction in a busy room

`npm run test:e2e` starts its own relay on port 1240 and builds and serves a production copy of the app on port 3100, because the offline service worker only runs in production builds. The first run takes a minute longer for the build. The build writes to `.next/`, so stop `npm run dev` before running it. It uses your installed Chrome instead of downloading a browser. Each test opens two browser profiles and the tests run in parallel. On a machine short on memory, Chrome can fail with `Target crashed`; run `npm run test:e2e -- --workers=1` instead.
