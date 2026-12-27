import { PROVIDERS } from './providers.js'
import { normalizeRequirement } from './secrets.js'

export const PAYMENTS_PROFILE = true

export interface PaygCap {
  perDayUsd?: number
  spentTodayUsd?: number
  /** payments-profile §12: the entry's cap for a month, and what it has spent this month. */
  perMonthUsd?: number
  spentMonthUsd?: number
}

export interface PaygEntry {
  id: string
  provider: string
  label?: string
  /** First 8 hex of the key's SHA-256. */
  fingerprint: string
  shared: boolean
  /** onebrowser's word, and, while VERIFIED_AGE_RULE is on, false here once `verifiedAt` is over VERIFIED_MAX_AGE_MS old (payments-profile §13). */
  usable: boolean
  /** Why it is not usable, only where the reason is a code we know: `not_checked`, no check of the key within 24 hours. */
  why?: 'not_checked'
  cap?: PaygCap
  /** onebrowser's proposal §10: `inference` | `search` | `media`; absent reads as inference. */
  kind?: string
  verifiedAt?: unknown
}

export interface SubscriptionEntry {
  id: string
  provider: string
  plan?: string
  surfaces?: string[]
  allowance?: { out?: boolean; until?: unknown; note?: string }
  renews?: unknown
}

/** payments-profile §12: one tier of the scheme, as parsed (ids checked against the profile's own entries). */
export type SchemeTier = { kind: 'sub'; plans: string[] } | { kind: 'paid'; entry: string }

/** payments-profile §12: the operator's fallback scheme, kept only where it is well formed. */
export interface Scheme {
  tiers: SchemeTier[]
  /** The most seats one crowd ask may use, a whole number 1 to 5. */
  crowdMax?: number
  setAt?: string
}

export interface Profile {
  readAtMs: number
  subscriptions: SubscriptionEntry[]
  payg: PaygEntry[]
  /** Absent when the profile carries no scheme, or none of it could be read (then `schemeNotes` says why). */
  scheme?: Scheme
  /** What was ignored in a `scheme`, in words (an unknown id, a malformed part). */
  schemeNotes?: string[]
}

export const PROFILE_MAX_AGE_MS = 7 * 24 * 60 * 60_000

export const VERIFIED_MAX_AGE_MS = 24 * 60 * 60_000

export const VERIFIED_AGE_RULE = false

/** Why an entry is not usable, in words; an unknown code reads as none. */
export const unusableWords = (e: Pick<PaygEntry, 'why'>) =>
  e.why === 'not_checked' ? 'not checked by onebrowser for more than a day' : 'out of credit, at its cap, or failed its last check'

/** Milliseconds from a Firestore timestamp, epoch milliseconds or an ISO string. */
function millis(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string') {
    const t = Date.parse(v)
    return Number.isNaN(t) ? undefined : t
  }
  const ts = v as { toMillis?: () => number } | null
  return ts && typeof ts.toMillis === 'function' ? ts.toMillis() : undefined
}

const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
const usd = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined)

/**
 * A cap kept only where its numbers are numbers. payments-profile §13: with `spentAt`, a day's spend read before today (UTC) or a month's read before this
 * month says nothing of the period and is left aside; without it, as before.
 */
function capOf(v: unknown, now: number): PaygCap | undefined {
  if (!v || typeof v !== 'object') return undefined
  const c = v as Record<string, unknown>
  const perDayUsd = usd(c.perDayUsd)
  const at = millis(c.spentAt)
  const from = periodStarts(now)
  const spentTodayUsd = at !== undefined && at < from.day ? undefined : usd(c.spentTodayUsd)
  const perMonthUsd = usd(c.perMonthUsd)
  const spentMonthUsd = at !== undefined && at < from.month ? undefined : usd(c.spentMonthUsd)
  return {
    ...(perDayUsd !== undefined ? { perDayUsd } : {}),
    ...(spentTodayUsd !== undefined ? { spentTodayUsd } : {}),
    ...(perMonthUsd !== undefined ? { perMonthUsd } : {}),
    ...(spentMonthUsd !== undefined ? { spentMonthUsd } : {}),
  }
}

