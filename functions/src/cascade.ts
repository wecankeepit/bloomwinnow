/**
 * chat\*@free decisions (run contract §10.3), pure: which sources to try for a target model
 * and in what order, and which model substitutes for a seat when every source failed.
 */
import { troubleOf as classify, type ChatResult, type Trouble } from './oaistream.js'
import { CASCADE, FREE_IDS, HOSTS, isHost, sentMaxTokens, type Source } from './sources.js'
import { proven } from './pick.js'

/** The 2-hour cooldown after a source rate-limited (§10.1). */
export const COOLDOWN_MS = 2 * 60 * 60 * 1000

/** How long a 429 from this host cools a model there (OVH: 2 min; everyone else: 2 h). */
export function cooldownFor(host: string): number {
  return (isHost(host) && HOSTS[host].pace?.cooldownMs) || COOLDOWN_MS
}

/**
 * After a timeout or an overloaded 503: long enough to cover the rest of a turn (the
 * trigger's deadline is 520 s), short of a 429's 2 h, since overload passes. Never longer
 * than the host's own 429 cooldown (OVH: 2 min).
 */
export const STALL_COOLDOWN_MS = 10 * 60 * 1000

/**
 * A network failure that took at least the call's first-byte limit was a hang (before the
 * timeouts, undici gave up at 300 s with "fetch failed"): the lookback cools it as a timeout.
 */
export function slowFailure(error: string, tookMs: number, limitMs: number | undefined): Trouble | undefined {
  return limitMs !== undefined && /^network:/.test(error) && tookMs >= limitMs ? 'timeout' : undefined
}

/** How long a failure of this kind cools (host, model); 0 when it does not. */
export function troubleCooldown(host: string, trouble: Trouble | undefined): number {
  if (!trouble) return 0
  if (trouble === 'rate-limited') return cooldownFor(host)
  return Math.min(STALL_COOLDOWN_MS, cooldownFor(host))
}

/** A per-minute limit's window resets within this. */
export const MINUTE_COOLDOWN_MS = 60_000
const DAY_MS = 24 * 60 * 60 * 1000

/**
 * A 429 for a per-minute limit. Groq names the limit: "on tokens per minute (TPM)", "on
 * output tokens per minute (OTPM)", "on requests per minute (RPM)"; its daily limits say
 * "per day" and keep the host's cooldown.
 */
export const perMinuteLimit = (error: string | undefined) => /\bper minute\b/i.test(error ?? '')

/** Google's 429 for a day's limit: "Generate content requests per day limit exceeded on Free Tier". */
const perDayLimit = (error: string | undefined) => /\bper day\b/i.test(error ?? '')

/** The wait in a 429's text. Groq: "Please try again in 7.66s", "in 1m2.5s", "in 450ms"; Google: "Please retry in 57.794076064s", "in 1h30m32.118545441s". */
export function waitFromText(error: string | undefined): number | undefined {
  const m = /(?:try again|retry) in (?:(\d+)h)?(?:(\d+)m(?!s))?(?:(\d+(?:\.\d+)?)(ms|s))?\b/i.exec(error ?? '')
  if (!m) return undefined
  const ms = Number(m[1] ?? 0) * 3_600_000 + Number(m[2] ?? 0) * 60_000 + (m[3] ? Number(m[3]) * (m[4] === 'ms' ? 1 : 1000) : 0)
  return ms > 0 ? Math.ceil(ms) : undefined
}

/**
 * How long a failed call cools its (host, model). A 429 on a per-minute limit cools only
 * until the window resets: the host's retry-after, else the wait in its message, else 60 s
 * (at least 1 s, never more than the host's 429 cooldown). Google's limit for a day cools until
 * its day starts again (08:00 UTC in winter), as its message says. Everything else: troubleCooldown.
 */
