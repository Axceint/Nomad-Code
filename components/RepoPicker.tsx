'use client'

import { useEffect, useState } from 'react'
import { ApiError, api, signInUrl, type Repo, type SessionInfo } from './githubApi'
import { FolderIcon, Mark } from './icons'

/** The start page when the server is connected to GitHub: sign in, then pick a repository. */
export default function RepoPicker({ session }: { session: SessionInfo }) {
  const [login, setLogin] = useState(session.login)
  const [repos, setRepos] = useState<Repo[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState('')
  const failed = new URLSearchParams(location.search).get('signin') === 'failed'

  useEffect(() => {
    if (!login) return
    api<Repo[]>('repos').then(setRepos, (err: ApiError) => (err.status === 401 ? setLogin(null) : setError(err.message)))
  }, [login])

  const signOut = async () => {
    await fetch('/api/github/logout', { method: 'POST' }).catch(() => {})
    location.assign('/')
  }

  if (!login) {
    return (
      <main className="notice">
        <title>Nomad Code</title>
        <div>
          <Mark size={36} />
          <h1>Edit a GitHub repository together</h1>
          <p>Everyone with write access to the repository works in the same files, live. Commit back to GitHub when you’re ready.</p>
          {failed && <p className="field-error" role="alert">Signing in didn’t work. Try again.</p>}
          <a className="btn btn-primary" href={signInUrl()}>Sign in with GitHub</a>
        </div>
      </main>
    )
  }

  const shown = repos?.filter((r) => r.name.toLowerCase().includes(filter.trim().toLowerCase())) ?? []
  return (
    <main className="picker">
      <title>Nomad Code</title>
      <header>
        <Mark size={24} />
        <h1>Open a repository</h1>
        <span className="who">{login}</span>
        <button type="button" className="btn btn-quiet" onClick={signOut}>Sign out</button>
      </header>
      {error && <p className="field-error" role="alert">{error}</p>}
      {!repos && !error && <p className="muted">Loading your repositories…</p>}
      {repos && repos.length > 0 && (
        <>
          <input className="input" type="search" placeholder="Filter" aria-label="Filter repositories" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <ul>
            {shown.map((r) => (
              <li key={r.id}><a href={`/?project=gh-${r.id}`}><FolderIcon />{r.name}</a></li>
            ))}
          </ul>
          {shown.length === 0 && <p className="muted">No repository matches “{filter}”.</p>}
        </>
      )}
      {repos?.length === 0 && <p className="muted">Nomad Code can’t see any repository you can write to yet.</p>}
      {session.installUrl && (
        <p className="muted">Missing one? <a href={session.installUrl}>Choose which repositories Nomad Code can use</a> on GitHub.</p>
      )}
    </main>
  )
}
