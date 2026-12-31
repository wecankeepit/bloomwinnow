import type { DragEvent } from 'react'
import { GroundingPill, PLACEHOLDER, ThinkingPill, filesFrom, type GroundingProps, type ThinkingProps } from './InputBox'

interface Props {
  /** First keystroke or dropped/pasted files: hand off to the real box in the B panel. */
  onStart: (text: string, files: File[]) => void
  /** The same web-grounding pill as the B panel's box: chosen here, it carries into the turn. */
  grounding?: GroundingProps
  /** The same thinking pill as the B panel's box. */
  thinking?: ThinkingProps
}

/**
 * The input box as it appears in main on first load. It looks like the real one but
 * only exists to show the user that typing or dropping here is what starts things;
 * the first interaction opens the B panel and moves the content there.
 */
export function Simulacrum({ onStart, grounding, thinking }: Props) {
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    const files = filesFrom(e.dataTransfer)
    if (files.length) onStart('', files)
  }
  return (
    <div
      className="mx-auto w-full max-w-3xl rounded-2xl border border-border bg-muted/60 p-2"
      onDragOver={(e) => e.preventDefault()}
      onDrop={onDrop}
    >
      <div className="flex h-8 justify-center">
        <span aria-hidden data-story="prompt" className="h-8 w-0.5" />
      </div>
      <textarea
        value=""
        onChange={(e) => onStart(e.target.value, [])}
        onPaste={(e) => {
          const files = filesFrom(e.clipboardData)
          if (files.length) {
            e.preventDefault()
            onStart('', files)
          }
        }}
        placeholder={PLACEHOLDER}
        rows={2}
        aria-label="start a conversation"
        className="block w-full resize-none bg-transparent px-2 py-1 text-base outline-none placeholder:text-muted-foreground/60"
      />
      <div className="flex h-8 items-end justify-end gap-1 px-1">
        {grounding && <GroundingPill {...grounding} />}
        {thinking && <ThinkingPill {...thinking} />}
      </div>
    </div>
  )
}