export function cooldownAfter(host: string, trouble: Trouble | undefined, error?: string, retryAfterMs?: number): number {
  if (trouble === 'rate-limited' && host === 'aistudio.google.com' && perDayLimit(error)) {
    return Math.min(waitFromText(error) ?? cooldownFor(host), DAY_MS)
  }
  if (trouble === 'rate-limited' && perMinuteLimit(error)) {
    const wait = retryAfterMs ?? waitFromText(error) ?? MINUTE_COOLDOWN_MS
    return Math.min(Math.max(wait, 1000), cooldownFor(host))
  }
  return troubleCooldown(host, trouble)
}

/**
 * Per (host, model) pacing within one pipeline instance: cooldowns (a model skipped on a
 * host until a time) and single-flight lanes (calls to the same model on a host one at a
 * time). Shared by every turn the process runs, since the hosts' limits are per key or IP.
 */
/** Resolves after `ms`, or false at once when `signal` aborts. */
export type Sleep = (ms: number, signal?: AbortSignal) => Promise<boolean>

const realSleep: Sleep = (ms, signal) =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve(false)
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve(true)
    }, ms)
    const onAbort = () => {
      clearTimeout(t)
      resolve(false)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })

export class Pacer {
  /** Hard cooldowns (429s, from runs or evidence): always skipped. */
  private until = new Map<string, number>()
  /** Spacing after a call (OVH): skipped unless it is the last usable source, then waited out. */
  private spaced = new Map<string, number>()
  private lanes = new Map<string, Promise<void>>()
  constructor(
    readonly now: () => number = Date.now,
    private sleep: Sleep = realSleep,
  ) {}

  private key = (host: string, id: string) => `${host}|${id}`

  /** Skip (host, id) until `ms` from now; never shortens a longer cooldown. */
  cool(host: string, id: string, ms: number) {
    this.coolUntil(host, id, this.now() + ms)
  }

  coolUntil(host: string, id: string, at: number) {
    const k = this.key(host, id)
    if (at > (this.until.get(k) ?? 0)) this.until.set(k, at)
  }

  /** Under a hard (429) cooldown: the cascade never tries it. */
  hardCooled(host: string, id: string): boolean {
    return (this.until.get(this.key(host, id)) ?? 0) > this.now()
  }

  /** Milliseconds of spacing left on (host, id), 0 when free to call. */
  spacedFor(host: string, id: string): number {
    return Math.max(0, (this.spaced.get(this.key(host, id)) ?? 0) - this.now())
  }

  /** Hard-cooled or still spaced. */
  cooled(host: string, id: string): boolean {
    return this.hardCooled(host, id) || this.spacedFor(host, id) > 0
  }

  private spacing = (host: string) => (isHost(host) && HOSTS[host].pace?.spacingMs) || 0

  private space(host: string, id: string) {
    const ms = this.spacing(host)
    if (!ms) return
    const k = this.key(host, id)
    this.spaced.set(k, Math.max(this.spaced.get(k) ?? 0, this.now() + ms))
  }

  /**
   * A call to (host, id) is starting: the host's spacing applies from now, so a parallel
   * call planned a moment ago sees the model spaced (check `ready` right before this).
   */
  start(host: string, id: string) {
    this.space(host, id)
  }

  /**
   * A call finished: the spacing runs again from its end. A 429 cools the model for the
   * host's cooldown, or until a per-minute window resets; a timeout or overloaded 503 for
   * STALL_COOLDOWN_MS (cooldownAfter).
   */
  finish(host: string, id: string, trouble?: Trouble, result?: Pick<ChatResult, 'error' | 'retryAfterMs'>) {
    this.space(host, id)
    const ms = cooldownAfter(host, trouble, result?.error, result?.retryAfterMs)
    if (ms) this.cool(host, id, ms)
  }

