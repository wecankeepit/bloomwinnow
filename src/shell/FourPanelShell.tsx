import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from 'lucide-react'
import { isHorizontal, SIDES, type MainInfo, type PanelInfo, type Side, type Viewport } from './types'
import { useIsMobile } from './useIsMobile'
import { useShellLayout } from './useShellLayout'

export interface FourPanelShellProps {
  left: (info: PanelInfo) => ReactNode
  top: (info: PanelInfo) => ReactNode
  right: (info: PanelInfo) => ReactNode
  bottom: (info: PanelInfo) => ReactNode
  main: (info: MainInfo) => ReactNode
  topLeftExtra?: (info: MainInfo) => ReactNode
  /** Extra controls before the B and R arrows in main's bottom-right cluster. */
  bottomRightExtra?: (info: MainInfo) => ReactNode
  /** Fired when the user finishes dragging a panel edge or arrow (not on taps or programmatic changes). */
  onUserResize?: (side: Side) => void
}

const METRICS = {
  desktop: { tab: 40, gap: 12, inset: 16, icon: 20, strip: 8 },
  mobile: { tab: 34, gap: 8, inset: 10, icon: 18, strip: 16 },
}

/** A phone's page with little height (317 by 424 with a box at its foot): the buttons sit closer to the corners and main's bar has two low rows beside them. */
const SHORT = 480
/** From this width a page in main has room beside the round buttons (Tailwind's @3xl). */
const WIDE = 768

const Z = { L: 14, T: 13, R: 12, B: 11 } as const

/** Hairline on each panel's inner edge, toward main. */
const BORDER: Record<Side, string> = {
  L: 'border-r border-border',
  T: 'border-b border-border',
  R: 'border-l border-border',
  B: 'border-t border-border',
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi)

