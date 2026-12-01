'use client'

import type { FileEntry } from '@nomad/sync'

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

function FolderView({ node, ...props }: Props & { node: Folder }) {
  return (
    <>
      {[...node.folders].sort(([a], [b]) => a.localeCompare(b)).map(([name, child]) => (
        <li key={'d:' + name}>
          <div className="folder">{name}/</div>
          <ul><FolderView node={child} {...props} /></ul>
        </li>
      ))}
      {node.files.map((f) => (
        <li key={f.id}>
          <button type="button" aria-current={f.id === props.selectedId} onClick={() => props.onSelect(f.id)} title={f.path}>
            {f.name}
          </button>
        </li>
      ))}
    </>
  )
}

export default function FileTree(props: Props) {
  return <ul className="tree"><FolderView node={buildTree(props.files)} {...props} /></ul>
}