  /**
   * Whether attempt `i` of `plan` should be called now. A hard cooldown skips. Spacing skips
   * when a later source in the plan is usable now; when it is the last usable source, the
   * spacing is waited out (at most the host's spacing in total, abortable) rather than
   * dropping the seat into a substitution. False means skip this source.
   */
  async ready(plan: Source[], i: number, signal?: AbortSignal): Promise<boolean> {
    const { host, id } = plan[i]!
    if (this.hardCooled(host, id)) return false
    if (!this.spacedFor(host, id)) return true
    if (plan.slice(i + 1).some((s) => !this.cooled(s.host, s.id))) return false
    const budget = this.spacing(host)
    const began = this.now()
    for (;;) {
      const left = this.spacedFor(host, id)
      if (!left) return !this.hardCooled(host, id)
      // Another waiter may have taken the slot as it opened; never wait past one spacing.
      if (this.now() - began + left > budget) return false
      if (!(await this.sleep(left, signal))) return false
    }
  }

  /**
   * Wait for the (host, id) lane when the host allows one call per model at a time; returns
   * the release. Resolves undefined, holding nothing, if `signal` aborts while waiting.
   */
  async acquire(host: string, id: string, signal?: AbortSignal): Promise<(() => void) | undefined> {
    const noop = () => {}
    if (!(isHost(host) && HOSTS[host].pace?.concurrency === 1)) return noop
    const k = this.key(host, id)
    const prev = this.lanes.get(k) ?? Promise.resolve()
    let release!: () => void
    const mine = new Promise<void>((r) => (release = r))
    const tail = prev.then(() => mine)
    this.lanes.set(k, tail)
    void tail.then(() => {
      if (this.lanes.get(k) === tail) this.lanes.delete(k)
    })
    if (signal?.aborted) {
      release()
      return undefined
    }
    const aborted = new Promise<'aborted'>((r) => signal?.addEventListener('abort', () => r('aborted'), { once: true }))
    const got = await Promise.race([prev.then(() => 'ready' as const), aborted])
    if (got === 'aborted') {
      release() // the next caller still waits for `prev`, never for us
      return undefined
    }
    return release
  }
}

export interface PlanRun<A extends { result: ChatResult }> {
  /** Stop before the next attempt (a stop reason is set). */
  stopped: () => boolean
  /** Aborts a wait for a single-flight lane (cancel). */
  signal?: AbortSignal
  /** Aborts a spacing wait (cancel, phase budget, `until`); made fresh per attempt. */
  waitSignal: () => AbortSignal | undefined
  /** Clock time (pacer.now) after which no attempt starts: the gate's window. Each attempt's first-byte timeout is capped to it. */
  until?: number
  /** One attempt on `src`; `firstByteMs` is set only under `until`. */
  call: (src: Source, firstByteMs: number | undefined) => Promise<A>
  /** This attempt ends the call (an answer, or aborted). */
  accept: (a: A) => boolean
}

/**
 * An attempt that ends the cascade: aborted, an answer (`hasAnswer`), or an ok reply that ran
 * out of max_tokens. The last is the model's doing, not the host's (another source of the same
 * model would do the same), so the caller's own salvage decides (gate, grade).
 */
export const endsCascade = (r: ChatResult, hasAnswer: (text: string) => boolean): boolean =>
  !!r.aborted || (r.ok && (hasAnswer(r.text) || r.finish === 'length'))

/** Whether a host takes a prompt of this many characters (OVH's keyless service refuses more than 1,000). */
export const takesLength = (host: string, chars: number): boolean => !isHost(host) || chars <= (HOSTS[host].maxChars ?? Infinity)

/** Do not start an attempt with less than this left of `until`. */
export const MIN_ATTEMPT_MS = 2_000

/**
 * One pass over a target's sources (§10.3): each in order, behind its lane and pacing,
 * until one is accepted. Every failure, a timeout included, moves on to the next source;
 * a 429, timeout or overloaded 503 also cools that (host, model) for later calls.
 * `stop`: do not substitute (accepted, stopped, a lane wait aborted, or `until` passed).
 */
