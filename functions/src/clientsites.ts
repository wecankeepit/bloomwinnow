import { createHash, timingSafeEqual } from 'node:crypto'
import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore'
import { HttpsError } from 'firebase-functions/v2/https'
import { today } from './quota.js'
import { SITES, VISITORS_OWN } from './sites.js'

export const CLIENT_SITES = true

export const SITE_HARNESSES = true

export const RUNNER_WAKE = true

export const SITE_OWN_ACCOUNT = true

let forcedOwn: boolean | undefined
/** Tests only: SITE_OWN_ACCOUNT as this test wants it (undefined: the constant). */
export const forceSiteOwnAccount = (on: boolean | undefined): void => {
  forcedOwn = on
}
export const siteOwnAccountOn = (): boolean => forcedOwn ?? SITE_OWN_ACCOUNT

export const SITE_OWN_TOOLS = true

let forcedOwnTools: boolean | undefined
/** Tests only: SITE_OWN_TOOLS as this test wants it (undefined: the constant). */
export const forceSiteOwnTools = (on: boolean | undefined): void => {
  forcedOwnTools = on
}
export const siteOwnToolsOn = (): boolean => forcedOwnTools ?? SITE_OWN_TOOLS

export const siteNamed = (address: unknown, sites: Record<string, ClientSite> = SITES): string | undefined =>
  BOX_PAGES.includes(address) ? (sites.box ? 'box' : undefined) : typeof address === 'string' ? (Object.entries(sites).find(([, s]) => s.origins.includes(address)) ?? Object.entries(VISITORS_OWN).find(([, origins]) => origins.includes(address)))?.[0] : undefined

export interface ClientSite {
  /** Exact `Origin` header values (scheme and host, no path, no trailing slash). */
  origins: string[]
  /**
   * For a site whose own server asks: the SHA-256, in hex, of the key that server sends as `X-Site-Key`. Anybody can send the site's address, so without the
   * right key a request is no request of the site's. A site asked from its visitors' browsers can keep no key and has none here.
   */
  keyHash?: string
  /** For a site asked from its visitors' browsers, whose own server still gets them tickets (work.ts): that server's key, as `keyHash`, but good for tickets alone. */
  ticketKeyHash?: string
  /** Runs a day (UTC), all visitors together. */
  dailyCap: number
  visitorRuns?: number
  /**
   * SITE_HARNESSES: model calls a day (UTC), all visitors together. A cascade call counts 1; a harness run counts the model calls its
   * proxy reported (the runner's own count, else 1). Checked when a run starts, added after each call, so a run in progress may
   * overshoot once.
   */
  maxCalls?: number
  maxRunnerSeconds?: number
  /**
   * RUNNER_WAKE: wakes of the runner a day (UTC) the site's page may ask for, all visitors together (one claim per `WAKE_GAP_MS` as well). A site without it has none: its
   * wake request is answered `skipped`. Counted in `clientSites/{site}/days/{day}.wakes`.
   */
  maxWakes?: number
  /**
   * SITE_HARNESSES: bytes of attachments a day (UTC), all visitors together, counted in `clientSites/{site}/days/{day}.attachBytes` (anonattach.ts); default
   * SITE_ATTACH_DAY_BYTES (50 MB). At most 5 files of 10 MB a turn, whatever the site.
   */
  maxAttachBytes?: number
  /**
   * SITE_HARNESSES: what bloomwinnow places in a harness seat's work dir before its CLI starts. Chosen here, in the site's server-side
   * entry, never by a visitor. A plain cascade seat gets no files.
   */
  context?: SiteContext[]
  /**
   * A temporary raise while the site is tested with named visitors. Only while `until` is ahead, `uids` names someone (an empty list is no raise of any kind), and only on a
   * request that comes from this site's origin: a listed uid gets `runs` a day (UTC) in place of `visitorRuns` or its tier's, and every visitor of the site is checked
   * against `maxCalls` and `maxRunnerSeconds` here in place of the site's own: the day's totals are one count for all, so the tests must not use up the real visitors' share.
   * The site's `dailyCap` does not change. After `until` nothing is read from it: the entry can stay, no deploy.
   */
  trial?: SiteTrial
}

