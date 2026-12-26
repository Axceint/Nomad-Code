'use client'

import { useEffect, useState } from 'react'
import {
  cleanUser, createFile, deleteFile, fileText, isValidRoom, listFiles, listPeers, onFilesChange, openProject,
  randomUser, renameFile, repoCommit, repoIdOf, resolveRelayUrl, setLocalFile, setLocalUser, tokenFromHash,
  type FileEntry, type Peer, type User,
} from '@nomad/sync'
import FileTree from './FileTree'
import Editor from './Editor'
import PresenceList, { Avatar } from './PresenceList'
import Dialog, { NameDialog, PathDialog, ShareDialog } from './Dialog'
import { LinkIcon, Mark, Menu, Pencil, Plus, Trash } from './icons'
import { registerOfflineShell } from './offlineShell'
import GitPanel from './GitPanel'
import RepoPicker from './RepoPicker'
import { ApiError, api, pull, signInUrl, type Opened, type Repo, type SessionInfo } from './githubApi'

type Project = ReturnType<typeof openProject>

const USER_KEY = 'nomad:user'

/** localStorage throws when the browser blocks storage; then nothing is remembered past this visit. */
function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {}
}

/** One identity per browser profile, reused across projects and reloads. */
function loadUser(): User {
  try {
    const saved = localStorage.getItem(USER_KEY)
    if (saved) return cleanUser(JSON.parse(saved))
  } catch {}
  const user = randomUser()
  remember(USER_KEY, JSON.stringify(user))
  return user
}

/**
 * The access token for a project: a `#token=` in the link wins and is remembered for next time. The
 * fragment is then removed from the address bar, so it isn't copied or screenshotted by accident.
 */
function loadToken(room: string): string | undefined {
  const key = `nomad:token:${room}`
  const fromLink = tokenFromHash(location.hash)
  if (fromLink) {
    remember(key, fromLink)
    history.replaceState(null, '', location.pathname + location.search)
    return fromLink
  }
  try {
    return localStorage.getItem(key) ?? undefined
  } catch {
    return undefined
  }
}

const LANGUAGES: Record<string, string> = {
  ts: 'TypeScript', tsx: 'TypeScript JSX', mts: 'TypeScript', cts: 'TypeScript',
  js: 'JavaScript', jsx: 'JavaScript JSX', mjs: 'JavaScript', cjs: 'JavaScript', json: 'JSON',
}
const languageOf = (path: string) => LANGUAGES[path.split('.').pop()!.toLowerCase()] ?? 'Plain text'

type Modal =
  | { kind: 'new' }
  | { kind: 'rename'; id: string; path: string }
  | { kind: 'delete'; id: string; path: string }
  | { kind: 'name' }
  | { kind: 'share' }

const REFUSED = {
  unauthorized: 'access denied: edits stay on this device',
  full: 'project is full: new edits stay on this device',
}

/** A project's link opens it. Without one, start from GitHub if the server is connected to it, else from the demo. */
export default function Start() {
  const [session, setSession] = useState<SessionInfo | null>(null)
  const named = new URLSearchParams(location.search).get('project')
  useEffect(() => {
    if (named) return
    const none = { enabled: false, login: null, installUrl: null }
    api<SessionInfo>('session').then(setSession, () => setSession(none))
  }, [named])
  if (named || session?.enabled === false) return <Workspace />
  return session ? <RepoPicker session={session} /> : <p className="center-note" style={{ height: '100dvh' }}>Loading…</p>
}

/** The repository's name and branch, remembered so a project opened offline still shows them. */
const repoKey = (room: string) => `nomad:repo:${room}`
type Linked = { repo: Repo; login: string }

const DENIED = {
  signin: 'signed out: edits stay on this device',
  forbidden: 'no access: edits stay on this device',
}

