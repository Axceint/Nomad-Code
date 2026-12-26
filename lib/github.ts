import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto'
import { MIN_SECRET_LENGTH } from '../server/src/auth.ts'
import type { Blob, RemoteTree } from '../packages/sync/src/repo.ts'

/**
 * Server side of the GitHub connection. There is no user table: the browser keeps an encrypted cookie
 * with the person's own GitHub token, and every request asks GitHub what that person may do.
 */

/** A repository is refused past these: the whole project is one document held in every client's memory. */
const MAX_FILES = 500
const MAX_FILE_BYTES = 512 * 1024
const MAX_TOTAL_BYTES = 4 * 1024 * 1024
export const MAX_BLOBS_PER_REQUEST = 50
const BINARY = /\.(png|jpe?g|gif|webp|avif|ico|bmp|pdf|zip|gz|tgz|7z|rar|jar|wasm|woff2?|ttf|otf|eot|mp[34]|mov|webm|ogg|wav|exe|dll|so|dylib|class|pyc)$/i

export type Config = { clientId: string; clientSecret: string; slug: string; secret: string; appUrl: string; web: string; api: string }

/** Null when the GitHub connection isn't set up; the app then works without it. */
export function config(env: Record<string, string | undefined> = process.env): Config | null {
  const { GITHUB_CLIENT_ID: clientId, GITHUB_CLIENT_SECRET: clientSecret, GITHUB_APP_SLUG: slug, RELAY_SECRET: secret } = env
  if (!clientId || !clientSecret || !slug) return null
  if (!secret || secret.length < MIN_SECRET_LENGTH) {
    console.error(`GitHub sign-in is off: RELAY_SECRET must be set to the relay's value, at least ${MIN_SECRET_LENGTH} characters.`)
    return null
  }
  const trim = (url: string) => url.replace(/\/+$/, '')
  return {
    clientId, clientSecret, slug, secret,
    appUrl: trim(env.APP_URL || 'http://localhost:3000'),
    // Overridden for GitHub Enterprise Server, and by the browser tests.
    web: trim(env.GITHUB_WEB_URL || 'https://github.com'),
    api: trim(env.GITHUB_API_URL || 'https://api.github.com'),
  }
}

/* Cookies */

const key = (secret: string) => Buffer.from(hkdfSync('sha256', secret, '', 'nomad-cookie', 32))

/** AES-256-GCM, so the browser can neither read nor alter what is inside. `name` ties it to one cookie. */
export function seal(secret: string, name: string, value: unknown, ttlSeconds: number, now = Date.now()): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key(secret), iv).setAAD(Buffer.from(name))
  const body = Buffer.concat([cipher.update(JSON.stringify({ v: value, e: now + ttlSeconds * 1000 })), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url')
}

export function unseal<T>(secret: string, name: string, sealed: string | undefined, now = Date.now()): T | null {
  try {
    const raw = Buffer.from(sealed ?? '', 'base64url')
    const decipher = createDecipheriv('aes-256-gcm', key(secret), raw.subarray(0, 12), { authTagLength: 16 })
    decipher.setAAD(Buffer.from(name)).setAuthTag(raw.subarray(12, 28))
    const { v, e } = JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString())
    return e > now ? v : null
  } catch {
    return null
  }
}

export const SESSION = 'nomad_session'
export const OAUTH = 'nomad_oauth'
export type Session = { token: string; login: string }
export type OAuthState = { state: string; verifier: string; next: string }

export const readCookie = (req: Request, name: string) =>
  req.headers.get('cookie')?.split(/;\s*/).find((c) => c.startsWith(name + '='))?.slice(name.length + 1)

/** Lax: sent when GitHub redirects back here, but not with another site's POST. */
export function cookie(cfg: Config, name: string, value: string, maxAge: number): string {
  return `${name}=${value}; Path=/api/github; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${cfg.appUrl.startsWith('https:') ? '; Secure' : ''}`
}

export const pkceChallenge = (verifier: string) => createHash('sha256').update(verifier).digest('base64url')

/* GitHub API */

