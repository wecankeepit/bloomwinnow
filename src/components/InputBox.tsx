import { useEffect, useLayoutEffect, useRef, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode } from 'react'
import { Brain, ClipboardPen, Eye, EyeOff, Globe, Paperclip, Search, Send, X } from 'lucide-react'
import { comingNote, isSearchGrounding, type Grounding, type GroundingOption } from '../council/grounding'
import { THINKING_HOW, THINKING_LEVELS, thinkingOf, thinkingText, type Thinking } from '../council/bridge'
import { STALE_APP } from '../council/stale'
import { ReloadButton } from './StaleLine'

export interface Attachment {
  id: string
  file: File
  /** §13.9: the uploadId once uploaded (kept, so a retry uploads only the files that failed). */
  upload?: string
}

export interface InputBoxProps {
  value: string
  onChange: (value: string) => void
  attachments: Attachment[]
  onAddFiles: (files: File[]) => void
  onRemoveAttachment: (id: string) => void
  /** Lower-right: send the prompt to the council. */
  onSendPrompt: () => void
  /** Upper-right: send to the bloomwinnow secretary (placeholder). */
  onSendSecretary: () => void
  /** Upper-left: search history for the entered text (placeholder). */
  onSendSearch: () => void
  /** Enter sends (desktop) vs. newlines (mobile). Shift+Enter always newlines. */
  enterSends: boolean
  /** Bump to move focus into the textarea. */
  focusKey: number
  /** Textarea stops growing here and scrolls instead. */
  maxTextareaHeight: number
  placeholder?: string
  /** Cleanview hides the transcript's audit cards; the toggle sits in the footer. */
  cleanview?: boolean
  onToggleCleanview?: () => void
  grounding?: { value: Grounding; options: GroundingOption[]; onChange: (g: Grounding) => void }
  thinking?: { value: Thinking | undefined; onChange: (t: Thinking | undefined) => void }
  /** §13.9: per attachment, upload progress 0..1 (-1: failed). */
  progress?: Record<string, number>
  /** Files are uploading: the box holds still until they are up. */
  uploading?: boolean
  /** A plain line under the files: a limit, a failed upload, or why attaching is off. */
  note?: string
  /** Set when this account cannot attach (anonymous): the paperclip says why instead of opening. */
  attachOff?: string
  onAttachOff?: () => void
  /** Offered beside the note when attaching is off. */
  onSignIn?: () => void
  /** §14.7d: above the send control, when a council bridge seat's mode could act: how many may act on this answer, or why none will. */
  acting?: { text: string; on: boolean }
  /** A refusal the page can foresee: the send control is off and says why. */
  refusal?: string
}

export const PLACEHOLDER = "what's on your mind?"

export type GroundingProps = NonNullable<InputBoxProps['grounding']>
export type ThinkingProps = NonNullable<InputBoxProps['thinking']>

/** The thinking level for the next turn, in the web pill's style: "thinking default", then "thinking 1" to "thinking 5". */
export function ThinkingPill({ value, onChange }: ThinkingProps) {
  return (
    <label
      title={THINKING_HOW}
      className={`relative mb-1 flex h-6 shrink-0 items-center gap-1 rounded-full border border-border px-2 font-mono text-[10px] hover:bg-muted hover:text-foreground ${
        value ? 'text-foreground' : 'text-muted-foreground'
      }`}
    >
      <Brain size={12} />
      <span>{thinkingText(value)}</span>
      <select
        aria-label="thinking level for the next turn"
        value={value ?? ''}
        onChange={(e) => onChange(thinkingOf(Number(e.target.value)))}
        className="absolute inset-0 cursor-pointer opacity-0"
      >
        <option value="">{thinkingText(undefined)}</option>
        {THINKING_LEVELS.map((n) => (
          <option key={n} value={n}>
            {thinkingText(n)}
          </option>
        ))}
      </select>
    </label>
  )
}