function Workspace() {
  const [project, setProject] = useState<Project | null>(null)
  const [room, setRoom] = useState('')
  const [token, setToken] = useState<string>()
  const [files, setFiles] = useState<FileEntry[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [status, setStatus] = useState('connecting')
  const [peers, setPeers] = useState<Peer[]>([])
  const [badRoom, setBadRoom] = useState<string | null>(null)
  const [refused, setRefused] = useState<Project['refused']>(null)
  const [modal, setModal] = useState<Modal | null>(null)
  const [navOpen, setNavOpen] = useState(false)
  const [linked, setLinked] = useState<Linked | null>(null)
  const [denied, setDenied] = useState<{ why: keyof typeof DENIED; message: string } | null>(null)
  const [imported, setImported] = useState(false)
  const [importError, setImportError] = useState<string | null>(null)

  useEffect(() => {
    const room = new URLSearchParams(location.search).get('project') || 'demo'
    if (!isValidRoom(room)) return setBadRoom(room)
    const url = resolveRelayUrl(location, process.env.NEXT_PUBLIC_RELAY_URL)
    const repoId = repoIdOf(room)
    const tok = repoId ? undefined : loadToken(room)
    const p = openProject({ url, room, token: tok })
    let alive = true
    let worked = false
    let greeted = false
    let retry: ReturnType<typeof setTimeout>

    const authorize = async () => {
      try {
        const { token, ...link } = await api<Opened>(`repos/${repoId}`)
        if (!alive) return
        remember(repoKey(room), JSON.stringify(link))
        setLinked(link)
        setDenied(null)
        setRefused(null)
        // Once per visit: this also runs on every renewal, which must not undo a name picked since.
        if (!greeted) setLocalUser(p.provider.awareness, { ...loadUser(), name: link.login })
        greeted = true
        p.authorize(token)
      } catch (err) {
        if (!alive) return
        const { status, message } = err as ApiError
        if (status === 401) setDenied({ why: 'signin', message })
        else if (status === 403 || status === 404) setDenied({ why: 'forbidden', message })
        else {
          setStatus('disconnected')
          retry = setTimeout(authorize, 5000)
        }
      }
    }
    // Only once the relay's copy has arrived is it known whether anyone imported the repository before.
    const onSync = (done: boolean) => {
      if (!done || !repoId) return
      worked = true
      if (repoCommit(p.doc)) return
      setImportError(null)
      pull(p.doc, repoId).catch((err: Error) => alive && setImportError(err.message))
    }
    const refresh = () => {
      setFiles(listFiles(p.doc))
      setImported(!!repoCommit(p.doc))
    }
    const onStatus = (e: { status: string }) => setStatus(e.status)
    const awareness = p.provider.awareness
    const onPresence = () => setPeers(listPeers(awareness))
    const stopFiles = onFilesChange(p.doc, refresh)
    p.provider.on('status', onStatus)
    const onClose = () => {
      // Access to a repository is granted an hour at a time; ask again before calling it a refusal.
      if (repoId && p.refused === 'unauthorized' && worked) {
        worked = false
        void authorize()
      } else setRefused(p.refused)
    }
    p.provider.on('connection-close', onClose)
    awareness.on('change', onPresence)
    setLocalUser(awareness, loadUser())
    p.provider.on('sync', onSync)
    if (repoId) {
      try {
        setLinked(JSON.parse(localStorage.getItem(repoKey(room)) ?? 'null'))
      } catch {}
      void authorize()
    }
    onPresence()
    setRoom(room)
    setToken(tok)
    // Show the editor only once local edits from earlier sessions are loaded, so nobody types onto a stale view.
    p.whenLocalLoaded.then(() => {
      if (!alive) return
      refresh()
      setProject(p)
    })
    registerOfflineShell()
    return () => {
      alive = false
      clearTimeout(retry)
      p.provider.off('sync', onSync)
      stopFiles()
      p.provider.off('status', onStatus)
      p.provider.off('connection-close', onClose)
      awareness.off('change', onPresence)
      p.destroy()
    }
  }, [])

  const current = files.find((f) => f.id === selected) ?? files[0]
  useEffect(() => {
    if (project) setLocalFile(project.provider.awareness, current?.id ?? null)
  }, [project, current?.id])

  if (badRoom !== null) {
    return (
      <main className="notice">
        <div role="alert">
          <h1>That project name won’t work</h1>
          <p>“{badRoom.slice(0, 40)}” isn’t a valid project name. Use 1–64 letters, digits, dots, dashes or underscores, for example <code>?project=my-team</code>.</p>
        </div>
      </main>
    )
  }
  if (!project) return <p className="center-note" style={{ height: '100dvh' }}>Opening project…</p>

  const isRepo = repoIdOf(room) !== null
  // With a local copy to work on, stay in the editor and say so in the top bar instead.
  if (denied && !imported) {
    return (
      <main className="notice">
        <div role="alert">
          {denied.why === 'signin' ? (
            <>
              <h1>Sign in to open this repository</h1>
              <p>It’s shared with people who can write to it on GitHub.</p>
              <a className="btn btn-primary" href={signInUrl(room)}>Sign in with GitHub</a>
            </>
          ) : (
            <>
              <h1>You can’t open this repository</h1>
              <p>Ask its owner for write access. GitHub says: {denied.message}</p>
              <a className="btn" href="/">Choose another repository</a>
            </>
          )}
        </div>
      </main>
    )
  }

  const text = current && fileText(project.doc, current.id)
  const undoManager = current && project.undoManagerFor(current.id)
  const self = peers.find((p) => p.self)
  const close = () => setModal(null)
  const select = (id: string) => (setSelected(id), setNavOpen(false))
  const shareLink = `${location.origin}${location.pathname}?project=${room}${token && !isRepo ? `#token=${token}` : ''}`

  const newFile = (path: string) => {
    // Opening the existing file beats a second file with the same name.
    select(files.find((f) => f.path === path)?.id ?? createFile(project.doc, path))
    close()
  }

  const saveUser = (raw: User) => {
    const user = cleanUser(raw)
    remember(USER_KEY, JSON.stringify(user))
    setLocalUser(project.provider.awareness, user)
    close()
  }

  const dir = current ? current.path.slice(0, current.path.lastIndexOf('/') + 1) : ''

  return (
    <div className="app" data-nav={navOpen ? 'open' : 'closed'}>
      <title>{`${linked?.repo.name ?? room} · Nomad Code`}</title>
      <header className="topbar">
        <button type="button" className="icon-btn nav-toggle" aria-label="Files and people" aria-expanded={navOpen} onClick={() => setNavOpen((o) => !o)}>
          <Menu />
        </button>
        {isRepo ? <a className="brand" href="/" title="All repositories"><Mark />Nomad Code</a> : <span className="brand"><Mark />Nomad Code</span>}
        <span className="crumb-sep" aria-hidden>/</span>
        <span className="project" title="Project">{linked?.repo.name ?? room}</span>
        <div className="topbar-end">
          <span className="stack" aria-hidden>
            {peers.slice(0, 4).map((p) => <Avatar key={p.clientId} peer={p} />)}
            {peers.length > 4 && <span className="more">+{peers.length - 4}</span>}
          </span>
          <span className="conn" data-state={denied || refused ? 'denied' : status} role="status">
            {denied ? DENIED[denied.why] : refused ? REFUSED[refused] : status}
          </span>
          {denied?.why === 'signin' && <a className="btn btn-primary" href={signInUrl(room)}>Sign in</a>}
          <button type="button" className="btn" onClick={() => setModal({ kind: 'share' })} aria-label="Invite people">
            <LinkIcon />
            <span className="share-label">Invite</span>
          </button>
        </div>
      </header>

      <aside className="sidebar">
        <nav className="files" aria-label="Files">
          <div className="section-head">
            <span>Files<span className="count">{files.length}</span></span>
            <button type="button" className="icon-btn" aria-label="New file" title="New file" disabled={isRepo && !imported} onClick={() => setModal({ kind: 'new' })}>
              <Plus />
            </button>
          </div>
          <FileTree files={files} selectedId={current?.id} onSelect={select} />
        </nav>
        {linked && imported && <GitPanel doc={project.doc} repo={linked.repo} login={linked.login} />}
        <PresenceList peers={peers} files={files} onRename={() => setModal({ kind: 'name' })} />
      </aside>

      <main className="editor-pane">
        {current && text && undoManager ? (
          <>
            <div className="filebar">
              <span className="path-name" title={current.path}>
                <span className="dir">{dir}</span>
                {current.path.slice(dir.length)}
              </span>
              <span className="lang">{languageOf(current.path)}</span>
              <button type="button" className="btn btn-quiet" onClick={() => setModal({ kind: 'rename', id: current.id, path: current.path })}>
                <Pencil />Rename
              </button>
              <button type="button" className="btn btn-quiet" onClick={() => setModal({ kind: 'delete', id: current.id, path: current.path })}>
                <Trash />Delete
              </button>
            </div>
            <Editor key={current.id} text={text} undoManager={undoManager} awareness={project.provider.awareness} path={current.path} />
          </>
        ) : isRepo && !imported ? (
          <div className="empty">
            {importError ? (
              <>
                <h2>The repository couldn’t be opened</h2>
                <p role="alert">{importError}</p>
                <button type="button" className="btn" onClick={() => location.reload()}>Try again</button>
              </>
            ) : (
              <h2>Bringing in the files…</h2>
            )}
          </div>
        ) : (
          <div className="empty">
            <h2>No files yet</h2>
            <p>Files you create here appear for everyone in {room} straight away.</p>
            <button type="button" className="btn btn-primary" onClick={() => setModal({ kind: 'new' })}><Plus />New file</button>
          </div>
        )}
      </main>

      {modal?.kind === 'new' && <PathDialog title="New file" submitLabel="Create" initial="src/" onDone={newFile} onClose={close} />}
      {modal?.kind === 'rename' && (
        <PathDialog
          title="Rename file"
          submitLabel="Rename"
          initial={modal.path}
          onDone={(path) => (path !== modal.path && renameFile(project.doc, modal.id, path), close())}
          onClose={close}
        />
      )}
      {modal?.kind === 'delete' && (
        <Dialog
          title="Delete this file?"
          text={<><strong>{modal.path}</strong> will be removed for everyone in this project. This can’t be undone.</>}
          submitLabel="Delete file"
          tone="danger"
          onSubmit={() => (deleteFile(project.doc, modal.id), close())}
          onClose={close}
        />
      )}
      {modal?.kind === 'name' && self && <NameDialog user={self} onDone={saveUser} onClose={close} />}
      {modal?.kind === 'share' && <ShareDialog room={room} link={shareLink} hasToken={!!token} repo={linked?.repo} onClose={close} />}
    </div>
  )
}