export async function tryPlan<A extends { result: ChatResult }>(pacer: Pacer, plan: Source[], o: PlanRun<A>): Promise<{ last?: A; stop: boolean }> {
  let last: A | undefined
  const left = () => (o.until === undefined ? Infinity : o.until - pacer.now())
  for (const [i, src] of plan.entries()) {
    if (o.stopped() || left() < MIN_ATTEMPT_MS) return { last, stop: true }
    // Z.ai: one call per model at a time (wait for the lane). OVH: skip while spaced if a
    // later source is usable, else wait the spacing out (cancel and the phase budget abort it).
    const release = await pacer.acquire(src.host, src.id, o.signal)
    if (!release) return { last, stop: true }
    let a: A
    try {
      if (!(await pacer.ready(plan, i, o.waitSignal()))) continue
      if (o.stopped() || left() < MIN_ATTEMPT_MS) return { last, stop: true }
      pacer.start(src.host, src.id)
      a = await o.call(src, o.until === undefined ? undefined : left())
      last = a
      pacer.finish(src.host, src.id, a.result.aborted ? undefined : troubleOf(a.result), a.result)
    } finally {
      release()
    }
    if (o.accept(a)) return { last, stop: true }
  }
  return { last, stop: o.stopped() || left() < MIN_ATTEMPT_MS }
}

const troubleOf = (r: ChatResult): Trouble | undefined => (r.timedOut ? 'timeout' : classify(r.error, r.status))

export interface PlanOptions {
  /** 'eea' covers the EEA, UK and Switzerland: Google AI Studio is never used there. */
  region?: string
  /** The host has its secret (Kilo always does). */
  available: (host: string) => boolean
  /** (host, host model id) rate-limited within the cooldown. */
  cooled: (host: string, id: string) => boolean
  /** The call fits this source's limits (outputFor); absent: every source fits. */
  fits?: (s: Source) => boolean
}

/** Free sources of a target in cascade order, minus unavailable, region-barred and cooled ones. */
export function planAttempts(sources: Source[] | undefined, o: PlanOptions): Source[] {
  const rank = (h: string) => {
    const i = CASCADE.indexOf(h as (typeof CASCADE)[number])
    return i === -1 ? CASCADE.length : i
  }
  return (sources ?? [])
    .filter((s) => s.free && rank(s.host) < CASCADE.length)
    .filter((s) => o.available(s.host))
    .filter((s) => !(o.region === 'eea' && s.host === 'aistudio.google.com'))
    .filter((s) => !o.cooled(s.host, s.id))
    .filter((s) => !o.fits || o.fits(s))
    .sort((a, b) => rank(a.host) - rank(b.host))
}

export interface Rankable {
  id: string
  iq?: number
  sources?: Source[]
  router?: boolean
  out?: string[]
  variant?: string
  alive?: boolean
  /** Tokens a second, when the daily check last ran it. */
  measuredSpeed?: number
  live?: { okAnswers: number; errors: number }
}

/** Most of its answers of the last days failed: at least 4 did, and more than half of all. */
const mostlyFails = (e: Rankable) => !!e.live && e.live.errors >= 4 && e.live.errors > e.live.okAnswers

export const SLOW_TOKENS = 15

export function chatRanking<T extends Rankable>(entries: T[]): T[] {
  const free = (e: Rankable) => (e.sources ?? []).filter((s) => s.free).length
  const slow = (e: Rankable) => Number((e.measuredSpeed ?? SLOW_TOKENS) < SLOW_TOKENS)
  return entries
    .filter((e) => free(e) > 0 && !e.router && !e.out && !e.variant && e.alive !== false)
    .sort((a, b) => (b.iq ?? -1) - (a.iq ?? -1) || slow(a) - slow(b) || free(b) - free(a) || a.id.localeCompare(b.id))
}

