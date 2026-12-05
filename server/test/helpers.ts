import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as Y from 'yjs'
import { WebsocketProvider } from 'y-websocket'

/** A relay running as a real child process on a random port, with its own temp data dir. */
export function relayProcess(env: Record<string, string> = {}) {
  const port = 20000 + Math.floor(Math.random() * 20000)
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nomad-relay-'))
  let child: ChildProcess | null = null

  return {
    url: `ws://127.0.0.1:${port}`,
    dataDir,
    logFile: (room: string) => path.join(dataDir, Buffer.from(room).toString('base64url') + '.ylog'),
    start() {
      const c = spawn(process.execPath, ['src/index.ts'], {
        cwd: path.resolve(__dirname, '..'),
        env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, ...env },
        stdio: ['ignore', 'pipe', 'inherit'],
      })
      child = c
      return new Promise<void>((resolve, reject) => {
        c.stdout!.on('data', (d) => String(d).includes('listening') && resolve())
        c.on('exit', (code) => reject(new Error(`relay exited ${code}`)))
      })
    },
    stop(signal: NodeJS.Signals = 'SIGTERM') {
      const c = child
      child = null
      if (!c) return Promise.resolve()
      return new Promise<void>((resolve) => {
        c.removeAllListeners('exit')
        c.once('exit', () => resolve())
        c.kill(signal)
      })
    },
    async dispose() {
      await this.stop()
      fs.rmSync(dataDir, { recursive: true, force: true })
    },
  }
}

/** Real y-websocket clients; `destroyAll` in afterEach. */
export function clients(url: string) {
  const providers: WebsocketProvider[] = []
  return {
    providers,
    open(room: string, params?: Record<string, string>) {
      const doc = new Y.Doc()
      // disableBc: same-process clients must talk through the relay, not BroadcastChannel.
      const provider = new WebsocketProvider(url, room, doc, { WebSocketPolyfill: WebSocket as any, disableBc: true, params })
      providers.push(provider)
      return { doc, provider, text: doc.getText('t') }
    },
    destroyAll() {
      while (providers.length) providers.pop()!.destroy()
    },
  }
}

export async function waitFor(cond: () => boolean, ms = 5000, what = 'condition') {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 20))
  }
}

export const synced = (p: WebsocketProvider) => waitFor(() => p.synced, 5000, 'sync')

export type SocketResult = { opened: boolean; code: number | null; reason: string; messages: number }

/** A bare socket: connects, optionally sends, and reports how it ended. `holdMs` is how long it stays open. */
export function rawSocket(baseUrl: string, path: string, send?: (ws: WebSocket) => void, holdMs = 400) {
  return new Promise<SocketResult>((resolve) => {
    const ws = new WebSocket(`${baseUrl}/${path}`)
    ws.binaryType = 'arraybuffer'
    const result: SocketResult = { opened: false, code: null, reason: '', messages: 0 }
    ws.onmessage = () => result.messages++
    ws.onopen = () => {
      result.opened = true
      send?.(ws)
      setTimeout(() => ws.close(), holdMs)
    }
    ws.onclose = (e) => resolve({ ...result, code: e.code, reason: e.reason })
    ws.onerror = () => {}
    setTimeout(() => resolve(result), 8000)
  })
}
