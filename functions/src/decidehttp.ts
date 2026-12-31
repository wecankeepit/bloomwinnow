import { createHash } from 'node:crypto'
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore'
import { logger } from 'firebase-functions'
import { onRequest } from 'firebase-functions/v2/https'
import { callerOf, shortId, type ApiCaller } from './apikeys.js'
import { offered, type Profile } from './payg.js'
import { DecideMeter, decideOwn, howToAllow, nextMonth, type Admitted } from './paidlimits.js'
import { sealSecretOpt, sealSecretValue } from './paidkey.js'
import { openSealed, readProfile, sealedPath, type SealedDoc, type SealPublic } from './sealed.js'
import {
  DEADLINE_MS,
  DECIDE_STOP_PERCENT,
  KEY_DOCS_TTL_MS,
  METERS_ACTIVE_TTL_MS,
  LIST_STALE_MS,
  LIST_TTL_MS,
  LIST_URL,
  MAX_UPSTREAM_BYTES,
  METERS_TTL_MS,
  USAGE_URL,
  checkAnswer,
  classify,
  cutUpstream,
  decideOn,
  errorReply,
  leftUsdOf,
  listUsdOf,
  meterVerdict,
  parseAsk,
  parseModelList,
  parseModelsQuery,
  planUrl,
  projectVerdict,
  sizeOf,
  upstreamBody,
  walkModels,
  type Answered,
  type AttemptResult,
  type ErrorCode,
  type FailKind,
  type Meters,
  type ParsedList,
  type Reply,
  type Verdict,
} from './decide.js'

// ---------------------------------------------------------------- what an instance keeps

/** A value kept for a time, read once at a time: callers that arrive while a read is under way wait for it. */
class Cell<T> {
  private value: { v: T; at: number } | undefined
  private flight: Promise<T> | undefined
  /** `ttl(v, now)`: how long this value is good for; `stale`: how long an older value may stand in when a read fails. */
  constructor(private ttl: (v: T, now: number) => number, private stale = 0) {}

  async get(now: number, read: () => Promise<T>, o: { maxAge?: number } = {}): Promise<T> {
    const c = this.value
    if (c && now - c.at >= 0 && now - c.at < Math.min(this.ttl(c.v, now), o.maxAge ?? Infinity)) return c.v
    if (this.flight) return this.flight
    const p = (async () => {
      try {
        const v = await read()
        this.value = { v, at: now }
        return v
      } catch (e) {
        if (c && now - c.at < this.stale) return c.v
        throw e
      }
    })().finally(() => {
      this.flight = undefined
    })
    this.flight = p
    return p
  }
}

export class DecideCtx {
  /** §15.30 the person's own monthly limit, counted once for every instance. */
  readonly own = new DecideMeter()
  readonly list = new Cell<ParsedList>(() => LIST_TTL_MS, LIST_STALE_MS)
  private profiles = new Map<string, Cell<Profile | undefined>>()
  private sealed = new Map<string, Cell<SealedDoc | undefined>>()
  private meters = new Map<string, Cell<Verdict>>()

  profile(db: Firestore, uid: string, now: number): Promise<Profile | undefined> {
    let c = this.profiles.get(uid)
    if (!c) this.profiles.set(uid, (c = new Cell(() => KEY_DOCS_TTL_MS)))
    return c.get(now, () => readProfile(db, uid, now))
  }

  sealedDoc(db: Firestore, uid: string, accountId: string, now: number): Promise<SealedDoc | undefined> {
    const path = sealedPath(uid, accountId)
    let c = this.sealed.get(path)
    if (!c) this.sealed.set(path, (c = new Cell(() => KEY_DOCS_TTL_MS)))
    return c.get(now, async () => (await db.doc(path).get()).data() as SealedDoc | undefined)
  }

