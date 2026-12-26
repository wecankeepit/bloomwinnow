import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, ExternalLink, KeyRound } from 'lucide-react'

export interface Option {
  id: string
  label: string
  hint?: string
  /** Shown grayed with a key icon; still selectable so the user can see what unlocking buys. */
  locked?: boolean
  /** Shown grayed and not selectable (the hint says why). */
  disabled?: boolean
  /** The row's hover title (one sentence); a docs link's address where there is none. */
  title?: string
  /** A small plain mark after the label ("not ranked"). */
  mark?: string
  /** A docs link, shown as an icon on hover. */
  href?: string
  /** Section title; a header is drawn where it changes from the option before. */
  group?: string
  /** The option's section starts collapsed (long lists: media categories). Searching opens every section. */
  collapsed?: boolean
  /** Chips under the hint, each its own pick (a harness's ways to run, §12.5); grayed ones say why. */
  actions?: { id: string; label: string; lit: boolean; title?: string; active?: boolean }[]
}

interface Props {
  options: Option[]
  value?: string
  onPick: (id: string) => void
  /** A chip under an option was picked. */
  onAction?: (optionId: string, actionId: string) => void
  placeholder: string
  autoFocus?: boolean
}

/**
 * Type-to-filter select. The list renders in normal flow beneath the input (not as an
 * overlay) so a panel that follows its content height grows to fit it.
 */
