import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { Check, X } from 'lucide-react'
import type { Peer } from '../council/council'
import { RESEARCH_CANCEL, researching } from '../council/long'
import { dotsOf, promptState, startingStory, type Dot, type Dots, type PromptState, type Story } from '../council/story'
import { useEdges } from './edges'
import { armTone, playTone } from '../council/tone'
import type { EventView, PendingPrompt, TurnView } from '../hooks/useConversation'

/*
 * What stays in view while the reader scrolls (run contract §5): a button per prompt, and a dot per agent of
 * the prompt in view, filled in the order the answers came. Its height never changes, so it moves nothing.
 */

const PENDING = 'pending'
/** Between the bar and a prompt brought under it: the waiting line hangs there without covering the prompt, except on a short screen, where that line has the strip at the foot. */
const airOf = (view: HTMLElement) => parseFloat(getComputedStyle(view).getPropertyValue('--shell-air')) || 0
/** Under the last turn (pb-8). */
const FOOT = 32

/** The prompt under the bar, and whether its lines of work can be seen. */
export interface Seen {
  id?: string
  work: boolean
  /** The turns whose end can be seen. */
  ends: string
}

/**
 * The part of the page that scrolls, as the bar needs it: which prompt is in view, how to bring something
 * under the bar, and the room the last turn needs so that it can always reach the top.
 */
