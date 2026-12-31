/**
 * Picking models, shared by the page and the server: the ranking a new chip is filled by
 * (the stop slider, the @free order, the secretary's reliability order and fallback list,
 * vendor-diverse suggestions) and the catalog filters it reads. Moved verbatim from the page
 * (src/council/council.ts and src/council/catalog.ts, which re-export every name) so the API
 * can fill a seat exactly as the app does (slice 2).
 *
 * Pure: no Firebase, no Node-only module, no React. Vite bundles it for the page and tsc
 * builds it in functions; its only import is a type. `now` is a parameter wherever a rule
 * reads the clock. The pool is always an argument: roots and routes stay with their owners.
 */
import type { ModelEntry } from './catalog-types.js'

/**
 * A plain text model bloomwinnow can drive today: not a router, batch variant, image/audio
 * model or coupled model. Fills, suggestions and secretary picks only ever choose these.
 */
export const plain = (x: ModelEntry) => !x.out && !x.variant && !x.router && !x.coupling

/**
 * Listed in a seat's model picker: not an agent loop (those appear only as their harness
 * rows, pinned to their model) and not a router. Search models stay, tagged.
 */
export const pickable = (x: ModelEntry) => x.coupling !== 'agent' && x.coupling !== 'router'


/**
 * OpenRouter's own free pool: a `:free` id that OpenRouter serves free. The runner proxy and
 * Hermes run only these on bloomwinnow's key (they refuse any other id), so the catalog's
 * `free` flag alone is not enough: it also marks cascade-only free models (kilo.ai's
 * reflection/beam-free, z.ai's glm-4.5-flash) and OpenRouter's free models without the
 * suffix (stealth ids, the openrouter/free router).
 */
export const openRouterFree = (x: ModelEntry) =>
  x.free && x.id.endsWith(':free') && (x.sources ?? []).some((s) => s.host === 'openrouter.com' && s.free)

/** Admitted free sources for a model. */
export const freeSources = (x: ModelEntry) => (x.sources ?? []).filter((s) => s.free)
/** Callable free somewhere bloomwinnow admits. */
export const freeAnywhere = (x: ModelEntry) => freeSources(x).length > 0

/** free: OpenRouter's free pool. free-anywhere: at least one admitted free source (§10). The page adds 'media' (src/council/catalog.ts). */
export type ModelFilter = 'free' | 'free-anywhere' | 'paid' | 'all' | `vendor:${string}`

export function modelsFor<T extends ModelEntry>(catalog: T[], filter: ModelFilter): T[] {
  if (filter === 'all') return catalog
  if (filter === 'free') return catalog.filter(openRouterFree)
  if (filter === 'free-anywhere') return catalog.filter(freeAnywhere)
  if (filter === 'paid') return catalog.filter((x) => !x.free)
  const vendor = filter.slice('vendor:'.length)
  return catalog.filter((x) => x.vendor === vendor && !x.free)
}

export const STOPS = ['speed', 'balance', 'value', 'IQ'] as const
export type Stop = 0 | 1 | 2 | 3

export type Reliability = 'good' | 'unknown' | 'bad'

/** Mostly failing in recorded runs: at least 4 calls and more than half of them errors. */
export const failsByErrors = (x: ModelEntry) => !!x.live && x.live.calls >= 4 && x.live.errors / x.live.calls > 0.5

/** Refuses without ever answering: at least 2 refusals and no ok answers. */
export const refusesOnly = (x: ModelEntry) => !!x.live && x.live.refusals >= 2 && x.live.okAnswers === 0

/** How a model has behaved in live runs over the last 7 days. */
export function reliability(x: ModelEntry): Reliability {
  if (!x.live) return 'unknown'
  return failsByErrors(x) || refusesOnly(x) ? 'bad' : 'good'
}

/** Tie-break toward models with more recorded ok answers. */
const okAnswers = (x: ModelEntry) => x.live?.okAnswers ?? 0

