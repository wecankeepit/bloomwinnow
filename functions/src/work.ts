/**
 * §19 "A ticket for bloomwinnow's own free models" (WORK_TICKETS). The harness in a visitor's browser (/work-on.html) can only reach what a page may call without a key. With a
 * ticket it also reaches a free model that needs bloomwinnow's key: today Google's free tier, whose key is used here and never leaves.
 *
 *   POST …/work/ticket   the approved site's own server, with its Origin and X-Site-Key (a site without a key gets none: anybody can send an Origin) → { ticket, calls, until }
 *   POST …/work/chat     the page, `Authorization: Bearer <ticket>`, a chat completion with tools → the provider's stream. Which model answers is chosen here.
 *   GET  …/work/plan?job=…&harnesses=pi   the page: the pairs of harness and model for a job, best first (workrank.ts)
 *   POST …/work/outcome   the page, with its ticket: { job, harness, place, model, good }, or for several AIs { job, runs: [{ harness, place, model, good }] }, once a ticket
 *
 * One ticket is one wish: TICKET_CALLS calls within TICKET_MS. All tickets of a day share DAY_CALLS, so that changes never use up what the sites' free chats live on. Everything is
 * counted in one document a day, `workDays/{day}` (no client rule matches it), which keeps a ticket's hash, never the ticket. No paid model can be reached: the key is the free project's.
 */
import { createHash, randomBytes } from 'node:crypto'
import { Readable } from 'node:stream'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { logger } from 'firebase-functions'
import { onRequest } from 'firebase-functions/v2/https'
import type { ModelEntry } from './catalog-types.js'
import { CLIENT_SITES, SITES, corsFor, siteOfOrigin } from './clientsites.js'
import { today } from './quota.js'
import { countRun, isJob, plan, rank, readRows, type Pair } from './workrank.js'
import { GOOGLE_AI_STUDIO_KEY, HOSTS, secretValue } from './sources.js'

export const WORK_TICKETS = true
let forced: boolean | undefined
export const forceWorkTickets = (on: boolean | undefined): void => void (forced = on)
export const workTicketsOn = (): boolean => forced ?? WORK_TICKETS

export const TICKET_CALLS = 40
export const TICKET_MS = 15 * 60_000
/** Of the 500 calls a day Google's free tier gives gemini-3.5-flash-lite (docs/free-sources.md), shared with every site's chats. */
export const DAY_CALLS = 240
export const DAY_TICKETS = 100
export const MAX_BODY = 2_000_000
/** The AIs of one council. */
const MOST_RUNS = 3
const HOST = 'aistudio.google.com'
const BUSY_S = 6

interface Ticket {
  site: string
  calls: number
  until: number
  /** Its run was counted (workrank.ts). */
  told?: boolean
}
interface Day {
  calls?: number
  tickets?: Record<string, Ticket>
}
const dayRef = (db: Firestore, day: string) => db.doc(`workDays/${day}`)
const TICKET = /^(\d{4}-\d\d-\d\d)\.[0-9a-f]{48}$/
const hashOf = (ticket: string) => createHash('sha256').update(ticket).digest('hex')

/** A ticket for one wish, or undefined when the day's share is used. It begins with its day, whose document counts it to the end. */
export async function newTicket(db: Firestore, site: string, now: number): Promise<string | undefined> {
  const day = today(new Date(now))
  const ticket = `${day}.${randomBytes(24).toString('hex')}`
  return db.runTransaction(async (tx) => {
    const d = ((await tx.get(dayRef(db, day))).data() ?? {}) as Day
    if ((d.calls ?? 0) >= DAY_CALLS || Object.keys(d.tickets ?? {}).length >= DAY_TICKETS) return undefined
    tx.set(dayRef(db, day), { tickets: { [hashOf(ticket)]: { site, calls: 0, until: now + TICKET_MS } } }, { merge: true })
    return ticket
  })
}

export type Claim = 'ok' | 'unknown' | 'ticket' | 'day'
/** Counts one call before it is made. */
export async function claimCall(db: Firestore, ticket: string, now: number): Promise<Claim> {
  const day = TICKET.exec(ticket)?.[1]
  if (!day) return 'unknown'
  const id = hashOf(ticket)
  return db.runTransaction(async (tx) => {
    const d = ((await tx.get(dayRef(db, day))).data() ?? {}) as Day
    const t = d.tickets?.[id]
    if (!t || now > t.until) return 'unknown'
    if (t.calls >= TICKET_CALLS) return 'ticket'
    if ((d.calls ?? 0) >= DAY_CALLS) return 'day'
    tx.set(dayRef(db, day), { calls: (d.calls ?? 0) + 1, tickets: { [id]: { calls: t.calls + 1 } } }, { merge: true })
    return 'ok'
  })
}