export function useView(root: RefObject<HTMLDivElement | null>, turns: string) {
  const [seen, setSeen] = useState<Seen>({ work: true, ends: '' })
  const [room, setRoom] = useState(0)
  const parts = useCallback(() => {
    const view = root.current?.closest<HTMLElement>('#results')
    const bar = root.current?.querySelector<HTMLElement>('[data-bar]')
    const foot = root.current?.querySelector<HTMLElement>('[data-foot]')?.offsetHeight ?? 0
    return view && bar ? { view, bar, foot } : undefined
  }, [root])
  const reveal = useCallback(
    (turn: string, { part, at }: { part?: string; /** At once, without gliding there. */ at?: 'once' } = {}) => {
      const p = parts()
      const block = [...(root.current?.querySelectorAll<HTMLElement>('[data-turn]') ?? [])].find((e) => e.dataset.turn === turn)
      const el = part ? block?.querySelector(part) : block
      if (!p || !el) return
      const top = p.view.scrollTop + el.getBoundingClientRect().top - p.view.getBoundingClientRect().top - p.bar.offsetHeight - (part ? 0 : airOf(p.view))
      // A long way is a jump: gliding past many prompts takes seconds, and pictures that load on the way would move the goal.
      const far = Math.abs(top - p.view.scrollTop) > 3 * p.view.clientHeight
      p.view.scrollTo({ top, behavior: at === 'once' || far || matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
    },
    [parts, root],
  )
  useLayoutEffect(() => {
    const p = parts()
    if (!p) return
    const look = () => {
      const under = p.bar.getBoundingClientRect().bottom
      const foot = p.view.getBoundingClientRect().bottom - p.foot
      const blocks = [...(root.current?.querySelectorAll<HTMLElement>('[data-turn]') ?? [])]
      const block = blocks.filter((b) => b.getBoundingClientRect().top <= under + airOf(p.view) + 1).at(-1) ?? blocks[0]
      const work = block?.querySelector('[data-work]')?.getBoundingClientRect()
      const ends = blocks
        .filter((b) => {
          const e = (b.querySelector('[data-joined="end"]') ?? [...b.querySelectorAll('[data-joined]')].at(-1))?.getBoundingClientRect()
          return !!e && e.top + 24 <= foot && e.bottom > under
        })
        .map((b) => b.dataset.turn)
        .join()
      const next: Seen = { ...(block ? { id: block.dataset.turn! } : {}), work: !work || (work.top + 24 <= foot && work.bottom > under), ends }
      setSeen((s) => (s.id === next.id && s.work === next.work && s.ends === next.ends ? s : next))
    }
    const size = () => {
      setRoom(Math.max(0, p.view.clientHeight - p.bar.offsetHeight - airOf(p.view) - FOOT - p.foot))
      look()
    }
    size()
    // What joins changes the content's height and not the view's: both are watched.
    const watch = new ResizeObserver(size)
    watch.observe(p.view)
    if (root.current) watch.observe(root.current)
    p.view.addEventListener('scroll', look, { passive: true })
    return () => {
      watch.disconnect()
      p.view.removeEventListener('scroll', look)
    }
  }, [parts, root, turns])
  return { seen, room, reveal }
}

const solid = (peer: Peer | undefined) => (peer?.color && /^#/.test(peer.color) ? peer.color : 'var(--muted-foreground)')

const Ring = ({ children }: { children?: React.ReactNode }) => (
  <span className="relative flex size-4 items-center justify-center">
    <span aria-hidden className="absolute inset-0 animate-spin rounded-full border-2 border-dotted border-current [animation-duration:3s] motion-reduce:animate-none" />
    {children}
  </span>
)

/** One prompt: its number brings it into view; while it runs, the square before it stops it. */
function PromptButton({ n, state, current, onShow, onStop }: { n: number; state: PromptState | 'sending'; current: boolean; onShow: () => void; onStop?: () => void }) {
  const running = state === 'running' || state === 'stopping' || state === 'sending'
  const said = { running: 'at work', sending: 'on its way', stopping: 'stopping', done: 'finished', stopped: 'stopped', failed: 'ended early' }[state]
  const tone = current ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground'
  return (
    <span data-prompt={n} className={`flex h-[var(--shell-prompt)] shrink-0 items-stretch overflow-hidden rounded-lg border border-border text-sm ${tone}`}>
      {running && (
        <button type="button" aria-label={`stop P${n}`} title={state === 'running' ? `stop P${n}` : said} disabled={state !== 'running' || !onStop} onClick={onStop} className="flex items-center pr-1 pl-2">
          <Ring>{state === 'running' && <span aria-hidden className="size-1.5 bg-current" />}</Ring>
        </button>
      )}
      <button type="button" aria-label={`P${n}, ${said}`} {...(current ? { 'aria-current': true } : {})} onClick={onShow} className={`flex items-center gap-1 ${running ? 'pr-2.5 pl-1' : 'px-2.5'}`}>
        P{n}
        {state === 'done' && <Check size={14} aria-hidden />}
        {state === 'stopped' && <span aria-hidden className="size-2 bg-current" />}
        {state === 'failed' && <X size={14} aria-hidden />}
      </button>
    </span>
  )
}

const GRAY = 'color-mix(in srgb, var(--muted-foreground) 55%, transparent)'

function DotButton({ dot, peers, faded, still, onGo }: { dot: Dot; peers: Peer[]; faded: boolean; /** Nothing is at work: a gray dot rests. */ still: boolean; onGo: () => void }) {
  const color = solid(peers.find((p) => p.id === dot.peerId))
  return (
    <button type="button" data-dot={dot.key} data-state={dot.state} aria-label={dot.says} title={dot.says} onClick={onGo} className="flex h-full max-h-7 max-w-6 min-w-4 flex-1 items-center justify-center">
      {dot.state === 'waiting' ? (
        <span className={`size-3.5 shrink-0 rounded-full ${still ? '' : 'animate-pulse motion-reduce:animate-none'}`} style={{ background: GRAY }} />
      ) : dot.state === 'in' ? (
        <span className={`size-3.5 shrink-0 rounded-full transition-opacity ${faded ? 'opacity-40' : ''}`} style={{ background: color }} />
      ) : (
        // Not an answer: a ring in the agent's color, with the mark that says why.
        <span className="flex size-3.5 shrink-0 items-center justify-center rounded-full border-2 text-[10px] leading-none font-bold text-foreground" style={{ borderColor: color }}>
          {dot.state === 'asks' ? '?' : <X size={8} strokeWidth={4} aria-hidden />}
        </span>
      )}
    </button>
  )
}

/** The large dot: gray until the final answer is in, then a pie of the agents behind it. */
function FinalDot({ final, peers, onGo }: { final: NonNullable<Dots['final']>; peers: Peer[]; onGo: () => void }) {
  const share = 100 / Math.max(1, final.peerIds.length)
  const pie = `conic-gradient(${final.peerIds.map((id, i) => `${solid(peers.find((p) => p.id === id))} ${i * share}% ${(i + 1) * share}%`).join(', ')})`
  return (
    <button type="button" data-dot="final" data-state={final.state} aria-label={final.says} title={final.says} onClick={onGo} className="flex h-full max-h-7 w-7 shrink-0 items-center justify-center">
      {final.state === 'none' ? (
        <span className="size-5 rounded-full border-2" style={{ borderColor: GRAY }} />
      ) : (
        <span className={`size-5 rounded-full ${final.state === 'waiting' ? 'animate-pulse motion-reduce:animate-none' : ''}`} style={{ background: final.state === 'in' ? pie : GRAY }} />
      )}
    </button>
  )
}

/** Stopping asks once: it can't be undone, and an agent may have worked for minutes. */
function StopQuestion({ n, research, onStop, onKeep }: { n: number; research: boolean; onStop: () => void; onKeep: () => void }) {
  const first = useRef<HTMLButtonElement>(null)
  useEffect(() => first.current?.focus(), [])
  const button = 'rounded-md border border-border px-3 py-1 text-foreground hover:bg-muted'
  return (
    <div
      role="alertdialog"
      aria-label={`stop P${n}?`}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onKeep()
      }}
      className="absolute top-full left-1/2 z-10 mt-2 w-[min(22rem,calc(100%-1.5rem))] -translate-x-1/2 rounded-xl border border-border bg-background p-3 text-sm shadow-lg"
    >
      <div>
        Stop P{n}? This can’t be undone; what has come in stays.{research ? ` Also, ${RESEARCH_CANCEL}.` : ''}
      </div>
      <div className="mt-2.5 flex gap-2">
        <button type="button" className={button} onClick={onStop}>stop now</button>
        <button ref={first} type="button" className={button} onClick={onKeep}>keep going</button>
      </div>
    </div>
  )
}

export function ProgressBar({ turns, stories, pending, seen, reveal, onCancel }: { turns: TurnView[]; stories: Story[]; pending: PendingPrompt | null; seen: Seen; reveal: ReturnType<typeof useView>['reveal']; onCancel?: (tid: string) => Promise<void> }) {
  const [asking, setAsking] = useState<string>()
  /** Asked to stop here; the turn says so itself a moment later. */
  const [stopping, setStopping] = useState<string>()
  const last = pending ? PENDING : turns.at(-1)?.id
  const id = seen.id === PENDING && !pending ? last : (seen.id ?? last)
  const turn = turns.find((t) => t.id === id)
  const peers = turn?.council.peers ?? pending?.peers ?? []
  const story = turn ? stories[turns.indexOf(turn)]! : startingStory(pending?.peers ?? [])
  const dots = dotsOf(turn ?? { council: { peers } as TurnView['council'] }, story)
  const state = turn ? promptState(turn) : 'running'
  const active = state === 'running' || state === 'stopping'
  const asked = turns.findIndex((t) => t.id === asking && promptState(t) === 'running')
  const research = asked >= 0 && (!!turns[asked]!.parked?.waitingOn.some((w) => w.long) || turns[asked]!.events.some((e: EventView) => !!researching(e)))

  // A prompt that ended while its end was out of view says so under the bar until the reader has seen it.
  // A final answer that comes while the page is open is heard once, too.
  const was = useRef(new Map<string, PromptState>())
  const [news, setNews] = useState<string>()
  useEffect(() => {
    for (const t of turns) {
      const now = promptState(t)
      const then = was.current.get(t.id)
      if ((then === 'running' || then === 'stopping') && (now === 'done' || now === 'failed')) setNews(t.id)
      if (then === 'running' && now === 'done') void playTone()
      // Opened again, a turn counts from when its calls are here.
      if (!t.loading) was.current.set(t.id, now)
    }
  }, [turns])
  const running = !!pending || turns.some((t) => promptState(t) === 'running')
  useEffect(() => {
    if (!running) return
    const arm = () => armTone()
    const presses = ['pointerup', 'keydown'] as const
    for (const p of presses) window.addEventListener(p, arm, true)
    return () => { for (const p of presses) window.removeEventListener(p, arm, true) }
  }, [running])
  const ended = turns.findIndex((t) => t.id === news)
  const read = ended >= 0 && seen.ends.split(',').includes(news!)
  useEffect(() => {
    if (read) setNews(undefined)
  }, [read])
  const newsLine = ended < 0 || read ? undefined : `${turns[ended]!.id === id ? '' : `P${ended + 1}: `}${turns[ended]!.status !== 'done' ? 'this ended early' : turns[ended]!.synthesis ? 'the final answer is in' : 'the answer is in'}`

  // The prompt in view stays in sight in a long row of buttons.
  const row = useRef<HTMLDivElement>(null)
  const edges = useEdges(row)
  const n = turn ? turns.indexOf(turn) + 1 : turns.length + 1
  useEffect(() => {
    const box = row.current
    const b = box?.querySelector<HTMLElement>(`[data-prompt="${n}"]`)
    if (box && b) box.scrollTo({ left: b.offsetLeft - (box.clientWidth - b.offsetWidth) / 2 })
  }, [n, turns.length])

  const go = (part: string) => id && reveal(id, { part })
  return (
    <div data-bar className="@container sticky top-0 z-10 border-b border-border bg-background">
      {/* Beside main's round buttons, which lie over its top left corner (shell); under them there is room in the middle of a wide panel. */}
      <div className="pr-3 pl-[var(--shell-tl)] @3xl:pr-[var(--shell-tl)]" style={{ paddingTop: 'var(--shell-top)' }}>
        <div ref={row} className="relative flex items-center overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" style={{ height: 'var(--shell-row)', ...edges }}>
          <div className="mx-auto flex shrink-0 gap-2">
          {turns.map((t, i) => {
            const s = promptState(t)
            return (
              <PromptButton
                key={t.id}
                n={i + 1}
                state={s === 'running' && stopping === t.id ? 'stopping' : s}
                current={t.id === id}
                onShow={() => reveal(t.id)}
                {...(onCancel ? { onStop: () => setAsking((a) => (a === t.id ? undefined : t.id)) } : {})}
              />
            )
          })}
          {pending && <PromptButton n={turns.length + 1} state="sending" current={id === PENDING} onShow={() => reveal(PENDING)} />}
          </div>
        </div>
      </div>
      <div className="flex h-[var(--shell-dots)] items-center justify-center pr-3 pl-[var(--shell-dots-l)] @3xl:pr-[var(--shell-dots-l)]" role="group" aria-label={`the agents of P${n}`}>
        {dots.agents.map((d) => (
          <DotButton key={d.key} dot={d} peers={peers} faded={dots.final?.state === 'in'} still={!active && !turn?.generating?.length} onGo={() => go(d.state === 'waiting' ? '[data-work]' : `[data-joined="${d.key}"], [data-moved="${d.key}"]`)} />
        ))}
        {dots.final && <FinalDot final={dots.final} peers={peers} onGo={() => go(dots.final!.state === 'waiting' ? '[data-work]' : '[data-joined="end"]')} />}
      </div>
      {asked >= 0 ? (
        <StopQuestion
          n={asked + 1}
          research={research}
          onKeep={() => setAsking(undefined)}
          onStop={() => {
            const tid = turns[asked]!.id
            setAsking(undefined)
            setStopping(tid)
            void onCancel?.(tid).catch(() => setStopping(undefined))
          }}
        />
      ) : (
        // What can't be seen from here hangs under the bar and moves nothing: that a prompt has ended, else what is awaited
        // (that line stands with the agents' lines).
        <div role="status" className="pointer-events-none absolute right-[var(--shell-say-r)] left-3 flex justify-center pt-2" style={{ top: 'var(--shell-say)' }}>
          {(newsLine || (active && story.waiting && !seen.work)) && (
            <button
              type="button"
              data-waiting={newsLine ? 'news' : 'work'}
              onClick={() => (newsLine ? reveal(news!, { part: turns[ended]!.council.peers.length > 1 ? '[data-joined="end"]' : '[data-joined]' }) : go('[data-work]'))}
              className={`pointer-events-auto max-w-full truncate rounded-full border border-border bg-background px-2.5 py-1 text-xs shadow-sm sm:text-[13px] ${newsLine ? 'font-medium' : 'text-muted-foreground hover:text-foreground'}`}
            >
              {newsLine ? newsLine[0]!.toUpperCase() + newsLine.slice(1) : story.waiting}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
