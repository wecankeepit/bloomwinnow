/**
 * The harness registry (docs/harness-registry.md): its shape, a validator, and the pure
 * parts of `npm run harnesses:seed | verify | publish` (scripts/harnesses.mjs).
 *
 * data/harnesses.json is written only by the weekly job; `publish` copies it to
 * Firestore system/harnesses. Everything here is offline-testable: network calls come
 * in through an injected fetch, and the connector checks through injected functions.
 */

import { findSecret, normalizeRequirement } from './secrets.js'

// ---------------------------------------------------------------- shape (§1)

export const KINDS = ['research', 'coding', 'work', 'browser', 'assistant'] as const
export const FOUND = ['lab', 'app', 'registry'] as const
export const ACCESS = ['model-api', 'agent-api', 'sdk', 'app-only'] as const
export const STATUSES = ['live', 'needs-connector', 'app-only', 'missing', 'unverified'] as const
/** SecretKind values the app can hold today (secrets.ts); requires values are normalized first. Others warn, not fail. */
export { SECRET_KINDS } from './secrets.js'

export type HarnessKind = (typeof KINDS)[number]
export type Found = (typeof FOUND)[number]
export type Access = (typeof ACCESS)[number]
export type HarnessStatus = (typeof STATUSES)[number]

export interface Evidence {
  url: string
  /** Set by verify: loaded (2xx after redirects) and mentioned the harness name. */
  ok: boolean | null
  checkedAt: string | null
  /** At most 15 words. */
  quote: string
  /** Set by verify when the URL failed: why, e.g. "blocked: HTTP 403 (bot challenge)". */
  error?: string
}

export interface Harness {
  /** <maker>/<slug>, stable across runs. */
  id: string
  name: string
  /** Other names a page may use instead, e.g. "multi-agent" for "Grok 4.20 Multi-agent". */
  aliases?: string[]
  /** AA vendor id where one exists; the id's prefix. */
  maker: string
  kinds: HarnessKind[]
  found: Found[]
  rank: { aaDeveloper: number | null; orApp: number | null }
  access: Access
  /** A root id when bloomwinnow can run it, else null. */
  connector: string | null
  /** A catalog model id when access is model-api. */
  model: string | null
  /** SecretKind values the user needs; [] means none. */
  requires: string[]
  free: { tier: boolean; note: string }
  docs: string | null
  evidence: Evidence[]
  api: { endpoint: string; probe: { status: number; checkedAt: string } | null } | null
  status: HarnessStatus
  /** YYYY-MM-DD. */
  firstSeen: string
  lastVerified: string | null
  missingSince: string | null
  /** Research-owned extras (docs/harness-research-brief.md). */
  license?: string
  modelAgnostic?: boolean
  confidence?: Confidence
  notes?: string
}

export const CONFIDENCE = ['high', 'medium', 'low'] as const
export type Confidence = (typeof CONFIDENCE)[number]

export interface Registry {
  updatedAt: string | null
  run: { startedAt: string; finishedAt: string; report: string } | null
  harnesses: Harness[]
}

export const emptyRegistry = (): Registry => ({ updatedAt: null, run: null, harnesses: [] })

// ---------------------------------------------------------------- validator

export interface Validation {
  errors: string[]
  warnings: string[]
}

const ID_RE = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
const URL_RE = /^https?:\/\/\S+$/
const QUOTE_MAX_WORDS = 15

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === 'string'
const isRank = (v: unknown) => v === null || (Number.isInteger(v) && (v as number) > 0)
const isTime = (v: unknown) => isStr(v) && !Number.isNaN(Date.parse(v))

/**
 * Checks a registry against §1–2. `connectors`, when given, is the list of root ids a
 * `connector` may name. Unknown statuses, ids not of the form maker/slug, and a missing
 * evidence list on any entry that is not `unverified` are errors.
 */