/** The ceiling of `scheme.crowdMax` (payments-profile §12: a whole number 1 to 5). */
export const SCHEME_CROWD_MAX = 5

/**
 * payments-profile §12: the `scheme` field, kept to what it can be checked against. A part that is malformed, or names an id the profile does not hold, is
 * left out and said in `notes`; nothing here throws. With no tier left the scheme is none (the built-in order and caps stand, §15.22).
 */
export function parseScheme(raw: unknown, subs: readonly SubscriptionEntry[], payg: readonly PaygEntry[]): { scheme?: Scheme; notes: string[] } {
  const notes: string[] = []
  if (raw === undefined || raw === null) return { notes }
  const o = raw as Record<string, unknown>
  if (typeof raw !== 'object' || Array.isArray(raw)) return { notes: ['the scheme is not an object: ignored'] }
  if (o.setBy !== 'operator') return { notes: [`the scheme says it was set by ${typeof o.setBy === 'string' && o.setBy ? JSON.stringify(o.setBy.slice(0, 40)) : 'nobody'}, not by the operator: ignored`] }
  if (!Array.isArray(o.tiers)) return { notes: ['the scheme has no list of tiers: ignored'] }
  const tiers: SchemeTier[] = []
  const seenSub = new Set<string>()
  const seenPaid = new Set<string>()
  o.tiers.forEach((t, i) => {
    const x = t as Record<string, unknown> | null
    if (x && x.kind === 'sub' && Array.isArray(x.plans)) {
      const plans: string[] = []
      for (const id of x.plans) {
        if (typeof id !== 'string' || !id) notes.push(`tier ${i + 1}: a plan that is not an id was ignored`)
        else if (!subs.some((s) => s.id === id)) notes.push(`tier ${i + 1}: subscription ${JSON.stringify(id.slice(0, 60))} is not in your profile: ignored`)
        else if (seenSub.has(id)) notes.push(`tier ${i + 1}: subscription ${JSON.stringify(id.slice(0, 60))} is listed twice: the first place stands`)
        else (seenSub.add(id), plans.push(id))
      }
      if (plans.length) tiers.push({ kind: 'sub', plans })
    } else if (x && x.kind === 'paid' && typeof x.entry === 'string') {
      if (!payg.some((e) => e.id === x.entry)) notes.push(`tier ${i + 1}: paid entry ${JSON.stringify((x.entry as string).slice(0, 60))} is not in your profile: ignored`)
      else if (seenPaid.has(x.entry)) notes.push(`tier ${i + 1}: paid entry ${JSON.stringify((x.entry as string).slice(0, 60))} is listed twice: the first place stands`)
      else (seenPaid.add(x.entry), tiers.push({ kind: 'paid', entry: x.entry }))
    } else notes.push(`tier ${i + 1}: not a sub tier with plans or a paid tier with an entry: ignored`)
  })
  let crowdMax: number | undefined
  if (o.crowdMax !== undefined) {
    if (typeof o.crowdMax === 'number' && Number.isInteger(o.crowdMax) && o.crowdMax >= 1 && o.crowdMax <= SCHEME_CROWD_MAX) crowdMax = o.crowdMax
    else notes.push(`crowdMax is a whole number 1 to ${SCHEME_CROWD_MAX}: ignored`)
  }
  const at = millis(o.setAt)
  if (!tiers.length && crowdMax === undefined) return { notes: [...notes, 'nothing in the scheme could be read: the built-in order and caps stand'] }
  return { scheme: { tiers, ...(crowdMax !== undefined ? { crowdMax } : {}), ...(at !== undefined ? { setAt: new Date(at).toISOString() } : {}) }, notes }
}