/** Web grounding for the next turn: a pill over a native select (phones get the system picker). */
export function GroundingPill({ value, options, onChange }: GroundingProps) {
  const current = options.find((o) => o.value === value)
  return (
    <label
      title={`web grounding for the next turn: ${current?.note ?? value}`}
      className={`relative mb-1 flex h-6 shrink-0 items-center gap-1 rounded-full border border-border px-2 font-mono text-[10px] hover:bg-muted hover:text-foreground ${
        value === 'off' ? 'text-muted-foreground' : 'text-foreground'
      }`}
    >
      <Globe size={12} />
      <span>web {current?.label.replace(' (coming)', '*') ?? value}</span>
      <select
        aria-label="web grounding for the next turn"
        value={value}
        onChange={(e) => onChange(e.target.value as Grounding)}
        className="absolute inset-0 cursor-pointer opacity-0"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  )
}

export function filesFrom(dt: DataTransfer | null): File[] {
  if (!dt) return []
  return Array.from(dt.files ?? [])
}

const CORNER =
  'flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30 disabled:hover:bg-transparent'

/**
 * The real input box, which lives in the B panel: a textarea that grows with its text,
 * attachment chips, and three sends — search (upper-left), secretary (upper-right),
 * prompt (lower-right) — plus a paperclip (lower-left).
 */