const effSpeed = (x: ModelEntry) => x.speed ?? x.measuredSpeed ?? 0
const tested = (x: ModelEntry) => x.iq != null
const live = (x: ModelEntry) => x.alive !== false

/** Rank positions (0 = best) of each model under one metric. */
function ranks(pool: ModelEntry[], metric: (x: ModelEntry) => number, desc: boolean): Map<string, number> {
  const sorted = [...pool].sort((a, b) => (desc ? metric(b) - metric(a) : metric(a) - metric(b)))
  return new Map(sorted.map((x, i) => [x.id, i]))
}

/**
 * Order the tested models of a pool by a stop: speed, balance (IQ rank + speed rank),
 * value (IQ rank + cost rank; identical to IQ when the pool is free), IQ.
 */
export function rankTested<T extends ModelEntry>(pool: T[], stop: Stop): T[] {
  const t = pool.filter(tested)
  const tie = (a: ModelEntry, b: ModelEntry) => okAnswers(b) - okAnswers(a)
  if (stop === 0) return [...t].sort((a, b) => effSpeed(b) - effSpeed(a) || tie(a, b))
  if (stop === 3) return [...t].sort((a, b) => b.iq! - a.iq! || tie(a, b))
  const iq = ranks(t, (x) => x.iq!, true)
  const other = stop === 1 ? ranks(t, effSpeed, true) : ranks(t, (x) => x.price, false)
  return [...t].sort((a, b) => iq.get(a.id)! + other.get(a.id)! - (iq.get(b.id)! + other.get(b.id)!) || b.iq! - a.iq! || tie(a, b))
}

/** Untested models by OpenRouter usage, then more live ok answers, then newest; plain text models before routers, variants and media models. */
export function rankUntested<T extends ModelEntry>(pool: T[]): T[] {
  return pool
    .filter((x) => !tested(x))
    .sort(
      (a, b) =>
        Number(plain(b)) - Number(plain(a)) ||
        (b.usage ?? 0) - (a.usage ?? 0) ||
        okAnswers(b) - okAnswers(a) ||
        (b.released ?? '').localeCompare(a.released ?? ''),
    )
}

/** Tool support on the model itself or on any of its free sources. */
const toolsAnywhere = (x: ModelEntry) => x.tools || freeSources(x).some((s) => s.tools)

/** How the days' answers of a model count: with its errors against it, and three good answers given in advance, so that one error doesn't halve a model hardly tried. */
const answerRate = (x: ModelEntry) => ((x.live?.okAnswers ?? 0) + 3) / ((x.live?.okAnswers ?? 0) + (x.live?.errors ?? 0) + 3)

/**
 * What a free model is worth to a visitor: how good it is (the index; 0.4 for one that was never scored) times how often it really answered in the last 7 days. So a strong model that
 * gives few answers a day is tried first until it is used up, and then makes room.
 */
export const worth = (x: ModelEntry): number => (x.iq != null ? 0.5 + Math.min(x.iq, 100) / 100 : 0.4) * answerRate(x)

/** Best worth first, then more ok answers, then more admitted free sources. */
export const byWorth = (a: ModelEntry, b: ModelEntry): number => worth(b) - worth(a) || okAnswers(b) - okAnswers(a) || freeSources(b).length - freeSources(a).length

/** This many good answers in the last 7 days, and more of them than errors, before a free model is asked first. */
export const LEAD_MIN_ANSWERS = 10
export const proven = (x: { live?: { okAnswers: number; errors: number } }): boolean => !!x.live && x.live.okAnswers >= LEAD_MIN_ANSWERS && x.live.okAnswers > x.live.errors

export function freeInOrder<T extends ModelEntry>(free: T[]): T[] {
  const list = [...free].sort(byWorth)
  const lead = list.filter(proven).slice(0, 2)
  return [...lead, ...list.filter((x) => !lead.includes(x))]
}

