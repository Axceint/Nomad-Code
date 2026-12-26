// One icon set: 16px grid, 1.5px stroke, round caps. Decorative by default; the button carries the label.
type P = { size?: number }

function Svg({ size = 16, children }: P & { children: React.ReactNode }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable="false">
      {children}
    </svg>
  )
}

export const Plus = (p: P) => <Svg {...p}><path d="M8 3.5v9M3.5 8h9" /></Svg>
export const FileIcon = (p: P) => <Svg {...p}><path d="M4 1.75h5L12.25 5v9.25H4z" /><path d="M9 1.75V5h3.25" /></Svg>
export const FolderIcon = (p: P) => <Svg {...p}><path d="M1.75 3.75h4.5l1.5 1.5h6.5v7H1.75z" /></Svg>
export const Chevron = (p: P) => <Svg {...p}><path d="M6 4l4 4-4 4" /></Svg>
export const Pencil = (p: P) => <Svg {...p}><path d="M10.5 2.5l3 3L6 13H3v-3z" /><path d="M9 4l3 3" /></Svg>
export const Trash = (p: P) => <Svg {...p}><path d="M2.75 4.25h10.5M6.25 4.25V2.5h3.5v1.75M4 4.25l.75 9.25h6.5L12 4.25" /></Svg>
export const LinkIcon = (p: P) => <Svg {...p}><path d="M6.75 9.25a2.75 2.75 0 0 0 3.9 0l2.1-2.1a2.75 2.75 0 0 0-3.9-3.9l-.6.6" /><path d="M9.25 6.75a2.75 2.75 0 0 0-3.9 0l-2.1 2.1a2.75 2.75 0 0 0 3.9 3.9l.6-.6" /></Svg>
export const Check = (p: P) => <Svg {...p}><path d="M3 8.5l3 3 7-7" /></Svg>
export const Menu = (p: P) => <Svg {...p}><path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" /></Svg>

/** The mark: an N whose last stroke is a second person's caret. */
export const Mark = ({ size = 20 }: P) => (
  <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden focusable="false">
    <rect width="20" height="20" rx="5" fill="var(--ink)" />
    <path d="M6.25 14.5v-9l7.5 9" fill="none" stroke="var(--paper)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M13.75 5.5v9" stroke="var(--accent-on-ink)" strokeWidth="2" strokeLinecap="round" />
  </svg>
)
