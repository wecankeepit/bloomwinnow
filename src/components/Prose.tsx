import { Fragment, type ReactNode } from 'react'

/**
 * Minimal model-text rendering: keeps line breaks and shows **bold** and `code`.
 * Anything else stays literal, so what is shown is what the model wrote.
 */
export function Prose({ text, className = '' }: { text: string; className?: string }) {
  const parts: ReactNode[] = []
  const re = /(\*\*[^*\n]+\*\*|`[^`\n]+`)/g
  let last = 0
  for (const m of text.matchAll(re)) {
    const i = m.index ?? 0
    if (i > last) parts.push(text.slice(last, i))
    const t = m[0]
    parts.push(
      t.startsWith('**') ? (
        <strong key={i}>{t.slice(2, -2)}</strong>
      ) : (
        <code key={i} className="rounded bg-muted px-1 font-mono text-[0.9em]">
          {t.slice(1, -1)}
        </code>
      ),
    )
    last = i + t.length
  }
  if (last < text.length) parts.push(text.slice(last))
  return (
    <div className={`whitespace-pre-wrap break-words ${className}`}>
      {parts.map((p, i) => (
        <Fragment key={i}>{p}</Fragment>
      ))}
    </div>
  )
}