export function FourPanelShell({ left, top, right, bottom, main, topLeftExtra, bottomRightExtra, onUserResize }: FourPanelShellProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const [viewport, setViewport] = useState<Viewport>({ width: 0, height: 0 })
  const isMobile = useIsMobile()
  const short = isMobile && viewport.height > 0 && viewport.height < SHORT
  const m = isMobile ? { ...METRICS.mobile, ...(short ? { inset: 5 } : {}) } : METRICS.desktop
  const { sizes, setSize, toggle, open, closeAll, settle } = useShellLayout(viewport)
  const [tlWidth, setTlWidth] = useState(0)
  const [brWidth, setBrWidth] = useState(0)

  useLayoutEffect(() => {
    const el = rootRef.current
    if (!el) return
    const measure = () => setViewport({ width: el.clientWidth, height: el.clientHeight })
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // ---- drag handling -------------------------------------------------
  const drag = useRef<{ side: Side; pointerId: number; startPos: number; startSize: number; moved: boolean } | null>(null)

  const onPointerDown = useCallback(
    (side: Side) => (e: React.PointerEvent<HTMLElement>) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return
      e.preventDefault()
      e.currentTarget.setPointerCapture(e.pointerId)
      drag.current = {
        side,
        pointerId: e.pointerId,
        startPos: isHorizontal(side) ? e.clientX : e.clientY,
        startSize: sizes[side],
        moved: false,
      }
    },
    [sizes],
  )

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      const d = drag.current
      if (!d || d.pointerId !== e.pointerId) return
      const pos = isHorizontal(d.side) ? e.clientX : e.clientY
      const delta = pos - d.startPos
      if (!d.moved && Math.abs(delta) < 4) return
      d.moved = true
      // L and T grow toward +x/+y; R and B grow toward -x/-y.
      const sign = d.side === 'L' || d.side === 'T' ? 1 : -1
      setSize(d.side, d.startSize + sign * delta)
    },
    [setSize],
  )

  const endDrag = useCallback(
    (toggleOnTap: boolean) => (e: React.PointerEvent<HTMLElement>) => {
      const d = drag.current
      if (!d || d.pointerId !== e.pointerId) return
      drag.current = null
      if (d.moved) {
        settle(d.side)
        onUserResize?.(d.side)
      } else if (toggleOnTap) toggle(d.side)
    },
    [settle, toggle, onUserResize],
  )

  useEffect(() => {
    const cancel = () => {
      const d = drag.current
      if (d) {
        drag.current = null
        settle(d.side)
      }
    }
    window.addEventListener('blur', cancel)
    return () => window.removeEventListener('blur', cancel)
  }, [settle])

  // ---- geometry ---------------------------------------------------------
  const { width: W, height: H } = viewport
  const { L, T, R, B } = sizes
  const mainRect = { left: L, top: T, width: Math.max(0, W - L - R), height: Math.max(0, H - T - B) }

  const panelStyle: Record<Side, React.CSSProperties> = {
    L: { left: 0, top: 0, bottom: 0, width: L },
    T: { left: L, top: 0, right: 0, height: T },
    R: { top: T, right: 0, bottom: 0, width: R },
    B: { left: L, right: R, bottom: 0, height: B },
  }

  /** Position of each panel's inner boundary line along its axis. */
  const boundary: Record<Side, number> = { L, T, R: W - R, B: H - B }

  const stripStyle = (side: Side): React.CSSProperties => {
    const s = m.strip
    if (side === 'L' || side === 'R') return { left: boundary[side] - s / 2, top: 0, bottom: 0, width: s, cursor: 'col-resize' }
    return { top: boundary[side] - s / 2, left: 0, right: 0, height: s, cursor: 'row-resize' }
  }

  /** Cluster anchors: main's top-left and bottom-right corners, inset, clamped on screen.
   *  Cluster widths are measured, since extras may hold any number of controls. */
  const mainInfo: MainInfo = { rect: mainRect, sizes, viewport, isMobile, closeAll, toggle, open, setSize }
  const tlExtra = topLeftExtra?.(mainInfo)
  const brExtra = bottomRightExtra?.(mainInfo)
  const measure = (set: (w: number) => void) => (el: HTMLDivElement | null) => {
    if (el) set(el.offsetWidth)
  }
  const tlRef = measure((w) => w !== tlWidth && setTlWidth(w))
  const brRef = measure((w) => w !== brWidth && setBrWidth(w))
  /** Extras size themselves with var(--tab) so they match the arrows. */
  const tabVar = { '--tab': `${m.tab}px` } as React.CSSProperties
  const topLeftStyle: React.CSSProperties = {
    ...tabVar,
    left: clamp(L + m.inset, 0, Math.max(0, W - tlWidth)),
    top: clamp(T + m.inset, 0, Math.max(0, H - m.tab)),
    gap: m.gap,
  }
  const bottomRightStyle: React.CSSProperties = {
    ...tabVar,
    right: clamp(R + m.inset, 0, Math.max(0, W - brWidth)),
    bottom: clamp(B + m.inset, 0, Math.max(0, H - m.tab)),
    gap: m.gap,
  }

  const strip = short && mainRect.width < WIDE
  /** What the round buttons cover of main's corners, for a page that keeps its rows clear of them. */
  const clear = {
    '--shell-tl': `${tlWidth + m.inset + m.gap}px`,
    '--shell-br': `${brWidth + m.inset + m.gap}px`,
    '--shell-foot': `${m.tab + m.inset + (short ? 3 : 6)}px`,
    // The bar at main's top: its rows, and what hangs under it. On a short screen both rows stand beside the buttons,
    // and what is announced goes into the strip at the foot instead of over the text.
    '--shell-top': short ? '1px' : `${m.inset}px`,
    '--shell-row': short ? '24px' : `${m.tab}px`,
    '--shell-prompt': short ? '24px' : '32px',
    '--shell-dots': short ? '20px' : '40px',
    '--shell-dots-l': short ? `${tlWidth + m.inset + m.gap}px` : '12px',
    '--shell-air': strip ? '8px' : '44px',
    '--shell-say': strip ? `${mainRect.height - m.tab - m.inset - 3}px` : '100%',
    '--shell-say-r': strip ? `${brWidth + m.inset + m.gap}px` : '12px',
  } as React.CSSProperties

  const Icon = (side: Side) => {
    const open = sizes[side] > 0
    const props = { size: m.icon, strokeWidth: 2 }
    switch (side) {
      case 'L':
        return open ? <ChevronLeft {...props} /> : <ChevronRight {...props} />
      case 'R':
        return open ? <ChevronRight {...props} /> : <ChevronLeft {...props} />
      case 'T':
        return open ? <ChevronUp {...props} /> : <ChevronDown {...props} />
      case 'B':
        return open ? <ChevronDown {...props} /> : <ChevronUp {...props} />
    }
  }

  const renderers: Record<Side, (info: PanelInfo) => ReactNode> = { L: left, T: top, R: right, B: bottom }
  const names: Record<Side, string> = { L: 'history', T: 'models', R: 'right panel', B: 'prompt' }

  const info = (side: Side): PanelInfo => ({
    side,
    size: sizes[side],
    fraction: (isHorizontal(side) ? W : H) ? sizes[side] / (isHorizontal(side) ? W : H) : 0,
    open: sizes[side] > 0,
    viewport,
    isMobile,
    toggle: () => toggle(side),
    setSize: (px) => setSize(side, px),
  })

  const arrowButton = (side: Side) => (
    <button
      key={side}
      type="button"
      aria-label={`${sizes[side] > 0 ? 'close' : 'open'} ${names[side]}`}
      className="flex shrink-0 items-center justify-center rounded-full border border-border bg-background text-foreground hover:bg-muted"
      style={{
        width: m.tab,
        height: m.tab,
        touchAction: 'none',
        cursor: isHorizontal(side) ? 'col-resize' : 'row-resize',
      }}
      onPointerDown={onPointerDown(side)}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag(true)}
      onPointerCancel={endDrag(false)}
      // A key or an assistant presses without a pointer.
      onClick={(e) => { if (e.detail === 0) toggle(side) }}
    >
      {Icon(side)}
    </button>
  )

  return (
    <div ref={rootRef} className="fixed inset-x-0 top-0 overflow-clip select-none bg-background text-foreground" style={{ bottom: 'var(--wikiware-room, 0px)' }}>
      {/* main; the box at the foot of the page puts its answers at the end of it (src/wikiwareBox.ts) */}
      <div id="results" role="main" className="absolute overflow-auto" style={{ ...mainRect, ...clear, zIndex: 0 }}>
        {W > 0 && main(mainInfo)}
      </div>

      {/* panels */}
      {SIDES.map((side) => (
        <div
          key={side}
          className={`absolute overflow-auto bg-background ${BORDER[side]}`}
          style={{ ...panelStyle[side], zIndex: Z[side] }}
          role="region"
          aria-label={names[side]}
          aria-hidden={sizes[side] === 0}
        >
          {sizes[side] > 0 && renderers[side](info(side))}
        </div>
      ))}

      {/* drag strips along each boundary (invisible, wide hit area) */}
      {SIDES.map((side) => (
        <div
          key={`strip-${side}`}
          className="absolute"
          style={{ ...stripStyle(side), zIndex: 20 + Z[side], touchAction: 'none' }}
          onPointerDown={onPointerDown(side)}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag(false)}
          onPointerCancel={endDrag(false)}
        />
      ))}

      {/* control clusters */}
      <div ref={tlRef} className="absolute flex items-center" style={{ ...topLeftStyle, zIndex: 50 }}>
        {arrowButton('L')}
        {arrowButton('T')}
        {tlExtra}
      </div>
      <div ref={brRef} className="absolute flex items-center" style={{ ...bottomRightStyle, zIndex: 50 }}>
        {brExtra}
        {arrowButton('B')}
        {arrowButton('R')}
      </div>
    </div>
  )
}
