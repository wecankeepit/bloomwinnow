import { useLayoutEffect, useRef, type ReactNode } from 'react'

interface Props {
  /** Reported whenever the content's natural height changes, so the panel can follow it. */
  onHeight: (px: number) => void
  className?: string
  children: ReactNode
}

/** Wraps a panel's content and measures its natural height. */
export function MeasuredPanel({ onHeight, className, children }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const report = () => onHeight(el.offsetHeight)
    report()
    const ro = new ResizeObserver(report)
    ro.observe(el)
    return () => ro.disconnect()
  }, [onHeight])
  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  )
}