export function InputBox({
  value,
  onChange,
  attachments,
  onAddFiles,
  onRemoveAttachment,
  onSendPrompt,
  onSendSecretary,
  onSendSearch,
  enterSends,
  focusKey,
  maxTextareaHeight,
  placeholder = PLACEHOLDER,
  cleanview,
  onToggleCleanview,
  grounding,
  thinking,
  progress = {},
  uploading = false,
  note,
  attachOff,
  onAttachOff,
  onSignIn,
  acting,
  refusal,
}: InputBoxProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const hasContent = value.trim().length > 0 || attachments.length > 0

  // Grow with the text, up to the cap.
  useLayoutEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    const h = Math.min(el.scrollHeight, maxTextareaHeight)
    el.style.height = `${h}px`
    el.style.overflowY = el.scrollHeight > maxTextareaHeight ? 'auto' : 'hidden'
  }, [value, maxTextareaHeight])

  useEffect(() => {
    if (focusKey === 0) return
    const el = textareaRef.current
    if (!el) return
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }, [focusKey])

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter') return
    const send = enterSends ? !e.shiftKey : e.metaKey || e.ctrlKey
    if (send) {
      e.preventDefault()
      if (hasContent && !uploading) onSendPrompt()
    }
  }

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = filesFrom(e.clipboardData)
    if (files.length) {
      e.preventDefault()
      onAddFiles(files)
    }
  }

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    const files = filesFrom(e.dataTransfer)
    if (files.length) onAddFiles(files)
  }

  const corner = (label: string, onClick: () => void, icon: ReactNode, disabled = false) => (
    <button type="button" aria-label={label} title={label} onClick={onClick} disabled={disabled} className={CORNER}>
      {icon}
    </button>
  )

  return (
    <div
      className="mx-auto w-full max-w-3xl rounded-2xl border border-border bg-muted/60 p-2 focus-within:border-muted-foreground/50"
      onDragOver={(e) => e.preventDefault()}
      onDrop={onDrop}
    >
      <div className="flex items-start justify-between">
        {corner('search history for this text', onSendSearch, <Search size={16} />, !hasContent)}
        {/* Where its question mark goes (§18): between the two buttons, over nothing. */}
        <span aria-hidden data-story="prompt" className="h-8 w-0.5" />
        {corner('send to the bloomwinnow secretary', onSendSecretary, <ClipboardPen size={16} />, !hasContent)}
      </div>
      <textarea
        ref={textareaRef}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        readOnly={uploading}
        placeholder={placeholder}
        rows={1}
        className="block w-full resize-none bg-transparent px-2 py-1 text-base outline-none placeholder:text-muted-foreground/60"
      />
      {grounding && isSearchGrounding(grounding.value) && (
        <p className="px-2 pb-1 font-mono text-[10px] text-muted-foreground">{comingNote(grounding.value)}</p>
      )}
      {refusal && (
        <p role="status" className="px-2 pb-1 text-right font-mono text-[11px] text-foreground">
          not sent: {refusal}
        </p>
      )}
      {acting && (
        <p role="status" className={`px-2 pb-1 text-right font-mono text-[11px] ${acting.on ? 'text-foreground' : 'text-muted-foreground'}`}>
          {acting.text}
        </p>
      )}
      <div className="flex items-end justify-between gap-2">
        {corner(attachOff ?? 'attach files', () => (attachOff ? onAttachOff?.() : fileRef.current?.click()), <Paperclip size={16} />, uploading)}
        <input
          ref={fileRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            onAddFiles(Array.from(e.target.files ?? []))
            e.target.value = ''
          }}
        />
        {/* The settings wrap onto a second line on a phone, so that the send button beside them stays in reach. */}
        <div className="flex min-w-0 flex-1 flex-wrap items-end justify-end gap-x-2">
        <div className={`flex min-w-0 grow flex-wrap gap-1 py-1 ${attachments.length ? 'basis-40' : 'basis-0'}`}>
          {attachments.map((a, i) => {
            const f = progress[a.id]
            const state = f === -1 ? 'failed' : a.upload ? 'uploaded' : f != null ? `${Math.floor(f * 100)}%` : ''
            return (
              <span
                key={a.id}
                className="relative flex max-w-full items-center gap-1 overflow-hidden rounded-md bg-muted px-2 py-0.5 text-xs text-foreground/80"
                title={`attachment ${i + 1}: ${a.file.name} · ${Math.ceil(a.file.size / 1024)} KB${state ? ` · ${state}` : ''}`}
              >
                {/* Upload progress, as a bar under the name. */}
                {f != null && f >= 0 && !a.upload && <span className="absolute inset-x-0 bottom-0 h-0.5 bg-foreground" style={{ width: `${f * 100}%` }} />}
                <span className="truncate">{a.file.name}</span>
                {state && <span className={`shrink-0 font-mono text-[10px] ${state === 'failed' ? 'text-foreground' : 'text-muted-foreground'}`}>{state}</span>}
                <button
                  type="button"
                  aria-label={`remove ${a.file.name}`}
                  onClick={() => onRemoveAttachment(a.id)}
                  disabled={uploading}
                  className="rounded-full hover:bg-background disabled:opacity-30"
                >
                  <X size={12} />
                </button>
              </span>
            )
          })}
        </div>
        {grounding && <GroundingPill {...grounding} />}
        {thinking && <ThinkingPill {...thinking} />}
        {onToggleCleanview && (
          <button
            type="button"
            onClick={onToggleCleanview}
            aria-pressed={!!cleanview}
            title={cleanview ? 'cleanview on: audit cards hidden' : 'cleanview off: every call shown as an audit card'}
            className={`mb-1 flex h-6 shrink-0 items-center gap-1 rounded-full border px-2 font-mono text-[10px] ${
              cleanview ? 'border-border text-foreground' : 'border-border text-muted-foreground'
            } hover:bg-muted hover:text-foreground`}
          >
            {cleanview ? <EyeOff size={12} /> : <Eye size={12} />}
            cleanview {cleanview ? 'on' : 'off'}
          </button>
        )}
        </div>
        {corner(uploading ? 'uploading the files…' : refusal ? `not sent: it would be refused. ${refusal}` : 'send prompt', onSendPrompt, <Send size={16} />, !hasContent || uploading || !!refusal)}
      </div>
      {note && (
        <p role="status" className="px-2 pt-1 font-mono text-[11px] text-foreground">
          {note}
          {note.includes(STALE_APP) && <ReloadButton />}
          {attachOff && note === attachOff && onSignIn && (
            <button type="button" onClick={onSignIn} className="ml-2 underline hover:text-foreground">
              sign in
            </button>
          )}
        </p>
      )}
    </div>
  )
}
