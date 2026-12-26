import { useCallback, useEffect, useRef, useState } from 'react'
import { isHorizontal, opposite, type Side, type Sizes, type Viewport } from './types'

const EMPTY: Sizes = { L: 0, T: 0, R: 0, B: 0 }

/** Below this many px a released drag snaps the panel closed. */
export const SNAP_CLOSED_PX = 16

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi)

function axisLength(side: Side, vp: Viewport) {
  return isHorizontal(side) ? vp.width : vp.height
}

function defaultSize(side: Side, vp: Viewport) {
  const axis = axisLength(side, vp)
  const target = isHorizontal(side)
    ? clamp(Math.round(axis * 0.3), 200, 400)
    : clamp(Math.round(axis * 0.25), 120, 300)
  return Math.min(target, axis)
}

/**
 * Apply the one hard constraint: opposite panels cannot overlap.
 * `winner` is the side the user is actively changing; it pushes its opposite.
 * With no winner (viewport resize) the lower-priority side gives way first
 * (R before L, B before T).
 */
function constrain(sizes: Sizes, vp: Viewport, winner?: Side): Sizes {
  const next = { ...sizes }
  for (const side of ['L', 'T', 'R', 'B'] as Side[]) {
    next[side] = clamp(next[side], 0, axisLength(side, vp))
  }
  const pairs: [Side, Side][] = [
    ['L', 'R'],
    ['T', 'B'],
  ]
  for (const [hi, lo] of pairs) {
    const axis = axisLength(hi, vp)
    if (next[hi] + next[lo] <= axis) continue
    const w = winner === hi || winner === lo ? winner : hi
    const l = opposite(w)
    next[l] = Math.max(0, axis - next[w])
  }
  return next
}

export function useShellLayout(viewport: Viewport) {
  const [sizes, setSizes] = useState<Sizes>(EMPTY)
  const lastOpen = useRef<Partial<Sizes>>({})
  const vpRef = useRef(viewport)
  vpRef.current = viewport

  // Re-clamp when the viewport changes (rotation, window resize, keyboard).
  useEffect(() => {
    setSizes((s) => {
      const c = constrain(s, viewport)
      return c.L === s.L && c.T === s.T && c.R === s.R && c.B === s.B ? s : c
    })
  }, [viewport])

  const setSize = useCallback((side: Side, px: number) => {
    setSizes((s) => constrain({ ...s, [side]: px }, vpRef.current, side))
  }, [])

  const remember = useCallback((side: Side, px: number) => {
    if (px >= SNAP_CLOSED_PX) lastOpen.current[side] = px
  }, [])

  const toggle = useCallback(
    (side: Side) => {
      setSizes((s) => {
        if (s[side] > 0) {
          remember(side, s[side])
          return constrain({ ...s, [side]: 0 }, vpRef.current, side)
        }
        const px = lastOpen.current[side] ?? defaultSize(side, vpRef.current)
        return constrain({ ...s, [side]: px }, vpRef.current, side)
      })
    },
    [remember],
  )

  const open = useCallback((side: Side, px?: number) => {
    setSizes((s) => {
      if (px === undefined && s[side] > 0) return s
      const target = px ?? lastOpen.current[side] ?? defaultSize(side, vpRef.current)
      return constrain({ ...s, [side]: target }, vpRef.current, side)
    })
  }, [])

  const closeAll = useCallback(() => {
    setSizes((s) => {
      for (const side of ['L', 'T', 'R', 'B'] as Side[]) remember(side, s[side])
      return EMPTY
    })
  }, [remember])

  /** Called when a drag ends: snap slivers closed, remember open sizes. */
  const settle = useCallback(
    (side: Side) => {
      setSizes((s) => {
        if (s[side] < SNAP_CLOSED_PX) {
          return s[side] === 0 ? s : constrain({ ...s, [side]: 0 }, vpRef.current, side)
        }
        remember(side, s[side])
        return s
      })
    },
    [remember],
  )

  return { sizes, setSize, toggle, open, closeAll, settle }
}