export function validateRegistry(reg: unknown, connectors?: string[]): Validation {
  const errors: string[] = []
  const warnings: string[] = []
  const err = (path: string, msg: string) => errors.push(`${path}: ${msg}`)

  if (!isObj(reg)) return { errors: ['registry: not an object'], warnings }
  if (reg.updatedAt !== null && !isTime(reg.updatedAt)) err('updatedAt', 'an ISO time or null')
  if (reg.run !== null && reg.run !== undefined) {
    if (!isObj(reg.run)) err('run', 'an object or null')
    else for (const k of ['startedAt', 'finishedAt', 'report']) if (!isStr(reg.run[k])) err(`run.${k}`, 'a string')
  }
  if (!Array.isArray(reg.harnesses)) return { errors: [...errors, 'harnesses: not an array'], warnings }

  const seen = new Set<string>()
  const unknownKinds = new Map<string, string[]>()
  reg.harnesses.forEach((h: unknown, i: number) => {
    const at = isObj(h) && isStr(h.id) ? `harnesses[${i}] ${h.id}` : `harnesses[${i}]`
    const e = (field: string, msg: string) => err(`${at}.${field}`, msg)
    if (!isObj(h)) return err(at, 'not an object')

    // id, name, maker
    if (!isStr(h.id) || !ID_RE.test(h.id)) e('id', 'must be maker/slug (lowercase letters, digits, . _ -)')
    else {
      if (seen.has(h.id)) e('id', 'duplicate')
      seen.add(h.id)
      if (h.maker !== h.id.split('/')[0]) e('maker', `must be the id's prefix (${h.id.split('/')[0]})`)
    }
    if (!isStr(h.name) || !h.name.trim()) e('name', 'a non-empty string')
    if (!isStr(h.maker)) e('maker', 'a string')
    if (h.aliases !== undefined) {
      if (!Array.isArray(h.aliases) || h.aliases.some((a) => !isStr(a) || !normalizeText(a))) e('aliases', 'an array of non-empty strings')
      else
        for (const a of h.aliases as string[])
          if (normalizeText(a).replace(/ /g, '').length < 4) warnings.push(`${at}.aliases: "${a}" is short enough to match pages it shouldn't`)
    }

    // enums
    const subset = (field: string, v: unknown, allowed: readonly string[]) => {
      if (!Array.isArray(v) || !v.length) return e(field, `a non-empty array of ${allowed.join(' | ')}`)
      for (const x of v) if (!allowed.includes(x as string)) e(field, `unknown value ${JSON.stringify(x)}`)
    }
    subset('kinds', h.kinds, KINDS)
    subset('found', h.found, FOUND)
    if (!ACCESS.includes(h.access as Access)) e('access', `unknown ${JSON.stringify(h.access)}; one of ${ACCESS.join(' | ')}`)
    const status = h.status as HarnessStatus
    if (!STATUSES.includes(status)) e('status', `unknown ${JSON.stringify(h.status)}; one of ${STATUSES.join(' | ')}`)

    if (!isObj(h.rank) || !isRank(h.rank.aaDeveloper) || !isRank(h.rank.orApp))
      e('rank', '{ aaDeveloper, orApp }, each a positive integer or null')

    // connector, model, requires, free
    if (h.connector !== null) {
      if (!isStr(h.connector)) e('connector', 'a root id or null')
      else if (connectors && !connectors.includes(h.connector)) e('connector', `not a root: ${h.connector}`)
    }
    if (h.model !== null && !isStr(h.model)) e('model', 'a catalog model id or null')
    if (h.access === 'model-api' && !isStr(h.model)) e('model', 'required when access is model-api')
    if (!Array.isArray(h.requires) || h.requires.some((x) => !isStr(x) || !/^[a-z0-9-]+$/.test(x)))
      e('requires', 'an array of SecretKind values')
    else
      for (const x of h.requires as string[])
        if (!findSecret(normalizeRequirement(String(x)))) unknownKinds.set(x, [...(unknownKinds.get(x) ?? []), String(h.id)])
    if (!isObj(h.free) || typeof h.free.tier !== 'boolean' || !isStr(h.free.note)) e('free', '{ tier: boolean, note: string }')

    // links
    if (h.docs !== null && !(isStr(h.docs) && URL_RE.test(h.docs))) e('docs', 'an http(s) URL or null')
    if (!Array.isArray(h.evidence)) e('evidence', 'an array')
    else {
      h.evidence.forEach((ev: unknown, j: number) => {
        const f = `evidence[${j}]`
        if (!isObj(ev)) return e(f, 'not an object')
        if (!isStr(ev.url) || !URL_RE.test(ev.url)) e(`${f}.url`, 'an http(s) URL')
        if (ev.ok !== null && typeof ev.ok !== 'boolean') e(`${f}.ok`, 'a boolean or null')
        if (ev.checkedAt !== null && !isTime(ev.checkedAt)) e(`${f}.checkedAt`, 'an ISO time or null')
        if (ev.error !== undefined && !isStr(ev.error)) e(`${f}.error`, 'a string')
        if (!isStr(ev.quote)) e(`${f}.quote`, 'a string')
        else if (words(ev.quote) > QUOTE_MAX_WORDS) e(`${f}.quote`, `at most ${QUOTE_MAX_WORDS} words`)
      })
      if (status !== 'unverified' && !h.evidence.length) e('evidence', `required when status is ${status}`)
    }
    if (h.api !== null) {
      if (!isObj(h.api) || !isStr(h.api.endpoint) || !URL_RE.test(h.api.endpoint)) e('api', '{ endpoint: URL, probe } or null')
      else if (h.api.probe !== null && !(isObj(h.api.probe) && Number.isInteger(h.api.probe.status) && isTime(h.api.probe.checkedAt)))
        e('api.probe', '{ status, checkedAt } or null')
    }

    if (h.license !== undefined && !isStr(h.license)) e('license', 'a string')
    if (h.modelAgnostic !== undefined && typeof h.modelAgnostic !== 'boolean') e('modelAgnostic', 'a boolean')
    if (h.confidence !== undefined && !CONFIDENCE.includes(h.confidence as Confidence)) e('confidence', `one of ${CONFIDENCE.join(' | ')}`)
    if (h.notes !== undefined && !isStr(h.notes)) e('notes', 'a string')

    // dates and status consistency
    if (!isStr(h.firstSeen) || !DAY_RE.test(h.firstSeen)) e('firstSeen', 'YYYY-MM-DD')
    if (h.lastVerified !== null && !(isStr(h.lastVerified) && DAY_RE.test(h.lastVerified))) e('lastVerified', 'YYYY-MM-DD or null')
    if (h.missingSince !== null && !(isStr(h.missingSince) && DAY_RE.test(h.missingSince))) e('missingSince', 'YYYY-MM-DD or null')
    if (status === 'missing' && h.missingSince === null) e('missingSince', 'required when status is missing')
    if (status !== 'missing' && h.missingSince !== null && STATUSES.includes(status)) e('missingSince', `must be null when status is ${status}`)
    if (status === 'live' && h.connector === null) e('connector', 'required when status is live')
  })
  if (unknownKinds.size)
    warnings.push(`requires values the app can't hold a key for yet: ${[...unknownKinds].map(([k, ids]) => `${k} (${ids.length})`).join(', ')}`)
  return { errors, warnings }
}

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length

