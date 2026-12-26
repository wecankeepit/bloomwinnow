import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

interface Props {
  /** The element the popover hangs beneath. */
  anchor: HTMLElement
  onClose: () => void
  children: ReactNode
}

const WIDTH = 440
const GAP = 4

/**
 * Floating panel anchored under an element, rendered through a portal so no scroll
 * container between the anchor and the body can clip or displace it. Closes on an
 * outside press or Escape.
 */
export function Popover({ anchor, onClose, children }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ top: 0, left: 0 })

  useLayoutEffect(() => {
    const place = () => {
      const r = anchor.getBoundingClientRect()
      const left = Math.max(8, Math.min(r.left, window.innerWidth - WIDTH - 8))
      setPos({ top: r.bottom + GAP, left })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [anchor])

  useEffect(() => {
    const down = (e: MouseEvent | TouchEvent) => {
      const t = e.target as Node
      if (ref.current?.contains(t) || anchor.contains(t)) return
      onClose()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('mousedown', down)
    document.addEventListener('touchstart', down)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('mousedown', down)
      document.removeEventListener('touchstart', down)
      document.removeEventListener('keydown', key)
    }
  }, [anchor, onClose])

  return createPortal(
    <div
      ref={ref}
      className="fixed z-50 max-h-[70vh] overflow-auto rounded-lg border border-border bg-background p-2 text-foreground shadow-xl"
      style={{ top: pos.top, left: pos.left, width: WIDTH, maxWidth: 'calc(100vw - 16px)' }}
    >
      {children}
    </div>,
    document.body,
  )
}
