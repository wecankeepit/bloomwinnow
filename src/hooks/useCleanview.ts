import { useCallback, useState } from 'react'

const KEY = 'bloomwinnow.cleanview'

export function useCleanview() {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem(KEY) === '1'
    } catch {
      return false
    }
  })
  const toggle = useCallback(() => {
    setOn((v) => {
      try {
        localStorage.setItem(KEY, v ? '0' : '1')
      } catch {
        // storage unavailable (private mode): keep it in memory only
      }
      return !v
    })
  }, [])
  return { cleanview: on, toggleCleanview: toggle }
}