  /**
   * The plan's meters, at most METERS_TTL_MS old (METERS_ACTIVE_TTL_MS while this instance has a call running or started one within METERS_TTL_MS; an unreadable answer is kept
   * only 2 s); `maxAge` asks for a newer read than that, if the one held is older.
   */
  verdict(uid: string, accountId: string, now: number, read: () => Promise<Verdict>, maxAge?: number): Promise<Verdict> {
    const k = `${uid}|${accountId}`
    let c = this.meters.get(k)
    if (!c) this.meters.set(k, (c = new Cell((v, at) => (v.state === 'unreadable' ? 2000 : this.active(k, at) ? METERS_ACTIVE_TTL_MS : METERS_TTL_MS))))
    return c.get(now, read, maxAge === undefined ? {} : { maxAge })
  }

  private projections = new Map<string, Projection>()
  private projection(k: string): Projection {
    let p = this.projections.get(k)
    if (!p) this.projections.set(k, (p = { delta: 0, running: new Map(), seq: 0, lastStart: Number.NEGATIVE_INFINITY }))
    return p
  }
  private active(k: string, now: number): boolean {
    const p = this.projections.get(k)
    return !!p && (p.running.size > 0 || now - p.lastStart < METERS_TTL_MS)
  }

  /** What this instance has started since the meters were last read, list-price dollars (estimates of the calls still running, actuals of the ones done). */
  extraUsd(uid: string, accountId: string): number {
    return this.projections.get(`${uid}|${accountId}`)?.delta ?? 0
  }

  /** A reading is being taken now: what was started before it is in it, except the calls still running, whose estimates stay counted. */
  readingIssued(uid: string, accountId: string): void {
    const p = this.projection(`${uid}|${accountId}`)
    p.delta = [...p.running.values()].reduce((a, b) => a + b, 0)
  }

  /** A call is about to start with this estimate. */
  startCall(uid: string, accountId: string, estUsd: number, now: number): { k: string; id: number; est: number } {
    const k = `${uid}|${accountId}`
    const p = this.projection(k)
    const id = ++p.seq
    p.running.set(id, estUsd)
    p.delta += estUsd
    p.lastStart = now
    return { k, id, est: estUsd }
  }

  /** The call is over: its estimate is replaced by what it counted (`actualUsd`). */
  endCall(h: { k: string; id: number; est: number }, actualUsd: number): void {
    const p = this.projection(h.k)
    p.running.delete(h.id)
    p.delta = Math.max(0, p.delta + actualUsd - h.est)
  }
}

interface Projection {
  delta: number
  running: Map<number, number>
  seq: number
  lastStart: number
}

/** The one place an instance's copies live. */
export const sharedCtx = new DecideCtx()

// ---------------------------------------------------------------- the request

export interface DecideInput {
  method: string
  headers: Record<string, string | string[] | undefined>
  body: unknown
  query: Record<string, unknown>
}

export interface DecideDeps {
  db: Firestore
  now: () => number
  fetch: typeof fetch
  secret: () => string | undefined
  ctx: DecideCtx
  /** The published seal key, when a test supplies one (else the committed seal-public.json). */
  current?: SealPublic
  /** Counters: the shard to write, 0 up to COUNTER_SHARDS - 1. */
  rand?: () => number
  warn?: (m: string, d: Record<string, unknown>) => void
  /** Reads the key's caller; tests may replace it. */
  callerOf?: typeof callerOf
}

/** Counters are spread over this many documents per key, model and day, so a burst of calls does not stand on one. */
export const COUNTER_SHARDS = 20
export const COUNTERS = 'decideCounters'

const h16 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 16)
const UNREADABLE_READ = { state: 'unreadable', why: 'the plan\u2019s meters could not be read' } as const

type Key = { ok: true; key: string; entryId: string } | { ok: false; why: string }

