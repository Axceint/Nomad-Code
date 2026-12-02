'use client'

import { useEffect, useRef } from 'react'
import { EditorState } from '@codemirror/state'
import { EditorView, drawSelection, highlightActiveLine, keymap, lineNumbers } from '@codemirror/view'
import { defaultKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, defaultHighlightStyle, indentOnInput, syntaxHighlighting } from '@codemirror/language'
import { javascript } from '@codemirror/lang-javascript'
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next'
import type * as Y from 'yjs'
import type { Awareness } from 'y-protocols/awareness'

type Props = { text: Y.Text; undoManager: Y.UndoManager; awareness: Awareness; path: string }

export default function Editor({ text, undoManager, awareness, path }: Props) {
  const host = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: text.toString(),
        extensions: [
          lineNumbers(),
          drawSelection(),
          highlightActiveLine(),
          indentOnInput(),
          bracketMatching(),
          syntaxHighlighting(defaultHighlightStyle),
          javascript({ typescript: /\.tsx?$/.test(path), jsx: /\.[jt]sx$/.test(path) }),
          // No CodeMirror history(): it would undo remote edits too. Undo goes through this user's scoped UndoManager.
          keymap.of([...yUndoManagerKeymap, ...defaultKeymap, indentWithTab]),
          yCollab(text, awareness, { undoManager }),
          EditorView.theme({ '&': { height: '100%' }, '.cm-scroller': { fontFamily: 'ui-monospace, monospace' } }, { dark: true }),
        ],
      }),
    })
    return () => {
      view.destroy()
      // Otherwise others keep seeing our caret in the file we just left.
      awareness.setLocalStateField('cursor', null)
    }
  }, [text, undoManager, awareness, path])

  return <div className="editor-host" ref={host} />
}
