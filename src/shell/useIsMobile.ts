import { useEffect, useState } from 'react'

const QUERY = '(pointer: coarse), (max-width: 767px)'

/**
 * "Mobile" here means: coarse pointer (touch) OR a narrow viewport.
 * The only behavior that currently depends on it is the size of the
 * arrow controls and drag handles.
 */
export function useIsMobile(): boolean {
  const [isMobile, setIsMobile] = useState(() =>
    typeof window === 'undefined' ? false : window.matchMedia(QUERY).matches,
  )
  useEffect(() => {
    const mql = window.matchMedia(QUERY)
    const onChange = () => setIsMobile(mql.matches)
    mql.addEventListener('change', onChange)
    return () => mql.removeEventListener('change', onChange)
  }, [])
  return isMobile
}