/** The profile document as read, kept only in its agreed shape: entries without an id, provider and fingerprint are dropped. */
export function parseProfile(o: unknown, now = Date.now(), maxAgeMs = PROFILE_MAX_AGE_MS, ageRule: boolean = VERIFIED_AGE_RULE): Profile | undefined {
  const d = o as Record<string, unknown> | null | undefined
  if (!d || typeof d !== 'object') return undefined
  const readAtMs = millis(d.readAt)
  if (readAtMs === undefined || now - readAtMs > maxAgeMs) return undefined
  const payg: PaygEntry[] = []
  for (const e of Array.isArray(d.payg) ? (d.payg as Record<string, unknown>[]) : []) {
    const id = str(e?.id)
    const provider = str(e?.provider)
    const fingerprint = str(e?.fingerprint)
    if (!id || !provider || !fingerprint) continue
    const cap = capOf(e.cap, now)
    const checkedAt = millis(e.verifiedAt)
    const old = ageRule && checkedAt !== undefined && now - checkedAt > VERIFIED_MAX_AGE_MS
    const usable = e.usable === true && !old
    payg.push({
      id,
      provider,
      ...(str(e.label) ? { label: str(e.label) } : {}),
      fingerprint: fingerprint.toLowerCase(),
      shared: e.shared === true,
      usable,
      ...(!usable && (e.why === 'not_checked' || (e.usable === true && old)) ? { why: 'not_checked' as const } : {}),
      ...(cap ? { cap } : {}),
      ...(str(e.kind) ? { kind: str(e.kind) } : {}),
      ...(e.verifiedAt !== undefined ? { verifiedAt: e.verifiedAt } : {}),
    })
  }
  const subscriptions: SubscriptionEntry[] = []
  for (const e of Array.isArray(d.subscriptions) ? (d.subscriptions as Record<string, unknown>[]) : []) {
    const id = str(e?.id)
    const provider = str(e?.provider)
    if (!id || !provider) continue
    subscriptions.push({ ...(e as object), id, provider } as SubscriptionEntry)
  }
  const { scheme, notes } = parseScheme(d.scheme, subscriptions, payg)
  return { readAtMs, subscriptions, payg, ...(scheme ? { scheme } : {}), ...(notes.length ? { schemeNotes: notes } : {}) }
}

/** What an entry needs for bloomwinnow to use it: shared, usable, and an inference key (or no kind given). */
export const offered = (e: Pick<PaygEntry, 'shared' | 'usable' | 'kind'>) => e.shared === true && e.usable === true && (e.kind === undefined || e.kind === 'inference')

/** Providers whose seats open a sealed key at call time (B3): the direct chat seats, providerchat.ts PROVIDER_ROOTS. */
export const SEALED_PROVIDERS: ReadonlySet<string> = new Set(PROVIDERS.filter((p) => !p.media && p.wires.includes('chat') && p.id !== 'openrouter').map((p) => p.id))

/**
 * Kinds (secrets.ts) with no direct chat seat whose seats open a sealed key too: fal's media seats and the agents that run on a key of their own. onebrowser may
 * hold such a key under a name it does not know, `other:Manus`; kindOfProvider reads it.
 */
export const LONE_KINDS: ReadonlySet<string> = new Set(['fal', 'manus', 'letta', 'perplexity', 'moonshot-cn'])

/** The secret kind a profile entry's provider names: its own id, or for `other:<name>` the kind that name is an alias of (else the name, lower case). */
export const kindOfProvider = (provider: string): string => (/^other:/i.test(provider) ? normalizeRequirement(provider.slice(6).trim().replace(/\s+/g, '-')) : provider)

/** The entries of one LONE_KINDS kind that could pay: shared, usable, and of kind inference, media or none (fal's are media). */
const loneEntries = (payg: readonly PaygEntry[] | undefined, kind: string) =>
  LONE_KINDS.has(kind) ? (payg ?? []).filter((e) => kindOfProvider(e.provider) === kind && e.shared && e.usable && (e.kind === undefined || e.kind === 'inference' || e.kind === 'media')) : []

/** The entry that pays for a kind: the first offered one for a SEALED_PROVIDERS provider; for a LONE_KINDS kind the only one, and none when there are two. */
export function paygFor(payg: readonly PaygEntry[] | undefined, kind: string): PaygEntry | undefined {
  if (SEALED_PROVIDERS.has(kind)) return payg?.find((e) => e.provider === kind && offered(e))
  const lone = loneEntries(payg, kind)
  return lone.length === 1 ? lone[0] : undefined
}