/** §17 "A trial" (see ClientSite.trial). */
export interface SiteTrial {
  /** The uids the raise is for. Empty: none. */
  uids: string[]
  /** Runs a day (UTC) for a listed uid on this site, in place of its tier's (never fewer). */
  runs: number
  maxCalls: number
  maxRunnerSeconds: number
  /** ISO time; the raise ends then (a missing or unreadable one is no raise). */
  until: string
}

/** The site's trial while it is open at `now` (it names someone and `until` is ahead): its caps stand for every visitor of the site. */
export function trialOpen(s: ClientSite | undefined, now = Date.now()): SiteTrial | undefined {
  const t = s?.trial
  if (!t || !Array.isArray(t.uids) || !t.uids.length) return undefined
  const until = Date.parse(t.until)
  return Number.isFinite(until) && now < until ? t : undefined
}

/** The open trial, when `uid` is listed on it: its `runs` a day are this visitor's. */
export function trialFor(s: ClientSite | undefined, uid: unknown, now = Date.now()): SiteTrial | undefined {
  return typeof uid === 'string' && uid && s?.trial?.uids.includes(uid) ? trialOpen(s, now) : undefined
}

/** One source of a site's context. */
export type SiteContext =
  /** A file fetched over https from the site's own origin, placed at `path` (relative, in the work dir). */
  | { kind: 'url'; url: string; path: string }
  /** A public GitHub repository's shallow archive at `ref`, placed under `<name>/` in the work dir; `paths` keeps only those files or folders. */
  | { kind: 'github'; repo: string; ref: string; paths?: string[] }
  /**
   * A site's document library: an index.json `{ hash, docs: [{ path, sha256, chars, … }] }` on the site's own origin and every document it lists (paths
   * relative to the index's folder, each checked against its sha256 and skipped on a mismatch), written under `into/`. Kept whole per `hash`.
   */
  | { kind: 'library'; index: string; into: string }

export { SITES }

export const SITE_KEPT_DAYS = 90
export const siteExpiry = (now: number): Timestamp => Timestamp.fromMillis(now + SITE_KEPT_DAYS * 86_400_000)

/**
 * bloomwinnow's own pages: uncapped, as today. your-domain.example and your-project-id.web.app serve the same page, and neither leads to the other: approved sites open
 * /ask-for.html at the second.
 */
export const HOME_ORIGINS = ['https://your-project-id.web.app', 'https://your-domain.example', 'https://your-project-id.firebaseapp.com']
/** The two of them whose prompt box (§18) may open the window for a site. */
const BOX_PAGES: readonly unknown[] = HOME_ORIGINS.slice(0, 2)
/** The dev server, any port. */
const LOCALHOST = /^http:\/\/localhost(:\d+)?$/

let forced: boolean | undefined
/** Tests only: the switch as this test wants it (undefined: the constant). */
export const forceClientSites = (on: boolean | undefined): void => {
  forced = on
}
export const clientSitesOn = (): boolean => forced ?? CLIENT_SITES

let forcedHarnesses: boolean | undefined
/** Tests only: SITE_HARNESSES as this test wants it (undefined: the constant). */
export const forceSiteHarnesses = (on: boolean | undefined): void => {
  forcedHarnesses = on
}
export const siteHarnessesOn = (): boolean => forcedHarnesses ?? SITE_HARNESSES

let forcedWake: boolean | undefined
/** Tests only: RUNNER_WAKE as this test wants it (undefined: the constant). */
export const forceRunnerWake = (on: boolean | undefined): void => {
  forcedWake = on
}
/** The wake function is live: its switch, with CLIENT_SITES and SITE_HARNESSES on as well. */
export const runnerWakeOn = (): boolean => (forcedWake ?? RUNNER_WAKE) && clientSitesOn() && siteHarnessesOn()

/** The `cors` option of runTurn and cancelTurn: everything (as always) while off; on, the home origins and every approved site's. */
export function corsFor(on: boolean, sites: Record<string, ClientSite> = SITES): true | Array<string | RegExp> {
  if (!on) return true
  return [...HOME_ORIGINS, LOCALHOST, ...Object.values(sites).flatMap((s) => s.origins)]
}

/** Whether `origin` is one of bloomwinnow's own (the hosting origins, or localhost on any port). */
export const isHomeOrigin = (origin: string): boolean => HOME_ORIGINS.includes(origin) || LOCALHOST.test(origin)

