/**
 * Late results (run contract §13.6): a paid media job that outlives the turn's clock is not
 * failed or re-run. Its event is 'awaiting' (Event.awaiting); a sweep every 5 minutes stores
 * the files, or records that the job failed or expired (Event.late). Turn.generating lists
 * those seats, which are not ranked and not dropped. Pure, so it is tested without React.
 */
import type { RunEvent, Stamp, Turn } from './run-types'

const ms = (s: Stamp | undefined): number | undefined => (s == null ? undefined : typeof s === 'number' ? s : s.toMillis())

/** "45 s", "12 min", "1 h 5 min". */
export function fmtDuration(d: number): string {
  if (!Number.isFinite(d) || d < 0) return '?'
  const s = Math.round(d / 1000)
  if (s < 60) return `${s} s`
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60)
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`
}

export type LateState =
  | { state: 'generating'; note: string; giveUpAt?: number; mayBill: boolean; since?: number }
  | { state: 'stored'; note: string; at?: number; after?: number }
  | { state: 'failed' | 'expired'; note: string; at?: number }

/**
 * A seat's late-result state, from its event (the sweep updates it in place) and the turn's
 * `generating` list. undefined for a seat that answered within the turn.
 */
export function lateState(turn: Pick<Turn, 'generating' | 'finishedAt'>, peerId: string, event: Pick<RunEvent, 'status' | 'awaiting' | 'late'> | undefined): LateState | undefined {
  const g = turn.generating?.find((x) => x.peerId === peerId)
  const late = event?.late
  if (late) {
    const at = ms(late.at)
    const end = ms(turn.finishedAt)
    if (late.outcome === 'stored') return { state: 'stored', note: late.note, ...(at != null ? { at } : {}), ...(at != null && end != null ? { after: Math.max(0, at - end) } : {}) }
    return { state: late.outcome, note: late.note, ...(at != null ? { at } : {}) }
  }
  // The turn recorded an outcome before the event snapshot caught up.
  if (g?.outcome) return g.outcome === 'stored' ? { state: 'stored', note: '' } : { state: g.outcome, note: '' }
  if ((event?.status === 'awaiting' && event.awaiting) || g) {
    const a = event?.awaiting
    return {
      state: 'generating',
      note: a?.note ?? '',
      mayBill: !!a?.mayBill,
      ...(ms(a?.giveUpAt) != null ? { giveUpAt: ms(a?.giveUpAt) } : {}),
      ...(ms(a?.since) != null ? { since: ms(a?.since) } : {}),
    }
  }
  return undefined
}

/** Peer ids still generating or settled late: they have no matrix row or column in this turn. */
export const lateSeats = (turn: Pick<Turn, 'generating'>) => new Set((turn.generating ?? []).map((g) => g.peerId))

/** What a cost reads: "$0.12", "pending" while a speech cost is being looked up, else undefined. */
export function costText(e: Pick<RunEvent, 'response' | 'costLookup'> | undefined): string | undefined {
  const c = e?.response.usage?.cost
  if (c != null && c > 0) return `$${c < 0.01 ? c.toPrecision(2) : c.toFixed(2)}`
  if (e?.costLookup) return 'pending'
  return undefined
}
