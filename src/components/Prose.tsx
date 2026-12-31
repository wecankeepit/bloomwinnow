import { Fragment, type ReactNode } from 'react'

/** **bold**, *italic* and `code` within a line. */
function inline(text: string): ReactNode[] {
  const parts: ReactNode[] = []
  const re = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\*(?![\s*])[^*\n]*[^*\s]\*(?![\w*]))/g
  let last = 0
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const i = m.index
    // A star within a word or a sum isn't one for italics. (Older Safari can't read a pattern that looks back.)
    if (/^\*[^*]/.test(m[0]) && i > 0 && /[\w*\\]/.test(text[i - 1])) {
      re.lastIndex = i + 1
      continue
    }
    if (i > last) parts.push(text.slice(last, i))
    const t = m[0]
    parts.push(
      t.startsWith('**') ? (
        <strong key={i}>{t.slice(2, -2)}</strong>
      ) : t.startsWith('*') ? (
        <em key={i}>{t.slice(1, -1)}</em>
      ) : (
        <code key={i} className="rounded bg-muted px-1 font-mono text-[0.9em]">
          {t.slice(1, -1)}
        </code>
      ),
    )
    last = i + t.length
  }
  if (last < text.length) parts.push(text.slice(last))
  return parts
}

/** A line that is a heading or a dividing line, as it is meant to be read; null for any other. */
function marked(line: string): ReactNode | null {
  const heading = /^ {0,3}(#{1,6})[ \t]+(\S.*)$/.exec(line)
  if (heading) return <strong className={heading[1].length < 3 ? 'text-[1.15em]' : 'text-[1.05em]'}>{inline(heading[2].replace(/\*\*/g, ''))}</strong>
  if (/^ {0,3}([-*_])([ \t]*\1){2,}[ \t]*$/.test(line)) return <span role="separator" className="inline-block w-full border-t border-border align-middle" />
  return null
}

/** A list's point or numbered step: its wrapped lines start under its text, not under the mark. */
function point(line: string): ReactNode | null {
  const m = /^([ \t]*)(?:[*+-]|(\d{1,3}[.)]))[ \t]+(\S.*)$/.exec(line)
  if (!m) return null
  const deep = m[1].replace(/\t/g, '    ').length
  const wide = m[2] ? `${Math.max(2, m[2].length) * 0.62 + 0.3}em` : '0.9em'
  return (
    <span className="flex" style={deep ? { marginLeft: `${deep * 0.45}em` } : undefined}>
      <span className="shrink-0" style={{ minWidth: wide }}>{m[2] ?? '•'} </span>
      <span className="min-w-0 flex-1">{inline(m[3])}</span>
    </span>
  )
}

/**
 * Minimal model-text rendering: keeps line breaks and shows headings, points, dividing lines, bold, italic and `code`.
 * Anything else stays literal, and so does every line between ``` fences, so what is shown is what the model wrote.
 */
export function Prose({ text, className = '' }: { text: string; className?: string }) {
  const lines = text.split('\n')
  let fenced = false
  const shown = lines.map((line) => {
    const fence = /^\s*(```|~~~)/.test(line)
    const literal = fenced || fence
    if (fence) fenced = !fenced
    const item = literal ? null : point(line)
    if (item) return { item }
    return { line: literal ? line : (marked(line) ?? inline(line)) }
  })
  return (
    <div className={`whitespace-pre-wrap break-words ${className}`}>
      {shown.map((line, i) => (
        <Fragment key={i}>
          {/* A point is a block of its own and ends its line itself. */}
          {'item' in line ? line.item : <>{line.line}{i < lines.length - 1 && '\n'}</>}
        </Fragment>
      ))}
    </div>
  )
}