/**
 * The approved site a request's Origin header names, or undefined: while the switch is off, with no
 * header (not a browser), from a home origin, from an origin that is no approved site's, or without the key of a site that has one.
 */
export interface SiteRef {
  name: string
  dailyCap: number
  /** Only with SITE_HARNESSES on (and only where the site names them): the caps `withSiteRun` enforces. */
  maxCalls?: number
  maxRunnerSeconds?: number
  /** The runs a day this visitor's own quota allows on this site: the site's `visitorRuns`, or an open trial's `runs` for a listed uid. */
  visitorRuns?: number
}
const isKey = (hash: string, key: unknown): boolean => typeof key === 'string' && key.length <= 200 && timingSafeEqual(createHash('sha256').update(key).digest(), Buffer.from(hash, 'hex'))
const showsKey = (s: ClientSite, key: unknown): boolean => !s.keyHash || isKey(s.keyHash, key)

/** The approved site whose own server asks for a ticket (§19), by its key: an address alone is anybody's word. */
export function ticketSiteOf(origin: unknown, key: unknown, sites: Record<string, ClientSite> = SITES): string | undefined {
  if (!clientSitesOn() || typeof origin !== 'string') return undefined
  return Object.entries(sites).find(([, s]) => {
    const hash = s.ticketKeyHash ?? s.keyHash
    return s.origins.includes(origin) && !!hash && isKey(hash, key)
  })?.[0]
}

export function siteOfOrigin(origin: unknown, o: { /** The request's X-Site-Key header. */ key?: unknown; on?: boolean; sites?: Record<string, ClientSite>; harnesses?: boolean; uid?: string; now?: number } = {}): SiteRef | undefined {
  if (!(o.on ?? clientSitesOn()) || typeof origin !== 'string' || !origin || isHomeOrigin(origin)) return undefined
  const harnesses = o.harnesses ?? siteHarnessesOn()
  for (const [name, s] of Object.entries(o.sites ?? SITES))
    if (s.origins.includes(origin)) {
      if (!showsKey(s, o.key)) {
        console.warn(`site ${name}: a request with its address and ${o.key ? 'a wrong' : 'no'} key; taken as anybody's`)
        return undefined
      }
      const t = trialOpen(s, o.now)
      const mine = trialFor(s, o.uid, o.now)
      const visitorRuns = mine ? Math.max(mine.runs, s.visitorRuns ?? 0) : s.visitorRuns
      const maxCalls = t ? t.maxCalls : s.maxCalls
      const maxRunnerSeconds = t ? t.maxRunnerSeconds : s.maxRunnerSeconds
      return { name, dailyCap: s.dailyCap, ...(harnesses && maxCalls !== undefined ? { maxCalls } : {}), ...(harnesses && maxRunnerSeconds !== undefined ? { maxRunnerSeconds } : {}), ...(visitorRuns !== undefined ? { visitorRuns } : {}) }
    }
  return undefined
}

/** What a site's council is checked on: the cleaned council and the attachments sent. */
interface SiteCouncil<P> {
  peers: P[]
  secretary: { model?: string }
  grounding: string
}

/**
 * Why a council from an approved site is refused, in words naming the site, or undefined. Free seats
 * only (the `free` root: the cascade over the free sources); no secretary model, no grounding, no
 * attachments, no judging surrogate. `viaOf` is run.ts's: how a seat's root runs. A media model on the
 * free root is refused where the catalog is read (run.ts requireNoMedia).
 */