export function Combobox({ options, value, onPick, onAction, placeholder, autoFocus }: Props) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(!!autoFocus)
  const [hi, setHi] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  // Sections the user opened; a collapsed section holding the current value starts open.
  const [opened, setOpened] = useState<Set<string>>(() => new Set(options.filter((o) => o.id === value && o.collapsed && o.group).map((o) => o.group!)))
  const searching = query.trim().length > 0
  const matched = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? options.filter((o) => (o.label + ' ' + (o.hint ?? '') + ' ' + (o.group ?? '')).toLowerCase().includes(q)) : options
  }, [options, query])
  const isClosed = (o: Option) => !searching && !!o.collapsed && !!o.group && !opened.has(o.group)
  /** Rows to draw and to move through with the keys: a closed section shows only its header. */
  const filtered = useMemo(() => matched.filter((o) => !isClosed(o)), [matched, opened, searching]) // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (g: string) =>
    setOpened((s) => {
      const n = new Set(s)
      if (n.has(g)) n.delete(g)
      else n.add(g)
      return n
    })
  /** What to draw, in order: a header where the section changes, then the rows of open sections. */
  const rows = useMemo(() => {
    const out: ({ kind: 'header'; group: string; collapsible: boolean; open: boolean; count: number } | { kind: 'option'; o: Option; i: number })[] = []
    let i = 0
    let last: string | undefined
    for (const o of matched) {
      if (o.group && o.group !== last) {
        const count = matched.filter((x) => x.group === o.group).length
        out.push({ kind: 'header', group: o.group, collapsible: !!o.collapsed && !searching, open: !isClosed(o), count })
      }
      last = o.group
      if (!isClosed(o)) out.push({ kind: 'option', o, i: i++ })
    }
    return out
  }, [matched, opened, searching]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => setHi(0), [query])
  useEffect(() => {
    if (autoFocus) inputRef.current?.focus({ preventScroll: true })
  }, [autoFocus])
  useEffect(() => {
    listRef.current?.querySelector(`[data-i="${hi}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [hi])

  const current = options.find((o) => o.id === value)

  const pick = (id: string) => {
    if (options.find((o) => o.id === id)?.disabled) return
    onPick(id)
    setQuery('')
    setOpen(false)
  }

  return (
    <div className="w-full">
      <input
        ref={inputRef}
        value={query}
        placeholder={current ? current.label : placeholder}
        onChange={(e) => { setQuery(e.target.value); setOpen(true) }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setHi((h) => Math.min(h + 1, filtered.length - 1)) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)) }
          else if (e.key === 'Enter') { e.preventDefault(); const o = filtered[hi]; if (o) pick(o.id) }
          else if (e.key === 'Escape') { setOpen(false); setQuery('') }
        }}
        className={`w-full rounded-md border border-border bg-background px-2 py-1 text-sm outline-none focus:border-foreground ${
          current ? 'placeholder:text-foreground' : 'placeholder:text-muted-foreground'
        }`}
      />
      {open && (
        <div ref={listRef} className="mt-1 max-h-64 overflow-auto rounded-md border border-border py-1">
          {matched.length === 0 && <div className="px-2 py-1 text-sm text-muted-foreground">no match</div>}
          {rows.map((r) => {
            if (r.kind === 'header')
              return r.collapsible ? (
                <SectionHeader key={`h:${r.group}`} title={r.group} count={r.count} open={r.open} onToggle={() => toggle(r.group)} />
              ) : (
                <div key={`h:${r.group}`} className="sticky top-0 bg-background px-2 pt-2 pb-0.5 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
                  {r.group}
                </div>
              )
            const { o, i } = r
            return (
              <Fragment key={o.id}>
              <div
                data-i={i}
                onMouseDown={(e) => { e.preventDefault(); pick(o.id) }}
                onMouseEnter={() => setHi(i)}
                title={o.title ?? o.href}
                aria-disabled={o.disabled || undefined}
                className={`group flex items-center gap-2 px-2 py-1.5 text-sm ${o.disabled ? 'cursor-default opacity-60' : 'cursor-pointer'} ${
                  i === hi ? 'bg-muted' : ''
                } ${o.locked || o.disabled ? 'text-muted-foreground' : ''}`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block break-all font-mono text-[13px] leading-snug">
                    {o.label}
                    {o.mark && <span className="ml-1.5 rounded border border-border px-1 align-middle font-sans text-[10px] text-muted-foreground">{o.mark}</span>}
                  </span>
                  {o.hint && <span className="block text-xs leading-snug text-muted-foreground">{o.hint}</span>}
                  {o.actions && o.actions.length > 0 && (
                    <span className="mt-1 flex flex-wrap gap-1" role="group" aria-label="ways to run">
                      {o.actions.map((a) => (
                        <button
                          key={a.id}
                          type="button"
                          title={a.title ?? a.label}
                          disabled={!a.lit}
                          onMouseDown={(e) => {
                            e.preventDefault()
                            e.stopPropagation()
                            if (a.lit) {
                              onAction?.(o.id, a.id)
                              setQuery('')
                              setOpen(false)
                            }
                          }}
                          className={`rounded border px-1.5 py-px text-[11px] ${
                            a.active ? 'border-foreground text-foreground' : a.lit ? 'border-border text-foreground hover:bg-background' : 'cursor-default border-dashed border-border text-muted-foreground opacity-70'
                          }`}
                        >
                          {a.label}
                        </button>
                      ))}
                    </span>
                  )}
                </span>
                {o.href && (
                  <a
                    href={o.href}
                    target="_blank"
                    rel="noreferrer"
                    aria-label="docs"
                    onMouseDown={(e) => e.stopPropagation()}
                    className="shrink-0 opacity-0 transition-opacity group-hover:opacity-70 hover:!opacity-100"
                  >
                    <ExternalLink size={13} />
                  </a>
                )}
                {o.locked && <KeyRound size={13} className="shrink-0 opacity-70" />}
              </div>
              </Fragment>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** A collapsible section's header: its title, and when closed how many rows it holds. */
function SectionHeader({ title, count, open, onToggle }: { title: string; count?: number; open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onMouseDown={(e) => {
        e.preventDefault()
        onToggle()
      }}
      className="sticky top-0 flex w-full items-center gap-1 bg-background px-2 pt-2 pb-0.5 text-left text-[10px] font-medium tracking-wide text-muted-foreground uppercase hover:text-foreground"
    >
      <ChevronRight size={11} className={`transition-transform ${open ? 'rotate-90' : ''}`} />
      {title}
      {!open && count != null && <span className="normal-case tracking-normal">· {count}</span>}
    </button>
  )
}