/** The plan's sealed key for one request: the profile's offered `opencode` entry, opened. Never a stored key, never another entry. */
async function openKey(d: DecideDeps, uid: string): Promise<Key> {
  let profile: Profile | undefined
  try {
    profile = await d.ctx.profile(d.db, uid, d.now())
  } catch {
    return { ok: false, why: 'the onebrowser profile could not be read just now' }
  }
  const entry = profile?.payg.find((e) => e.provider === 'opencode' && offered(e))
  if (!entry) return { ok: false, why: 'the OpenCode Go plan is not shared with bloomwinnow by onebrowser now' }
  let doc: SealedDoc | undefined
  try {
    doc = await d.ctx.sealedDoc(d.db, uid, entry.id, d.now())
  } catch {
    return { ok: false, why: 'the plan\u2019s sealed key could not be read just now' }
  }
  const o = await openSealed(doc, { uid, accountId: entry.id, profileEntry: entry, secret: d.secret(), ...('current' in d ? { current: d.current } : {}) })
  return o.ok ? { ok: true, key: o.key, entryId: entry.id } : { ok: false, why: o.why }
}

/** The id of the offered `opencode` entry, from the cached profile alone (no key opened). */
async function entryIdOf(d: DecideDeps, uid: string): Promise<string | undefined> {
  try {
    return (await d.ctx.profile(d.db, uid, d.now()))?.payg.find((e) => e.provider === 'opencode' && offered(e))?.id
  } catch {
    return undefined
  }
}

async function readText(r: Response): Promise<string | undefined> {
  const t = await r.text()
  return t.length > MAX_UPSTREAM_BYTES ? undefined : t
}

const parseJson = (t: string | undefined): unknown => {
  try {
    return t === undefined ? undefined : JSON.parse(t)
  } catch {
    return undefined
  }
}

const isTimeout = (e: unknown) => ['TimeoutError', 'AbortError'].includes((e as { name?: string })?.name ?? '')

/** The plan's list (public: no key), one read in flight, kept 10 minutes, an older copy for 24 hours when a read fails. */
function getList(d: DecideDeps): Promise<ParsedList> {
  return d.ctx.list.get(d.now(), async () => {
    const url = planUrl(LIST_URL)
    if (!url) throw new Error('list address')
    const r = await d.fetch(url, { method: 'GET', redirect: 'error', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) })
    const t = r.status === 200 ? await readText(r) : undefined
    const j = parseJson(t)
    if (j === undefined) throw new Error('list unreadable')
    return parseModelList(j)
  })
}

/** The plan's meters, read with the key (one read in flight; the key is opened only when a read is needed). */
async function getVerdict(d: DecideDeps, uid: string, entryId: string, openThe: () => Promise<Key>, maxAge?: number): Promise<Verdict> {
  return d.ctx.verdict(
    uid,
    entryId,
    d.now(),
    async () => {
      // What this instance started before this moment is in the reading about to be taken (the calls still running stay counted).
      d.ctx.readingIssued(uid, entryId)
      const k = await openThe()
      if (!k.ok) return { state: 'unreadable', why: k.why }
      const url = planUrl(USAGE_URL)
      if (!url) return UNREADABLE_READ
      try {
        const r = await d.fetch(url, { method: 'GET', redirect: 'error', headers: { authorization: `Bearer ${k.key}`, accept: 'application/json' }, signal: AbortSignal.timeout(10_000) })
        const j = r.status === 200 ? parseJson(await readText(r)) : undefined
        return j === undefined ? UNREADABLE_READ : meterVerdict(j, DECIDE_STOP_PERCENT)
      } catch {
        return UNREADABLE_READ
      }
    },
    maxAge,
  )
}

/** A 429 re-reads the meters, but not more often than this. */
const REREAD_MIN_MS = 1000

function once<T>(f: () => Promise<T>): () => Promise<T> {
  let p: Promise<T> | undefined
  return () => (p ??= f())
}

const meterView = (m: Meters) => ({ rolling: { percent: m.rolling.percent, resetsAt: m.rolling.resetsAt }, weekly: { percent: m.weekly.percent, resetsAt: m.weekly.resetsAt }, monthly: { percent: m.monthly.percent, resetsAt: m.monthly.resetsAt } })