export function siteCouncilProblem<P extends { id: string; root?: string; judge?: unknown }>(
  site: string,
  c: SiteCouncil<P>,
  attachments: number,
  viaOf: (p: P) => string,
  /** SITE_HARNESSES: `harnesses` is the switch; `harnessOk` says whether a runner or Hermes seat is the free kind (no provider route, no key-only harness). */
  o: { harnesses?: boolean; harnessOk?: (p: P) => boolean; /** SITE_OWN_ACCOUNT: the ids of the seats the server resolved over the signed-in person's own subscriptions. */ ownSubs?: ReadonlySet<string> } = {},
): string | undefined {
  const free = (p: P) => {
    const via = viaOf(p)
    if (o.ownSubs?.has(p.id)) return true
    return via === 'cascade' || (!!o.harnesses && (via === 'runner' || via === 'hermes') && (o.harnessOk?.(p) ?? true))
  }
  const notFree = c.peers.find((p) => !free(p))
  if (notFree) return `${site}: this site's visitors may use only free seats; peer ${notFree.id} is on ${notFree.root ?? 'another harness'}. Nothing was counted.`
  if (c.peers.some((p) => p.judge)) return `${site}: this site's visitors may use only free seats; a judging surrogate is not one. Nothing was counted.`
  if (c.secretary.model) return `${site}: this site's visitors take no secretary model; leave the secretary out. Nothing was counted.`
  if (c.grounding !== 'off') return `${site}: this site's visitors take no web grounding; leave grounding off. Nothing was counted.`
  // SITE_HARNESSES on: a site's visitor may attach files (anonattach.ts caps: 5 files of 10 MB, the site's bytes a day); the files themselves are checked in startTurn.
  if (attachments > 0 && !o.harnesses) return `${site}: this site's visitors take no attachments. Nothing was counted.`
  return undefined
}

/** The plain over-cap line. */
export const overSiteCap = (cap: number): string => `this site's ${cap} free runs for today are used; it resets at 00:00 UTC`
/**
 * What `error.details.kind` carries on a start-time refusal (resource-exhausted, HTTP 429), so a site can tell the four apart without reading words:
 * `visitor_runs` (the visitor's own daily runs, quota.ts), `site_runs`, `site_calls`, `site_minutes`.
 */
export const REFUSAL_KINDS = ['visitor_runs', 'site_runs', 'site_calls', 'site_minutes'] as const
/** SITE_HARNESSES: the over-cap lines for model calls and runner time. */
export const overSiteCalls = (cap: number): string => `this site's ${cap} model calls for today are used; it resets at 00:00 UTC`
export const overSiteSeconds = (cap: number): string => `this site's ${Math.round(cap / 60)} minutes of harness time for today are used; it resets at 00:00 UTC`

/** Runs started today by one site, as the counter document `clientSites/{site}/days/{yyyy-mm-dd}` holds them. */
const counterPath = (site: string, day: string) => `clientSites/${site}/days/${day}`

/**
 * Reserve one of `site`'s runs for today in a transaction, run `start`, give the run back if `start`
 * throws (any refusal, the visitor's own tier quota included, counts nothing). Over the cap:
 * resource-exhausted (429) and `start` is never called. Server-only document: no rule matches it.
 *
 * SITE_HARNESSES: when the site carries `maxCalls` (only with the switch on), a run is also refused when the day's `calls` have reached
 * it, and, when `harnessSeats` says the council has a runner or Hermes seat, when the day's `runnerSeconds` have reached
 * `maxRunnerSeconds`. Both are read at the start: the usage of a run in progress is added call by call (`addSiteUse`), so the day can end a
 * little over a cap once.
 */
export async function withSiteRun<T>(db: Firestore, site: SiteRef, start: () => Promise<T>, now = Date.now(), o: { harnessSeats?: boolean } = {}): Promise<T> {
  const ref = db.doc(counterPath(site.name, today(new Date(now))))
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    const used = Number(snap.get('runs') ?? 0)
    if (used >= site.dailyCap) throw new HttpsError('resource-exhausted', overSiteCap(site.dailyCap), { kind: 'site_runs' })
    if (site.maxCalls !== undefined && Number(snap.get('calls') ?? 0) >= site.maxCalls) throw new HttpsError('resource-exhausted', overSiteCalls(site.maxCalls), { kind: 'site_calls' })
    if (o.harnessSeats && site.maxRunnerSeconds !== undefined && Number(snap.get('runnerSeconds') ?? 0) >= site.maxRunnerSeconds) throw new HttpsError('resource-exhausted', overSiteSeconds(site.maxRunnerSeconds), { kind: 'site_minutes' })
    tx.set(ref, { runs: used + 1 }, { merge: true })
  })
  try {
    return await start()
  } catch (err) {
    await db
      .runTransaction(async (tx) => {
        const used = Number((await tx.get(ref)).get('runs') ?? 0)
        if (used > 0) tx.set(ref, { runs: used - 1 }, { merge: true })
      })
      .catch(() => {})
    throw err
  }
}