/** Why no entry of a kind pays though some could: two are shared and nothing says which. */
export function twoKeys(payg: readonly PaygEntry[] | undefined, kind: string, label: string): string | undefined {
  const n = loneEntries(payg, kind).length
  return n > 1 ? `onebrowser shares ${n} of these keys (${label}) and bloomwinnow is not told which pays, so none is used` : undefined
}

/** What to do about a missing key, in one voice: OpenRouter is connected here, every other key is shared from onebrowser. */
export const keyMissing = (kind: string, label: string) =>
  kind === 'openrouter' ? 'connect OpenRouter' : kind === 'perplexity-computer' ? 'connect Perplexity' : `share your ${label} with bloomwinnow in onebrowser`

/**
 * The one function (§16.5): the kinds an account holds. A kind is held when the account still has
 * its own stored key for it (until each key has moved, §16.6), or, while the switch is on, when the
 * profile has an offered entry for that provider. Off: the stored kinds alone, as before.
 */
export function heldKinds(stored: Iterable<string>, payg: readonly PaygEntry[] | undefined, on: boolean = PAYMENTS_PROFILE): Set<string> {
  const out = new Set(stored)
  if (!on) return out
  for (const k of [...SEALED_PROVIDERS, ...LONE_KINDS]) if (paygFor(payg, k)) out.add(k)
  return out
}

/** Where a kind is held from: the old store first (as today), else the profile; undefined when not held. */
export function heldFrom(kind: string, stored: ReadonlySet<string>, payg: readonly PaygEntry[] | undefined, on: boolean = PAYMENTS_PROFILE): 'store' | 'profile' | undefined {
  if (stored.has(kind)) return 'store'
  return on && paygFor(payg, kind) ? 'profile' : undefined
}

const money = (n: number) => `$${n.toFixed(2)}`

export interface OwnSpend {
  day?: { usd: number; nulls: number }
  month?: { usd: number; nulls: number }
}

/** Which periods an entry's cap makes worth reading: none when it sets no cap (then the spend rows are never read). */
export const periodsOf = (cap: PaygCap | undefined): { day: boolean; month: boolean } => ({ day: cap?.perDayUsd !== undefined, month: cap?.perMonthUsd !== undefined })

/** The start (ms) of the UTC day and of the UTC calendar month that `now` falls in. */
export const periodStarts = (now: number): { day: number; month: number } => {
  const d = new Date(now)
  return { day: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()), month: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) }
}

/** Pure: sum the rows (each `at` in ms and a `costUsd` or null) into the periods asked. A row from before a period's start, or after now, is not in it. */
export function ownSpendOf(rows: Iterable<{ at: number; costUsd: number | null | undefined }>, now: number, need: { day: boolean; month: boolean }): OwnSpend {
  const start = periodStarts(now)
  const sum = (from: number) => {
    let usd = 0
    let nulls = 0
    for (const r of rows) {
      if (r.at < from || r.at > now) continue
      if (typeof r.costUsd === 'number' && Number.isFinite(r.costUsd) && r.costUsd >= 0) usd += r.costUsd
      else nulls++
    }
    return { usd, nulls }
  }
  return { ...(need.day ? { day: sum(start.day) } : {}), ...(need.month ? { month: sum(start.month) } : {}) }
}

