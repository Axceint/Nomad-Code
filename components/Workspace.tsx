'use client'

import { useEffect, useState } from 'react'
import { createFile, fileText, filesOf, listFiles, openProject, type FileEntry } from '@nomad/sync'
import FileTree from './FileTree'
import Editor from './Editor'

type Project = ReturnType<typeof openProject>

export default function Workspace() {
  const [project, setProject] = useState<Project | null>(null)
  const [room, setRoom] = useState('')
  const [files, setFiles] = useState<FileEntry[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [status, setStatus] = useState('connecting')

  useEffect(() => {
    const params = new URLSearchParams(location.search)
    const room = params.get('project') || 'demo'
    const url = params.get('relay') || process.env.NEXT_PUBLIC_RELAY_URL || `ws://${location.hostname}:1234`
    const p = openProject({ url, room })
    let alive = true
    const filesMap = filesOf(p.doc)
    // Paths are only set at creation, so a shallow observer is enough (observeDeep would fire per keystroke).
    const refresh = () => setFiles(listFiles(p.doc))
    const onStatus = (e: { status: string }) => setStatus(e.status)
    filesMap.observe(refresh)
    p.provider.on('status', onStatus)
    setRoom(room)
    // Show the editor only once local edits from earlier sessions are loaded, so nobody types onto a stale view.
    p.whenLocalLoaded.then(() => {
      if (!alive) return
      refresh()
      setProject(p)
    })
    return () => {
      alive = false
      filesMap.unobserve(refresh)
      p.provider.off('status', onStatus)
      p.destroy()
    }
  }, [])

  if (!project) return <p className="loading">Opening project…</p>

  const current = files.find((f) => f.id === selected) ?? files[0]
  const text = current && fileText(project.doc, current.id)

  const newFile = () => {
    const path = window.prompt('New file path', 'src/new-file.ts')?.trim().replace(/^\/+/, '')
    if (path) setSelected(createFile(project.doc, path))
  }

  return (
    <div className="workspace">
      <header className="topbar">
        <span className="project">{room}</span>
        <span className="status" data-status={status} role="status">{status}</span>
      </header>
      <nav className="sidebar" aria-label="Files">
        <div className="sidebar-head">
          <span>Files</span>
          <button type="button" onClick={newFile}>+ New</button>
        </div>
        <FileTree files={files} selectedId={current?.id} onSelect={setSelected} />
      </nav>
      <main className="editor-pane">
        {current && text ? (
          <>
            <div className="path">{current.path}</div>
            <Editor key={current.id} text={text} awareness={project.provider.awareness} path={current.path} />
          </>
        ) : (
          <p className="empty">No files yet. Create one with “+ New”.</p>
        )}
      </main>
    </div>
  )
}