/** Gives a call back that Google didn't answer: a wait must not eat up the wish. The ticket's time still ends it. */
export async function giveBack(db: Firestore, ticket: string): Promise<void> {
  const ref = dayRef(db, ticket.slice(0, 10))
  const id = hashOf(ticket)
  await db.runTransaction(async (tx) => {
    const d = ((await tx.get(ref)).data() ?? {}) as Day
    const calls = d.tickets?.[id]?.calls ?? 0
    if (calls > 0) tx.set(ref, { calls: Math.max(0, (d.calls ?? 0) - 1), tickets: { [id]: { calls: calls - 1 } } }, { merge: true })
  })
}

/** True once for each ticket: a run is counted once, and only one that had a ticket, which a site gave out. */
async function tellOnce(db: Firestore, ticket: string, now: number): Promise<boolean> {
  if (!TICKET.test(ticket)) return false
  const ref = dayRef(db, ticket.slice(0, 10))
  const id = hashOf(ticket)
  return db.runTransaction(async (tx) => {
    const t = (((await tx.get(ref)).data() ?? {}) as Day).tickets?.[id]
    if (!t || t.told || now > t.until + TICKET_MS) return false
    tx.set(ref, { tickets: { [id]: { told: true } } }, { merge: true })
    return true
  })
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * The call as Google takes it: only the fields named here, our model. Gemini 3 refuses a history whose tool calls lack the signature it sent with them, and harnesses that speak
 * plain chat completions drop it; the value below is Google's own for "there is none".
 */
export function googleBody(body: unknown, model: string): Obj | undefined {
  if (!isObj(body) || !Array.isArray(body.messages) || !body.messages.length || !body.messages.every(isObj)) return undefined
  const messages = (body.messages as Obj[]).map((m) =>
    Array.isArray(m.tool_calls) ? { ...m, tool_calls: m.tool_calls.map((c) => (isObj(c) && !c.extra_content ? { ...c, extra_content: { google: { thought_signature: 'skip_thought_signature_validator' } } } : c)) } : m,
  )
  const out: Obj = { model, messages, stream: true }
  for (const k of ['tools', 'tool_choice', 'max_tokens', 'temperature', 'reasoning_effort']) if (body[k] !== undefined) out[k] = body[k]
  if (out.max_tokens === undefined && body.max_completion_tokens !== undefined) out.max_tokens = body.max_completion_tokens
  return out
}

/** Google's 429: how long to wait when it is the minute's limit, or undefined when it is the day's (or not said). */
export function waitOf(text: string): number | undefined {
  if (/PerDay/i.test(text)) return undefined
  const s = /"retryDelay"\s*:\s*"([\d.]+)s"/.exec(text)?.[1]
  return s ? Math.min(60, Math.ceil(Number(s)) + 1) : /PerMinute/i.test(text) ? 20 : undefined
}

export interface WorkDeps {
  db: Firestore
  now: () => number
  key: () => string
  models: () => Promise<ModelEntry[]>
  fetch: typeof fetch
  log: (line: string) => void
}
export interface WorkAnswer {
  status: number
  body?: Obj
  stream?: Response
}

const refuse = (status: number, kind: string, more: Obj = {}): WorkAnswer => ({ status, body: { error: { kind, message: kind, ...more } } })

export async function workAnswer(req: { method?: string; path: string; query?: Record<string, unknown>; origin?: unknown; siteKey?: unknown; authorization?: unknown; body?: unknown; size?: number }, d: WorkDeps): Promise<WorkAnswer> {
  if (!workTicketsOn()) return { status: 404 }
  if (req.path === '/plan') {
    const { job, harnesses } = req.query ?? {}
    const names = typeof harnesses === 'string' ? harnesses.split(',').filter((h) => /^[a-z0-9-]{1,30}$/.test(h)).slice(0, 10) : []
    if (req.method !== 'GET' || !isJob(job) || !names.length) return refuse(400, 'body')
    return { status: 200, body: { pairs: plan(rank(await d.models(), names, await readRows(d.db, job))) } }
  }
  if (req.method !== 'POST') return { status: 405 }
  if (req.path === '/ticket') {
    const site = siteOfOrigin(req.origin, { key: req.siteKey })
    if (!site || !SITES[site.name]?.keyHash) return refuse(403, 'site')
    if (!d.key()) return refuse(503, 'models')
    const now = d.now()
    const ticket = await newTicket(d.db, site.name, now)
    return ticket ? { status: 200, body: { ticket, calls: TICKET_CALLS, until: now + TICKET_MS } } : refuse(429, 'day')
  }
  const ticket = typeof req.authorization === 'string' ? /^Bearer (\S{1,100})$/.exec(req.authorization)?.[1] : undefined
  if (req.path === '/outcome') {
    const { job, runs, ...one } = isObj(req.body) ? req.body : {}
    const told = (Array.isArray(runs) ? runs : [one]).filter(isObj)
    if (!isJob(job) || !told.length || told.length > MOST_RUNS) return refuse(400, 'body')
    // Only what the plan could have named: a made-up name is not kept.
    const models = await d.models()
    const known = told.every(({ harness, place, model, good }) => typeof good === 'boolean' && typeof harness === 'string' && /^[a-z0-9-]{1,30}$/.test(harness) && rank(models, [harness], {}).some((p) => p.place === place && p.model === model))
    if (!known) return refuse(400, 'body')
    if (!ticket || !(await tellOnce(d.db, ticket, d.now()))) return refuse(401, 'unknown')
    for (const { harness, place, model, good } of told) await countRun(d.db, job, { harness, place, model } as Pair, good as boolean)
    return { status: 200, body: {} }
  }
  if (req.path !== '/chat') return { status: 404 }
  if (!ticket) return refuse(401, 'unknown')
  if ((req.size ?? 0) > MAX_BODY || !googleBody(req.body, '')) return refuse(400, 'body')
  // The one the plan named, if it is one of ours; never another.
  const ours = d.key() ? rank(await d.models(), ['any'], {}).filter((p) => p.place === 'ours').map((p) => p.model) : []
  const model = ours.find((m) => m === (req.body as Obj).model) ?? ours[0]
  if (!model) return refuse(503, 'models')
  const claim = await claimCall(d.db, ticket, d.now())
  if (claim !== 'ok') return refuse(claim === 'unknown' ? 401 : 429, claim)
  const wait = async (kind: string, again: number) => {
    await giveBack(d.db, ticket).catch((e) => d.log(`work: a call was not given back: ${(e as Error).message}`))
    return refuse(429, kind, { again })
  }
  const google = HOSTS[HOST]
  let r: Response
  try {
    r = await d.fetch(`${google.base({ google: d.key() })}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...google.headers({ google: d.key() }) },
      body: JSON.stringify(googleBody(req.body, model)),
      signal: AbortSignal.timeout(100_000),
    })
  } catch (e) {
    d.log(`work: ${model}: no answer (${(e as Error).name})`)
    return wait('busy', BUSY_S)
  }
  if (r.ok) return { status: 200, stream: r }
  const text = await r.text().catch(() => '')
  d.log(`work: ${model}: HTTP ${r.status} ${text.replace(/\s+/g, ' ').slice(0, 300)}`)
  if (r.status >= 500) return wait('busy', BUSY_S)
  const again = r.status === 429 ? waitOf(text) : undefined
  return again ? wait('minute', again) : refuse(502, 'models')
}

/** The catalog changes once a day, and a run asks for it at every call. */
let kept: { at: number; models: ModelEntry[] } | undefined
async function catalog(db: Firestore): Promise<ModelEntry[]> {
  if (!kept || Date.now() - kept.at > 10 * 60_000) kept = { at: Date.now(), models: ((await db.doc('system/catalog').get()).get('models') as ModelEntry[] | undefined) ?? [] }
  return kept.models
}

/** As small as it gets, because it mostly waits: 256 MiB and the first generation's share of a CPU, which takes one call at a time. */
export const work = onRequest({ cors: corsFor(CLIENT_SITES), region: 'us-central1', memory: '256MiB', cpu: 'gcf_gen1', maxInstances: 4, timeoutSeconds: 120, secrets: [GOOGLE_AI_STUDIO_KEY] }, async (req, res) => {
  const db = getFirestore()
  const a = await workAnswer(
    { method: req.method, path: req.path, query: req.query, origin: req.headers.origin, siteKey: req.headers['x-site-key'], authorization: req.headers.authorization, body: req.body, size: req.rawBody?.length },
    { db, now: () => Date.now(), key: () => secretValue(GOOGLE_AI_STUDIO_KEY), models: () => catalog(db), fetch, log: (l) => logger.info(l) },
  )
  res.set('Cache-Control', 'no-store')
  if (!a.stream?.body) return void (a.body ? res.status(a.status).json(a.body) : res.status(a.status).end())
  res.status(a.status).set('Content-Type', a.stream.headers.get('content-type') ?? 'text/event-stream')
  const body = Readable.fromWeb(a.stream.body as import('node:stream/web').ReadableStream)
  await new Promise<void>((end) => {
    body.on('error', () => (res.destroy(), end()))
    res.on('close', () => (body.destroy(), end()))
    body.pipe(res)
  })
})