export function chooseSubstitute<T extends Rankable>(
  ranked: T[],
  current: string,
  exclude: Set<string>,
  usable: (e: T) => boolean,
): T | undefined {
  const at = ranked.findIndex((e) => e.id === current)
  const score = (e: Rankable) => e.iq ?? -1
  const ties = at > 0 ? ranked.slice(0, at).filter((e) => score(e) === score(ranked[at]!)) : []
  const next = [...ranked.slice(at + 1), ...ties]
  // Every failed ask is time a visitor waits: first those that have shown they answer (pick.ts), then those not yet known, and one that mostly fails when no other will do.
  const place = (e: T) => (proven(e) ? 0 : mostlyFails(e) ? 2 : 1)
  for (const e of [0, 1, 2].flatMap((p) => next.filter((x) => place(x) === p))) if (!exclude.has(e.id) && usable(e)) return e
  return undefined
}

/** The secretary's ranked fallback list holds at most this many catalog entry ids. */
export const MAX_FALLBACK = 8

/** A turn's `council.secretary.fallback` as sent: strings only (≤200 chars), at most 8; anything else dropped. */
export function cleanFallback(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const ids = raw.filter((id): id is string => typeof id === 'string' && id.length > 0).slice(0, MAX_FALLBACK).map((id) => id.slice(0, 200))
  return ids.length ? ids : undefined
}

/**
 * The secretary's substitute: the first model in its own ranked fallback list (the
 * frontend's rankSecretary order, best first) not yet tried for the seat and with a usable
 * source now. Chairs' models are allowed, and a list model may rank above the current one
 * by AA score; the list is already the order. With no list, or nothing usable in it, this is
 * chooseSubstitute over `ranked` excluding tried and seated models, as for chairs.
 */
export function nextSubstitute<T extends Rankable>(o: {
  ranked: T[]
  find: (id: string) => T | undefined
  current: string
  tried: Set<string>
  seated: Set<string>
  usable: (e: T) => boolean
  order?: string[]
}): { entry: T; via?: 'secretary-order' } | undefined {
  for (const id of o.order ?? []) {
    const e = o.find(id)
    if (e && e.id !== o.current && !o.tried.has(e.id) && o.usable(e)) return { entry: e, via: 'secretary-order' }
  }
  const e = chooseSubstitute(o.ranked, o.current, new Set([...o.tried, ...o.seated]), o.usable)
  return e ? { entry: e } : undefined
}

/**
 * Tokens kept free under a source's output-tokens-per-minute cap, for whatever else ran on
 * it that minute (a Qwen chair and the Qwen secretary share Groq's 1,000).
 */
export const OTPM_MARGIN = 100

/** A source's output-tokens-per-minute cap: the catalog's, else the inventory's (a catalog built before otpm existed). */
export function otpmOf(src: Pick<Source, 'host' | 'id' | 'otpm'>): number | undefined {
  if (src.otpm) return src.otpm
  const list = (FREE_IDS as Record<string, Array<{ id: string; otpm?: number }> | undefined>)[src.host]
  return list?.find((m) => m.id === src.id)?.otpm
}

/**
 * How a call's output budget fits a source that caps output tokens per minute. Groq counts
 * a request's expected output, at most its max_tokens, against the cap before running it
 * ("Requested 1000" for max_tokens 1000), and refuses a request whose estimate alone is over
 * the cap. Only max_tokens ≤ cap rules that out, so:
 * - no cap, or what the host would be sent fits under cap − OTPM_MARGIN: send as asked (undefined);
 * - else, when the call can work with `room` tokens and room fits: send room (a number);
 * - else the source cannot take this call: null, and it is left out of the plan.
 */
export function outputFor(src: Pick<Source, 'host' | 'id' | 'otpm'>, asked: number | undefined, room?: number): number | undefined | null {
  const otpm = otpmOf(src)
  if (!otpm) return undefined
  const limit = otpm - OTPM_MARGIN
  const sent = sentMaxTokens(src.host, asked)
  if (sent !== undefined && sent <= limit) return undefined
  if (room !== undefined && room <= limit) return room
  return null
}
