/**
 * Live evidence from runs, per OpenRouter model id, for the nightly catalog: how a model
 * actually behaved in council calls over the last week (rate limits, errors, refusals),
 * which the probe in catalog.ts cannot see. Pure aggregation; catalog.ts does the queries.
 */

import { troubleOf } from './oaistream.js'

/**
 * "Rate-limited" here means any failure that says the host is not serving the model now:
 * an HTTP 429, an overloaded 503/504/529 ("high demand"), or a first-byte/idle timeout
 * (troubleOf in oaistream.ts). The field names stay as they were (no Firestore change).
 */

export type { HostLive, LiveStats } from './catalog-types.js'
import type { LiveStats } from './catalog-types.js'

/** The fields of one event doc the aggregation needs. */
export interface LiveEvent {
  id: string
  /** Path of the parent turn doc: conversations/{cid}/turns/{tid}. */
  turnPath: string
  step: string
  status: string
  /** to.model */
  model?: string
  host?: string
  error?: string
  sentAtMs: number
  /** parsed.gate on gate events. */
  gate?: { peerId?: string; forEventId?: string; kind?: string }
}

/** turnPath → (peerId → model id), from each turn's council snapshot. */
export type TurnCouncils = Map<string, Map<string, string>>

/** Every model call counts toward the caller's model, the secretary's gate and extract included. */
const COUNTED = new Set(['respond', 'grade', 'synthesize', 'gate', 'extract'])
/**
 * A gate call cut off when the gate's own 30 s window closed (run.ts GATE_WINDOW_MS): the
 * pipeline's budget, not the model's fault, so it is left out entirely. A first-byte timeout
 * inside the window ("timeout: …") is the model's and counts.
 */
const WINDOW_CUT = /^\w+ window \(\d+ s\) closed\b/
const NOT_AN_ANSWER = new Set(['question', 'refusal', 'empty'])

export function aggregateLive(events: LiveEvent[], councils: TurnCouncils): Map<string, LiveStats> {
  const out = new Map<string, LiveStats>()
  if (!events.length) return out
  const asOf = new Date(Math.max(...events.map((e) => e.sentAtMs))).toISOString()
  const stats = (model: string) => {
    let s = out.get(model)
    if (!s) out.set(model, (s = { calls: 0, errors: 0, rateLimited: 0, refusals: 0, okAnswers: 0, asOf }))
    return s
  }

  // Respond events the gate turned away (asked, refused, or empty). A gate without a kind
  // (still pending, or its call died) is no verdict: the gate fails open, so it counts.
  const turnedAway = new Set<string>()
  for (const e of events) {
    if (e.step !== 'gate' || !e.gate?.forEventId || !e.gate.kind) continue
    if (NOT_AN_ANSWER.has(e.gate.kind)) turnedAway.add(`${e.turnPath}/${e.gate.forEventId}`)
  }

  for (const e of events) {
    if (e.step === 'gate' && e.gate?.kind === 'refusal' && e.gate.peerId) {
      // The gate's own to.model is the secretary; the refuser is the gated peer.
      const model = councils.get(e.turnPath)?.get(e.gate.peerId)
      if (model) stats(model).refusals++
    }
    if (COUNTED.has(e.step) && e.model && !(e.status === 'error' && e.error && WINDOW_CUT.test(e.error))) {
      const s = stats(e.model)
      const host = hostKey(e.host)
      s.sources ??= {}
      const h = (s.sources[host] ??= { calls: 0, errors: 0, rateLimited: 0, asOf })
      s.calls++
      h.calls++
      if (e.status === 'error') {
        s.errors++
        h.errors++
        if (troubleOf(e.error)) {
          s.rateLimited++
          h.rateLimited++
          const at = new Date(e.sentAtMs).toISOString()
          if (!h.lastRateLimitedAt || at > h.lastRateLimitedAt) h.lastRateLimitedAt = at
        }
      }
      if (e.step === 'respond' && e.status === 'ok' && !turnedAway.has(`${e.turnPath}/${e.id}`)) s.okAnswers++
    }
  }

  // Only models with calls carry live stats; a refusal without a counted call in the
  // window (its respond event fell outside the 2,000-doc cap) is dropped with it.
  for (const [m, s] of out) if (s.calls === 0) out.delete(m)
  return out
}

/** Event hosts as catalog source hosts. */
export function hostKey(host: string | undefined): string {
  if (!host || host === 'openrouter.ai') return 'openrouter.com'
  return host
}

/**
 * One catalog entry's live record from the stats of every id it is called by (its own id
 * and its sources' host ids, each counted once): top-level counts summed, per-host counts
 * merged. Undefined when none of the ids had calls.
 */
export function mergeLive(ids: string[], live: Map<string, LiveStats>): LiveStats | undefined {
  let out: LiveStats | undefined
  for (const id of new Set(ids)) {
    const s = live.get(id)
    if (!s) continue
    if (!out) out = { calls: 0, errors: 0, rateLimited: 0, refusals: 0, okAnswers: 0, asOf: s.asOf }
    out.calls += s.calls
    out.errors += s.errors
    out.rateLimited += s.rateLimited
    out.refusals += s.refusals
    out.okAnswers += s.okAnswers
    for (const [host, h] of Object.entries(s.sources ?? {})) {
      out.sources ??= {}
      const cur = out.sources[host]
      if (!cur) out.sources[host] = { ...h }
      else {
        cur.calls += h.calls
        cur.errors += h.errors
        cur.rateLimited += h.rateLimited
        const last = [cur.lastRateLimitedAt, h.lastRateLimitedAt].filter(Boolean).sort().pop()
        if (last) cur.lastRateLimitedAt = last
      }
    }
  }
  return out
}

/** peerId → model from a turn's council snapshot (peers and secretary). */
export function councilModels(council: unknown): Map<string, string> {
  const c = (council ?? {}) as { peers?: Array<{ id?: string; model?: string }>; secretary?: { id?: string; model?: string } }
  const m = new Map<string, string>()
  for (const p of [...(c.peers ?? []), ...(c.secretary ? [c.secretary] : [])])
    if (p?.id && p.model) m.set(p.id, p.model)
  return m
}
