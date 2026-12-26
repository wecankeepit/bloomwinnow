/**
 * §14.8 the seat turns a council needs from the bridge, moved verbatim from bridgeseats.ts
 * (which re-exports both names) so the page can import it: this file imports only ./cadence.js
 * and must stay free of firebase-admin and node built-ins.
 */
import { Cadence } from './cadence.js'

/** A seat as the §14.8 count reads it. */
export interface SeatShape {
  id: string
  /** It answers at the bridge (a bridge seat). */
  atBridge: boolean
  gradesAtBridge: boolean
  /** §14.10 a research seat: its answer is a start and the check that reads the report. */
  long?: boolean
}

/**
 * §14.8 the seat turns a council needs from the bridge when nothing goes wrong, at its grading
 * level (§1.6): each bridge seat's answer (two for a research seat: the start and the check
 * that reads the report), the grade batches the pipeline's own cadence sends graders that
 * grade at the bridge (they are counted as arriving first, the most batches they can be
 * sent), and one synthesis when a bridge seat may write. A council of exactly one seat never
 * grades or synthesizes: its answer only, and one more when it has a secretary model (the
 * gate's one recall). Not counted: §14.7b's one more try, the media retry, a grade's salvage
 * retries, a second writer after a failed synthesis.
 */
export function seatTurnsNeeded(peers: SeatShape[], o: { level: 1 | 2; secretary: boolean }): number {
  const answers = peers.filter((p) => p.atBridge).reduce((n, p) => n + (p.long ? 2 : 1), 0)
  if (peers.length === 1) return answers ? answers + (o.secretary ? 1 : 0) : 0
  const graders = new Set(peers.filter((p) => p.gradesAtBridge).map((p) => p.id))
  const order = [...peers.filter((p) => graders.has(p.id)), ...peers.filter((p) => !graders.has(p.id))].map((p) => p.id)
  const c = new Cadence(o.level, () => 0)
  const batches = [...order.flatMap((id) => c.arrive(id)), ...c.finish(order)]
  const grades = batches.filter((b) => graders.has(b.grader)).length
  return answers + grades + (peers.some((p) => p.atBridge) ? 1 : 0)
}
