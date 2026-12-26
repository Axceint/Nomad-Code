'use client'

import { useState } from 'react'
import type { FileEntry } from '@nomad/sync'
import { Chevron, FileIcon, FolderIcon } from './icons'

type Folder = { folders: Map<string, Folder>; files: Array<FileEntry & { name: string }> }

function buildTree(files: FileEntry[]): Folder {
  const root: Folder = { folders: new Map(), files: [] }
  for (const f of files) {
    const parts = f.path.split('/').filter(Boolean)
    let node = root
    for (const dir of parts.slice(0, -1)) {
      if (!node.folders.has(dir)) node.folders.set(dir, { folders: new Map(), files: [] })
      node = node.folders.get(dir)!
    }
    node.files.push({ ...f, name: parts.at(-1) ?? f.path })
  }
  return root
}

type Props = { files: FileEntry[]; selectedId?: string; onSelect: (id: string) => void }
type ViewProps = Props & { node: Folder; depth: number; prefix: string; closed: Set<string>; toggle: (path: string) => void }

function FolderView({ node, depth, prefix, closed, toggle, ...props }: ViewProps) {
  return (
    <>
      {[...node.folders].sort(([a], [b]) => a.localeCompare(b)).map(([name, child]) => {
        const path = prefix + name + '/'
        const open = !closed.has(path)
        return (
          <li key={'d:' + name}>
            <button type="button" className="row folder" style={{ '--depth': depth } as React.CSSProperties} aria-expanded={open} onClick={() => toggle(path)}>
              <span className="chev"><Chevron size={12} /></span>
              <FolderIcon />
              <span>{name}</span>
            </button>
            {open && <ul><FolderView node={child} depth={depth + 1} prefix={path} closed={closed} toggle={toggle} {...props} /></ul>}
          </li>
        )
      })}
      {node.files.map((f) => (
        <li key={f.id}>
          <button
            type="button"
            className="row"
            style={{ '--depth': depth } as React.CSSProperties}
            aria-current={f.id === props.selectedId}
            onClick={() => props.onSelect(f.id)}
            title={f.path}
          >
            {/* Lines up file icons with the folder icons above, which sit after a chevron. */}
            <span style={{ width: 12 }} />
            <FileIcon />
            <span>{f.name}</span>
          </button>
        </li>
      ))}
    </>
  )
}

export default function FileTree(props: Props) {
  const [closed, setClosed] = useState(() => new Set<string>())
  const toggle = (path: string) =>
    setClosed((s) => {
      const next = new Set(s)
      if (!next.delete(path)) next.add(path)
      return next
    })
  return (
    <ul className="tree">
      <FolderView node={buildTree(props.files)} depth={0} prefix="" closed={closed} toggle={toggle} {...props} />
    </ul>
  )
}
