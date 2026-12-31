/**
 * §15.25 makers: the job. ONE kind of document (`makeJobs/{id}`, Functions only) for every tool that makes a video, with the states queued, running, done, refused and failed.
 *
 *   planMake      what a make would be: the maker's own settings checked, the price held to the cap, whether the key may, whether a key pays. Pure of side effects.
 *   startMake     refuses in words, or measures (free), or creates the job WITH the month's reservation in one transaction, claims the start, and sends it. ONE start, ever.
 *   makePass      checkLongRuns' pass: bounded work, a claim per job so two passes never fetch one file twice: checks a running job, fetches and stores its file, ends it.
 *   readMake      the job as a caller reads it, with a short-lived link to the file.
 *
 * Money: the month's figure (`makeMonths/{uid}_{YYYY-MM}`) holds reservations and actuals together. A reservation is made in the SAME transaction that creates the job, before
 * the provider is called; an end that was not billed gives it back, an end that may have been billed keeps it, and an actual cost over the estimate is recorded and shown.
 *
 * Nothing here substitutes: a maker never stands in for another, a subscription never stands in for a paid make, and a start whose answer was lost is never sent again. A provider's
 * signed link is fetched at once and never stored or logged; the file goes to `artifacts/{uid}/make/{id}.{ext}` (the 30-day lifecycle rule), and the job outlives it.
 */
import { createHash } from 'node:crypto'
import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore'
import { logger } from 'firebase-functions'
import { HttpsError } from 'firebase-functions/v2/https'
import type { ApiCaller } from './apikeys.js'
import { storageBlobs, type Blobs } from './artifacts.js'
import { mediaGen } from './catalog.js'
import type { MediaGen } from './catalog.js'
import { HEYGEN_API, falSettings, heygenBody, heygenSession, heygenVideo, orCostOf, orSettings, perSecondCostOf, spendProblem, type MakeState, type Shape } from './make.js'
import type { MakeAsk, MakerRef } from './makeask.js'
import { resolveMakeKey, type MakeKey, type MakeKeyDeps } from './makekey.js'
import { MAKE_OVERRUN, TABLE_MAKERS, budgetOf, makeMonthUsd, tablePriceOf } from './makeprices.js'
import { OPENROUTER_API, Log, checkJob, download, notStarted, submitMedia, type MediaJob } from './mediawire.js'
import { sealSecretValue, spendCollection, spendRow, type SpendRow } from './paidkey.js'
import { monthOf } from './paidcalls.js'
import { howToAllow, limitsPath, makeLimitOf, stopBeforeSend } from './paidlimits.js'
import { DAY_MAX, ownLimit, paidSelfOn } from './paidself.js'
import { safeText } from './video.js'

// ---------------------------------------------------------------- limits

/** The largest file a make keeps. The pass holds it in memory (and its copy while it is measured), so it is bounded well under the function's memory. */
export const MAKE_FILE_MAX_BYTES = 64 * 1024 * 1024
/** How long the pass looks for a video before it stops and says it may still finish (per maker; a guess until measured, HeyGen's docs say 5 to 10 times the video's length). */
export const MAKER_LIMIT_MS: Readonly<Record<'openrouter' | 'fal' | 'heygen', number>> = { openrouter: 30 * 60_000, fal: 40 * 60_000, heygen: 120 * 60_000 }
/** A start that was claimed and has no provider job this long after is lost: its answer will not arrive. */
export const START_LOST_MS = 120_000
/** A job that was created and never claimed (the request died between the two) is started by the pass after this long. */
export const QUEUED_GRACE_MS = 60_000
/** A check claim lasts this long: a pass that dies leaves the job to the next one after it. */
export const CLAIM_MS = 150_000
/** The next check of a running job, from the last (the pass itself runs every five minutes). */
export const CHECK_EVERY_MS = 60_000
/** Jobs one pass takes, and the files it fetches and stores (each holds up to MAKE_FILE_MAX_BYTES in memory). */
export const PASS_JOBS = 6
export const PASS_FILES = 1
/** §15.30 the due jobs a pass looks among, so that one account's many do not hide another's. */
export const PASS_LOOK = 200
/** §15.30 a second file, another account's, only while this little of the pass has gone. */
export const SECOND_FILE_MS = 45_000
/** A link already handed out is reused while it has at least this long left; under it a new one is granted. */
export const LINK_REUSE_MIN_MS = 600_000
/** A file is kept this long (storage-lifecycle.json: `artifacts/` 30 days). */
export const FILE_KEEP_MS = 30 * 86_400_000
/** A link to the file lasts this long from the read that granted it; the pass takes it back. */
export const LINK_MS = 3_600_000
export const JOB_KEEP_MS = 400 * 86_400_000
/** Consecutive failures of a pass on one job before it ends `failed`. */
export const STEP_ERRORS_MAX = 8
/** The most a copy of a provider's list is read for (public GETs, no key). */
const LIST_MS = 15_000

// ---------------------------------------------------------------- the document

export type MakeStatus = 'queued' | 'running' | 'done' | 'refused' | 'failed'
export const MAKE_OPEN: readonly MakeStatus[] = ['queued', 'running']

export interface MakeRun {
  kind: 'openrouter' | 'fal' | 'heygen'
  /** The provider's id for the job (OpenRouter's, fal's request id, HeyGen's session). */
  jobId: string
  statusUrl?: string
  resultUrl?: string
  cancelUrl?: string
  /** HeyGen: the video the session named. */
  video?: string
  submittedAt: number
}

export interface MakeFile {
  path: string
  bytes: number
  mime: string
  sha256: string
  seconds?: number
  width?: number
  height?: number
  storedAt: number
  expiresAt: number
}

export interface MakeError {
  code: string
  message: string
  /** True where the provider may have started (and be billing) the video: the reservation stays counted. */
  mayBeBilled: boolean
}

export interface MakeJob {
  uid: string
  /** The API key that asked, by its first characters. */
  keyId: string
  label?: string
  requestId: string
  /** What was asked, hashed: the same requestId with another ask is refused, not answered with this job. */
  fp: string
  maker: string
  /** What was asked, kept only while the job is open: dropped at its end (only `promptChars` stays). */
  prompt?: string
  promptChars: number
  shape: Shape
  /** The provider's own fields for the shape (checked before the job was written). */
  /** Dropped with the prompt at the job's end. */
  fields?: Record<string, unknown>
  capUsd: number
  estimateUsd: number
  basis: string
  /** What the month holds for this job now: the estimate while it runs, then the actual (or the estimate, kept, where the cost is not known). 0 once given back. */
  reservedUsd: number
  status: MakeStatus
  by: string
  createdAt: number
  updatedAt: number
  start?: { at: number }
  run?: MakeRun
  checks: number
  /** The next check, or (a done job with a live link) when to take the link back. Absent once nothing is waiting. */
  dueAt?: number
  claimUntil?: number
  deadlineAt?: number
  fetchTries?: number
  stepErrors?: number
  file?: MakeFile
  /** The file is gone (the lifecycle rule took it, or it was never stored): when we saw. */
  fileGoneAt?: number
  link?: { until: number }
  costUsd?: number
  costFrom?: 'provider' | 'estimate'
  costComplete?: boolean
  overEstimate?: boolean
  paidWith?: { via: 'stored' | 'sealed'; accountId?: string; /** The entry's provider as the profile names it; absent on a job from before fal could be sealed (HeyGen). */ provider?: string }
  error?: MakeError
  expireAt: Timestamp
}