export async function serveDecide(i: DecideInput, d: DecideDeps): Promise<Reply> {
  if (!decideOn()) return errorReply('not_switched_on', 'decision asks are not switched on')
  const started = d.now()
  if (i.method !== 'POST' && i.method !== 'GET') return { ...errorReply('bad_request', 'POST or GET'), status: 405 }
  const getting = i.method === 'GET'
  // The plan's list is public: it is read while the key is checked, so GET does not wait for the two one after the other.
  const listing = getList(d)
  listing.catch(() => {})
  let caller: ApiCaller
  try {
    caller = await (d.callerOf ?? callerOf)(d.db, i.headers as Parameters<typeof callerOf>[1], started)
  } catch (e) {
    const code = (e as { code?: string })?.code
    if (code === 'unauthenticated') return errorReply('unauthenticated', 'send your bloomwinnow API key as "Authorization: Bearer bw_…"')
    return errorReply('unavailable', 'the key could not be checked just now')
  }
  if (caller.decide !== true) return errorReply('key_not_allowed', `this API key may not make decision asks: ${howToAllow()}`)
  const openThe = once(() => openKey(d, caller.uid))
  return getting ? serveGet(i, d, caller, listing, openThe) : servePost(i, d, caller, listing, openThe, started)
}

async function serveGet(i: DecideInput, d: DecideDeps, caller: ApiCaller, listing: Promise<ParsedList>, openThe: () => Promise<Key>): Promise<Reply> {
  const q = parseModelsQuery(i.query.models)
  if (!q.ok) return errorReply('bad_request', q.message)
  // The list, the profile and the meters are read together; the sealed key is opened only if the meters need a fresh read.
  let entry: string | undefined
  const metersP = (async (): Promise<Verdict> => {
    entry = await entryIdOf(d, caller.uid)
    return entry ? getVerdict(d, caller.uid, entry, openThe) : { state: 'unreadable', why: 'the OpenCode Go plan is not shared with bloomwinnow by onebrowser now' }
  })()
  const [own, list, read] = await Promise.all([decideOwn(d.db, caller.uid, d.now()).catch(() => null), listing.then((l) => ({ ok: true as const, l }), () => ({ ok: false as const })), metersP])
  if (!list.ok) return errorReply('unavailable', 'the plan\u2019s model list could not be read just now')
  if (read.state === 'unreadable') return errorReply('key_unavailable', `the plan's allowance could not be read (${cutUpstream(read.why, undefined)}); no decision call will be made`)
  const rows = list.l.rows
  const monthlyUsd = [...rows.values()].find((r) => r.monthlyUsd !== undefined)?.monthlyUsd
  // What this instance has started since the reading counts here too, so `leftUsd` and `out` are as a call would see them.
  const extra = entry ? d.ctx.extraUsd(caller.uid, entry) : 0
  const verdict = projectVerdict(read, extra, monthlyUsd)
  const models = q.models.map((id) => {
    const r = rows.get(id)
    return r ? { model: id, served: true, plan: 'opencode', inputUsdPerMTok: r.inputUsdPerMTok, contextTokens: r.contextTokens } : { model: id, served: false }
  })
  if (own === null) return errorReply('key_unavailable', 'your own monthly limit could not be read just now')
  const out = verdict.state === 'out' || (own !== undefined && own.leftUsd <= 0)
  const left = leftUsdOf(read, extra, monthlyUsd)
  const use = out ? null : (models.find((m) => m.served)?.model ?? null)
  return {
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: {
      on: true,
      use,
      models,
      allowance: { plan: 'opencode', out, stopsAtPercent: DECIDE_STOP_PERCENT, leftUsd: own ? Math.min(left, own.leftUsd) : left, ...(own ? { own } : {}), ...(monthlyUsd !== undefined ? { monthlyUsd } : {}), meters: meterView(read.meters) },
      readAt: new Date(d.now()).toISOString(),
    },
  }
}

