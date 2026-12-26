'use client'

import { useEffect, useState } from 'react'
import { commitProblem, repoChanges, repoCommit, type Change, type Y } from '@nomad/sync'
import Dialog from './Dialog'
import { commitChanges, pull, type Repo } from './githubApi'

type Props = { doc: Y.Doc; repo: Repo; login: string }
type Open = { kind: 'commit'; changes: Change[]; base: string } | { kind: 'pull' } | null

const LETTER = { added: 'A', edited: 'M', renamed: 'R', deleted: 'D' } as const

/** The sidebar's GitHub section: how far the project is from GitHub, and the two ways to close the gap. */
export default function GitPanel({ doc, repo, login }: Props) {
  const [count, setCount] = useState(0)
  const [open, setOpen] = useState<Open>(null)
  const id = String(repo.id)

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    let alive = true
    // shortcut: rehashes every file after a pause in typing; cache hashes per file if big projects feel slow.
    const count = () => repoChanges(doc).then((c) => alive && setCount(c.length))
    const later = () => {
      clearTimeout(timer)
      timer = setTimeout(count, 600)
    }
    count()
    doc.on('update', later)
    return () => {
      alive = false
      clearTimeout(timer)
      doc.off('update', later)
    }
  }, [doc])

  const startCommit = async () => {
    const changes = await repoChanges(doc)
    if (changes.length) setOpen({ kind: 'commit', changes, base: repoCommit(doc)! })
    else setCount(0)
  }

  return (
    <section className="git" aria-label="GitHub">
      <div className="section-head">
        <span>GitHub<span className="count">{repo.branch}</span></span>
      </div>
      <p className="muted" data-testid="changes">{count === 0 ? 'No uncommitted changes' : `${count} uncommitted ${count === 1 ? 'change' : 'changes'}`}</p>
      <div className="git-actions">
        <button type="button" className="btn" disabled={count === 0} onClick={startCommit}>Commit</button>
        <button type="button" className="btn" onClick={() => setOpen({ kind: 'pull' })}>Pull</button>
      </div>
      {open?.kind === 'commit' && <CommitDialog {...open} doc={doc} repo={repo} login={login} id={id} onClose={() => setOpen(null)} />}
      {open?.kind === 'pull' && <PullDialog doc={doc} repo={repo} id={id} onClose={() => setOpen(null)} />}
    </section>
  )
}

function CommitDialog({ doc, repo, login, id, changes, base, onClose }: { doc: Y.Doc; repo: Repo; login: string; id: string; changes: Change[]; base: string; onClose: () => void }) {
  const [message, setMessage] = useState('')
  const [toNew, setToNew] = useState(false)
  const [branch, setBranch] = useState(`${login}/nomad-${new Date().toISOString().slice(0, 10)}`)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(() => commitProblem(doc, changes))
  const [done, setDone] = useState<string | null>(null)

  const submit = async () => {
    const problem = commitProblem(doc, changes)
    if (busy || problem) return setError(problem)
    setBusy(true)
    setError(null)
    try {
      setDone(await commitChanges(doc, id, base, changes, message, toNew ? branch.trim() : undefined))
    } catch (err) {
      setError((err as Error).message)
    }
    setBusy(false)
  }

  if (done) {
    return (
      <Dialog title="Committed" onClose={onClose}>
        <p className="dialog-text" role="alert">
          {toNew ? (
            <>Your changes are on <strong>{branch.trim()}</strong>. Once it’s merged into {repo.branch}, pull here to catch up. <a href={`${repo.url}/compare/${branch.trim().split('/').map(encodeURIComponent).join('/')}?expand=1`} target="_blank" rel="noreferrer">Open a pull request</a></>
          ) : (
            <>Your changes are on <strong>{repo.branch}</strong>. <a href={`${repo.url}/commit/${done}`} target="_blank" rel="noreferrer">See the commit on GitHub</a></>
          )}
        </p>
      </Dialog>
    )
  }
  return (
    <Dialog
      title={`Commit to ${repo.name}`}
      text="Includes everyone’s uncommitted changes in this project, under your GitHub account."
      submitLabel={busy ? 'Committing…' : 'Commit'}
      busy={busy}
      onSubmit={submit}
      onClose={onClose}
    >
      <ul className="changes">
        {changes.map((c) => (
          <li key={c.id}><span data-kind={c.kind} title={c.kind}>{LETTER[c.kind]}</span>{c.from ? `${c.from} → ${c.path}` : c.path}</li>
        ))}
      </ul>
      <label className="field">
        <span>Message</span>
        <input className="input" value={message} onChange={(e) => setMessage(e.target.value)} required pattern=".*\S.*" autoFocus autoComplete="off" />
      </label>
      <fieldset className="choice">
        <legend>Where</legend>
        <label><input type="radio" name="where" checked={!toNew} onChange={() => setToNew(false)} />Directly to {repo.branch}</label>
        <label><input type="radio" name="where" checked={toNew} onChange={() => setToNew(true)} />To a new branch</label>
      </fieldset>
      {toNew && (
        <label className="field">
          <span>Branch name</span>
          <input className="input mono" value={branch} onChange={(e) => setBranch(e.target.value)} required spellCheck={false} autoCapitalize="off" autoComplete="off" />
        </label>
      )}
      {error && <p className="field-error" role="alert">{error}</p>}
    </Dialog>
  )
}

function PullDialog({ doc, repo, id, onClose }: { doc: Y.Doc; repo: Repo; id: string; onClose: () => void }) {
  const [conflicts, setConflicts] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  const submit = async () => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const left = await pull(doc, id, new Set(conflicts))
      setConflicts(left)
      setDone(left.length === 0)
    } catch (err) {
      setError((err as Error).message)
    }
    setBusy(false)
  }

  if (done) return <Dialog title="Up to date" text={<>This project now has everything on <strong>{repo.branch}</strong>.</>} onClose={onClose} />
  const conflicted = conflicts.length > 0
  return (
    <Dialog
      title={conflicted ? 'Changed in both places' : `Pull from ${repo.branch}`}
      text={
        conflicted
          ? 'These files changed here and on GitHub. Continuing replaces the version here, for everyone. To keep both, cancel and commit to a new branch first.'
          : 'Brings in new commits from GitHub, for everyone in this project. Files changed only here stay as they are.'
      }
      submitLabel={busy ? 'Pulling…' : conflicted ? 'Replace with GitHub’s version' : 'Pull'}
      tone={conflicted ? 'danger' : 'primary'}
      busy={busy}
      onSubmit={submit}
      onClose={onClose}
    >
      {conflicted && <ul className="changes">{conflicts.map((p) => <li key={p}>{p}</li>)}</ul>}
      {error && <p className="field-error" role="alert">{error}</p>}
    </Dialog>
  )
}
