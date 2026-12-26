'use client'

import { useEffect, useRef } from 'react'
import { EditorState } from '@codemirror/state'
import { EditorView, drawSelection, highlightActiveLine, keymap, lineNumbers } from '@codemirror/view'
import { defaultKeymap, indentWithTab } from '@codemirror/commands'
import { HighlightStyle, bracketMatching, indentOnInput, syntaxHighlighting } from '@codemirror/language'
import { javascript } from '@codemirror/lang-javascript'
import { tags as t } from '@lezer/highlight'
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next'
import type * as Y from 'yjs'
import type { Awareness } from 'y-protocols/awareness'

// Colors come from CSS variables, so the editor follows the app's light and dark palettes.
const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.operatorKeyword, t.controlKeyword, t.definitionKeyword, t.moduleKeyword], color: 'var(--syn-keyword)' },
  { tag: [t.string, t.special(t.string), t.regexp], color: 'var(--syn-string)' },
  { tag: [t.number, t.bool, t.null, t.atom], color: 'var(--syn-number)' },
  { tag: [t.comment, t.meta], color: 'var(--syn-comment)', fontStyle: 'italic' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: 'var(--syn-function)' },
  { tag: [t.typeName, t.className, t.namespace], color: 'var(--syn-type)' },
  { tag: [t.propertyName, t.definition(t.variableName)], color: 'var(--syn-property)' },
  { tag: t.heading, fontWeight: '700' },
  { tag: t.invalid, color: 'var(--danger)' },
])

const theme = EditorView.theme({
  '&': { height: '100%', backgroundColor: 'var(--paper)', color: 'var(--ink)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font-code)', fontSize: '13.5px', lineHeight: '1.7' },
  '.cm-content': { caretColor: 'var(--ink)', padding: '14px 0 40vh' },
  '.cm-line': { padding: '0 24px 0 4px' },
  '.cm-gutters': { backgroundColor: 'var(--paper)', color: 'var(--ink-3)', border: 'none' },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 12px 0 20px', minWidth: '52px', fontSize: '12px' },
  '.cm-activeLine': { backgroundColor: 'var(--active-line)' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--ink)' },
  '.cm-cursor, .cm-dropCursor': { borderLeft: '2px solid var(--ink)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'var(--selection)',
  },
  '&.cm-focused .cm-matchingBracket': { backgroundColor: 'var(--select)', outline: '1px solid var(--line-strong)' },
  // Other people's carets (y-codemirror.next): a name flag in their color.
  '.cm-ySelectionCaret': { borderLeftWidth: '2px', marginLeft: '-1px' },
  '.cm-ySelectionInfo': {
    fontFamily: 'var(--font-ui)', fontSize: '11px', fontWeight: '600', lineHeight: '16px',
    padding: '0 5px', top: '-1.4em', borderRadius: '3px 3px 3px 0', color: '#fff',
  },
})

/** JavaScript-family files get the JS/TS parser; anything else is plain text rather than misparsed. */
function language(path: string) {
  if (/\.json$/.test(path)) return javascript()
  if (!/\.[cm]?[jt]sx?$/.test(path)) return []
  return javascript({ typescript: /\.[cm]?tsx?$/.test(path), jsx: /x$/.test(path) })
}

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
          syntaxHighlighting(highlight),
          theme,
          language(path),
          // No CodeMirror history(): it would undo remote edits too. Undo goes through this user's scoped UndoManager.
          keymap.of([...yUndoManagerKeymap, ...defaultKeymap, indentWithTab]),
          yCollab(text, awareness, { undoManager }),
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