// ---------------------------------------------------------------- RUNNER_WAKE: the claim

/** At most one wake claim per site in this long. */
export const WAKE_GAP_MS = 10 * 60_000

/**
 * Claim a wake for `site` in one transaction, before anything calls the runner: refused when the day's `wakes` have reached the site's `maxWakes` (a site without one has none) or the
 * last claim (`wokeAt`, ms) is less than `WAKE_GAP_MS` old. The Origin header can be forged outside a browser, so this is the real protection. A claim is its own counter: never a run, a
 * visitor run, `calls` or `runnerSeconds`. The gap is read from the day's own document, so it starts over at 00:00 UTC (at most one extra wake a day).
 */
export async function claimWake(db: Firestore, site: string, maxWakes: number | undefined, now: number): Promise<boolean> {
  const ref = db.doc(counterPath(site, today(new Date(now))))
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    const wakes = Number(snap.get('wakes') ?? 0)
    const wokeAt = Number(snap.get('wokeAt') ?? 0)
    if (maxWakes === undefined || wakes >= maxWakes) return false
    if (wokeAt && now - wokeAt < WAKE_GAP_MS) return false
    tx.set(ref, { wakes: wakes + 1, wokeAt: now }, { merge: true })
    return true
  })
}

/** The runner was already warm: give the claim's count back and keep `wokeAt` (the 10 minutes still stand). */
export async function giveBackWake(db: Firestore, site: string, now: number): Promise<void> {
  const ref = db.doc(counterPath(site, today(new Date(now))))
  await db.runTransaction(async (tx) => {
    const wakes = Number((await tx.get(ref)).get('wakes') ?? 0)
    if (wakes > 0) tx.set(ref, { wakes: wakes - 1 }, { merge: true })
  })
}

// ---------------------------------------------------------------- SITE_HARNESSES: usage

/** What a site's visitors have used today. */
export async function siteUsedToday(db: Firestore, site: string, now = Date.now()): Promise<SiteUse> {
  const snap = await db.doc(counterPath(site, today(new Date(now)))).get()
  return { calls: Number(snap.get('calls') ?? 0), runnerSeconds: Number(snap.get('runnerSeconds') ?? 0) }
}

/** What one finished model call adds to its site's day. */
export interface SiteUse {
  calls: number
  runnerSeconds: number
}

/** The slice of a call's result `siteUseOf` reads (run.ts's ChatResult / ResponsesResult). */
export interface UsedResult {
  ok: boolean
  aborted?: boolean
  tries?: number
  usage?: { calls?: number }
  trace?: Array<{ kind: string; text: string }>
  loops?: number
}

/** The runner's own closing line: "run finished in 12.3 s · exit 0 · 4 model calls · 1200 in / 300 out" (runner/server.mjs). */
const RUNNER_CALLS_LINE = /·\s*(\d+) model calls?\s*·/

/** The model calls the runner's proxy counted for one run: its structured count, else the number its closing status line gives. */
export function runnerCallsOf(r: UsedResult): number | undefined {
  if (typeof r.usage?.calls === 'number' && Number.isFinite(r.usage.calls) && r.usage.calls >= 0) return Math.floor(r.usage.calls)
  for (const t of r.trace ?? []) {
    const m = t.kind === 'status' ? RUNNER_CALLS_LINE.exec(t.text) : null
    if (m) return Number(m[1])
  }
  return undefined
}

/**
 * What a finished call adds to its site's day. `via` is run.ts's viaOf. A call refused before it was sent adds nothing. A cascade (or any
 * other plain) call counts 1. A runner run counts the calls its proxy reported (1 when the run started and none was reported; 0 when it never
 * started, e.g. the runner was busy) and its wall seconds, rounded up; a Hermes run counts its loops (at least 1) and its wall seconds.
 */
export function siteUseOf(via: string, r: UsedResult, ms: number): SiteUse {
  if (r.aborted && !r.ok && !r.tries) return { calls: 0, runnerSeconds: 0 }
  if (via !== 'runner' && via !== 'hermes') return { calls: 1, runnerSeconds: 0 }
  const started = r.usage !== undefined || (r.trace?.length ?? 0) > 0
  if (!started && !r.ok) return { calls: 0, runnerSeconds: 0 }
  const reported = via === 'runner' ? runnerCallsOf(r) : undefined
  const calls = via === 'runner' ? reported ?? 1 : Math.max(1, r.loops ?? 1)
  return { calls, runnerSeconds: Math.max(1, Math.ceil(ms / 1000)) }
}