export function capRefusal(e: Pick<PaygEntry, 'id' | 'provider' | 'cap' | 'label'>, estimateUsd?: number, own?: OwnSpend): string | undefined {
  const est = estimateUsd !== undefined && Number.isFinite(estimateUsd) && estimateUsd > 0 ? estimateUsd : 0
  const name = e.label ? `${e.label} (${e.provider})` : `account ${e.id} (${e.provider})`
  for (const [per, theirs, mine, word, when] of [
    [e.cap?.perDayUsd, e.cap?.spentTodayUsd, own?.day, 'daily', 'today'],
    [e.cap?.perMonthUsd, e.cap?.spentMonthUsd, own?.month, 'monthly', 'this month'],
  ] as const) {
    const spent = Math.max(theirs ?? 0, mine?.usd ?? 0)
    if (per === undefined || (spent < per && spent + est <= per)) continue
    const ours = mine !== undefined && mine.usd > (theirs ?? 0)
    const how = ours ? ` by bloomwinnow's own count; ${theirs === undefined ? "onebrowser could not read this account's spend" : `onebrowser read ${money(theirs)}`}` : ''
    const nulls = mine && mine.nulls > 0 ? `; ${mine.nulls} of bloomwinnow's calls ${when} through it had no cost recorded and add nothing` : ''
    return est
      ? `${name} would pass its ${word} cap of ${money(per)} set in onebrowser (${money(spent)} spent ${when}${how}, about ${money(est)} for this call${nulls})`
      : `${name} has reached its ${word} cap of ${money(per)} set in onebrowser (${money(spent)} spent ${when}${how}${nulls})`
  }
  return undefined
}

/** The subscription ids' providers that are our plans (subseats.ts SUBS: kept here so the page may import this file). */
const SCHEME_SUBS: readonly string[] = ['anthropic', 'openai', 'google', 'nous', 'opencode']

/** What a general ask reads from the scheme (§15.22 slice 3). */
export interface ResolvedScheme {
  source: 'profile' | 'built-in'
  setAt?: string
  /** Our plans (openai, nous, opencode, google, anthropic) in the operator's order; absent: the built-in order stands. */
  plans?: string[]
  /** True when the scheme names at least one paid tier (it then replaces today's fixed paid pick, even when none of them can serve). */
  paidNamed: boolean
  /** The paid entries that can be used, in scheme order: shared, usable, an inference key. */
  paid: PaygEntry[]
  crowdMax?: number
  /** Said in words: what the profile's scheme left out, and why a paid tier was skipped. */
  notes: string[]
}

/** The scheme as bloomwinnow uses it. No profile, or no readable scheme: the built-in order and caps (`source: "built-in"`). Pure. */
export function resolveScheme(profile: Profile | undefined): ResolvedScheme {
  const notes = [...(profile?.schemeNotes ?? [])]
  const sch = profile?.scheme
  if (!profile || !sch) return { source: 'built-in', paidNamed: false, paid: [], notes }
  const plans: string[] = []
  for (const t of sch.tiers) {
    if (t.kind !== 'sub') continue
    for (const id of t.plans) {
      const entry = profile.subscriptions.find((x) => x.id === id)
      const sub = entry && SCHEME_SUBS.includes(entry.provider) ? entry.provider : undefined
      if (!sub) notes.push(`subscription ${JSON.stringify(id.slice(0, 60))} is with ${JSON.stringify((entry?.provider ?? '?').slice(0, 40))}, which is not one of bloomwinnow's plans: ignored`)
      else if (!plans.includes(sub)) plans.push(sub)
    }
  }
  const paid: PaygEntry[] = []
  let paidNamed = false
  for (const t of sch.tiers) {
    if (t.kind !== 'paid') continue
    paidNamed = true
    const e = profile.payg.find((x) => x.id === t.entry)
    const name = e?.label ? `${e.label} (${e.provider})` : `account ${t.entry}`
    if (!e) continue
    if (!e.shared) notes.push(`paid tier ${name} is skipped: it is not shared with bloomwinnow in onebrowser`)
    else if (!e.usable) notes.push(`paid tier ${name} is skipped: it is not usable now (${unusableWords(e)})`)
    else if (e.kind !== undefined && e.kind !== 'inference') notes.push(`paid tier ${name} is skipped: it is a ${e.kind} key, not an inference one`)
    else paid.push(e)
  }
  return { source: 'profile', ...(sch.setAt ? { setAt: sch.setAt } : {}), ...(plans.length ? { plans } : {}), paidNamed, paid, ...(sch.crowdMax !== undefined ? { crowdMax: sch.crowdMax } : {}), notes }
}