/** @free order (§10.2): free-anywhere models by what they are worth (`worth`), two proven ones first. */
export const rankFreeAnywhere = <T extends ModelEntry>(pool: T[]): T[] => freeInOrder(pool.filter(freeAnywhere))

/** Evidence floor for live rates: fewer recorded calls than this say nothing. */
export const LIVE_MIN_CALLS = 4
/** A capacity-failure or error rate at or above this (with enough calls) is real trouble. */
export const LIVE_BAD_RATE = 0.25
/** A capacity-failure streak: at least this many, the newest within STREAK_MS. */
export const STREAK_MIN = 2
export const STREAK_MS = 2 * 60 * 60 * 1000

/** Newest 429, overload or timeout for this model on any host (only the per-host stats carry it). */
export function lastRateLimitedAt(x: ModelEntry): number | undefined {
  const times = Object.values(x.live?.sources ?? {})
    .map((h) => (h.lastRateLimitedAt ? Date.parse(h.lastRateLimitedAt) : NaN))
    .filter((t) => !Number.isNaN(t))
  return times.length ? Math.max(...times) : undefined
}

const enough = (x: ModelEntry) => !!x.live && x.live.calls >= LIVE_MIN_CALLS

/**
 * "Overloaded lately": real evidence of capacity failures (429s, overloaded 503s,
 * timeouts), either a quarter or more of at least 4 calls, or a streak of 2+ with the
 * newest in the last 2 hours. A single 429 in a clean week is not enough.
 */
export function overloadedLately(x: ModelEntry, now = Date.now()): boolean {
  const l = x.live
  if (!l) return false
  if (enough(x) && l.rateLimited / l.calls >= LIVE_BAD_RATE) return true
  const last = lastRateLimitedAt(x)
  return l.rateLimited >= STREAK_MIN && last != null && now - last < STREAK_MS
}

/** Errors on a quarter or more of at least 4 calls: the secretary's "fails lately" bar. */
export const errorsLately = (x: ModelEntry) => enough(x) && x.live!.errors / x.live!.calls >= LIVE_BAD_RATE

/** Unfit to gate every turn: overloaded lately or erroring lately. Below this bar a model only ranks lower. */
export const unreliableForSecretary = (x: ModelEntry, now = Date.now()) => overloadedLately(x, now) || errorsLately(x)

/** The live-status word for a hint; `strict` uses the secretary's 25% error bar instead of failsByErrors' 50%. */
export function liveFlag(x: ModelEntry, strict = false, now = Date.now()): string {
  if (overloadedLately(x, now)) return 'overloaded lately'
  if (strict ? errorsLately(x) : failsByErrors(x)) return 'fails lately'
  return ''
}

/** A secretary must be able to answer one gate call per member per turn for the whole site. */
export const SECRETARY_MIN_RPD = 200
/** AA index floor for the secretary, so reliability never picks a tiny model; unscored models come after. */
export const SECRETARY_MIN_IQ = 10

/** Daily capacity of a model's free sources on one host ('*' = every host), for the system key. */
export interface Capacity {
  /** Sum of rpd over usable sources (IP-shared sources count 0). */
  rpd: number
  /** Every free source's daily limit is known (IP-shared counts as known and low). */
  known: boolean
  /** Usable free sources: independent places to call, IP-shared ones excluded. */
  sources: number
}

export function capacity(x: ModelEntry, host = '*'): Capacity {
  const srcs = freeSources(x).filter((s) => host === '*' || s.host === host)
  const usable = srcs.filter((s) => s.limitShared !== 'ip')
  return {
    rpd: usable.reduce((n, s) => n + (s.rpd ?? 0), 0),
    known: srcs.length > 0 && usable.every((s) => s.rpd != null),
    sources: usable.length,
  }
}

/** Capacity hint text: "500/day", "500+/day" when some sources are unknown, "ip-limited"; empty when nothing is known. */
export function capacityText(c: Capacity): string {
  if (c.known) return c.sources ? `${c.rpd}/day` : 'ip-limited'
  return c.rpd ? `${c.rpd}+/day` : ''
}