async function servePost(i: DecideInput, d: DecideDeps, caller: ApiCaller, listing: Promise<ParsedList>, openThe: () => Promise<Key>, started: number): Promise<Reply> {
  const parsed = parseAsk(i.body)
  if (!parsed.ok) return finish(d, caller, undefined, errorReply(parsed.code, parsed.message))
  const ask = parsed.ask
  let list: ParsedList
  try {
    list = await listing
  } catch {
    return finish(d, caller, undefined, errorReply('unavailable', 'the plan\u2019s model list could not be read just now'))
  }
  const size = sizeOf(ask)
  const deadline = started + DEADLINE_MS
  const walked = await walkModels({
    models: ask.models,
    rows: list.rows,
    size,
    attempt: async (row): Promise<AttemptResult> => {
      const fail = (kind: FailKind, message: string, extra: { retryAfterMs?: number; resetsAt?: string } = {}): AttemptResult => ({ ok: false, kind, message, ...extra })
      const k = await openThe()
      if (!k.ok) return fail('key_unavailable', `the plan's key could not be used (${cutUpstream(k.why, undefined)})`)
      const v0 = await getVerdict(d, caller.uid, k.entryId, openThe)
      if (v0.state === 'unreadable') return fail('key_unavailable', `the plan's allowance could not be read (${cutUpstream(v0.why, k.key)}); no call was made`)
      // The reading is moved forward by what this instance has started since it was taken, and by this call; the check and the start of the call are one step (no await between).
      const est = listUsdOf(row, size.total)
      const v = projectVerdict(v0, d.ctx.extraUsd(caller.uid, k.entryId) + est, row.monthlyUsd)
      if (v.state === 'out') return fail('allowance_out', cutUpstream(v.why, k.key), v.resetsAt ? { resetsAt: v.resetsAt } : {})
      const left = deadline - d.now()
      if (left <= 0) return fail('timeout', 'no answer in 50 s; the call may have been counted')
      const url = planUrl(row.address)
      if (!url) return fail('unavailable', 'the model\u2019s address is not under the plan, so it was not called')
      const call = d.ctx.startCall(caller.uid, k.entryId, est, d.now())
      // What the call counts against the plan: its estimate until it is known; a call the provider answered with an error is not counted; one that may have gone through stays at its estimate.
      let counted = est
      let own: Admitted | undefined
      try {
        // §15.30 the person's own limit, after the plan's check and the call's place in it were taken in one step above.
        try {
          own = await d.ctx.own.admit(d.db, caller.uid, est, d.now())
        } catch {
          counted = 0
          return fail('key_unavailable', 'your own monthly limit could not be read just now; no call was made')
        }
        if (!own.ok) {
          counted = 0
          return fail('allowance_out', own.why, { resetsAt: nextMonth(d.now()) })
        }
        let res: Response
        let text: string | undefined
        try {
          res = await d.fetch(url, {
            method: 'POST',
            redirect: 'error',
            headers: { authorization: `Bearer ${k.key}`, 'content-type': 'application/json', accept: 'application/json' },
            body: upstreamBody(ask, row.id),
            signal: AbortSignal.timeout(Math.max(1, deadline - d.now())),
          })
          text = await readText(res)
        } catch (e) {
          return isTimeout(e) ? fail('timeout', 'no answer in 50 s; the call may have been counted') : fail('unavailable', 'the model could not be reached, or sent the call elsewhere')
        }
        const json = parseJson(text)
        if (res.status === 200) {
          const a = checkAnswer(json, ask.questions)
          if (!a.ok) return fail('unavailable', `the model's answer was not usable (${a.why})`)
          const tokens = a.value.usage.inputTokens ?? size.total
          counted = listUsdOf(row, tokens)
          // Whatever else the body says (OpenCode's `opencode.allowance`, the cost the plan counted) is neither passed on nor relied on: only `answers`, `usage` and `model` are read.
          return { ok: true, answered: a.value, listUsd: counted }
        }
        counted = 0
        const f = classify(res.status, json, res.headers.get('retry-after'), k.key, d.now())
        if (f.kind === 'rate_limited') {
          // Too many at once, or the plan's allowance? The meters tell; they are read again (not oftener than REREAD_MIN_MS).
          const again = projectVerdict(await getVerdict(d, caller.uid, k.entryId, openThe, REREAD_MIN_MS), d.ctx.extraUsd(caller.uid, k.entryId), row.monthlyUsd)
          if (again.state === 'out') return fail('allowance_out', cutUpstream(again.why, k.key), again.resetsAt ? { resetsAt: again.resetsAt } : {})
        }
        return { ok: false, ...f }
      } finally {
        d.ctx.endCall(call, counted)
        // A correction that fails leaves the estimate counted: never less than was set aside.
        if (own?.ok && own.held) await d.ctx.own.settle(d.db, own.held, counted, d.now()).catch(() => (d.warn ?? ((m, x) => logger.warn(m, x)))('decide limit correction failed', { key: shortId(caller.id) }))
      }
    },
  })
  const ms = d.now() - started
  if (!walked.ok) {
    const { code, message, model, retryAfterMs, resetsAt, passedOver } = walked
    return finish(d, caller, listedOr(list, model ?? ask.models[0]), errorReply(code, message, { ...(retryAfterMs !== undefined ? { retryAfterMs } : {}), ...(resetsAt ? { resetsAt } : {}), ...(model ? { model } : {}), ...(passedOver.length ? { passedOver } : {}) }), code)
  }
  const a: Answered = walked.answered
  return finish(
    d,
    caller,
    listedOr(list, walked.model),
    {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: {
        ...(ask.requestId !== undefined ? { requestId: ask.requestId } : {}),
        model: walked.model,
        served: a.served ?? walked.model,
        plan: 'opencode',
        paid: false,
        answers: a.answers,
        usage: a.usage,
        costUsd: 0,
        listUsd: walked.listUsd,
        passedOver: walked.passedOver,
        ms,
      },
    },
    undefined,
    { usage: a.usage, listUsd: walked.listUsd },
  )
}