/** Add one call's usage to the site's day (an atomic increment; run.ts calls it after each model call of a site's turn). */
export async function addSiteUse(db: Firestore, site: string, use: SiteUse, now = Date.now()): Promise<void> {
  if (!use.calls && !use.runnerSeconds) return
  await db.doc(counterPath(site, today(new Date(now)))).set({ calls: FieldValue.increment(use.calls), runnerSeconds: FieldValue.increment(use.runnerSeconds) }, { merge: true })
}

// ---------------------------------------------------------------- SITE_HARNESSES: context

/** Sources a site may name, files placed and bytes (unpacked) the runner places for one run: the runner's own limits (runner/context.mjs) are these. */
export const CONTEXT_MAX_SOURCES = 8
export const CONTEXT_MAX_BYTES = 64 * 1024 * 1024

const REPO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\/[A-Za-z0-9._-]{1,100}$/
const REF = /^[A-Za-z0-9][A-Za-z0-9._\/-]{0,99}$/
/** A relative path of plain segments: no leading slash, no `..`, no backslash, no empty or dot segment. */
const safeRel = (p: unknown): p is string => typeof p === 'string' && p.length > 0 && p.length <= 200 && !p.includes('\\') && !p.startsWith('/') && p.split('/').every((x) => x !== '' && x !== '.' && x !== '..')

/**
 * Why a site's `context` list is not acceptable, in words, or undefined. A `url` source must be https and on one of the site's own origins
 * (exact origin match: scheme, host and port); a `github` source names a public repo as `owner/name`, a ref, and optional relative subpaths;
 * every placed path is relative with no `..`. Run at config time (the test pins every SITES entry through it), and again where run.ts
 * reads a site's context, which sends none when this says no.
 */
export function siteContextProblem(site: Pick<ClientSite, 'origins' | 'context'>): string | undefined {
  const list = site.context ?? []
  if (list.length > CONTEXT_MAX_SOURCES) return `at most ${CONTEXT_MAX_SOURCES} context sources`
  for (const [i, c] of list.entries()) {
    const at = `context[${i}]`
    if (c.kind === 'url') {
      let u: URL
      try {
        u = new URL(c.url)
      } catch {
        return `${at}: ${JSON.stringify(c.url)} is not a URL`
      }
      if (u.protocol !== 'https:') return `${at}: a url source must be https`
      if (!site.origins.includes(u.origin)) return `${at}: ${u.origin} is not one of the site's own origins`
      if (u.username || u.password) return `${at}: a url source carries no credentials`
      if (!safeRel(c.path)) return `${at}: path ${JSON.stringify(c.path)} must be relative, with no .. or empty part`
    } else if (c.kind === 'library') {
      let u: URL
      try {
        u = new URL(c.index)
      } catch {
        return `${at}: ${JSON.stringify(c.index)} is not a URL`
      }
      if (u.protocol !== 'https:') return `${at}: a library index must be https`
      if (!site.origins.includes(u.origin)) return `${at}: ${u.origin} is not one of the site's own origins`
      if (u.username || u.password) return `${at}: a library index carries no credentials`
      if (!safeRel(typeof c.into === 'string' ? c.into.replace(/\/+$/, '') : '')) return `${at}: into ${JSON.stringify(c.into)} must be a relative folder, with no .. or empty part`
    } else if (c.kind === 'github') {
      if (!REPO.test(c.repo ?? '')) return `${at}: repo must be owner/name`
      if (!REF.test(c.ref ?? '') || (c.ref ?? '').includes('..')) return `${at}: ref ${JSON.stringify(c.ref)} is not a plain branch, tag or commit`
      for (const p of c.paths ?? []) if (!safeRel(p)) return `${at}: path ${JSON.stringify(p)} must be relative, with no .. or empty part`
    } else return `${at}: unknown kind`
  }
  return undefined
}

