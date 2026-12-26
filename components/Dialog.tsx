'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { MAX_PATH, PALETTE, cleanPath, type User } from '@nomad/sync'
import { Check, LinkIcon } from './icons'

type DialogProps = {
  title: string
  text?: React.ReactNode
  submitLabel?: string
  tone?: 'primary' | 'danger'
  /** Something started by the submit is still running. */
  busy?: boolean
  onSubmit?: () => void
  onClose: () => void
  children?: React.ReactNode
}

/** A native modal dialog: focus is trapped, Escape and a click outside cancel, and focus returns afterwards. */
export default function Dialog({ title, text, submitLabel, tone = 'primary', busy, onSubmit, onClose, children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useEffect(() => {
    const d = ref.current!
    const previous = document.activeElement as HTMLElement | null
    if (!d.open) d.showModal() // already open on React's dev-mode double mount
    // The parent unmounts the dialog to close it after a submit; give focus back to whatever opened it.
    return () => previous?.focus()
  }, [])
  return (
    <dialog
      ref={ref}
      className="dialog"
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && ref.current.close()}
    >
      <form onSubmit={(e) => (e.preventDefault(), onSubmit?.())}>
        <h2 id={titleId}>{title}</h2>
        {text && <p className="dialog-text">{text}</p>}
        {children}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={() => ref.current?.close()}>
            {onSubmit ? 'Cancel' : 'Done'}
          </button>
          {onSubmit && (
            <button type="submit" className={`btn btn-${tone}`} disabled={busy}>
              {submitLabel}
            </button>
          )}
        </div>
      </form>
    </dialog>
  )
}

/** Asks for a file path. For a rename, the file name without its extension starts selected. */
export function PathDialog(props: { title: string; submitLabel: string; initial: string; onDone: (path: string) => void; onClose: () => void }) {
  const [value, setValue] = useState(props.initial)
  const [error, setError] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const errorId = useId()
  useEffect(() => {
    const start = props.initial.lastIndexOf('/') + 1
    const dot = props.initial.lastIndexOf('.')
    input.current?.setSelectionRange(start, dot > start ? dot : props.initial.length)
  }, [props.initial])
  const submit = () => {
    const path = cleanPath(value)
    if (path) props.onDone(path)
    else setError(true)
  }
  return (
    <Dialog title={props.title} submitLabel={props.submitLabel} onSubmit={submit} onClose={props.onClose}>
      <label className="field">
        <span>Path</span>
        <input
          ref={input}
          className="input mono"
          value={value}
          onChange={(e) => (setValue(e.target.value), setError(false))}
          aria-invalid={error}
          aria-describedby={errorId}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          autoFocus
        />
        <span id={errorId} className={error ? 'field-error' : 'field-hint'}>
          {error ? `Enter a path of 1–${MAX_PATH} characters.` : 'Use / for folders, for example src/utils.ts'}
        </span>
      </label>
    </Dialog>
  )
}

export function NameDialog(props: { user: User; onDone: (user: User) => void; onClose: () => void }) {
  const [name, setName] = useState(props.user.name)
  const [color, setColor] = useState(props.user.color)
  const colors = PALETTE.includes(color) ? PALETTE : [color, ...PALETTE]
  return (
    <Dialog
      title="How others see you"
      text="Your name and color label your cursor and your place in the list of people."
      submitLabel="Save"
      onSubmit={() => name.trim() && props.onDone({ name, color })}
      onClose={props.onClose}
    >
      <label className="field">
        <span>Name</span>
        <input className="input" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} autoFocus required />
      </label>
      <fieldset className="swatches">
        <legend>Color</legend>
        {colors.map((c) => (
          <label key={c} className="swatch" style={{ background: c }}>
            <input type="radio" name="color" value={c} checked={c === color} onChange={() => setColor(c)} />
            <span className="visually-hidden">{c}</span>
          </label>
        ))}
      </fieldset>
    </Dialog>
  )
}

export function ShareDialog(props: { room: string; link: string; hasToken: boolean; repo?: { name: string; url: string }; onClose: () => void }) {
  const [copied, setCopied] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const copy = async () => {
    input.current?.select()
    try {
      await navigator.clipboard.writeText(props.link)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // Clipboard needs a secure context; the link stays selected for a manual copy.
    }
  }
  return (
    <Dialog
      title={`Invite people to ${props.repo?.name ?? props.room}`}
      text={
        props.repo ? (
          <>Works for people with write access to the repository, once they sign in with GitHub. <a href={`${props.repo.url}/settings/access`} target="_blank" rel="noreferrer">Manage access on GitHub</a></>
        ) : props.hasToken
          ? 'Anyone with this link can read and edit this project until the access link expires. No account needed.'
          : 'Anyone with this link can read and edit this project. No account needed.'
      }
      onClose={props.onClose}
    >
      <div className="copy-row">
        <input ref={input} className="input mono" value={props.link} readOnly aria-label="Project link" onFocus={(e) => e.target.select()} />
        <button type="button" className="btn btn-primary" onClick={copy}>
          {copied ? <Check /> : <LinkIcon />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </Dialog>
  )
}