/** The reply, after its count is written (a count that fails to write is logged without a word of the call and does not fail it). */
/** A model id is counted under its own name only when the plan lists it; any other id, whatever a caller sent, is `none` (a caller could otherwise make endless counter documents). */
function listedOr(list: ParsedList, model: string | undefined): string | undefined {
  return model !== undefined && list.rows.has(model) ? model : undefined
}

async function finish(d: DecideDeps, caller: ApiCaller, model: string | undefined, reply: Reply, refusal?: ErrorCode, ok?: { usage: Answered['usage']; listUsd: number }): Promise<Reply> {
  const code = refusal ?? (reply.status === 200 ? undefined : ((reply.body as { error?: { code?: ErrorCode } }).error?.code))
  try {
    const day = new Date(d.now()).toISOString().slice(0, 10)
    const shard = Math.min(COUNTER_SHARDS - 1, Math.floor((d.rand ?? Math.random)() * COUNTER_SHARDS))
    const m = model && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(model) ? model : 'none'
    await d.db.doc(`${COUNTERS}/${h16(caller.id)}_${m}_${day}_${shard}`).set(
      {
        key: shortId(caller.id),
        model: m,
        day,
        ...(ok
          ? { calls: FieldValue.increment(1), inputTokens: FieldValue.increment(ok.usage.inputTokens ?? 0), outputTokens: FieldValue.increment(ok.usage.outputTokens ?? 0), listUsd: FieldValue.increment(ok.listUsd) }
          : code
            ? { refusals: { [code]: FieldValue.increment(1) } }
            : {}),
      },
      { merge: true },
    )
  } catch {
    ;(d.warn ?? ((msg, x) => logger.warn(msg, x)))('decide counter write failed', { key: shortId(caller.id) })
  }
  return reply
}

// ---------------------------------------------------------------- the function

/** Where the keys' documents live is not read here: callerOf reads `apiKeys/{id}` and says whether `decide: true`. */
export const decide = onRequest({ region: 'us-central1', memory: '1GiB', concurrency: 80, timeoutSeconds: 60, ...sealSecretOpt() }, async (req, res) => {
  const r = await serveDecide(
    { method: req.method, headers: req.headers, body: req.body, query: req.query as Record<string, unknown> },
    { db: getFirestore(), now: Date.now, fetch: globalThis.fetch, secret: sealSecretValue, ctx: sharedCtx },
  )
  res.set('Cache-Control', 'no-store')
  for (const [k, v] of Object.entries(r.headers)) res.set(k, v)
  res.status(r.status).send(JSON.stringify(r.body))
})