/** The sealed-key entry's spend row id, one per job. */
export const spendRowId = (id: string) => `make-${id}`
export const monthDocId = (uid: string, now: number) => `${uid}_${monthOf(now)}`

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex')
/** The job's id: the account and its requestId, so the same requestId is the same job whichever key sends it. */
export const jobIdOf = (uid: string, requestId: string) => sha(`${uid}|${requestId}`).slice(0, 32)
export const fingerprintOf = (a: Pick<MakeAsk, 'maker' | 'prompt' | 'shape' | 'capUsd'>) => sha(JSON.stringify([a.maker.id, a.prompt, a.shape, a.capUsd ?? null])).slice(0, 24)

// ---------------------------------------------------------------- the store

export type CreateResult<J = MakeJob> = { result: 'created' } | { result: 'exists'; job: J } | { result: 'month_cap'; spentUsd: number; /** §15.30 the limit it was held to, when it is the person's own. */ limitUsd?: number } | { result: 'day_cap'; max: number }

/** What the store itself reads of a job; §15.26 speech keeps its jobs in the same way, in a collection of its own. */
export type StoredJob = Pick<MakeJob, 'uid' | 'status' | 'reservedUsd' | 'start' | 'dueAt' | 'claimUntil' | 'link' | 'file' | 'fileGoneAt'>

export interface JobStore<J extends StoredJob> {
  get(id: string): Promise<J | undefined>
  /** ONE transaction: the job (written unless one with this id exists) AND the month's reservation (refused when it would pass `limitUsd`). */
  create(id: string, job: J, month: { doc: string; limitUsd: number }): Promise<CreateResult<J>>
  /** queued → running with `start.at`, once: true only for the call that did it. */
  claimStart(id: string, now: number): Promise<boolean>
  /** Plain patch (a field set to undefined is deleted). */
  patch(id: string, patch: Partial<Record<keyof J, unknown>>): Promise<void>
  /** ONE transaction: end an OPEN job with `patch` and move the month's figure by `deltaUsd`. False when the job was no longer open. */
  settle(id: string, patch: Partial<Record<keyof J, unknown>>, deltaUsd: number, monthDoc: string): Promise<boolean>
  /** Takes the claim on a job that is due and unclaimed. The job as it stood, else undefined. */
  claim(id: string, now: number, ms: number): Promise<J | undefined>
  /**
   * Takes a done job's link record away, ONLY if it is still the one the pass saw (`until`; undefined: none). Otherwise a read has made a new one since, and it is left as it is.
   * Either way the pass's claim is let go. True when the record was cleared.
   */
  clearLink(id: string, until: number | undefined): Promise<boolean>
  /** The jobs whose `dueAt` has come, earliest first. */
  due(now: number, limit: number): Promise<Array<{ id: string; job: J }>>
  /** The month's figure so far (reservations and actuals). */
  monthUsd(monthDoc: string): Promise<number>
  addSpend(uid: string, id: string, row: SpendRow): Promise<void>
}
export type MakeStore = JobStore<MakeJob>

const DEL = FieldValue.delete()
const clean = (patch: Record<string, unknown>) => Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, v === undefined ? DEL : v]))

/** The jobs of `collection`; every kind's money is counted in the one `makeMonths`. */
export function firestoreJobStore<J extends StoredJob>(db: Firestore, collection: 'makeJobs' | 'speakJobs'): JobStore<J> {
  const ref = (id: string) => db.doc(`${collection}/${id}`)
  const month = (doc: string) => db.doc(`makeMonths/${doc}`)
  return {
    get: async (id) => (await ref(id).get()).data() as J | undefined,
    create: (id, job, m) =>
      db.runTransaction(async (tx) => {
        const self = paidSelfOn()
        const [cur, mon, own] = await Promise.all([tx.get(ref(id)), tx.get(month(m.doc)), self ? tx.get(db.doc(limitsPath(job.uid))) : undefined])
        if (cur.exists) return { result: 'exists' as const, job: cur.data() as J }
        const spent = Number(mon.get('usd')) || 0
        // §15.30 the person's own limit as it stands in this transaction (a voice that costs nothing is held to none).
        const mine = own && m.limitUsd !== Number.POSITIVE_INFINITY ? ownLimit((f) => own.get(f), 'makeUsd') : undefined
        const limitUsd = mine ?? m.limitUsd
        if (spent + job.reservedUsd > limitUsd) return { result: 'month_cap' as const, spentUsd: spent, limitUsd }
        const now = (job as { createdAt?: number }).createdAt ?? Date.now()
        const kind = collection === 'makeJobs' ? ('make' as const) : ('speak' as const)
        const day = new Date(now).toISOString().slice(0, 10)
        const had = mon.get('day') === day ? ((mon.get('started') as Record<string, unknown> | undefined) ?? {}) : {}
        const n = Number(had[kind]) || 0
        if (self && n >= DAY_MAX[kind]) return { result: 'day_cap' as const, max: DAY_MAX[kind] }
        tx.create(ref(id), job as FirebaseFirestore.DocumentData)
        tx.set(month(m.doc), { ...(self ? { day, started: { make: Number(had.make) || 0, speak: Number(had.speak) || 0, [kind]: n + 1 } } : {}), uid: job.uid, usd: Math.round((spent + job.reservedUsd) * 1e6) / 1e6, updatedAt: Timestamp.now() }, { merge: true })
        return { result: 'created' as const }
      }),
    claimStart: (id, now) =>
      db.runTransaction(async (tx) => {
        const j = (await tx.get(ref(id))).data() as J | undefined
        if (!j || j.status !== 'queued' || j.start) return false
        tx.update(ref(id), { status: 'running', start: { at: now }, updatedAt: now })
        return true
      }),
    patch: async (id, patch) => void (await ref(id).update(clean(patch))),
    settle: (id, patch, deltaUsd, monthDoc) =>
      db.runTransaction(async (tx) => {
        const [cur, mon] = await Promise.all([tx.get(ref(id)), tx.get(month(monthDoc))])
        const j = cur.data() as J | undefined
        if (!j || !MAKE_OPEN.includes(j.status)) return false
        tx.update(ref(id), clean(patch))
        if (deltaUsd !== 0) tx.set(month(monthDoc), { uid: j.uid, usd: Math.max(0, Math.round(((Number(mon.get('usd')) || 0) + deltaUsd) * 1e6) / 1e6), updatedAt: Timestamp.now() }, { merge: true })
        return true
      }),
    claim: (id, now, ms) =>
      db.runTransaction(async (tx) => {
        const j = (await tx.get(ref(id))).data() as J | undefined
        if (!j || j.dueAt === undefined || j.dueAt > now || (j.claimUntil !== undefined && j.claimUntil > now)) return undefined
        tx.update(ref(id), { claimUntil: now + ms })
        return j
      }),
    clearLink: (id, until) =>
      db.runTransaction(async (tx) => {
        const j = (await tx.get(ref(id))).data() as J | undefined
        if (!j) return false
        if (j.link?.until !== until) {
          tx.update(ref(id), clean({ claimUntil: undefined }))
          return false
        }
        tx.update(ref(id), clean({ link: undefined, dueAt: undefined, claimUntil: undefined }))
        return true
      }),
    due: async (now, limit) => (await db.collection(collection).where('dueAt', '<=', now).orderBy('dueAt').limit(limit).get()).docs.map((d) => ({ id: d.id, job: d.data() as J })),
    monthUsd: async (doc) => Number((await month(doc).get()).get('usd')) || 0,
    addSpend: async (uid, id, row) => void (await db.doc(`${spendCollection(uid)}/${id}`).set(row)),
  }
}
export const firestoreMakeStore = (db: Firestore): MakeStore => firestoreJobStore<MakeJob>(db, 'makeJobs')

