import type { NodeRead } from './bridgemerge-core.js'
import type { AllowanceWindow } from './frontdoor.js'

export const GEMINI_BY_CODE = false

export const CODE_SITE = 'gemini.google.com'
export const CODE_MODE = 'chat'
/** The program the ask goes to otherwise, and next. */
export const CODE_ELSE = 'antigravity'
/** The request's `body.driver`, the heartbeat's field, and the error's `detail.kind`. */
export const BY_CODE = 'code' as const
export const CODE_KIND = 'code' as const
/** §3 a request not taken this long after it opened is closed by us, and the ask goes on. */
export const CODE_UNTAKEN_MS = 60_000
/** Antigravity stays first while its fullest window is under this. */
export const CODE_FROM_USED_PCT = 50
/** A reading of an allowance older than this counts as none (onebrowser's own STALE_HOURS). */
export const CODE_READING_MAX_MS = 24 * 3600_000

export const CODE_UNTAKEN_LINE = 'the Gemini app did not take it within 60 s; nothing was sent'
export const CODE_BUSY_LINE = 'the browser is busy with another question; nothing was sent'
export const CODE_AWAY_LINE = 'no computer is there to work the Gemini app; nothing was sent'

const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined)
const msOf = (v: unknown): number | undefined => (typeof v === 'number' ? v : (v as { toMillis?: () => number } | undefined)?.toMillis?.())

/** Whether a request's body is for the code alone. */
export const isByCode = (body: unknown): boolean => obj(body)?.driver === BY_CODE

export function codeReady(reads: ReadonlyArray<NodeRead>, now: number, freshMs = 90_000): { maxChars: number } | undefined {
  let most: number | undefined
  for (const r of reads) {
    const seats = Array.isArray(r.hb?.seats) ? (r.hb!.seats as unknown[]) : []
    if (!seats.some((s) => obj(s)?.site === CODE_SITE) && !r.catalogs.some((c) => c.id === CODE_SITE)) continue
    const c = obj(obj(r.hb?.code)?.[CODE_SITE])
    if (typeof c?.ok !== 'boolean') return undefined
    const seen = msOf(r.hb?.lastSeen)
    if (!c.ok || !seen || now - seen > freshMs) continue
    if (!Array.isArray(c.modes) || !c.modes.includes(CODE_MODE) || typeof c.maxChars !== 'number' || !(c.maxChars > 0)) continue
    // Any of them may be the one that takes it: the smallest figure fits them all.
    most = Math.min(most ?? Infinity, c.maxChars)
  }
  return most === undefined ? undefined : { maxChars: most }
}

/** The fullest window of an allowance, from readings that still hold; undefined when there is none. */
export function fullestOf(ws: ReadonlyArray<AllowanceWindow>, now: number): number | undefined {
  const good = ws.filter((w) => {
    const read = w.readAt ? Date.parse(w.readAt) : NaN
    return Date.parse(w.resetsAt) > now && Number.isFinite(read) && now - read <= CODE_READING_MAX_MS
  })
  return good.length ? Math.max(...good.map((w) => w.usedPct)) : undefined
}

export function appInstead(antigravity: ReadonlyArray<AllowanceWindow>, app: ReadonlyArray<AllowanceWindow>, now: number, o: { out?: boolean } = {}): string | undefined {
  const a = o.out ? 100 : fullestOf(antigravity, now)
  const g = fullestOf(app, now)
  if (a === undefined || g === undefined || a < CODE_FROM_USED_PCT || g >= a) return undefined
  return `Antigravity's allowance is ${o.out ? 'used up' : `${Math.round(a)}% used`} and the Gemini app's ${Math.round(g)}%`
}

/** The line of a request the code did not send, in our words, with what was said of it. */
export const codePassedLine = (message?: string): string => (message?.trim() ? message.trim().slice(0, 500) : 'the Gemini app could not take it by code; nothing was sent')

/** A closed request, or its event, that says the code did not send it: the seat moves on (subfallback.ts). `cancelled` is our own close. */
export function codePassedOf(b: { site?: unknown; code?: unknown; kind?: unknown } | undefined): { site: string; byCode: true } | undefined {
  if (!b || b.kind !== CODE_KIND || (b.code !== 'unavailable' && b.code !== 'cancelled') || typeof b.site !== 'string' || !b.site) return undefined
  return { site: b.site, byCode: true }
}

/** Why a request as built is more than the code takes (§1: plain text only, in one paste), or undefined. */
export function codeBodyProblem(body: { tools?: readonly unknown[]; files?: readonly unknown[]; acting?: unknown; links?: unknown; long?: unknown; input?: ReadonlyArray<{ content: string }> }, maxChars: number): string | undefined {
  if (body.tools?.length || body.files?.length || body.acting || body.links || body.long) return 'the Gemini app by code takes plain text only; nothing was sent'
  const n = (body.input ?? []).reduce((a, m) => a + m.content.length, 0)
  return n > maxChars ? `the prompt is ${n} characters, more than the ${maxChars} the Gemini app takes by code; nothing was sent` : undefined
}
