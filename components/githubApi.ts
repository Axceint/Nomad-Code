import {
  commitFiles, markCommitted, missingBlobs, pullRepo,
  type Blob, type Change, type RemoteTree, type Y,
} from '@nomad/sync'

/** Browser side of app/api/github. */
export type Repo = { id: number; name: string; branch: string; url: string }

export class ApiError extends Error {
  /** 0 when the server couldn't be reached at all. */
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export async function api<T>(path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(`/api/github/${path}`, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  } catch {
    throw new ApiError(0, 'You’re offline, or the server can’t be reached.')
  }
  const json = await res.json().catch(() => null)
  if (!res.ok) throw new ApiError(res.status, json?.error ?? `The server answered ${res.status}.`)
  return json as T
}

export type SessionInfo = { enabled: boolean; login: string | null; installUrl: string | null }
export type Opened = { repo: Repo; login: string; token: string }

export const signInUrl = (room = '') => `/api/github/login${room ? `?next=${room}` : ''}`

/** First import and later pulls alike. Resolves to the conflicting paths; empty means it was applied. */
export async function pull(doc: Y.Doc, id: string, replace?: ReadonlySet<string>): Promise<string[]> {
  const tree = await api<RemoteTree>(`repos/${id}/tree`)
  const shas = missingBlobs(doc, tree)
  const blobs = new Map<string, Blob>()
  for (let i = 0; i < shas.length; i += 50) {
    for (const [sha, blob] of Object.entries(await api<Record<string, Blob>>(`repos/${id}/blobs`, shas.slice(i, i + 50)))) blobs.set(sha, blob)
  }
  return pullRepo(doc, tree, blobs, replace)
}

export async function commitChanges(doc: Y.Doc, id: string, base: string, changes: Change[], message: string, newBranch?: string): Promise<string> {
  const { commit } = await api<{ commit: string }>(`repos/${id}/commit`, { base, message, newBranch, files: commitFiles(changes) })
  // On a new branch nothing moves here: the project keeps following the default branch.
  if (!newBranch) markCommitted(doc, commit, changes)
  return commit
}
