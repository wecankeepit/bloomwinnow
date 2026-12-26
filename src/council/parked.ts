/**
 * Resumable turns (run contract §14.4, §14.6): a turn with bridge seats runs in legs and parks
 * between them while a bridge seat is out. Parked and waking turns are running turns: the
 * transcript says what they wait on, when they will next check by themselves, and that the
 * page may be closed. Pure, so it is tested without React.
 */
import { isBridgeRoot } from './bridge'
import { hhmm } from './long'
import type { Peer } from './council'
import { seatTurnsNeeded } from '../../functions/src/seat-turns'
import type { CouncilSnapshot, RunEvent, Stamp, Turn } from './run-types'

const ms = (s: Stamp | undefined): number | undefined => (s == null ? undefined : typeof s === 'number' ? s : s.toMillis())

/**
 * The seat turns a turn needs from the bridge (§14.8), counted by the backend's own
 * seatTurnsNeeded with the inputs startTurn gives it: a seat grades at the bridge when its judge
 * (else the seat) is a bridge seat; a research seat is the stored Peer.long; the secretary
 * counts when it has a model.
 */
export const bridgeCallsPlanned = (council: { peers: Pick<Peer, 'id' | 'root' | 'judge' | 'long'>[]; level: CouncilSnapshot['level']; secretary: Pick<Peer, 'model'> }) =>
  seatTurnsNeeded(
    council.peers.map((p) => ({ id: p.id, atBridge: isBridgeRoot(p.root), gradesAtBridge: isBridgeRoot(p.judge?.root ?? p.root), long: !!p.long })),
    { level: council.level, secretary: !!council.secretary.model },
  )

export interface ParkedView {
  /** "waiting on the bridge: chatgpt.com · seat turn 2 of 7", or "resuming". */
  text: string
  /** When the turn next checks by itself (parked only). */
  wakeAt?: number
  /** The seats the turn waits on (their cards say so). */
  waiting: Set<string>
}

/**
 * What a parked or waking turn says (§14.6). "n of N": n is the waited call's place among the
 * bridge seats' calls so far (by event order), N the planned bridge calls (never below n).
 */
export function parkedView(turn: Pick<Turn, 'status' | 'parked' | 'council'>, events: Pick<RunEvent & { id: string }, 'id' | 'seq' | 'to' | 'from'>[], label: (peerId: string) => string): ParkedView | undefined {
  if (turn.status === 'waking') return { text: 'resuming', waiting: new Set((turn.parked?.waitingOn ?? []).map((w) => w.peerId)) }
  if (turn.status !== 'parked' || !turn.parked) return undefined
  const bridgePeers = new Set(turn.council.peers.filter((p) => isBridgeRoot(p.root)).map((p) => p.id))
  const bridgeEvents = [...events].filter((e) => bridgePeers.has(e.to.peerId ?? e.from.peerId ?? '')).sort((a, b) => a.seq - b.seq)
  const total = bridgeCallsPlanned(turn.council)
  const parts = turn.parked.waitingOn.map((w) => {
    const n = bridgeEvents.findIndex((e) => e.id === w.eventId) + 1
    const site = w.site ?? turn.council.peers.find((p) => p.id === w.peerId)?.root?.replace(/@bridge$/, '')
    // §14.10: a long run answered running: no request is open; the next check is due no sooner than checkAt.
    if (w.long) return [site, `${label(w.peerId)} researching`, Number.isFinite(w.long.checkAt) ? `next check no sooner than ${hhmm(w.long.checkAt)}` : ''].filter(Boolean).join(' · ')
    return [site, `${label(w.peerId)} ${w.step === 'respond' ? 'answering' : w.step === 'grade' ? 'grading' : w.step === 'synthesize' ? 'writing' : w.step}`, n && total ? `seat turn ${n} of ${Math.max(total, n)}` : '']
      .filter(Boolean)
      .join(' · ')
  })
  const wakeAt = ms(turn.parked.wakeAt)
  // §14.10: a turn that waits only on research runs reads as researching, not as waiting on the bridge.
  const lead = turn.parked.waitingOn.length && turn.parked.waitingOn.every((w) => w.long) ? 'researching' : 'waiting on the bridge'
  return { text: `${lead}: ${parts.join('; ') || 'a seat'}`, ...(wakeAt != null ? { wakeAt } : {}), waiting: new Set(turn.parked.waitingOn.map((w) => w.peerId)) }
}

/** A turn still in progress, parked and waking included: never shown as finished or failed. */
export const isRunning = (status: Turn['status']) => status !== 'done' && status !== 'error'