export function rankSecretary<T extends ModelEntry>(pool: T[], host = '*', now = Date.now()): T[] {
  const cap = new Map(pool.map((x) => [x.id, capacity(x, host)]))
  const tools = (x: ModelEntry) => (host === '*' ? toolsAnywhere(x) : x.tools)
  const eligible = pool.filter((x) => x.free || freeAnywhere(x)).filter((x) => live(x) && plain(x) && tools(x))
  const tier = (x: ModelEntry) => {
    const { rpd } = cap.get(x.id)!
    return rpd >= 1000 ? 0 : rpd >= SECRETARY_MIN_RPD ? 1 : 2
  }
  const failBucket = (x: ModelEntry) => (x.live && x.live.calls >= 4 ? Math.floor((x.live.errors / x.live.calls) * 10) : 0)
  const order = (xs: T[]) =>
    [...xs].sort(
      (a, b) =>
        tier(a) - tier(b) ||
        cap.get(b.id)!.sources - cap.get(a.id)!.sources ||
        failBucket(a) - failBucket(b) ||
        (b.iq ?? -1) - (a.iq ?? -1),
    )
  const group = new Map(eligible.map((x) => [x.id, secretaryGroup(x, cap.get(x.id)!, now)]))
  return order(eligible).sort((a, b) => group.get(a.id)! - group.get(b.id)!)
}

/**
 * rankSecretary's groups: 0 = healthy with AA at or above the floor, 1 = healthy and
 * unscored, 2 = the rest (short on capacity, failing or overloaded lately, or below the floor).
 * Healthy: capacity not known to be under SECRETARY_MIN_RPD and no live evidence against it.
 */
export function secretaryGroup(x: ModelEntry, cap: Capacity, now: number): 0 | 1 | 2 {
  const short = cap.known && cap.rpd < SECRETARY_MIN_RPD
  if (short || unreliableForSecretary(x, now)) return 2
  return x.iq == null ? 1 : x.iq >= SECRETARY_MIN_IQ ? 0 : 2
}

/** How many fallback ids a turn carries for its secretary. */
export const SECRETARY_FALLBACK_MAX = 8

/** Developers ranked by the highest AA index of any model they make, paid models included. */
export function developerOrder(catalog: ModelEntry[]): string[] {
  const best = new Map<string, number>()
  for (const x of catalog) if (x.iq != null) best.set(x.vendor, Math.max(best.get(x.vendor) ?? -Infinity, x.iq))
  return [...best].sort((a, b) => b[1] - a[1]).map(([v]) => v)
}

/** The healthy part of rankSecretary: its first two groups (AA at or above the floor, then unscored). */
const healthySecretaries = <T extends ModelEntry>(pool: T[], host: string, now: number) =>
  rankSecretary(pool, host, now).filter((x) => secretaryGroup(x, capacity(x, host), now) < 2)

/**
 * Entry models (catalog `entry`) the secretary could use, walking developers by
 * developerOrder: eligible on this route and host, and healthy by the same test as the
 * reliability ranking, so an unscored entry model qualifies. Developers with no AA score
 * anywhere come last.
 */
export function entryModels<T extends ModelEntry>(pool: T[], host = '*', catalog: ModelEntry[] = pool, now = Date.now()): T[] {
  const order = developerOrder(catalog)
  const rank = (x: ModelEntry) => {
    const i = order.indexOf(x.vendor)
    return i < 0 ? order.length : i
  }
  return healthySecretaries(pool, host, now)
    .filter((x) => x.entry)
    .sort((a, b) => rank(a) - rank(b))
}