// ---------------------------------------------------------------- what the job runs on

export interface MakeDeps {
  store: MakeStore
  blobs: Blobs
  /** Takes a read address back (clears the object's download token). */
  revoke: (path: string) => Promise<void>
  fetchImpl: typeof fetch
  /** Which key pays (makekey.ts); the plain key is for one call. */
  keys: (uid: string, provider: 'openrouter' | 'fal' | 'heygen', purpose: 'start' | 'look', estimateUsd?: number, via?: 'stored' | 'sealed') => Promise<MakeKey>
  now: () => number
  warn: (message: string, data: Record<string, unknown>) => void
  /** §15.30 the month's limit for this account, and, just before a job is sent, why it may no longer go. Absent: the constant, and nothing. */
  limit?: (uid: string) => Promise<number | undefined>
  stop?: (job: { uid: string; keyId: string }, monthDoc: string) => Promise<string | undefined>
  /** The length and picture size of the file (ffmpeg in production). Absent measures nothing. */
  probe?: (bytes: Buffer, ext: string) => Promise<{ durationS?: number; width?: number; height?: number }>
}

export function makeDeps(db: Firestore, o: Partial<MakeDeps> = {}): MakeDeps {
  const readSecrets: MakeKeyDeps['readSecrets'] = async (uid) => (await db.doc(`users/${uid}/private/secrets`).get()).data()
  return {
    store: firestoreMakeStore(db),
    blobs: storageBlobs(),
    revoke: async (path) => {
      const { getStorage } = await import('firebase-admin/storage')
      const { defaultBucketName } = await import('./artifacts.js')
      await getStorage().bucket(defaultBucketName()).file(path).setMetadata({ metadata: { firebaseStorageDownloadTokens: null as unknown as string } })
    },
    fetchImpl: fetch,
    keys: (uid, provider, purpose, est, via) => resolveMakeKey({ db, readSecrets, secret: sealSecretValue, now: Date.now }, uid, provider, est, purpose, via),
    limit: (uid) => makeLimitOf(db, uid),
    stop: (job, monthDoc) => stopBeforeSend(db, 'make', job, monthDoc),
    now: Date.now,
    warn: (m, d) => logger.warn(m, d),
    probe: async (bytes, ext) => {
      const { ffmpegBin } = await import('./videoweb.js')
      const { probeInfo } = await import('./videoframes.js')
      const bin = await ffmpegBin()
      if (!bin) return {}
      const { mkdtemp, rm, writeFile } = await import('node:fs/promises')
      const { tmpdir } = await import('node:os')
      const { join } = await import('node:path')
      const dir = await mkdtemp(join(tmpdir(), 'make-'))
      try {
        const file = join(dir, `v.${ext}`)
        await writeFile(file, bytes)
        const i = await probeInfo(bin, file, { protocols: 'file' })
        return { ...(i.durationS !== undefined ? { durationS: i.durationS } : {}), ...(i.width !== undefined ? { width: i.width } : {}), ...(i.height !== undefined ? { height: i.height } : {}) }
      } finally {
        await rm(dir, { recursive: true, force: true }).catch(() => undefined)
      }
    },
    ...o,
  }
}

/** The month's limit for voices and videos; 0, as none, lets nothing paid go. */
export const monthLimit = async (d: Pick<MakeDeps, 'limit'>, uid: string): Promise<number | undefined> => (d.limit ? await d.limit(uid) : makeMonthUsd()) || undefined

// ---------------------------------------------------------------- the plan

type Code = 'invalid-argument' | 'permission-denied' | 'failed-precondition' | 'resource-exhausted'
interface Problem {
  code: Code
  message: string
}
/** A refusal that no flag can lift: the maker or a setting is not offered. It is the same for a measure. */
export class MakeRefused extends HttpsError {
  constructor(code: Code | 'already-exists' | 'not-found', message: string) {
    super(code, message)
  }
}

export interface MakePlan {
  maker: MakerRef
  by: string
  fields: Record<string, unknown>
  estimateUsd?: number
  /** What is held to the caps and reserved (makeprices.ts `budgetOf`): the estimate, or more where the maker treats the length as a wish. */
  budgetUsd?: number
  basis: string
  /** What would refuse this ask now (each with the code it would carry); empty: it would go. */
  problems: Problem[]
}

const orModels = async (d: MakeDeps): Promise<Array<Record<string, unknown>> | undefined> => {
  try {
    const r = await d.fetchImpl(`${OPENROUTER_API}/videos/models`, { signal: AbortSignal.timeout(LIST_MS) })
    if (!r.ok) return undefined
    const j = (await r.json()) as { data?: unknown }
    return Array.isArray(j.data) ? (j.data as Array<Record<string, unknown>>) : undefined
  } catch {
    return undefined
  }
}

const offeredLine = (ids: readonly string[]) => `${ids.slice(0, 12).join(', ')}${ids.length > 12 ? `, and ${ids.length - 12} more` : ''}`

/** The estimate: the dearest of what OpenRouter lists (held to the fail-closed rule) and our own dated table, or why neither knows. */
function orEstimate(maker: string, gen: MediaGen, shape: Shape, now: number): { usd?: number; basis: string; why?: string } {
  const live = orCostOf(gen, shape)
  const table = tablePriceOf(maker, shape, now)
  const known = [live, table.ok ? table.usd : undefined].filter((x): x is number => x !== undefined)
  if (!known.length)
    return {
      basis: 'no price',
      why: `its price cannot be held to your cap: OpenRouter lists no per-second price that fits ${shape.resolution ?? 'this shape'}${shape.seconds === undefined ? ' (name shape.seconds)' : ''}, and bloomwinnow has no dated price of its own for it${table.ok ? '' : ` (${table.why})`}`,
    }
  const usd = Math.max(...known)
  const parts = [live !== undefined ? `OpenRouter's list: $${live}` : undefined, table.ok ? `${table.basis}: $${table.usd}` : undefined].filter(Boolean)
  return { usd, basis: `the dearest of ${parts.join('; ')}` }
}

/**
 * What this ask would be. A maker or a setting that is not offered is thrown (`MakeRefused`, `invalid-argument`, naming what is offered), for a measure as for a make. Everything else that
 * would refuse it (the key's permission, the month's figure, the price, the cap, the key that pays) is listed in `problems`, so a measure can show them all.
 */
