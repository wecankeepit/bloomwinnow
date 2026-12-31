/**
 * Resumable turns (docs/run-contract.md §14.4): what lets a later leg rebuild a turn from its
 * document and events.
 *
 *   callKey        a logical call's identity: step, the seat (its surrogate apart), the exact
 *                  messages and params, and its occurrence; equal across legs because every
 *                  input is rebuilt from recorded results
 *   seeded         a PRNG from a string, so the grading shuffle and the retest pick are the
 *                  same in every leg
 *   ArrivalGate    responses arrive in a later leg in the order the first legs recorded, so
 *                  the cadence forms the same grade batches
 *   resultOfEvent  a finished event as the call result the pipeline expects
 *   Parked         thrown through a leg's flow when it parks
 */
import { createHash } from 'node:crypto'
import type { ChatResult } from './oaistream.js'
import type { ChatMessage, Event, EventStep, Turn } from './run-types.js'

/** Thrown out of waits when the leg parks; never recorded as a failure. */
export class Parked extends Error {
  constructor() {
    super('parked')
  }
}

/** The base of a call key: step, seat key and a hash of exactly what is sent. */
export function callBase(step: EventStep, seatKey: string, messages: ChatMessage[], params: unknown, extra = ''): string {
  const h = createHash('sha256').update(JSON.stringify([step, seatKey, messages, params, extra])).digest('hex').slice(0, 20)
  return `${step}|${seatKey}|${h}`
}

/** Occurrence counter: the nth call of the same base in this leg's flow gets `#n`. */
export class KeyCounter {
  private seen = new Map<string, number>()
  next(base: string): string {
    const n = (this.seen.get(base) ?? 0) + 1
    this.seen.set(base, n)
    return `${base}#${n}`
  }
}

/** mulberry32 seeded from a string: the same sequence in every leg. */
export function seeded(seed: string): () => number {
  let a = createHash('sha256').update(seed).digest().readUInt32LE(0)
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Arrivals in a later leg follow the recorded order: a seat waits until every seat recorded
 * before it has arrived or is gone (dropped this leg). Seats not recorded arrive as they come,
 * after all recorded ones, and are appended.
 */
export class ArrivalGate {
  private done = new Set<string>()
  private waiters: Array<() => void> = []
  constructor(private recorded: readonly string[]) {}

  /** True when this seat is recorded (its turn comes in order). */
  recordedHas(peerId: string): boolean {
    return this.recorded.includes(peerId)
  }

  /** Resolves when every seat recorded before `peerId` has arrived or is gone. */
  async ready(peerId: string): Promise<void> {
    const idx = this.recorded.indexOf(peerId)
    const before = idx < 0 ? [...this.recorded] : this.recorded.slice(0, idx)
    while (!before.every((p) => this.done.has(p))) await new Promise<void>((r) => this.waiters.push(r))
  }

  /** A seat arrived, or will not arrive this leg. */
  settle(peerId: string) {
    this.done.add(peerId)
    const w = this.waiters
    this.waiters = []
    for (const r of w) r()
  }
}

type DroppedSeat = NonNullable<Turn['dropped']>[number]

/**
 * §5 a dropped seat as the turn records it: `after`, how many answers had joined before it, is its place on the
 * page. A later leg that comes to the same drop keeps the first entry's place, so arrayUnion adds nothing.
 */
export function dropEntry(recorded: Turn['dropped'], d: Omit<DroppedSeat, 'after'>, joined: number): DroppedSeat {
  const had = recorded?.find((x) => x.peerId === d.peerId && x.eventId === d.eventId)
  const after = had ? had.after : joined
  return { ...d, ...(after != null ? { after } : {}) }
}

/** A finished event as the call result (the parts the pipeline reads). */
export function resultOfEvent(e: Event): ChatResult {
  // The call's own outcome when recorded (a salvage retry marks a returned call 'error').
  const ok = e.callOk ?? (e.status === 'ok' || e.status === 'salvaged')
  const r: ChatResult = { ok, text: e.response?.text ?? '', tries: 1 }
  if (e.response?.finish) r.finish = e.response.finish
  if (e.response?.usage) r.usage = e.response.usage
  if (e.response?.raw) r.raw = e.response.raw
  if (e.error) r.error = e.error
  const status = /\bHTTP (\d{3})\b/.exec(e.error ?? '')?.[1]
  if (status) r.status = Number(status)
  return r
}

/** Media calls (§13.6): a dead leg's unfinished one is closed, never resubmitted. */
export const isMediaEvent = (e: Pick<Event, 'request'>) => /^openrouter:\/api\/v1\/(images|videos|audio)|^fal:queue\//.test(e.request?.endpoint ?? '')

/** A turn stays open at most this long (§14.4); after it, what is missing fails. */
export const TURN_MAX_MS = 60 * 60_000
export const LONG_TURN_MAX_MS = 150 * 60_000
export const PROGRAM_TURN_MAX_MS = LONG_TURN_MAX_MS
/**
 * §14.11 a seat on a program surface, read from its root alone (no catalog here): `<surface>@bridge`
 * whose surface id has no dot (every web site's id is a host name; the page reads it so too, §14.11b).
 */
export const programRoot = (root: unknown): boolean => typeof root === 'string' && /^[a-z0-9][a-z0-9-]*@bridge$/.test(root)
/**
 * How long this turn may last: 150 minutes with a research seat (`long` on a seat, set by runTurn)
 * or a program seat (§14.11), else 60.
 */
export const turnMaxOf = (council: { peers?: Array<{ long?: unknown; root?: unknown }> } | undefined): number =>
  council?.peers?.some((p) => p.long === true) ? LONG_TURN_MAX_MS : council?.peers?.some((p) => programRoot(p.root)) ? PROGRAM_TURN_MAX_MS : TURN_MAX_MS
/** A leg works at most about this long before parking (the trigger's timeout is 540 s). */
export const LEG_MS = 470_000

/**
 * §14.4 a leg killed outright (out of memory, a lost instance) leaves no wake. A leg cannot run
 * past its function's timeout (540 s, LEG_MS 470 s plus parking), so a claim older than this is
 * dead for certain: a slow leg is never taken for one.
 */
export const LEG_TIMEOUT_MS = 540_000
export const LEG_DEAD_MS = LEG_TIMEOUT_MS + 60_000
export const legDead = (claimedAt: number, now: number) => now - claimedAt > LEG_DEAD_MS

/** The statuses a turn has while one of its legs runs. */
export const RUNNING: ReadonlySet<string> = new Set(['responding', 'grading', 'synthesizing'])

/**
 * §14.4/§13.6 what a later leg does with an event its leg left unfinished: a paid generation is
 * closed as an error and returned as recorded (never resubmitted); any other call closes and is
 * called again. Undefined: the event is finished, or waits on the bridge.
 */
export function unfinishedOf(ev: Pick<Event, 'status' | 'request'>): { patch: { status: 'error'; error: string; done?: true }; memo: boolean } | undefined {
  if (ev.status !== 'pending' && ev.status !== 'streaming') return undefined
  if (isMediaEvent(ev)) return { patch: { status: 'error', error: 'left unfinished when its leg ended; a paid generation is never resubmitted', done: true }, memo: true }
  return { patch: { status: 'error', error: 'left unfinished when its leg ended; called again' }, memo: false }
}
