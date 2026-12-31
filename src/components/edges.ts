import { useEffect, useState, type CSSProperties, type RefObject } from 'react'

/** A row that scrolls sideways fades at the edge where it goes on, so nothing looks cut off by mistake. */
export function useEdges(ref: RefObject<HTMLElement | null>): CSSProperties {
  const [more, setMore] = useState({ left: false, right: false })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const look = () => {
      const left = el.scrollLeft > 1
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1
      setMore((m) => (m.left === left && m.right === right ? m : { left, right }))
    }
    look()
    const watch = new ResizeObserver(look)
    watch.observe(el)
    if (el.firstElementChild) watch.observe(el.firstElementChild)
    el.addEventListener('scroll', look, { passive: true })
    return () => {
      watch.disconnect()
      el.removeEventListener('scroll', look)
    }
  }, [ref])
  if (!more.left && !more.right) return {}
  return { maskImage: `linear-gradient(to right, ${more.left ? 'transparent, black 28px' : 'black'}, ${more.right ? 'black calc(100% - 28px), transparent' : 'black'})` }
}
