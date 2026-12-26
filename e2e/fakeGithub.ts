// A stand-in for the parts of GitHub the app uses, so the browser tests need no account or network.
// Every repository id is its own copy of the same starting files, so tests don't disturb each other.
import { createHash } from 'node:crypto'
import http from 'node:http'

type Tree = Map<string, { mode: string; sha: string }>
type Repo = { commits: Map<string, { tree: string; parents: string[]; message: string; by: string }>; branches: Map<string, string> }

const sha1 = (s: string | Buffer) => createHash('sha1').update(s).digest('hex')
const blobs = new Map<string, Buffer>()
const trees = new Map<string, Tree>()
const repos = new Map<string, Repo>()
let n = 0

function blob(content: string | Buffer) {
  const body = Buffer.from(content)
  const sha = sha1(Buffer.concat([Buffer.from(`blob ${body.length}\0`), body]))
  blobs.set(sha, body)
  return sha
}
function addTree(tree: Tree) {
  const sha = sha1(JSON.stringify([...tree]) + n++)
  trees.set(sha, tree)
  return sha
}
function addCommit(repo: Repo, tree: string, parents: string[], message: string, by: string) {
  const sha = sha1(`commit ${n++}`)
  repo.commits.set(sha, { tree, parents, message, by })
  return sha
}
function repoOf(id: string): Repo {
  let repo = repos.get(id)
  if (!repo) {
    repo = { commits: new Map(), branches: new Map() }
    const file = (content: string | Buffer) => ({ mode: '100644', sha: blob(content) })
    const tree: Tree = new Map([
      ['README.md', file('# Orchard\n')],
      ['src/pick.ts', file("export const pick = () => 'apple'\n")],
      ['data.dat', file(Buffer.from([0, 1, 2, 3]))],
    ])
    repo.branches.set('main', addCommit(repo, addTree(tree), [], 'first', 'alice'))
    repos.set(id, repo)
  }
  return repo
}

// alice and bob can write; carol can only read.
const permissions = (user: string) => ({ push: user !== 'carol', pull: true })
const describe = (id: string, user: string) => ({
  id: Number(id), full_name: `orchard/basket-${id}`, default_branch: 'main', html_url: `http://localhost:1241/orchard/basket-${id}`,
  pushed_at: '2026-01-01T00:00:00Z', permissions: permissions(user),
})

http.createServer(async (req, res) => {
  const url = new URL(req.url!, 'http://localhost:1241')
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}
  const json = (status: number, value: unknown) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))

  if (url.pathname === '/') return res.end('fake github')
  if (url.pathname === '/login/oauth/authorize') {
    const q = url.searchParams
    const link = (user: string) => `<a href="${q.get('redirect_uri')}?code=${user}.${q.get('code_challenge')}&state=${q.get('state')}">${user}</a>`
    return res.writeHead(200, { 'Content-Type': 'text/html' }).end(['alice', 'bob', 'carol'].map(link).join(' '))
  }
  if (url.pathname === '/login/oauth/access_token') {
    const [user, challenge] = String(body.code).split('.')
    const ok = body.client_secret === 'e2e-client-secret' && createHash('sha256').update(String(body.code_verifier)).digest('base64url') === challenge
    return json(200, ok ? { access_token: `ghu_${user}`, expires_in: 28800 } : { error: 'bad_verification_code' })
  }
  // Test-only: a push from outside the app. /push/<repo id> { path: content }
  const push = /^\/push\/(\d+)$/.exec(url.pathname)
  if (push) {
    const repo = repoOf(push[1])
    const head = repo.branches.get('main')!
    const tree: Tree = new Map(trees.get(repo.commits.get(head)!.tree)!)
    for (const [path, content] of Object.entries(body)) tree.set(path, { mode: '100644', sha: blob(content as string) })
    repo.branches.set('main', addCommit(repo, addTree(tree), [head], 'outside', 'dave'))
    return json(200, {})
  }
  // Test-only: a branch's files and latest commit. /state/<repo id>/<branch>
  const state = /^\/state\/(\d+)\/(.+)$/.exec(url.pathname)
  if (state) {
    const repo = repoOf(state[1])
    const head = repo.branches.get(state[2])
    if (!head) return json(404, {})
    const { tree, message, by } = repo.commits.get(head)!
    return json(200, { message, by, files: Object.fromEntries([...trees.get(tree)!].map(([p, f]) => [p, blobs.get(f.sha)!.toString()])) })
  }

  const user = /^Bearer ghu_(\w+)$/.exec(req.headers.authorization ?? '')?.[1]
  if (!user) return json(401, { message: 'Bad credentials' })
  if (url.pathname === '/user') return json(200, { login: user })
  if (url.pathname === '/user/installations') return json(200, { installations: [{ id: 1 }] })
  if (url.pathname === '/user/installations/1/repositories') return json(200, { repositories: [describe('7', user), describe('8', user)] })

  const match = /^\/repositories\/(\d+)(?:\/git\/(.+))?$/.exec(url.pathname)
  if (!match) return json(404, { message: 'Not Found' })
  const [, id, git] = match
  if (!git) return json(200, describe(id, user))
  const repo = repoOf(id)
  const [kind, ...rest] = git.split('/')
  const arg = decodeURIComponent(rest.join('/'))
  if (req.method === 'GET') {
    if (kind === 'ref') return json(200, { object: { sha: repo.branches.get(arg.replace(/^heads\//, '')) } })
    if (kind === 'commits') return json(200, { tree: { sha: repo.commits.get(arg)!.tree } })
    if (kind === 'blobs') return res.end(blobs.get(arg))
    if (kind === 'trees') {
      const tree = [...trees.get(repo.commits.get(arg)!.tree)!]
      return json(200, { truncated: false, tree: tree.map(([path, f]) => ({ path, type: 'blob', size: blobs.get(f.sha)!.length, ...f })) })
    }
  }
  if (!permissions(user).push) return json(403, { message: 'Resource not accessible' })
  if (kind === 'trees') {
    const tree: Tree = new Map(trees.get(body.base_tree)!)
    for (const f of body.tree) {
      if (f.sha === null) tree.delete(f.path)
      else tree.set(f.path, { mode: f.mode, sha: blob(f.content) })
    }
    return json(201, { sha: addTree(tree) })
  }
  if (kind === 'commits') return json(201, { sha: addCommit(repo, body.tree, body.parents, body.message, user) })
  if (kind === 'refs' && req.method === 'PATCH') {
    const branch = arg.replace(/^heads\//, '')
    if (!repo.commits.get(body.sha)!.parents.includes(repo.branches.get(branch)!)) return json(422, { message: 'Update is not a fast forward' })
    repo.branches.set(branch, body.sha)
    return json(200, {})
  }
  if (kind === 'refs') {
    const branch = body.ref.replace(/^refs\/heads\//, '')
    if (repo.branches.has(branch)) return json(422, { message: 'Reference already exists' })
    repo.branches.set(branch, body.sha)
    return json(201, {})
  }
  json(404, { message: 'Not Found' })
}).listen(1241)
