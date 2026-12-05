'use client'

import { useEffect, useState } from 'react'
import {
  CLOSE_UNAUTHORIZED, cleanUser, createFile, fileText, filesOf, isValidRoom, listFiles, listPeers, openProject, randomUser, resolveRelayUrl,
  setLocalFile, setLocalUser, tokenFromHash,
  type FileEntry, type Peer, type User,
} from '@nomad/sync'
import FileTree from './FileTree'
import Editor from './Editor'
import PresenceList from './PresenceList'
import { registerOfflineShell } from './offlineShell'

type Project = ReturnType<typeof openProject>

const USER_KEY = 'nomad:user'

/** One identity per browser profile, reused across projects and reloads. */
function loadUser(): User {
  try {
    const saved = localStorage.getItem(USER_KEY)
    if (saved) return cleanUser(JSON.parse(saved))
  } catch {}
  const user = randomUser()
  localStorage.setItem(USER_KEY, JSON.stringify(user))
  return user
}

/**
 * The access token for a project: a `#token=` in the link wins and is remembered for next time. The
 * fragment is then removed from the address bar, so it isn't copied or screenshotted by accident.
 */
function loadToken(room: string): string | undefined {
  const key = `nomad:token:${room}`
  const fromLink = tokenFromHash(location.hash)
  try {
    if (fromLink) {
      localStorage.setItem(key, fromLink)
      history.replaceState(null, '', location.pathname + location.search)
      return fromLink
    }
    return localStorage.getItem(key) ?? undefined
  } catch {
    return fromLink ?? undefined // storage blocked: works for this visit only
  }
}

export default function Workspace() {
  const [project, setProject] = useState<Project | null>(null)
  const [room, setRoom] = useState('')
  const [files, setFiles] = useState<FileEntry[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [status, setStatus] = useState('connecting')
  const [peers, setPeers] = useState<Peer[]>([])
  const [badRoom, setBadRoom] = useState<string | null>(null)
  const [denied, setDenied] = useState(false)

  useEffect(() => {
    const room = new URLSearchParams(location.search).get('project') || 'demo'
    if (!isValidRoom(room)) return setBadRoom(room)
    const url = resolveRelayUrl(location, process.env.NEXT_PUBLIC_RELAY_URL)
    const p = openProject({ url, room, token: loadToken(room) })
    let alive = true
    const filesMap = filesOf(p.doc)
    // Paths are only set at creation, so a shallow observer is enough (observeDeep would fire per keystroke).
    const refresh = () => setFiles(listFiles(p.doc))
    const onStatus = (e: { status: string }) => setStatus(e.status)
    const awareness = p.provider.awareness
    const onPresence = () => setPeers(listPeers(awareness))
    filesMap.observe(refresh)
    p.provider.on('status', onStatus)
    // A missing, wrong or expired token will never start working by retrying: stop, keep editing locally.
    const onClose = (e: CloseEvent | null) => {
      if (e?.code !== CLOSE_UNAUTHORIZED) return
      p.provider.disconnect()
      setDenied(true)
    }
    p.provider.on('connection-close', onClose)
    awareness.on('change', onPresence)
    setLocalUser(awareness, loadUser())
    onPresence()
    setRoom(room)
    // Show the editor only once local edits from earlier sessions are loaded, so nobody types onto a stale view.
    p.whenLocalLoaded.then(() => {
      if (!alive) return
      refresh()
      setProject(p)
    })
    registerOfflineShell()
    return () => {
      alive = false
      filesMap.unobserve(refresh)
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
      <p className="empty" role="alert">
        “{badRoom.slice(0, 40)}” isn’t a valid project name. Use 1–64 letters, digits, dots, dashes or underscores, for example <code>?project=my-team</code>.
      </p>
    )
  }
  if (!project) return <p className="loading">Opening project…</p>

  const text = current && fileText(project.doc, current.id)
  const undoManager = current && project.undoManagerFor(current.id)

  const newFile = () => {
    const path = window.prompt('New file path', 'src/new-file.ts')?.trim().replace(/^\/+/, '')
    if (path) setSelected(createFile(project.doc, path))
  }

  const rename = () => {
    const self = peers.find((p) => p.self)
    const name = window.prompt('Your name', self?.name)?.trim()
    if (!name || !self) return
    const user = cleanUser({ name, color: self.color })
    localStorage.setItem(USER_KEY, JSON.stringify(user))
    setLocalUser(project.provider.awareness, user)
  }

  return (
    <div className="workspace">
      <header className="topbar">
        <span className="project">{room}</span>
        <span className="status" data-status={denied ? 'denied' : status} role="status">
          {denied ? 'access denied: edits stay on this device' : status}
        </span>
      </header>
      <nav className="sidebar" aria-label="Files">
        <div className="sidebar-head">
          <span>Files</span>
          <button type="button" onClick={newFile}>+ New</button>
        </div>
        <FileTree files={files} selectedId={current?.id} onSelect={setSelected} />
        <PresenceList peers={peers} files={files} onRename={rename} />
      </nav>
      <main className="editor-pane">
        {current && text && undoManager ? (
          <>
            <div className="path">{current.path}</div>
            <Editor key={current.id} text={text} undoManager={undoManager} awareness={project.provider.awareness} path={current.path} />
          </>
        ) : (
          <p className="empty">No files yet. Create one with “+ New”.</p>
        )}
      </main>
    </div>
  )
}