export async function planMake(d: MakeDeps, caller: Pick<ApiCaller, 'uid' | 'make'>, ask: MakeAsk): Promise<MakePlan> {
  const now = d.now()
  const problems: Problem[] = []
  const m = ask.maker
  let fields: Record<string, unknown> = {}
  let estimateUsd: number | undefined
  let basis = 'no price'
  if (m.provider === 'openrouter') {
    const list = await orModels(d)
    if (!list) throw new MakeRefused('failed-precondition', 'OpenRouter\'s list of video models could not be read just now, so what this maker offers is not known: try again shortly')
    const entry = list.find((x) => x.id === m.model)
    if (!entry) throw new MakeRefused('invalid-argument', `maker ${safeText(m.id, 100)} is not a video model OpenRouter lists now; it lists ${offeredLine(list.map((x) => `openrouter/${String(x.id)}`))}; also ${TABLE_MAKERS.filter((x) => x.startsWith('fal/')).join(', ')}, heygen/video-agent`)
    const gen = mediaGen({ architecture: { output_modalities: ['video'] } } as Parameters<typeof mediaGen>[0], entry as unknown as Parameters<typeof mediaGen>[1])
    if (!gen || gen.wire !== 'video') throw new MakeRefused('invalid-argument', `${m.id} does not make video`)
    const s = orSettings(gen, ask.shape)
    if ('refuse' in s) throw new MakeRefused('invalid-argument', s.refuse)
    fields = s.fields
    const e = orEstimate(m.id, gen, ask.shape, now)
    estimateUsd = e.usd
    basis = e.basis
    if (e.why) problems.push({ code: 'failed-precondition', message: e.why })
  } else if (m.provider === 'fal') {
    if (!TABLE_MAKERS.includes(m.id)) throw new MakeRefused('invalid-argument', `maker ${safeText(m.id, 100)} has no dated price at bloomwinnow; the fal endpoints offered are ${TABLE_MAKERS.filter((x) => x.startsWith('fal/')).join(', ')}`)
    let schema: unknown
    try {
      const r = await d.fetchImpl(`https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=${encodeURIComponent(m.endpoint)}`, { signal: AbortSignal.timeout(LIST_MS) })
      schema = r.ok ? await r.json() : undefined
    } catch {
      schema = undefined
    }
    const s = falSettings(schema, ask.shape)
    if ('refuse' in s) throw new MakeRefused('invalid-argument', s.refuse)
    fields = s.fields
    const t = tablePriceOf(m.id, ask.shape, now)
    if (t.ok) ((estimateUsd = t.usd), (basis = t.basis))
    else problems.push({ code: 'failed-precondition', message: `its price cannot be held to your cap: ${t.why}` })
  } else {
    const b = heygenBody(ask.prompt, ask.shape)
    if ('refuse' in b) throw new MakeRefused('invalid-argument', b.refuse)
    fields = b.body
    const t = tablePriceOf(m.id, ask.shape, now)
    if (t.ok) ((estimateUsd = t.usd), (basis = `${t.basis}; twice that is held to the caps, because HeyGen takes a length only as a wish and bills the length it makes`))
    else problems.push({ code: 'failed-precondition', message: `its price cannot be held to your cap: ${t.why}` })
  }
  if (caller.make !== true) problems.push({ code: 'permission-denied', message: `this API key may not make videos: ${howToAllow()}` })
  if ((await monthLimit(d, caller.uid)) === undefined) problems.push({ code: 'resource-exhausted', message: 'the account\'s monthly figure for makes is not set, so no paid make can go' })
  const budgetUsd = estimateUsd === undefined ? undefined : budgetOf(m.id, estimateUsd)
  const sp = spendProblem(budgetUsd, { allowPaid: ask.allowPaid, ...(ask.capUsd !== undefined ? { capUsd: ask.capUsd } : {}) })
  if (sp && !(estimateUsd === undefined && problems.some((p) => p.code === 'failed-precondition'))) problems.push({ code: 'invalid-argument', message: sp })
  if (!problems.some((p) => p.code === 'permission-denied')) {
    const k = await d.keys(caller.uid, m.provider, 'start', budgetUsd)
    if (!k.ok) problems.push({ code: 'failed-precondition', message: k.why })
  }
  return { maker: m, by: m.id, fields, ...(estimateUsd !== undefined ? { estimateUsd, budgetUsd: budgetUsd! } : {}), basis, problems }
}

const refusalOf = (problems: readonly Problem[]): MakeRefused => new MakeRefused(problems[0]!.code, problems.map((p) => p.message).join('; '))

/** The free measure: starts nothing, writes nothing, calls nothing but public lists. What it rests on and what would refuse it. */
export async function measureMake(d: MakeDeps, caller: Pick<ApiCaller, 'uid' | 'make'>, ask: MakeAsk): Promise<Record<string, unknown>> {
  const plan = await planMake(d, caller, ask)
  const limit = await monthLimit(d, caller.uid)
  const spent = await d.store.monthUsd(monthDocId(caller.uid, d.now()))
  return {
    measure: true,
    maker: plan.by,
    shape: ask.shape,
    sends: plan.fields,
    ...(plan.estimateUsd !== undefined ? { estimateUsd: plan.estimateUsd, budgetUsd: plan.budgetUsd } : {}),
    basis: plan.basis,
    month: { spentUsd: spent, ...(limit !== undefined ? { limitUsd: limit } : {}) },
    wouldPass: { permission: caller.make === true, ...(plan.budgetUsd !== undefined && ask.capUsd !== undefined ? { cap: plan.budgetUsd <= ask.capUsd } : {}), ...(plan.budgetUsd !== undefined && limit !== undefined ? { month: spent + plan.budgetUsd <= limit } : {}) },
    wouldRefuse: plan.problems.map((p) => p.message),
    notes: ['a measure is free: nothing was sent to the maker, reserved or counted', 'the length of the file is measured by bloomwinnow when it arrives; a requested length is approximate'],
  }
}

// ---------------------------------------------------------------- start

export interface Started {
  id: string
  job: MakeJob
  /** The requestId had a job already: this is it, and nothing was sent. */
  again: boolean
}

