
/** One thing that stayed on a computer, in the computer's own plain words. */
export interface KeptItem {
  what: string
  why: string
}

/** At most this many items are kept; more are replaced by one line saying how many were not listed. */
export const KEPT_MAX_ITEMS = 20
export const KEPT_WHAT_MAX = 200
export const KEPT_WHY_MAX = 300

const plain = (s: string, max: number) => {
  const t = s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/ {2,}/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

/**
 * `kept` as a computer wrote it. An array of { what, why } with both strings and not empty: the items (an empty array is a real answer: nothing stayed). Anything else, an item of any
 * other shape included, is a bad shape: undefined, which is the same as missing (the version does not know the field). Counts and lengths are capped.
 */
export function keptOf(raw: unknown): KeptItem[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: KeptItem[] = []
  for (const x of raw.slice(0, KEPT_MAX_ITEMS)) {
    if (!x || typeof x !== 'object' || Array.isArray(x)) return undefined
    const { what, why } = x as { what?: unknown; why?: unknown }
    if (typeof what !== 'string' || typeof why !== 'string') return undefined
    const w = plain(what, KEPT_WHAT_MAX)
    const y = plain(why, KEPT_WHY_MAX)
    if (!w || !y) return undefined
    out.push({ what: w, why: y })
  }
  if (raw.length > KEPT_MAX_ITEMS) out.push({ what: `${raw.length - KEPT_MAX_ITEMS} more items`, why: 'not listed here: the computer named more than this answer holds' })
  return out
}

/** What one request left, as the answer says it. */
export interface KeptEntry {
  seat?: string
  step?: string
  /** The surface that took it (the program, or the chat site); the one asked when none took it. */
  site: string
  state: 'nothing_kept' | 'kept' | 'not_reported' | 'not_taken' | 'chat_site' | 'pending'
  /** `state: kept`: what stayed, as the computer said it. */
  kept?: KeptItem[]
  note?: string
}

type Ev = {
  seq?: number
  step?: string
  status?: string
  to?: { peerId?: string }
  bridge?: { requestId?: string; site?: string; surface?: string; keep?: string; kept?: unknown; startedAt?: unknown; status?: string; code?: string }
}

/** Why a request kept nothing there: no computer took it (it expired, was cancelled or closed before one did). */
const NOT_TAKEN = 'no computer took this request, so nothing was left anywhere'

export function keptReport(events: unknown[]): KeptEntry[] {
  const evs = (events as Ev[]).filter((e) => e && typeof e === 'object' && e.bridge && typeof e.bridge === 'object' && e.bridge.requestId).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
  return evs.map((e): KeptEntry => {
    const b = e.bridge!
    const site = String(b.surface ?? b.site ?? 'unknown')
    const head = { ...(e.to?.peerId ? { seat: e.to.peerId } : {}), ...(e.step ? { step: e.step } : {}), site }
    const taken = !!b.startedAt || b.kept !== undefined
    if (e.status === 'awaiting') return { ...head, state: 'pending' }
    if (b.keep === 'web') return taken ? { ...head, state: 'chat_site', note: `the chat stays in the owner's account at ${site}: bloomwinnow cannot remove it` } : { ...head, state: 'not_taken', note: NOT_TAKEN }
    if (!taken) return { ...head, state: 'not_taken', note: NOT_TAKEN }
    // Another computer, or none, writes that ending, so it can carry no `kept` (§37): the lost one cleans up at its next start.
    if (b.code === 'node_lost') return { ...head, state: 'not_reported', note: `the computer running ${site} stopped answering: what stayed there is not known, and it removes it when it next starts` }
    const kept = keptOf(b.kept)
    if (!kept) return { ...head, state: 'not_reported', note: `${site} did not say what it removed, so count what it was sent as still there` }
    return kept.length ? { ...head, state: 'kept', kept } : { ...head, state: 'nothing_kept' }
  })
}

/** The report in plain lines (the MCP text): one line per request that left something, or did not say. */
export function keptLines(report: KeptEntry[]): string[] {
  const fine = report.filter((r) => r.state === 'nothing_kept').length
  const lines = report.flatMap((r) => {
    const at = `${r.site}${r.step ? ` (${r.step}${r.seat ? `, ${r.seat}` : ''})` : ''}`
    if (r.state === 'kept') return [`kept at ${at}: ${(r.kept ?? []).map((k) => `${k.what} (${k.why})`).join('; ')}`]
    if (r.state === 'not_reported' || r.state === 'chat_site') return [`${at}: ${r.note}`]
    return []
  })
  return [...(fine ? [`nothing stayed at ${fine} request${fine === 1 ? '' : 's'} on the owner's computers`] : []), ...lines]
}