export class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export async function gh(cfg: Config, token: string, path: string, init: { method?: string; body?: unknown; accept?: string } = {}): Promise<Response> {
  const res = await fetch(cfg.api + path, {
    method: init.method,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    headers: {
      Accept: init.accept ?? 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'nomad-code',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(30_000),
  })
  if (res.ok) return res
  const message = ((await res.json().catch(() => null)) as { message?: string } | null)?.message
  throw new HttpError(res.status, message ?? `GitHub answered ${res.status}`)
}

export type Repo = { id: number; name: string; branch: string; url: string }
type ApiRepo = { id: number; full_name: string; default_branch: string; html_url: string; pushed_at: string | null; archived?: boolean; permissions?: { push?: boolean } }
const toRepo = (r: ApiRepo): Repo => ({ id: r.id, name: r.full_name, branch: r.default_branch, url: r.html_url })

async function pages<T>(cfg: Config, token: string, path: string, field: string): Promise<T[]> {
  const out: T[] = []
  // shortcut: at most 1,000 per list; add a server-side search if anyone has more.
  for (let page = 1; page <= 10; page++) {
    const items = (await (await gh(cfg, token, `${path}?per_page=100&page=${page}`)).json())[field] as T[]
    out.push(...items)
    if (items.length < 100) break
  }
  return out
}

/** Repositories the app is installed on and this person can write to, most recently pushed first. */
export async function listRepos(cfg: Config, token: string): Promise<Repo[]> {
  const installations = await pages<{ id: number }>(cfg, token, '/user/installations', 'installations')
  const lists = await Promise.all(installations.map((i) => pages<ApiRepo>(cfg, token, `/user/installations/${i.id}/repositories`, 'repositories')))
  return lists
    .flat()
    .filter((r) => r.permissions?.push && !r.archived)
    .sort((a, b) => (b.pushed_at ?? '').localeCompare(a.pushed_at ?? ''))
    .map(toRepo)
}

/** The gate for everything about one repository: throws unless this person can write to it right now. */
export async function writableRepo(cfg: Config, token: string, id: string): Promise<Repo> {
  if (!/^\d{1,18}$/.test(id)) throw new HttpError(404, 'No such repository')
  const repo = (await (await gh(cfg, token, `/repositories/${id}`)).json()) as ApiRepo
  if (!repo.permissions?.push) throw new HttpError(403, `You need write access to ${repo.full_name}`)
  return toRepo(repo)
}

const refPath = (branch: string) => branch.split('/').map(encodeURIComponent).join('/')

export async function readTree(cfg: Config, token: string, repo: Repo): Promise<RemoteTree> {
  const api = `/repositories/${repo.id}/git`
  let head: { object: { sha: string } }
  try {
    head = await (await gh(cfg, token, `${api}/ref/heads/${refPath(repo.branch)}`)).json()
  } catch (err) {
    // An empty repository has no branch yet: 409, or 404 on some versions.
    if (err instanceof HttpError && (err.status === 409 || err.status === 404)) throw new HttpError(422, `${repo.name} is empty. Push a first commit to it, then open it here.`)
    throw err
  }
  const commit = head.object.sha
  const { tree, truncated } = (await (await gh(cfg, token, `${api}/trees/${commit}?recursive=1`)).json()) as {
    tree: Array<{ path: string; mode: string; type: string; sha: string; size?: number }>
    truncated: boolean
  }
  const out: RemoteTree = { commit, files: [], skipped: [] }
  let total = 0
  for (const { path, mode, type, sha, size = 0 } of tree) {
    if (type === 'tree') continue
    // Symlinks (120000) and submodules (160000) aren't text to edit.
    const editable = (mode === '100644' || mode === '100755') && size <= MAX_FILE_BYTES && path.length <= 200 && !/[\u0000-\u001f\u007f]/.test(path) && !BINARY.test(path)
    if (!editable) {
      out.skipped.push(path)
      continue
    }
    out.files.push({ path, sha, mode })
    total += size
  }
  if (truncated || out.files.length > MAX_FILES || total > MAX_TOTAL_BYTES) {
    throw new HttpError(422, `${repo.name} is too big to open here: the limit is ${MAX_FILES} text files and ${MAX_TOTAL_BYTES >> 20} MB.`)
  }
  return out
}

/** Text with \n line ends, or null for anything that wouldn't survive a round trip through the editor. */
export function decodeBlob(bytes: Uint8Array): Blob {
  if (bytes.includes(0)) return null
  let text: string
  try {
    // ignoreBOM keeps a byte-order mark in the text, so saving doesn't strip it.
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return null
  }
  if (!text.includes('\r')) return { text, crlf: false }
  // Mixed line ends would come back changed on every line, so leave such files alone.
  if (/(^|[^\r])\n|\r(?!\n)/.test(text)) return null
  return { text: text.replace(/\r\n/g, '\n'), crlf: true }
}

export async function readBlobs(cfg: Config, token: string, repo: Repo, shas: string[]): Promise<Record<string, Blob>> {
  const entries = await Promise.all(
    shas.map(async (sha) => {
      const res = await gh(cfg, token, `/repositories/${repo.id}/git/blobs/${sha}`, { accept: 'application/vnd.github.raw+json' })
      return [sha, decodeBlob(new Uint8Array(await res.arrayBuffer()))] as const
    }),
  )
  return Object.fromEntries(entries)
}

export type CommitRequest = {
  base: string
  message: string
  /** A new branch to create; absent means commit to the default branch. */
  newBranch?: string
  files: Array<{ path: string; mode: string; content: string | null }>
}

export function parseCommit(body: unknown): CommitRequest {
  const b = body as CommitRequest | null
  const ok =
    b && typeof b === 'object' &&
    typeof b.base === 'string' && /^[0-9a-f]{40,64}$/.test(b.base) &&
    typeof b.message === 'string' && b.message.trim() &&
    (b.newBranch === undefined || (typeof b.newBranch === 'string' && b.newBranch.trim())) &&
    Array.isArray(b.files) && b.files.length > 0 &&
    b.files.every((f) => f && typeof f.path === 'string' && f.path && (f.mode === '100644' || f.mode === '100755') && (f.content === null || typeof f.content === 'string'))
  if (!ok) throw new HttpError(400, 'Malformed commit')
  return b
}

/**
 * Commits on top of `base`, the commit the project was read from, never on whatever is there now:
 * if GitHub has moved on, the branch update is refused instead of undoing someone's push.
 */
export async function commit(cfg: Config, token: string, repo: Repo, req: CommitRequest): Promise<{ commit: string }> {
  const api = `/repositories/${repo.id}/git`
  const post = async (path: string, body: unknown, method = 'POST') => (await gh(cfg, token, api + path, { method, body })).json()
  const parent = (await (await gh(cfg, token, `${api}/commits/${req.base}`)).json()) as { tree: { sha: string } }
  const tree = await post('/trees', {
    base_tree: parent.tree.sha,
    tree: req.files.map(({ path, mode, content }) => ({ path, mode, type: 'blob', ...(content === null ? { sha: null } : { content }) })),
  })
  const made = await post('/commits', { message: req.message.trim(), tree: tree.sha, parents: [req.base] })
  if (req.newBranch) {
    await post('/refs', { ref: `refs/heads/${req.newBranch.trim()}`, sha: made.sha })
  } else {
    try {
      await post(`/refs/heads/${refPath(repo.branch)}`, { sha: made.sha, force: false }, 'PATCH')
    } catch (err) {
      if (err instanceof HttpError && /fast.?forward/i.test(err.message)) {
        throw new HttpError(409, `${repo.branch} has newer commits on GitHub. Pull them first, or commit to a new branch.`)
      }
      throw err
    }
  }
  return { commit: made.sha }
}

/* Route handlers */

type Handler = (ctx: { cfg: Config; session: Session; req: Request; id: string }) => Promise<unknown>

/** Wraps a JSON route: signed-in people only, with GitHub's refusals passed on as they are. */
export const signedIn = (handler: Handler) => async (req: Request, { params }: { params: Promise<{ id?: string } | undefined> }) => {
  const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } })
  const cfg = config()
  if (!cfg) return reply(404, { error: 'GitHub is not set up on this server' })
  const session = unseal<Session>(cfg.secret, SESSION, readCookie(req, SESSION))
  if (!session) return reply(401, { error: 'Sign in with GitHub first' })
  try {
    return reply(200, await handler({ cfg, session, req, id: (await params)?.id ?? '' }))
  } catch (err) {
    if (err instanceof HttpError) {
      // Revoked or expired on GitHub's side: the cookie is useless now.
      if (err.status === 401) return reply(401, { error: 'Sign in with GitHub again' }, { 'Set-Cookie': cookie(cfg, SESSION, '', 0) })
      return reply(err.status >= 500 ? 502 : err.status, { error: err.message })
    }
    console.error('github:', err)
    return reply(502, { error: 'Could not reach GitHub' })
  }
}

export async function jsonBody(req: Request): Promise<unknown> {
  if (Number(req.headers.get('content-length') ?? 0) > 2 * MAX_TOTAL_BYTES) throw new HttpError(413, 'That commit is too big')
  try {
    return await req.json()
  } catch {
    throw new HttpError(400, 'Malformed request')
  }
}