const runUrlOk = (kind: MakeRun['kind'], url: string | undefined): boolean => url === undefined || (kind === 'openrouter' ? /^https:\/\/openrouter\.ai\//.test(url) : /^https:\/\/(queue\.)?fal\.run\//.test(url))

function mediaJobOf(j: MakeJob): MediaJob {
  const r = j.run!
  return { provider: r.kind as 'openrouter' | 'fal', wire: 'video', model: (j.maker.split('/').slice(1).join('/')), jobId: r.jobId, statusUrl: r.statusUrl!, ...(r.resultUrl ? { resultUrl: r.resultUrl } : {}), ...(r.cancelUrl ? { cancelUrl: r.cancelUrl } : {}), submittedAt: r.submittedAt, mayBill: r.kind === 'openrouter' }
}

/**
 * A make: refused in words, measured (free), or written as a job and sent. The job and the month's reservation are ONE transaction that comes before the provider is called; the start is
 * claimed in a second, so it is sent by one caller only; a start whose answer is lost ends `failed` and says it may have been billed.
 */
export async function startMake(d: MakeDeps, caller: Pick<ApiCaller, 'uid' | 'id' | 'label' | 'make'>, ask: MakeAsk): Promise<Started | { measure: Record<string, unknown> }> {
  if (ask.measure) return { measure: await measureMake(d, caller, ask) }
  // The key's permission comes before anything is looked up: a key that may not make a video may not read one's job through its requestId either.
  if (caller.make !== true) throw new MakeRefused('permission-denied', `this API key may not make videos: ${howToAllow()}`)
  const requestId = ask.requestId!
  const id = jobIdOf(caller.uid, requestId)
  const fp = fingerprintOf(ask)
  const seen = await d.store.get(id)
  if (seen) return sameAsk(seen, fp, id)
  const plan = await planMake(d, caller, ask)
  if (plan.problems.length) throw refusalOf(plan.problems)
  const now = d.now()
  const job: MakeJob = {
    uid: caller.uid,
    keyId: caller.id.slice(0, 12),
    ...(caller.label ? { label: caller.label.slice(0, 64) } : {}),
    requestId,
    fp,
    maker: plan.by,
    prompt: ask.prompt,
    promptChars: ask.prompt.length,
    shape: ask.shape,
    fields: plan.fields,
    capUsd: ask.capUsd!,
    estimateUsd: plan.estimateUsd!,
    basis: plan.basis,
    reservedUsd: plan.budgetUsd!,
    status: 'queued',
    by: plan.by,
    createdAt: now,
    updatedAt: now,
    checks: 0,
    dueAt: now + QUEUED_GRACE_MS,
    expireAt: Timestamp.fromMillis(now + JOB_KEEP_MS),
  }
  const made = await d.store.create(id, job, { doc: monthDocId(caller.uid, now), limitUsd: (await monthLimit(d, caller.uid)) ?? 0 })
  if (made.result === 'day_cap') throw new MakeRefused('resource-exhausted', `this account has started its ${made.max} videos for today; it can start more after 00:00 UTC (nothing was sent to the maker)`)
  if (made.result === 'exists') return sameAsk(made.job, fp, id)
  if (made.result === 'month_cap') throw new MakeRefused('resource-exhausted', `this account's makes this month (UTC) come to $${made.spentUsd} counting what is reserved; adding this one's $${job.reservedUsd} would pass the monthly figure of $${made.limitUsd ?? makeMonthUsd()}; nothing was sent to the maker`)
  await startOne(d, id, job)
  return { id, job: (await d.store.get(id)) ?? job, again: false }
}

function sameAsk(seen: MakeJob, fp: string, id: string): Started {
  if (seen.fp !== fp) throw new MakeRefused('already-exists', 'this requestId was used for a different make; a new make needs a new requestId (nothing was sent)')
  return { id, job: seen, again: true }
}

/** The start of one job: claimed once, sent once. */
async function startOne(d: MakeDeps, id: string, job: MakeJob): Promise<void> {
  if (!(await d.store.claimStart(id, d.now()))) return
  const m = job.maker
  const kind = m.startsWith('heygen/') ? 'heygen' : m.startsWith('fal/') ? 'fal' : 'openrouter'
  const month = monthDocId(job.uid, job.createdAt)
  if (job.prompt === undefined || job.fields === undefined) {
    // An ended job's text is gone: nothing can be sent for it, and nothing was.
    await d.store.settle(id, endPatch(d, { status: 'refused', error: { code: 'job_incomplete', message: 'the job no longer holds what was asked, so nothing was sent', mayBeBilled: false }, costUsd: 0, costFrom: 'estimate', costComplete: true, reservedUsd: 0 }), -job.reservedUsd, month)
    return
  }
  const stop = await d.stop?.(job, month)
  if (stop) {
    await d.store.settle(id, endPatch(d, { status: 'refused', error: { code: 'switched_off', message: stop, mayBeBilled: false }, costUsd: 0, costFrom: 'estimate', costComplete: true, reservedUsd: 0 }), -job.reservedUsd, month)
    return
  }
  const key = await d.keys(job.uid, kind, 'start', job.reservedUsd)
  if (!key.ok) {
    // Nothing was sent: the reservation goes back.
    await d.store.settle(id, endPatch(d, { status: 'refused', error: { code: 'key_unavailable', message: key.why, mayBeBilled: false }, costUsd: 0, costFrom: 'estimate', costComplete: true, reservedUsd: 0 }), -job.reservedUsd, month)
    return
  }
  const paidWith = key.via === 'sealed' ? { via: 'sealed' as const, accountId: key.accountId, provider: key.provider } : { via: 'stored' as const }
  const signal = AbortSignal.timeout(45_000)
  let run: MakeRun | undefined
  let fail: { refused: boolean; error: string } | undefined
  if (kind === 'heygen') {
    try {
      const r = await d.fetchImpl(`${HEYGEN_API}/video-agents`, { method: 'POST', headers: { 'X-Api-Key': key.key, 'Content-Type': 'application/json' }, body: JSON.stringify(job.fields), signal })
      if (!r.ok) fail = { refused: notStarted(r.status), error: `HeyGen: HTTP ${r.status}` }
      else {
        const j = (await r.json().catch(() => ({}))) as { data?: { session_id?: unknown }; session_id?: unknown }
        const sid = j.data?.session_id ?? j.session_id
        if (typeof sid === 'string' && sid) run = { kind, jobId: sid, submittedAt: d.now() }
        else fail = { refused: false, error: 'HeyGen: the answer named no session' }
      }
    } catch (e) {
      fail = { refused: false, error: `network: ${safeText((e as Error).message, 100)}` }
    }
  } else {
    const model = m.split('/').slice(1).join('/')
    const sub = await submitMedia({ provider: kind, model, prompt: job.prompt, key: key.key, signal, fetchImpl: d.fetchImpl, fields: job.fields })
    if (!sub.ok) fail = { refused: sub.refused, error: sub.error }
    else if (!runUrlOk(kind, sub.job.statusUrl) || !runUrlOk(kind, sub.job.resultUrl) || !runUrlOk(kind, sub.job.cancelUrl)) fail = { refused: false, error: 'the provider named an address bloomwinnow does not follow' }
    else run = { kind, jobId: sub.job.jobId, statusUrl: sub.job.statusUrl, ...(sub.job.resultUrl ? { resultUrl: sub.job.resultUrl } : {}), ...(sub.job.cancelUrl ? { cancelUrl: sub.job.cancelUrl } : {}), submittedAt: d.now() }
  }
  if (run) {
    const now = d.now()
    await d.store.patch(id, { run, paidWith, claimUntil: undefined, dueAt: now + CHECK_EVERY_MS, deadlineAt: run.submittedAt + MAKER_LIMIT_MS[kind], updatedAt: now })
    return
  }
  if (fail!.refused) {
    // The provider said no (a 4xx): nothing was started or billed, and the reservation goes back.
    await d.store.settle(id, endPatch(d, { status: 'refused', paidWith, error: { code: 'maker_refused', message: safeText(fail!.error, 300), mayBeBilled: false }, costUsd: 0, costFrom: 'estimate', costComplete: true, reservedUsd: 0 }), -job.reservedUsd, month)
    return
  }
  await endFailed(d, id, job, { code: 'start_lost', message: `the start was sent but its answer could not be used (${safeText(fail!.error, 200)}), so nobody knows whether the video is being made; it may have been billed, and it was NOT sent again`, mayBeBilled: true }, paidWith)
}

/** The patch every end carries: the job is no longer waiting for anything. */
const endPatch = (d: Pick<MakeDeps, 'now'>, p: Partial<Record<keyof MakeJob, unknown>>): Partial<Record<keyof MakeJob, unknown>> => ({ ...p, prompt: undefined, fields: undefined, dueAt: undefined, claimUntil: undefined, updatedAt: d.now() })

/** Ends a job `failed` where the provider may have started and may bill: the reservation stays counted (at the estimate; the cost is not known). */
async function endFailed(d: MakeDeps, id: string, job: MakeJob, error: MakeError, paidWith?: MakeJob['paidWith']): Promise<void> {
  const ended = await d.store.settle(id, endPatch(d, { status: 'failed', error, costUsd: job.reservedUsd, costFrom: 'estimate', costComplete: false, ...(paidWith ? { paidWith } : {}) }), 0, monthDocId(job.uid, job.createdAt))
  if (ended) await spendOf(d, id, { ...job, ...(paidWith ? { paidWith } : {}) }, job.reservedUsd, 'estimate')
}

/** A spend row for a make paid through a sealed payments-profile entry (a stored key has no payments account to name). Never throws. */
async function spendOf(d: MakeDeps, id: string, job: MakeJob, costUsd: number, from: 'provider' | 'estimate'): Promise<void> {
  const w = job.paidWith
  if (w?.via !== 'sealed' || !w.accountId) return
  try {
    const row = spendRow({ at: d.now(), accountId: w.accountId, provider: w.provider ?? 'other:HeyGen', model: job.maker, ...(from === 'provider' ? { usage: { cost: costUsd } } : {}), estimateUsd: costUsd, requestId: spendRowId(id), step: 'make' })
    await d.store.addSpend(job.uid, spendRowId(id), row)
  } catch (e) {
    d.warn('make spend row write failed', { job: id.slice(0, 8), error: (e as Error).message })
  }
}

// ---------------------------------------------------------------- the pass

export interface PassCounts {
  looked: number
  started: number
  checked: number
  done: number
  failed: number
  links: number
  errors: number
}

const PASS_EVERY_MS = 300_000
/** §15.30 the due jobs, one account after another (each account's own earliest first), and a different account first at each `turn`. */
export function inTurns<J extends { uid: string }>(due: ReadonlyArray<{ id: string; job: J }>, turn: number): Array<{ id: string; job: J }> {
  const by = new Map<string, Array<{ id: string; job: J }>>()
  for (const x of due) by.set(x.job.uid, [...(by.get(x.job.uid) ?? []), x])
  const uids = [...by.keys()].sort()
  const at = uids.length ? turn % uids.length : 0
  const order = [...uids.slice(at), ...uids.slice(0, at)]
  const out: Array<{ id: string; job: J }> = []
  for (let i = 0; out.length < due.length; i++) for (const u of order) if (by.get(u)![i]) out.push(by.get(u)![i]!)
  return out
}

/**
 * One pass over the jobs whose time has come, bounded: at most PASS_JOBS of them, and at most PASS_FILES files fetched and stored. A job is claimed first, so another pass running now
 * leaves it alone; a pass that dies leaves the claim to lapse. Never throws for one job.
 */
export async function makePass(d: MakeDeps): Promise<PassCounts> {
  const out: PassCounts = { looked: 0, started: 0, checked: 0, done: 0, failed: 0, links: 0, errors: 0 }
  const began = d.now()
  const fair = paidSelfOn()
  const due = fair ? inTurns(await d.store.due(began, PASS_LOOK), Math.floor(began / PASS_EVERY_MS)).slice(0, PASS_JOBS) : await d.store.due(began, PASS_JOBS)
  const fetched = new Set<string>()
  // Once a pass has taken a finished video's file (fetched and stored, or tried and failed), it looks at no other running job: they stay exactly as they were, due again next pass,
  // earliest first. Queued starts and the taking back of links still go. (PASS_FILES is that one.)
  const ctx = { files: 0 }
  for (const { id, job: seen } of due) {
    const more = fair && ctx.files === PASS_FILES && !fetched.has(seen.uid) && d.now() - began < SECOND_FILE_MS
    if (seen.status === 'running' && ctx.files >= PASS_FILES && !more) continue
    const files = ctx.files
    const job = await d.store.claim(id, d.now(), CLAIM_MS)
    if (!job) continue
    out.looked++
    try {
      if (job.status === 'done') {
        await takeLinkBack(d, id, job)
        out.links++
      } else if (job.status === 'queued') {
        await startOne(d, id, job)
        out.started++
      } else if (job.status === 'running') {
        const r = await step(d, id, job, ctx)
        out.checked++
        if (ctx.files > files) fetched.add(job.uid)
        if (r === 'done') out.done++
        if (r === 'failed') out.failed++
        if (r === 'later') await d.store.patch(id, { claimUntil: undefined })
      } else await d.store.patch(id, { dueAt: undefined, claimUntil: undefined })
    } catch (e) {
      out.errors++
      d.warn('make step failed', { job: id.slice(0, 8), error: safeText((e as Error).message, 200) })
      const n = (job.stepErrors ?? 0) + 1
      if (n >= STEP_ERRORS_MAX) await endFailed(d, id, job, { code: 'pass_error', message: `bloomwinnow could not check this video ${n} times in a row; the provider may still have made it and may bill it`, mayBeBilled: true }).catch(() => undefined)
      else await d.store.patch(id, { stepErrors: n, claimUntil: undefined, dueAt: d.now() + CHECK_EVERY_MS }).catch(() => undefined)
    }
  }
  return out
}

/**
 * A done job's link has outlived its hour: the object's token is cleared. The order keeps every live token on a record: a read writes its link record BEFORE it grants (or reuses) a token, the token is
 * taken back first here, and the record is cleared only if it is still the one this pass saw (`clearLink`). A read that made a new link in between is left as it is (and a read that lands
 * between the revoke and the clear finds no token on the object and grants another).
 */
export async function takeLinkBack<J extends StoredJob>(d: { store: JobStore<J>; revoke: MakeDeps['revoke']; now: () => number }, id: string, job: J): Promise<void> {
  const seen = job.link?.until
  if (job.link && job.file && d.now() >= job.link.until) {
    const now = await d.store.get(id)
    if (now?.link?.until === seen) await d.revoke(job.file.path)
  }
  await d.store.clearLink(id, seen)
}

type StepResult = 'later' | 'done' | 'failed'

async function step(d: MakeDeps, id: string, job: MakeJob, ctx: { files: number }): Promise<StepResult> {
  const now = d.now()
  if (!job.run) {
    // The start was claimed and its provider job was never recorded.
    if (job.start && now - job.start.at > START_LOST_MS) {
      await endFailed(d, id, job, { code: 'start_lost', message: 'the start was sent but its answer was never recorded, so nobody knows whether the video is being made; it may have been billed, and it was NOT sent again', mayBeBilled: true })
      return 'failed'
    }
    await d.store.patch(id, { dueAt: now + CHECK_EVERY_MS })
    return 'later'
  }
  const kind = job.run.kind
  // Looking is not starting: the key's own spend cap (which this very video may have reached) never stops us fetching what was paid for.
  const key = await d.keys(job.uid, kind, 'look', undefined, job.paidWith?.via)
  if (!key.ok) {
    // The key to look with is gone; the video may still be made and billed. Looked for until the limit, then said.
    if (job.deadlineAt !== undefined && now >= job.deadlineAt) return limit(d, id, job)
    await d.store.patch(id, { dueAt: now + CHECK_EVERY_MS, checks: job.checks + 1, updatedAt: now })
    return 'later'
  }
  const got = await look(d, job, key.key)
  if (got.kind === 'done') ctx.files++
  if (got.kind === 'running') {
    if (job.deadlineAt !== undefined && now >= job.deadlineAt) return limit(d, id, job)
    await d.store.patch(id, { dueAt: now + CHECK_EVERY_MS, checks: job.checks + 1, ...(got.video ? { run: { ...job.run, video: got.video } } : {}), updatedAt: now, stepErrors: undefined })
    return 'later'
  }
  if (got.kind === 'failed') {
    // The provider says it did not make it. Counted anyway: a provider's own failure is not a promise that nothing was billed.
    await endFailed(d, id, job, { code: 'maker_failed', message: safeText(got.error, 300), mayBeBilled: true })
    return 'failed'
  }
  if (got.kind === 'later') {
    // A look that was not answered is not a pass on the limit: the deadline applies as for a job still running.
    if (job.deadlineAt !== undefined && now >= job.deadlineAt) return limit(d, id, job)
    await d.store.patch(id, { dueAt: now + CHECK_EVERY_MS, checks: job.checks + 1, updatedAt: now })
    return 'later'
  }
  // Finished at the provider: fetched at once (a signed link is never kept), checked, measured, stored.
  const bytes = got.bytes
  if (!bytes) {
    const tries = (job.fetchTries ?? 0) + 1
    if (tries >= 3) {
      await endFailed(d, id, job, { code: 'file_unfetched', message: `the video finished at ${job.maker.split('/')[0]} but its file could not be fetched ${tries} times (${safeText(got.fetchError ?? 'no file', 150)}); it was made and may have been billed`, mayBeBilled: true })
      return 'failed'
    }
    await d.store.patch(id, { fetchTries: tries, dueAt: now + CHECK_EVERY_MS, updatedAt: now })
    return 'later'
  }
  const kindOf = sniff(bytes)
  if (!kindOf) {
    await endFailed(d, id, job, { code: 'not_a_video', message: `what ${job.maker.split('/')[0]} returned is not a video file by its first bytes (${bytes.length} bytes); it was made and may have been billed`, mayBeBilled: true })
    return 'failed'
  }
  const hash = createHash('sha256').update(bytes).digest('hex')
  const path = `artifacts/${job.uid}/make/${id}.${kindOf.ext}`
  await d.blobs.save(path, bytes, kindOf.mime)
  const info: { durationS?: number; width?: number; height?: number } = (await d.probe?.(bytes, kindOf.ext).catch(() => ({}))) ?? {}
  const stored = d.now()
  const actual = got.costUsd
  // A maker that bills the length it made and reports no cost: the rate we priced it at, times the length we measured. Still our figure, not the provider's.
  const byLength = actual === undefined && Object.hasOwn(MAKE_OVERRUN, job.maker) && job.shape.seconds ? perSecondCostOf(job.estimateUsd / job.shape.seconds, info.durationS) : undefined
  const known = actual ?? byLength
  const costUsd = known ?? job.reservedUsd
  const file: MakeFile = { path, bytes: bytes.length, mime: kindOf.mime, sha256: hash, ...(info.durationS !== undefined ? { seconds: Math.round(info.durationS * 100) / 100 } : {}), ...(info.width !== undefined ? { width: info.width } : {}), ...(info.height !== undefined ? { height: info.height } : {}), storedAt: stored, expiresAt: stored + FILE_KEEP_MS }
  const ended = await d.store.settle(id, endPatch(d, { status: 'done', file, costUsd, costFrom: actual !== undefined ? 'provider' : 'estimate', costComplete: actual !== undefined, ...(known !== undefined && known > job.estimateUsd ? { overEstimate: true } : {}), reservedUsd: costUsd, fetchTries: undefined, stepErrors: undefined }), costUsd - job.reservedUsd, monthDocId(job.uid, job.createdAt))
  if (ended) await spendOf(d, id, job, costUsd, actual !== undefined ? 'provider' : 'estimate')
  return 'done'
}

/** The deadline: it may still finish and may be billed; the reservation stays. A fal request is asked to stop (best effort). */
async function limit(d: MakeDeps, id: string, job: MakeJob): Promise<StepResult> {
  const run = job.run!
  if (run.kind === 'fal' && run.cancelUrl && runUrlOk('fal', run.cancelUrl)) {
    const key = await d.keys(job.uid, 'fal', 'look', undefined, job.paidWith?.via).catch(() => undefined)
    if (key?.ok) await d.fetchImpl(run.cancelUrl, { method: 'PUT', headers: { Authorization: `Key ${key.key}` }, signal: AbortSignal.timeout(10_000) }).catch(() => undefined)
  }
  const mins = Math.round(MAKER_LIMIT_MS[run.kind] / 60_000)
  await endFailed(d, id, job, { code: 'deadline', message: `no video after ${mins} minutes at ${run.kind}; it may still finish and it may be billed (the provider's job is ${safeText(run.jobId, 80)}), and bloomwinnow has stopped looking`, mayBeBilled: true })
  return 'failed'
}

type Looked = { kind: 'running'; video?: string } | { kind: 'failed'; error: string } | { kind: 'later' } | { kind: 'done'; bytes?: Buffer; costUsd?: number; fetchError?: string }

/** One look at the provider (and the fetch, when it has finished): free to repeat, never generates. */
async function look(d: MakeDeps, job: MakeJob, key: string): Promise<Looked> {
  const run = job.run!
  const f = d.fetchImpl
  const signal = AbortSignal.timeout(100_000)
  const call = { signal, maxBytes: MAKE_FILE_MAX_BYTES } as Parameters<typeof download>[3]
  const log = new Log()
  if (run.kind === 'heygen') {
    const h = { 'X-Api-Key': key }
    let video = run.video
    if (!video) {
      const r = await f(`${HEYGEN_API}/video-agents/${encodeURIComponent(run.jobId)}`, { headers: h, signal }).catch(() => undefined)
      if (!r?.ok) return { kind: 'later' }
      const s: MakeState = heygenSession(await r.json().catch(() => ({})))
      if (s.state === 'failed') return { kind: 'failed', error: s.error }
      if (s.state !== 'running') return { kind: 'later' }
      if (!s.run) return { kind: 'running' }
      video = s.run
    }
    const r = await f(`${HEYGEN_API}/videos/${encodeURIComponent(video)}`, { headers: h, signal }).catch(() => undefined)
    if (!r?.ok) return { kind: 'running', video }
    const v = heygenVideo(await r.json().catch(() => ({})))
    if (v.state === 'failed') return { kind: 'failed', error: v.error }
    if (v.state !== 'made') return { kind: 'running', video }
    // The link is signed and short-lived: fetched now, with no key, and dropped.
    const got = await download(f, v.url, {}, call, log)
    return { kind: 'done', ...(got.bytes ? { bytes: got.bytes } : {}), ...(got.error ? { fetchError: got.error } : {}) }
  }
  if (!runUrlOk(run.kind, run.statusUrl) || !runUrlOk(run.kind, run.resultUrl)) return { kind: 'failed', error: 'the provider\'s address for this job is not one bloomwinnow follows' }
  const c = await checkJob(mediaJobOf(job), key, { fetchImpl: f, maxBytes: MAKE_FILE_MAX_BYTES, signal, log })
  if (c.state === 'running') return { kind: 'running' }
  if (c.state === 'failed') return { kind: 'failed', error: c.error }
  const file = c.files.find((x) => x.kind === 'video') ?? c.files[0]
  if (!file) return { kind: 'done', fetchError: 'the job finished with no file' }
  if (file.bytes) return { kind: 'done', bytes: file.bytes, ...(c.cost !== undefined ? { costUsd: c.cost } : {}) }
  if (!file.url) return { kind: 'done', fetchError: 'the file could not be downloaded', ...(c.cost !== undefined ? { costUsd: c.cost } : {}) }
  // fal's file is a public address of the provider's: fetched now, never stored.
  const got = await download(f, file.url, {}, call, log)
  return { kind: 'done', ...(got.bytes ? { bytes: got.bytes } : {}), ...(got.error ? { fetchError: got.error } : {}), ...(c.cost !== undefined ? { costUsd: c.cost } : {}) }
}

/** MP4 and QuickTime (an `ftyp` box at byte 4) or WebM and Matroska (the EBML header), judged from the bytes, never from the provider's word. */
export function sniff(b: Buffer): { ext: 'mp4' | 'mov' | 'webm'; mime: string } | undefined {
  if (b.length < 12) return undefined
  if (b.subarray(4, 8).toString('latin1') === 'ftyp') return b.subarray(8, 12).toString('latin1') === 'qt  ' ? { ext: 'mov', mime: 'video/quicktime' } : { ext: 'mp4', mime: 'video/mp4' }
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return { ext: 'webm', mime: 'video/webm' }
  return undefined
}

// ---------------------------------------------------------------- the read

/** The link to a done job's file as one read hands it out, or when the file was seen gone; neither when the job has no file or storage could not be read. Shared with speech (§15.26). */
export async function fileLink<J extends StoredJob>(d: { store: JobStore<J>; blobs: Blobs; now: () => number }, id: string, job: J): Promise<{ url?: string; linkUntil?: number; goneAt?: number }> {
  let url: string | undefined
  let linkUntil = 0
  let goneAt = job.fileGoneAt
  if (job.status === 'done' && job.file && goneAt === undefined) {
    // Missing from storage, or past the days it is kept: gone. A read that fails says nothing either way (no link is granted, nothing is marked).
    let present: boolean | undefined
    try {
      present = (await d.blobs.stat(job.file.path)) !== undefined
    } catch {
      present = undefined
    }
    if (present === false || d.now() >= job.file.expiresAt) {
      goneAt = d.now()
      await d.store.patch(id, { fileGoneAt: goneAt, link: undefined, dueAt: undefined, claimUntil: undefined, updatedAt: goneAt } as Partial<Record<keyof J, unknown>>)
    } else if (present && d.blobs.grantRead) {
      // A link handed out with at least ten minutes left is the one given again, so a caller that reads twice does not break its own download; its real expiry is reported.
      const had = job.link && job.link.until - d.now() >= LINK_REUSE_MIN_MS && d.blobs.readUrl ? await d.blobs.readUrl(job.file.path).catch(() => undefined) : undefined
      if (had) {
        url = had
        linkUntil = job.link!.until
      } else {
        // The record is written BEFORE the token exists, so a live token is always on a record (the pass takes back what a record names).
        linkUntil = d.now() + LINK_MS
        await d.store.patch(id, { link: { until: linkUntil }, dueAt: linkUntil } as Partial<Record<keyof J, unknown>>)
        url = (await d.blobs.grantRead(job.file.path)).url
      }
    }
  }
  return { ...(url ? { url, linkUntil } : {}), ...(goneAt !== undefined ? { goneAt } : {}) }
}

/**
 * The job as a caller reads it. Another account's, or none, is "no such make". A done job's file is looked for: gone (the lifecycle rule took it) is said with when; otherwise a read
 * address is granted for LINK_MS and the pass takes it back (a Firebase download token on the object, so no IAM change and no address that lasts).
 */
export async function readMake(d: MakeDeps, uid: string, id: string): Promise<Record<string, unknown>> {
  const job = /^[a-f0-9]{32}$/.test(id) ? await d.store.get(id) : undefined
  if (!job || job.uid !== uid) throw new MakeRefused('not-found', 'no such make')
  return viewOf(id, job, await fileLink(d, id, job))
}

export const iso = (ms: number) => new Date(ms).toISOString()

/** The job as the API answers it (the general shape's `status`, `answeredBy`, `costUsd`, `costComplete`, `overCap` included). */
export function viewOf(id: string, job: MakeJob, o: { url?: string; linkUntil?: number; goneAt?: number } = {}): Record<string, unknown> {
  const finished = !MAKE_OPEN.includes(job.status)
  const f = job.file
  return {
    make_id: id,
    status: job.status,
    finished,
    maker: job.maker,
    answeredBy: job.by,
    requestId: job.requestId,
    shape: job.shape,
    capUsd: job.capUsd,
    estimateUsd: job.estimateUsd,
    ...(!finished && job.reservedUsd !== job.estimateUsd ? { budgetUsd: job.reservedUsd } : {}),
    basis: job.basis,
    ...(job.costUsd !== undefined ? { costUsd: job.costUsd, costFrom: job.costFrom, costComplete: job.costComplete === true, overCap: job.costUsd > job.capUsd, ...(job.overEstimate ? { overEstimate: true } : {}) } : { costComplete: false }),
    ...(f && o.goneAt === undefined
      ? { file: { ...(o.url ? { url: o.url, linkExpiresAt: iso(o.linkUntil!) } : {}), bytes: f.bytes, mime: f.mime, sha256: f.sha256, ...(f.seconds !== undefined ? { seconds: f.seconds } : {}), ...(f.width !== undefined ? { width: f.width, height: f.height } : {}), measuredBy: 'bloomwinnow', expiresAt: iso(f.expiresAt) } }
      : {}),
    ...(f && o.goneAt !== undefined ? { fileGone: { at: iso(o.goneAt), note: `the file is no longer stored (files are kept ${FILE_KEEP_MS / 86_400_000} days, from ${iso(f.storedAt)}); this record stays`, bytes: f.bytes, sha256: f.sha256, ...(f.seconds !== undefined ? { seconds: f.seconds } : {}) } } : {}),
    ...(job.error ? { error: job.error } : {}),
    ...(job.status === 'running' && job.run ? { note: `the maker is working; bloomwinnow looks about every five minutes (it has looked ${job.checks} time${job.checks === 1 ? '' : 's'}); read this again later, and do not ask again: that would start and pay for a second video` } : {}),
    createdAt: iso(job.createdAt),
    updatedAt: iso(job.updatedAt),
  }
}