/** The context a site's turn sends to a runner seat: the site's entry as it stands, or none (and a log line, run.ts) when it does not pass `siteContextProblem`. */
export function siteContextOf(name: string, sites: Record<string, ClientSite> = SITES): { sources: SiteContext[]; problem?: string } {
  const site = sites[name]
  if (!site?.context?.length) return { sources: [] }
  const problem = siteContextProblem(site)
  return problem ? { sources: [], problem } : { sources: site.context }
}

// ---------------------------------------------------------------- SITE_HARNESSES: what a site gets back

/**
 * What kind of failure an event's error text is, for a site to tell apart (`errorKind` on an approved site's event, switch on): `timeout` (the step's
 * time ran out: "out of time for the respond step", a closed window, a runner stopped at its deadline), `runner_busy` (every runner slot was taken), `cancelled`,
 * else `other`. A read of the words the pipeline writes, not a code the services return.
 */
export function failureKindOf(error: string): 'timeout' | 'runner_busy' | 'cancelled' | 'other' {
  if (/out of time|timed out|time ?out|deadline|time limit|runner wake|window .* closed/i.test(error)) return 'timeout'
  if (/runner is busy|HTTP 429/i.test(error)) return 'runner_busy'
  // "the run was cancelled" is our own stop of a pair (autoseat.ts), not the visitor's.
  if (/(?<!the run was )cancel/i.test(error)) return 'cancelled'
  return 'other'
}

/** The keys a tool call's JSON arguments name a file by. */
const PATH_KEYS = ['path', 'file_path', 'filepath', 'filePath', 'file', 'filename', 'target_file', 'absolute_path', 'abs_path']
const LIST_KEYS = ['paths', 'files', 'file_paths']
/** Shell commands that read the files they are given. (`ls` and `find` list, they do not open.) */
const READERS = new Set(['cat', 'head', 'tail', 'less', 'more', 'nl', 'bat', 'sed', 'awk', 'grep', 'egrep', 'rg', 'wc', 'jq', 'tac', 'cut', 'sort', 'uniq', 'diff', 'strings', 'xxd', 'od', 'file'])
/** Readers whose first plain argument is a pattern or a script, not a file. */
const PATTERN_FIRST = new Set(['sed', 'awk', 'grep', 'egrep', 'rg', 'jq'])
/** Flags that take the next word as their value, by reader (`head -n 5 f` is not a file `5`; `sed -n` and `grep -n` take none). */
const VALUE_FLAGS: Record<string, Set<string>> = {
  head: new Set(['-n', '-c']),
  tail: new Set(['-n', '-c']),
  grep: new Set(['-A', '-B', '-C', '-m', '-e']),
  egrep: new Set(['-A', '-B', '-C', '-m', '-e']),
  rg: new Set(['-A', '-B', '-C', '-m', '-e', '-g', '-t', '-T', '-M']),
  cut: new Set(['-d', '-f', '-c']),
  sort: new Set(['-k', '-t']),
}
const WORKDIR = /^.*\/run_[A-Za-z0-9_-]+\/work\//