// ---------------------------------------------------------------- checks (§3)

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

/** A browser-like UA: plenty of docs sites turn away bare clients. */
export const USER_AGENT = 'Mozilla/5.0 (compatible; bloomwinnow-harness-verify/1.0; +https://your-project-id.web.app)'
export const FETCH_TIMEOUT_MS = 15_000
/** Bytes of a page read when looking for the harness name. */
const PAGE_MAX = 2_000_000

/** Lowercased, entities that hide spaces undone, every run of non-alphanumerics one space. */
export function normalizeText(s: string): string {
  return s
    .replace(/&nbsp;|&#160;|&#xa0;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/**
 * Whether a page mentions any of `names`, ignoring case, punctuation and spacing: a name
 * matches a run of whole words that spell it once spaces are dropped, so "Multi-agent"
 * matches "multi agent" and "MiMo Code" matches "MiMoCode", but "Deep Research" does not
 * match "deep researcher".
 */
export function mentions(page: string, names: string | string[]): boolean {
  const words = normalizeText(page).split(' ').filter(Boolean)
  for (const name of Array.isArray(names) ? names : [names]) {
    const want = normalizeText(name).replace(/ /g, '')
    if (!want) continue
    for (let i = 0; i < words.length; i++) {
      if (!want.startsWith(words[i]!)) continue
      let got = ''
      for (let j = i; j < words.length && got.length < want.length; j++) got += words[j]
      if (got === want) return true
    }
  }
  return false
}

/** Why a link failed; also written to the evidence entry's `error`. */
export type LinkFailure = 'blocked' | 'http' | 'network' | 'empty' | 'name-not-found'

export interface LinkCheck {
  ok: boolean
  status: number
  reason?: LinkFailure
  note?: string
}

/** Characters of visible text below which a page counts as empty or JS-rendered. */
export const MIN_TEXT = 300
const CHALLENGE_RE = /just a moment\.\.\.|attention required|cf-browser-verification|challenge-platform|captcha|are you a robot|verify you are human|access denied/i

/** A page's visible text: scripts, styles and tags removed, normalized. */
export const visibleText = (html: string) =>
  normalizeText(
    html
      .replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' '),
  )

/**
 * One evidence or docs URL: HTTP 2xx after redirects, and the page mentions the name or
 * an alias. A failure says why, so bot walls can be told from real misses:
 * - blocked: 401, 403 or 429, or a bot challenge (Cloudflare and the like) in its place;
 * - http: any other non-2xx, e.g. 404;
 * - network: DNS, TLS, timeout;
 * - empty: under MIN_TEXT characters of visible text, usually a JS-rendered page;
 * - name-not-found: a real page that names neither the harness nor an alias.
 */
export async function checkLink(fetchFn: FetchLike, url: string, names: string | string[], timeoutMs = FETCH_TIMEOUT_MS): Promise<LinkCheck> {
  let res: Response
  try {
    res = await fetchFn(url, {
      redirect: 'follow',
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8' },
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (e) {
    const err = e as Error & { cause?: { code?: string; message?: string } }
    const why = err.cause?.code ?? err.cause?.message ?? err.message
    return { ok: false, status: 0, reason: 'network', note: `network: ${err.name === 'TimeoutError' ? `timeout after ${timeoutMs / 1000} s` : why}` }
  }
  let page = ''
  try {
    page = (await res.text()).slice(0, PAGE_MAX)
  } catch (e) {
    return { ok: false, status: res.status, reason: 'network', note: `read: ${(e as Error).message}` }
  }
  const challenge = res.headers.get('cf-mitigated') === 'challenge' || CHALLENGE_RE.test(page.slice(0, 20_000))
  const wall = challenge ? ' (bot challenge)' : ''
  if ([401, 403, 429].includes(res.status)) return { ok: false, status: res.status, reason: 'blocked', note: `blocked: HTTP ${res.status}${wall}` }
  if (res.status < 200 || res.status > 299)
    return challenge
      ? { ok: false, status: res.status, reason: 'blocked', note: `blocked: HTTP ${res.status}${wall}` }
      : { ok: false, status: res.status, reason: 'http', note: `HTTP ${res.status}` }
  const all = Array.isArray(names) ? names : [names]
  if (mentions(page, all)) return { ok: true, status: res.status }
  if (challenge) return { ok: false, status: res.status, reason: 'blocked', note: `blocked: bot challenge (HTTP ${res.status})` }
  const text = visibleText(page).length
  if (text < MIN_TEXT) return { ok: false, status: res.status, reason: 'empty', note: `empty or JS-rendered (${text} chars of text)` }
  return { ok: false, status: res.status, reason: 'name-not-found', note: `name not found: ${all.map((n) => `"${n}"`).join(', ')}` }
}

/** A failure that says nothing about the page: no answer, or the server erred. */
export const transientLink = (r: Pick<LinkCheck, 'ok' | 'reason' | 'status'>) => !r.ok && (r.reason === 'network' || (r.reason === 'http' && r.status >= 500))

/** Waits between tries of a link that failed transiently: 3 tries in all. */
export const LINK_RETRY_MS = [2_000, 6_000]

/**
 * checkLink, tried again after a network error or a 5xx (one ECONNRESET on docs.letta.com
 * once turned a live entry missing). Other failures are final at once.
 */
export async function checkLinkRetrying(fetchFn: FetchLike, url: string, names: string | string[], timeoutMs = FETCH_TIMEOUT_MS, waits = LINK_RETRY_MS): Promise<LinkCheck> {
  let r = await checkLink(fetchFn, url, names, timeoutMs)
  for (const ms of waits) {
    if (!transientLink(r)) return r
    await new Promise((res) => setTimeout(res, ms))
    r = await checkLink(fetchFn, url, names, timeoutMs)
  }
  return r
}

/**
 * A keyless probe's verdict. The endpoint exists on 401, 403 or 405 (the contract), and
 * also on 2xx, 400, 415, 422 and 429, which only a live route answers. 404, 410, any
 * redirect (probes do not follow them: an API does not bounce to a web page), 5xx, and
 * 0 (DNS or network failure, timeout) fail.
 */
export function classifyProbe(status: number): 'pass' | 'fail' {
  if (status >= 200 && status <= 299) return 'pass'
  return [400, 401, 403, 405, 415, 422, 429].includes(status) ? 'pass' : 'fail'
}

/**
 * Calls the endpoint with no key and no redirects: GET, then an empty JSON POST when the
 * GET fails, since POST-only routes answer GET with 404 (OpenRouter's chat completions
 * does). The first passing status wins; otherwise the POST's. Status 0 is a DNS or
 * network failure.
 */
export async function probeEndpoint(fetchFn: FetchLike, endpoint: string, timeoutMs = FETCH_TIMEOUT_MS): Promise<{ status: number; note?: string }> {
  const once = async (method: 'GET' | 'POST') => {
    try {
      const res = await fetchFn(endpoint, {
        method,
        redirect: 'manual',
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}) },
        ...(method === 'POST' ? { body: '{}' } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      })
      await res.body?.cancel().catch(() => {})
      return { status: res.status, note: `${method} HTTP ${res.status}` }
    } catch (e) {
      return { status: 0, note: `${method} network: ${(e as Error).message}` }
    }
  }
  const get = await once('GET')
  if (classifyProbe(get.status) === 'pass') return { status: get.status }
  if (get.status === 0) return get
  const post = await once('POST')
  return classifyProbe(post.status) === 'pass' ? { status: post.status } : { status: post.status, note: `${get.note}; ${post.note}` }
}

// ---------------------------------------------------------------- status (§2)

/**
 * A missing entry is removed on the third weekly run in a row that does not find it: its
 * missingSince is then two weeks back. One day of slack lets a run come a day early;
 * same-day reruns count once.
 */
export const REMOVE_AFTER_DAYS = 13

export interface Checks {
  /** False when the research step did not find the entry this run. */
  seen: boolean
  /** The docs URL or at least one evidence URL passed. */
  links: boolean
  /** The api.endpoint probe passed; undefined when there is no endpoint. */
  api?: boolean
  /** The model is in the live catalog; undefined unless access is model-api. */
  model?: boolean
  /** The connector's unit and live tests passed; undefined when there is no connector. */
  connector?: boolean
}

export const verified = (c: Checks) => c.seen && c.links && c.api !== false && c.model !== false

const dayMs = 86_400_000
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / dayMs)

/**
 * The entry's next status from this run's checks; `removed` when it has now been missing
 * for three runs. Pure: dates are YYYY-MM-DD, `today` included.
 */
export function nextStatus(
  h: Pick<Harness, 'status' | 'access' | 'connector' | 'api' | 'lastVerified' | 'missingSince'>,
  c: Checks,
  today: string,
): { status: HarnessStatus; lastVerified: string | null; missingSince: string | null; removed?: true } {
  if (verified(c)) {
    // An app-only entry turns needs-connector (or live) once an API verifies.
    const reachable = h.access !== 'app-only' || c.api === true
    const status: HarnessStatus = h.connector && c.connector ? 'live' : reachable || h.connector ? 'needs-connector' : 'app-only'
    return { status, lastVerified: today, missingSince: null }
  }
  if (h.lastVerified === null) return { status: 'unverified', lastVerified: null, missingSince: null }
  const missingSince = h.missingSince ?? today
  return daysBetween(missingSince, today) >= REMOVE_AFTER_DAYS
    ? { status: 'missing', lastVerified: h.lastVerified, missingSince, removed: true }
    : { status: 'missing', lastVerified: h.lastVerified, missingSince }
}

// ---------------------------------------------------------------- verify run

export interface VerifyDeps {
  fetch: FetchLike
  now: Date
  /** Model ids in the live catalog (system/catalog). */
  catalogIds: Set<string>
  /** Root ids and whether each is a free route (live-tested). */
  connectors: { id: string; free: boolean }[]
  /** The functions unit tests; run at most once per verify, and only if an entry has a connector. */
  unitTests: () => Promise<boolean>
  /** One live call through a free connector. */
  liveTest: (connector: string) => Promise<{ ok: boolean; note?: string }>
  /**
   * A keyless check for a paid connector (§3: proven by unit tests plus probes), e.g. an
   * agent-api root's endpoint answering 401. undefined: that connector has no probe, and
   * unit tests alone prove it.
   */
  probe?: (connector: string) => Promise<{ ok: boolean; note?: string } | undefined>
  /** Ids the research step found this run; when absent, every entry counts as found. */
  seen?: Set<string>
  timeoutMs?: number
  /** Waits between link retries (LINK_RETRY_MS); tests pass short ones. */
  retryWaitsMs?: number[]
}

export interface EntryReport {
  id: string
  from: HarnessStatus
  to: HarnessStatus | 'removed'
  notes: string[]
  /** Set when the entry kept its status because it was unreachable this run. */
  warning?: string
}

export interface VerifyResult {
  registry: Registry
  reports: EntryReport[]
}

/** §3 over every entry. Returns the updated registry (not written) and what changed and why. */
export async function verifyRegistry(reg: Registry, deps: VerifyDeps): Promise<VerifyResult> {
  const nowIso = deps.now.toISOString()
  const today = nowIso.slice(0, 10)
  const links = new Map<string, Promise<LinkCheck>>()
  const link = (url: string, names: string[]) => {
    const k = `${url}\n${names.join('\n')}`
    if (!links.has(k)) links.set(k, checkLinkRetrying(deps.fetch, url, names, deps.timeoutMs, deps.retryWaitsMs ?? LINK_RETRY_MS))
    return links.get(k)!
  }
  let units: Promise<boolean> | undefined
  const lives = new Map<string, Promise<{ ok: boolean; note?: string }>>()
  const probes = new Map<string, Promise<{ ok: boolean; note?: string } | undefined>>()

  const out: Harness[] = []
  const reports: EntryReport[] = []
  for (const h0 of reg.harnesses) {
    const h: Harness = structuredClone(h0)
    const notes: string[] = []
    const seen = deps.seen ? deps.seen.has(h.id) : true
    if (!seen) notes.push('not found by research this run')

    // Links: the entry passes when its docs URL or at least one evidence URL passes.
    const names = [h.name, ...(h.aliases ?? [])]
    let linksOk = false
    // Every link's failure, to tell an unreachable run from a real loss.
    const linkFails: LinkCheck[] = []
    for (const ev of h.evidence) {
      const r = await link(ev.url, names)
      if (!r.ok) linkFails.push(r)
      ev.ok = r.ok
      ev.checkedAt = nowIso
      if (r.ok) {
        linksOk = true
        delete ev.error
      } else {
        ev.error = r.note!
        notes.push(`evidence ${ev.url}: ${r.note}`)
      }
    }
    if (h.docs) {
      const r = await link(h.docs, names)
      if (!r.ok) linkFails.push(r)
      if (r.ok) linksOk = true
      else notes.push(`docs ${h.docs}: ${r.note}`)
    }
    if (!h.evidence.length && !h.docs) notes.push('no evidence or docs')

    // API: keyless probe.
    let api: boolean | undefined
    let apiTransient = false
    if (h.api) {
      const p = await probeEndpoint(deps.fetch, h.api.endpoint, deps.timeoutMs)
      h.api.probe = { status: p.status, checkedAt: nowIso }
      api = classifyProbe(p.status) === 'pass'
      apiTransient = !api && (p.status === 0 || p.status >= 500)
      if (!api) notes.push(`api ${h.api.endpoint}: ${p.note}`)
    }

    // Model: in the live catalog.
    let model: boolean | undefined
    if (h.access === 'model-api') {
      model = !!h.model && deps.catalogIds.has(h.model)
      if (!model) notes.push(`model ${h.model ?? '(none)'} is not in the catalog`)
    }

    // Connector: unit tests, plus one live test on free routes; paid ones rest on tests and probes.
    let connector: boolean | undefined
    const checks: Checks = { seen, links: linksOk, api, model }
    if (h.connector && verified(checks)) {
      const def = deps.connectors.find((c) => c.id === h.connector)
      if (!def) {
        connector = false
        notes.push(`connector ${h.connector} is not a root`)
      } else {
        units ??= deps.unitTests()
        connector = await units
        if (!connector) notes.push('functions unit tests failed')
        else if (def.free) {
          if (!lives.has(def.id)) lives.set(def.id, deps.liveTest(def.id).catch((e) => ({ ok: false, note: String(e) })))
          const r = await lives.get(def.id)!
          connector = r.ok
          if (!r.ok) notes.push(`connector ${def.id} live test: ${r.note ?? 'failed'}`)
        } else if (deps.probe) {
          if (!probes.has(def.id)) probes.set(def.id, deps.probe(def.id).catch((e) => ({ ok: false, note: String(e) })))
          const r = await probes.get(def.id)!
          if (r && !r.ok) {
            connector = false
            notes.push(`connector ${def.id} probe: ${r.note ?? 'failed'}`)
          }
        }
      }
    }

    // Unreachable this run: research found it, it verified before, and everything that failed
    // failed only with network errors or 5xx (no 404, no name-not-found, no missing model).
    // Its status stays; `missing` is for real losses.
    const linksTransient = !linksOk && linkFails.length > 0 && linkFails.every(transientLink)
    const unreachable =
      seen &&
      h0.lastVerified !== null &&
      !verified({ ...checks, connector }) &&
      (linksOk || linksTransient) &&
      (api !== false || apiTransient) &&
      model !== false &&
      (linksTransient || apiTransient)
    if (unreachable) {
      notes.push('unreachable this run (network errors or 5xx only); status kept')
      reports.push({ id: h.id, from: h0.status, to: h0.status, notes, warning: 'unreachable this run' })
      out.push(h)
      continue
    }
    const next = nextStatus(h, { ...checks, connector }, today)
    reports.push({ id: h.id, from: h0.status, to: next.removed ? 'removed' : next.status, notes })
    if (next.removed) continue
    h.status = next.status
    h.lastVerified = next.lastVerified
    h.missingSince = next.missingSince
    out.push(h)
  }
  return { registry: { ...reg, updatedAt: nowIso, harnesses: out }, reports }
}

/** A readable summary of a verify run: changes first, then a count of the unchanged. */
export function summarize(reports: EntryReport[]): string {
  const lines: string[] = []
  const changed = reports.filter((r) => r.from !== r.to)
  const same = reports.filter((r) => r.from === r.to)
  for (const r of changed) {
    lines.push(`${r.id}: ${r.from} → ${r.to}`)
    for (const n of r.notes) lines.push(`    ${n}`)
  }
  for (const r of same.filter((r) => r.notes.length)) {
    lines.push(`${r.id}: still ${r.to}`)
    for (const n of r.notes) lines.push(`    ${n}`)
  }
  const counts = new Map<string, number>()
  for (const r of reports) counts.set(r.to, (counts.get(r.to) ?? 0) + 1)
  lines.push(
    `${reports.length} entries, ${changed.length} changed, ${same.length} unchanged` +
      (counts.size ? ` (${[...counts].map(([s, n]) => `${s} ${n}`).join(', ')})` : ''),
  )
  return lines.join('\n')
}

// ---------------------------------------------------------------- seed

export interface CatalogModel {
  id: string
  vendor: string
  name: string
  iq?: number
  free?: boolean
}

/**
 * The top `n` developers by the best AA index of any model they make, paid models
 * included: the frontend's developerOrder (src/council/council.ts).
 */
export function topDevelopers(models: CatalogModel[], n = 10) {
  const best = new Map<string, CatalogModel>()
  for (const m of models)
    if (m.iq != null && (best.get(m.vendor)?.iq ?? -Infinity) < m.iq) best.set(m.vendor, m)
  return [...best.values()]
    .sort((a, b) => b.iq! - a.iq!)
    .slice(0, n)
    .map((m, i) => ({ rank: i + 1, vendor: m.vendor, bestIq: m.iq!, bestModel: m.id }))
}

export const AGENT_MODEL_RE = /deep-research|sonar|multi-agent|codex|computer-use|agent/i

/** Catalog models whose id looks like an agent product, e.g. perplexity/sonar-deep-research. */
export const agentModels = (models: CatalogModel[]) =>
  models.filter((m) => AGENT_MODEL_RE.test(m.id)).map((m) => ({ id: m.id, vendor: m.vendor, name: m.name, iq: m.iq ?? null, free: !!m.free }))

export const APP_SUBCATEGORIES = ['cli-agent', 'personal-agent', 'cloud-agent'] as const
export const APP_SORTS = ['popular', 'trending'] as const
export const APP_RANKINGS_URL = 'https://openrouter.ai/api/v1/datasets/app-rankings'

interface AppRow {
  rank: number
  app_id: number
  app_name: string
  total_tokens?: string | number
  total_requests?: number
}

export interface AppRank {
  rank: number
  appId: number
  name: string
  totalTokens: number | null
  totalRequests: number | null
  /** The subcategory asked for; the response itself carries none. */
  subcategory: string
  sort: string
}

/**
 * OpenRouter app rankings, top `limit` for each subcategory and sort. `asOf` is the
 * response's meta.as_of, kept for attribution. `apps` merges the lists by app id, best
 * rank first, with every list each app appeared in.
 */
export async function appRankings(fetchFn: FetchLike, key: string, limit = 20) {
  const lists: { subcategory: string; sort: string; asOf: string | null; apps: AppRank[] }[] = []
  for (const subcategory of APP_SUBCATEGORIES)
    for (const sort of APP_SORTS) {
      const url = `${APP_RANKINGS_URL}?subcategory=${subcategory}&sort=${sort}&limit=${limit}`
      const res = await fetchFn(url, { headers: { Authorization: `Bearer ${key}`, 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
      if (!res.ok) throw new Error(`app-rankings ${subcategory}/${sort}: HTTP ${res.status}`)
      const j = (await res.json()) as { data?: AppRow[]; meta?: { as_of?: string } }
      lists.push({
        subcategory,
        sort,
        asOf: j.meta?.as_of ?? null,
        apps: (j.data ?? []).slice(0, limit).map((r) => ({
          rank: r.rank,
          appId: r.app_id,
          name: r.app_name,
          totalTokens: r.total_tokens == null ? null : Number(r.total_tokens),
          totalRequests: r.total_requests ?? null,
          subcategory,
          sort,
        })),
      })
    }
  const merged = new Map<number, { appId: number; name: string; bestRank: number; in: string[] }>()
  for (const l of lists)
    for (const a of l.apps) {
      const m = merged.get(a.appId) ?? { appId: a.appId, name: a.name, bestRank: a.rank, in: [] }
      m.bestRank = Math.min(m.bestRank, a.rank)
      m.in.push(`${l.subcategory}/${l.sort}#${a.rank}`)
      merged.set(a.appId, m)
    }
  const asOf = lists.map((l) => l.asOf).filter(Boolean).sort().at(-1) ?? null
  return {
    asOf,
    attribution: `OpenRouter app rankings (openrouter.ai), as of ${asOf ?? 'unknown'}`,
    lists,
    apps: [...merged.values()].sort((a, b) => a.bestRank - b.bestRank || a.name.localeCompare(b.name)),
  }
}

// ---------------------------------------------------------------- Firestore REST values

type FsValue =
  | { nullValue: null }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number }
  | { stringValue: string }
  | { arrayValue: { values?: FsValue[] } }
  | { mapValue: { fields?: Record<string, FsValue> } }
  | { timestampValue: string }

/** A JS value as a Firestore REST Value. Firestore has no arrays of arrays. */
export function toFirestore(v: unknown, inArray = false): FsValue {
  if (v === null || v === undefined) return { nullValue: null }
  if (typeof v === 'boolean') return { booleanValue: v }
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }
  if (typeof v === 'string') return { stringValue: v }
  if (Array.isArray(v)) {
    if (inArray) throw new Error('Firestore cannot store an array inside an array')
    return { arrayValue: { values: v.map((x) => toFirestore(x, true)) } }
  }
  if (typeof v === 'object') return { mapValue: { fields: toFields(v as Record<string, unknown>) } }
  throw new Error(`cannot store a ${typeof v} in Firestore`)
}

/** An object's fields as Firestore REST fields; undefined members are left out. */
export function toFields(o: Record<string, unknown>): Record<string, FsValue> {
  const f: Record<string, FsValue> = {}
  for (const [k, v] of Object.entries(o)) if (v !== undefined) f[k] = toFirestore(v)
  return f
}

/** A Firestore REST Value as a JS value. */
export function fromFirestore(v: FsValue): unknown {
  if ('nullValue' in v) return null
  if ('booleanValue' in v) return v.booleanValue
  if ('integerValue' in v) return Number(v.integerValue)
  if ('doubleValue' in v) return Number(v.doubleValue)
  if ('stringValue' in v) return v.stringValue
  if ('timestampValue' in v) return v.timestampValue
  if ('arrayValue' in v) return (v.arrayValue.values ?? []).map(fromFirestore)
  if ('mapValue' in v) return fromFields(v.mapValue.fields ?? {})
  return undefined
}

export const fromFields = (f: Record<string, FsValue>) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, fromFirestore(v)]))