/**
 * The secretary's fallback order, sent with each turn as `council.secretary.fallback`. Two
 * lists alternate so consecutive steps land on different quota pools: entry models
 * (entryModels) and the healthy reliability ranking (rankSecretary's first two groups).
 * Entry #1 goes first, then reliability's next model after the seat, then entry #2, and so
 * on; when one list runs out the other continues. Duplicates and the current model are
 * dropped; at most SECRETARY_FALLBACK_MAX catalog entry ids. `catalog` sets the developer
 * order (paid models count); it defaults to the pool.
 */
export function secretaryFallback(
  pool: ModelEntry[],
  host = '*',
  currentId?: string,
  { catalog = pool, now = Date.now() }: { catalog?: ModelEntry[]; now?: number } = {},
): string[] {
  // The seat is step 0, so neither list counts it.
  const reliable = healthySecretaries(pool, host, now).map((x) => x.id).filter((id) => id !== currentId)
  const entry = entryModels(pool, host, catalog, now).map((x) => x.id).filter((id) => id !== currentId)
  const out: string[] = []
  const seen = new Set<string>()
  for (let i = 0; i < Math.max(reliable.length, entry.length) && out.length < SECRETARY_FALLBACK_MAX; i++) {
    for (const id of [entry[i], reliable[i]]) {
      if (id == null || seen.has(id) || out.length >= SECRETARY_FALLBACK_MAX) continue
      seen.add(id)
      out.push(id)
    }
  }
  return out
}

/** The secretary for a pool: the head of rankSecretary. */
export const pickSecretary = <T extends ModelEntry>(pool: T[], host = '*', now = Date.now()) => rankSecretary(pool, host, now)[0]

export interface SuggestOpts {
  /** Only models with tool support (the secretary). */
  needTools?: boolean
  /** The @free route: rank free-anywhere models by AA index instead (§10.2). */
  anywhere?: boolean
}

/**
 * Suggest a model: best by the stop, preferring a vendor not already in the council so
 * the panel stays diverse. Dead models are never suggested; models that fail or only
 * refuse in live runs ('bad') are suggested only when nothing else qualifies, so a
 * council is never left empty.
 */
export function suggestModel<T extends ModelEntry>(pool: T[], stop: Stop, usedVendors: string[], opts: SuggestOpts = {}): T | undefined {
  if (opts.anywhere) {
    // Seat k gets the k-th ranked model under vendor diversity; reliability only breaks ties.
    const ranked = rankFreeAnywhere(pool).filter((x) => live(x) && plain(x) && (!opts.needTools || toolsAnywhere(x)))
    return ranked.find((x) => !usedVendors.includes(x.vendor)) ?? ranked[0]
  }
  const pick = (allowBad: boolean) => {
    const ok = (x: ModelEntry) => live(x) && plain(x) && (!opts.needTools || x.tools) && (allowBad || reliability(x) !== 'bad')
    const ranked = rankTested(pool, stop).filter(ok)
    return ranked.find((x) => !usedVendors.includes(x.vendor)) ?? ranked[0]
  }
  return pick(false) ?? pick(true)
}

/**
 * suggestModel's candidates in its own order, for a first seat (no vendors used yet): the head
 * is what suggestModel(pool, stop, [], opts) picks. On @free, the free-anywhere ranking of live,
 * plain (tool-capable) models; elsewhere the stop's ranking of live, plain models, those not
 * 'bad' in live runs first. Added for the API's model list (§15), beside suggestModel, which it
 * does not change.
 */
export function suggestOrder<T extends ModelEntry>(pool: T[], stop: Stop, opts: SuggestOpts = {}): T[] {
  if (opts.anywhere) return rankFreeAnywhere(pool).filter((x) => live(x) && plain(x) && (!opts.needTools || toolsAnywhere(x)))
  const ranked = rankTested(pool, stop).filter((x) => live(x) && plain(x) && (!opts.needTools || x.tools))
  const good = ranked.filter((x) => reliability(x) !== 'bad')
  return good.length ? [...good, ...ranked.filter((x) => reliability(x) === 'bad')] : ranked
}