/** A path as the work dir sees it: relative, normalised, never outside it; undefined for a glob, a variable or a path outside the work dir. */
export function workRel(p: string): string | undefined {
  let t = p.trim().replace(WORKDIR, '')
  if (!t || t.length > 300 || /[*?[\]{}$`<>|;&]/.test(t) || t.includes('\0')) return undefined
  t = t.replace(/^(\.\/)+/, '')
  const parts: string[] = []
  for (const seg of t.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (!parts.length) return undefined
      parts.pop()
    } else parts.push(seg)
  }
  return t.startsWith('/') || !parts.length ? undefined : parts.join('/')
}

/**
 * A command line as shell words, quotes honoured (no expansion): one list of words per simple command, split on `&&`, `||`, `;`, `|`, `&` and a newline that are
 * OUTSIDE quotes. Adjacent quoted and bare pieces make one word (`'a'"b"c` is `abc`, as the shell reads it); in double quotes a backslash escapes `"`, `\\`, `$` and
 * a backtick, and any other backslash stays; in single quotes nothing does. A codex `grep -n "a\\|b" file | head` is two commands and the pattern is no command.
 */
function commands(line: string): string[][] {
  const out: string[][] = []
  let cur: string[] = []
  let word = ''
  let has = false
  const endWord = () => {
    if (has) cur.push(word)
    word = ''
    has = false
  }
  const endCmd = () => {
    endWord()
    if (cur.length) out.push(cur)
    cur = []
  }
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!
    if (c === "'") {
      const j = line.indexOf("'", i + 1)
      word += line.slice(i + 1, j < 0 ? line.length : j)
      has = true
      i = j < 0 ? line.length : j
    } else if (c === '"') {
      has = true
      for (i++; i < line.length && line[i] !== '"'; i++) {
        if (line[i] === '\\' && /["\\$`]/.test(line[i + 1] ?? '')) i++
        word += line[i]
      }
    } else if (c === '\\' && i + 1 < line.length) {
      word += line[++i]
      has = true
    } else if (/\s/.test(c) && c !== '\n') endWord()
    else if (c === '\n' || c === ';' || c === '|' || c === '&') {
      endCmd()
      if ((c === '|' || c === '&') && line[i + 1] === c) i++
    } else {
      word += c
      has = true
    }
  }
  endCmd()
  return out
}

/** The files a shell command line reads, by its reader commands. */
function filesOfCommand(cmd: string, depth = 0): string[] {
  const out: string[] = []
  for (const w of commands(cmd)) {
    // `/bin/bash -lc "…"`, `bash -c '…'`, `sh -c …`: the script is the word after -c; it holds its own operators and quotes, so it is read on its own.
    const shell = (w[0] ?? '').split('/').pop() ?? ''
    const c = w.findIndex((x) => /^-[a-z]*c$/.test(x))
    if (/^(ba|z|da)?sh$/.test(shell) && c > 0 && w[c + 1] && depth < 2) {
      out.push(...filesOfCommand(w[c + 1]!, depth + 1))
      continue
    }
    let i = 0
    while (i < w.length && (w[i] === 'sudo' || /^\w+=/.test(w[i]!))) i++
    const verb = (w[i] ?? '').split('/').pop() ?? ''
    if (!READERS.has(verb)) continue
    let skip = PATTERN_FIRST.has(verb) ? 1 : 0
    const valued = VALUE_FLAGS[verb]
    let valueNext = false
    for (const a of w.slice(i + 1)) {
      if (valueNext) {
        valueNext = false
        continue
      }
      if (a.startsWith('-') || a === '<') {
        if (valued?.has(a)) {
          valueNext = true
          if (a === '-e') skip = 0 // the pattern is given by -e, so the first plain word is already a file
        }
        continue
      }
      if (skip) {
        skip--
        continue
      }
      const rel = workRel(a)
      if (rel) out.push(rel)
    }
  }
  return out
}

/**
 * The files an agent opened, as paths relative to its work dir, from the tool calls in its trace: a call whose JSON arguments name a file (`path`, `file_path`,
 * `paths`, …) or whose `command` runs a reader (cat, head, sed, grep, …), in the order first opened, no repeats, at most 200. The trace's call items are
 * what the runner's adapters expose (every runner harness but openclaw emits them); a file read from inside a script or a program is not seen, nor is one a
 * model call carried. Paths outside the work dir are dropped.
 */
export function openedFilesOf(trace: Array<{ kind: string; name?: string; text: string }> | undefined): string[] {
  const seen = new Set<string>()
  const add = (p: unknown) => {
    const rel = typeof p === 'string' ? workRel(p) : undefined
    if (rel && seen.size < 200) seen.add(rel)
  }
  for (const t of trace ?? []) {
    if (t.kind !== 'call') continue
    let args: Record<string, unknown> | undefined
    try {
      const j: unknown = JSON.parse(t.text)
      args = j && typeof j === 'object' && !Array.isArray(j) ? (j as Record<string, unknown>) : undefined
    } catch {
      args = undefined
    }
    if (!args) continue
    for (const k of PATH_KEYS) add(args[k])
    for (const k of LIST_KEYS) if (Array.isArray(args[k])) for (const p of args[k] as unknown[]) add(p)
    for (const k of ['command', 'cmd', 'script']) {
      const v = args[k]
      const line = typeof v === 'string' ? v : Array.isArray(v) ? v.map(String).join(' ') : undefined
      if (line) for (const p of filesOfCommand(line)) add(p)
    }
  }
  return [...seen]
}
