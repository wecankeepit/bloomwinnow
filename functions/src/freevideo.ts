/**
 * §15.31 a public YouTube video watched on Google's FREE tier, by its link: `kind: "video"` with `channel: "free"` on POST /v1/ask.
 * Google opens the link itself, so nothing is downloaded and no subscription or paid key is used. The key is bloomwinnow's own free one,
 * which the sites' visitors share, so these asks have a small daily share of their own (counted in `freeVideoDays/{day}`, Google's day).
 *
 * The job is a `videoAsks/{id}` document with `kind: 'freevideo'`: the trigger (runVideoAsk), the lease and the read route are the video ask's own,
 * and stepVideo hands it to stepFree. It is never sent to a subscription or a paid call, whatever happens to it.
 */
import { createHash, randomBytes } from 'node:crypto'
import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore'
import { HttpsError } from 'firebase-functions/v2/https'
import { schemaCheck, schemaPrompt } from './frontdoor.js'
import { FREE_IDS, GOOGLE_AI_STUDIO_KEY, secretValue } from './sources.js'
import { googleCancel, googleCount, googleCreate, googleDeleteInteraction, googleGet, requestFingerprint, safeText, videoAskOf, videoRequests, type Counted, type GoogleResult, type VideoAsk, type VideoCall, type VideoUsage } from './video.js'
import type { StepResult, VideoDeps, VideoJob, VideoWho } from './videojob.js'

/** Asks a Google day: all accounts together, and one account. Google gives the model 500 a day, which the sites' chats share. */
export const FREE_VIDEO_DAY_CALLS = 60
export const FREE_VIDEO_ACCOUNT_CALLS = 45
/** Google's free tier takes 8 hours of YouTube video a day; an hour is left for what is only estimated here. */
export const FREE_VIDEO_DAY_S = 7 * 3600
/** Input tokens a minute kept to, of the free tier's own limit, so a long video doesn't stop a visitor's question. */
export const FREE_VIDEO_TPM = 150_000
/** The most one ask may send; a longer video is looked at less often, and past that needs a window. */
export const FREE_VIDEO_MAX_TOKENS = 150_000
export const FREE_VIDEO_FPS_MIN = 0.1
/** Longest wait for a turn. The trigger lives 540 s, and the watching comes after the wait. */
export const FREE_VIDEO_WAIT_MS = 180_000
const RUN_MS = 480_000
const STALE_MS = 10 * 60_000
const POLL_MS = 5_000
const KEEP_MS = 90 * 24 * 3600_000
/** A model with fewer free calls a day than this is left to the sites. */
const MIN_RPD = 400
const FIELDS = ['prompt', 'kind', 'video', 'channel', 'outputSchema', 'maxOutputTokens', 'requestId', 'wait', 'region']
const VIDEO_TAKES = ['url', 'start', 'end', 'fps', 'resolution']

/** Google's day ends at midnight Pacific. */
export const pacificDay = (ms: number): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms))

/** The free Google model that watches video and has calls enough a day. */
export const freeVideoModel = (): string | undefined => FREE_IDS['aistudio.google.com'].find((m) => m.in?.includes('video') && (m.rpd ?? 0) >= MIN_RPD)?.id

export type Taken = { ok: true; waitMs: number } | { ok: false; why: string; reason: 'day' | 'busy'; retryAfterMs?: number }
export interface FreeVideoShare {
  key(): string | undefined
  /** Counts one call to the model before it is made. */
  call(uid: string, now: number): Promise<Taken>
  /** Counts the video's seconds in the day and takes a turn in the minute's tokens. */
  slot(o: { seconds: number; tokens: number }, now: number): Promise<Taken>
}

interface Day {
  calls?: number
  seconds?: number
  by?: Record<string, number>
  nextAt?: number
}
const DAY_FULL = 'the day\'s free video asks are used; they begin again at midnight Pacific time'

export function callTaken(d: Day, uid: string): Taken {
  if ((d.calls ?? 0) >= FREE_VIDEO_DAY_CALLS || (d.by?.[uid] ?? 0) >= FREE_VIDEO_ACCOUNT_CALLS) return { ok: false, reason: 'day', why: DAY_FULL }
  return { ok: true, waitMs: 0 }
}
export function slotTaken(d: Day, o: { seconds: number; tokens: number }, now: number): { taken: Taken; nextAt: number } {
  const from = Math.max(now, d.nextAt ?? 0)
  const nextAt = from + Math.ceil((o.tokens / FREE_VIDEO_TPM) * 60_000)
  if ((d.seconds ?? 0) + o.seconds > FREE_VIDEO_DAY_S) return { nextAt, taken: { ok: false, reason: 'day', why: `the day's free video time is used (${Math.floor(FREE_VIDEO_DAY_S / 3600)} hours for everyone); it begins again at midnight Pacific time` } }
  if (from - now > FREE_VIDEO_WAIT_MS) return { nextAt, taken: { ok: false, reason: 'busy', why: 'too many free video asks are waiting; send a few at a time', retryAfterMs: from - now } }
  return { nextAt, taken: { ok: true, waitMs: from - now } }
}

export function firestoreFreeShare(db: Firestore): FreeVideoShare {
  const ref = (now: number) => db.doc(`freeVideoDays/${pacificDay(now)}`)
  const until = (now: number) => ({ expireAt: Timestamp.fromMillis(now + KEEP_MS) })
  return {
    key: () => secretValue(GOOGLE_AI_STUDIO_KEY),
    call: (uid, now) =>
      db.runTransaction(async (tx) => {
        const t = callTaken(((await tx.get(ref(now))).data() ?? {}) as Day, uid)
        if (t.ok) tx.set(ref(now), { calls: FieldValue.increment(1), by: { [uid]: FieldValue.increment(1) }, ...until(now) }, { merge: true })
        return t
      }),
    slot: (o, now) =>
      db.runTransaction(async (tx) => {
        const { taken, nextAt } = slotTaken(((await tx.get(ref(now))).data() ?? {}) as Day, o, now)
        if (taken.ok) tx.set(ref(now), { seconds: FieldValue.increment(Math.ceil(o.seconds)), nextAt, ...until(now) }, { merge: true })
        return taken
      }),
  }
}

export const isFreeVideoBody = (raw: unknown): boolean => {
  const b = raw as { kind?: unknown; channel?: unknown } | null | undefined
  return !!b && typeof b === 'object' && b.kind === 'video' && (b.channel === 'free' || (Array.isArray(b.channel) && b.channel.includes('free')))
}

export type FreeVideoAsk = Pick<VideoAsk, 'prompt' | 'video' | 'outputSchema' | 'maxOutputTokens' | 'requestId' | 'model'>

/** The ask read, or the words that refuse it. The video, the schema and the limits are read by the video ask's own parser. */
export function freeVideoAskOf(raw: unknown, where: string): FreeVideoAsk | { refuse: string } {
  const a = raw as Record<string, unknown>
  if (a.channel !== 'free') return { refuse: 'channel free goes alone: the ask is never moved to a subscription or a paid call. Send another ask for those' }
  const extra = Object.keys(a).filter((k) => !FIELDS.includes(k))
  if (extra.length) return { refuse: `${where} with kind video on channel free takes ${FIELDS.join(', ')}; not ${extra.slice(0, 5).join(', ')}` }
  if (a.region !== undefined && a.region !== 'eea' && a.region !== 'other') return { refuse: 'region is "eea" (the EEA, Switzerland and the UK) or "other"' }
  if (a.region === 'eea') return { refuse: 'the free video way is not used for people in the EEA, Switzerland or the UK (Google\'s terms for its free tier)' }
  const v = a.video && typeof a.video === 'object' && !Array.isArray(a.video) ? (a.video as Record<string, unknown>) : undefined
  const more = Object.keys(v ?? {}).filter((k) => !VIDEO_TAKES.includes(k))
  if (more.length) return { refuse: `video on channel free takes ${VIDEO_TAKES.join(', ')}; not ${more.slice(0, 5).join(', ')}` }
  const model = freeVideoModel()
  if (!model) return { refuse: 'no free model watches video now' }
  // `measure` stands in for the paid ask's cap: nothing is priced or sent by reading it.
  const { region: _region, ...rest } = a
  const ask = videoAskOf({ ...rest, channel: 'api', measure: true }, where)
  if ('refuse' in ask) return ask
  if (ask.video.source !== 'youtube') return { refuse: 'channel free takes a public YouTube link; a file goes on channel web' }
  return { prompt: ask.prompt, video: ask.video, maxOutputTokens: ask.maxOutputTokens, model, ...(ask.outputSchema ? { outputSchema: ask.outputSchema } : {}), ...(ask.requestId ? { requestId: ask.requestId } : {}) }
}

export interface FreeVideoJob {
  kind: 'freevideo'
  uid: string
  keyId: string
  label: string
  requestId?: string
  fingerprint: string
  status: VideoJob['status']
  createdAt: number
  startedAt?: number
  finishedAt?: number
  ask: Omit<FreeVideoAsk, 'requestId'>
  fps?: number
  seconds?: number
  google?: { interactionId: string }
  answer?: string
  incomplete?: boolean
  schemaOk?: boolean
  schemaErrors?: string[]
  usage?: VideoUsage
  reason?: 'day' | 'busy' | 'content' | 'too_long' | 'link_unreadable' | 'google' | 'timeout' | 'off'
  error?: string
  retryable?: boolean
  retryAfter?: string
  expireAt: Timestamp
}

const asVideo = (p: Partial<FreeVideoJob>) => p as unknown as Partial<VideoJob>
const open = (j: FreeVideoJob) => ['queued', 'measuring', 'creating', 'running'].includes(j.status)

/** Writes the job; the same key and requestId with the same request is the same job, and a different request is refused. `counted` counts a new one against the key. */
export async function startFree(d: VideoDeps, who: VideoWho, ask: FreeVideoAsk, counted: <T>(start: () => Promise<T>) => Promise<T>): Promise<{ id: string; job: FreeVideoJob; again?: true }> {
  // The API that writes the job is not given Google's key; only `runVideoAsk`, which runs it, is. So the key is looked for there.
  if (!d.free) throw new HttpsError('failed-precondition', 'the free video way is not set up here')
  const { requestId, ...kept } = ask
  const fingerprint = requestFingerprint(ask)
  const id = requestId ? `fv-${who.id.slice(0, 16)}-${createHash('sha256').update(requestId).digest('hex').slice(0, 24)}` : `fv-${randomBytes(16).toString('hex')}`
  const had = async () => {
    const j = (await d.store.get(id)) as unknown as FreeVideoJob | undefined
    if (j && j.fingerprint !== fingerprint) throw new HttpsError('invalid-argument', 'this requestId was used for another video ask; send a new one')
    return j
  }
  const before = await had()
  if (before) return { id, job: before, again: true }
  const now = d.now()
  const job: FreeVideoJob = { kind: 'freevideo', uid: who.uid, keyId: who.id, label: who.label, ...(requestId ? { requestId } : {}), fingerprint, status: 'queued', createdAt: now, ask: kept, expireAt: Timestamp.fromMillis(now + KEEP_MS) }
  if ((await counted(() => d.store.create(id, job as unknown as VideoJob))) === 'exists') return { id, job: (await had())!, again: true }
  return { id, job }
}

const callOf = (a: FreeVideoJob['ask'], fps: number): VideoCall => ({
  uri: a.video.url,
  ...(a.video.startS !== undefined ? { startS: a.video.startS } : {}),
  ...(a.video.endS !== undefined ? { endS: a.video.endS } : {}),
  fps,
  resolution: a.video.resolution,
  processing: 'static',
  model: a.model,
  prompt: a.outputSchema ? schemaPrompt(a.prompt, a.outputSchema) : a.prompt,
  maxOutputTokens: a.maxOutputTokens,
  ...(a.outputSchema ? { outputSchema: a.outputSchema } : {}),
})

/** Seconds of video in a count: Google takes 32 tokens for a second of sound, and at least 70 for a frame. The longer reading, so the day is never under-counted. */
export const secondsOf = (c: Counted, fps: number, v: FreeVideoJob['ask']['video']): number => {
  const read = Math.max((c.byModality.audio ?? 0) / 32, (c.byModality.video ?? 0) / (70 * fps))
  const window = v.endS !== undefined ? v.endS - (v.startS ?? 0) : undefined
  return Math.ceil(window !== undefined && read > 0 ? Math.min(window, read) : (window ?? read))
}

/** The rate that keeps the ask under the most it may send, from a count made at `fps`; undefined when even the lowest rate doesn't. */
export function fitFps(c: Counted, fps: number): { fps: number; tokens: number } | undefined {
  if (c.tokens <= FREE_VIDEO_MAX_TOKENS) return { fps, tokens: c.tokens }
  const video = c.byModality.video ?? 0
  const rest = c.tokens - video
  const room = FREE_VIDEO_MAX_TOKENS - rest
  if (video <= 0 || room <= 0) return undefined
  const lower = Math.floor(((fps * room) / video) * 100) / 100
  return lower >= FREE_VIDEO_FPS_MIN ? { fps: lower, tokens: Math.ceil(rest + (video * lower) / fps) } : undefined
}

/** One invocation. The trigger does the whole job; the five-minute pass, which has no key, only ends one whose trigger died. */
export async function stepFree(d: VideoDeps, id: string, j0: VideoJob, o: { canStage?: boolean } = {}): Promise<StepResult> {
  const j = j0 as unknown as FreeVideoJob
  const began = d.now()
  const end = async (p: Partial<FreeVideoJob> & { status: 'done' | 'failed' }): Promise<StepResult> => {
    await d.store.patch(id, { ...asVideo({ ...p, finishedAt: d.now() }), lease: undefined, pollAt: undefined })
    return { status: p.status, open: false }
  }
  const fail = (reason: FreeVideoJob['reason'], error: string, retryable: boolean, retryAfterMs?: number) =>
    end({ status: 'failed', reason, error: safeText(error), retryable, ...(retryAfterMs !== undefined ? { retryAfter: new Date(d.now() + retryAfterMs).toISOString() } : {}) })
  if (o.canStage === false) {
    if (began - j.createdAt > STALE_MS) return fail('timeout', 'the free video ask was interrupted; nothing was charged, so it can be asked again with a new requestId', true)
    await d.store.patch(id, { lease: undefined, pollAt: began + 60_000 })
    return { status: j.status, open: true }
  }
  // A trigger delivered twice: the first may have called Google already.
  if (j.status !== 'queued') return { status: j.status, open: true }
  const free = d.free
  if (!free || !d.freeOn) return fail('off', 'the free video way is switched off', false)
  const key = free.key()
  if (!key) return fail('off', 'the free video way has no key here', false)
  const said = (r: Extract<GoogleResult<unknown>, { ok: false }>, reading: boolean) =>
    r.refusal
      ? fail('content', `Google refused this video or question: ${r.refusal.detail}`, false)
      : r.status === 400 || r.status === 403 || r.status === 404
        ? fail(reading ? 'link_unreadable' : 'google', `Google could not take this video (it must be public): ${r.message}`, false)
        : fail('google', `Google's free tier did not take it: ${r.message}`, !!r.transient, r.status === 429 ? 60_000 : undefined)

  await d.store.patch(id, asVideo({ status: 'measuring' }))
  const asked = j.ask.video.fps ?? 1
  const counted = await googleCount(key, videoRequests(callOf(j.ask, asked)), d.google)
  if (!counted.ok) return said(counted, true)
  const fit = j.ask.video.fps === undefined ? fitFps(counted.value, asked) : counted.value.tokens <= FREE_VIDEO_MAX_TOKENS ? { fps: asked, tokens: counted.value.tokens } : undefined
  if (!fit) return fail('too_long', `the video is too long for one free ask${j.ask.video.fps === undefined ? '' : ' at this fps'}; name a shorter window with video.start and video.end`, false)
  const seconds = secondsOf(counted.value, asked, j.ask.video)
  // Unknown length would leave the day's hours uncounted.
  if (seconds <= 0) return fail('link_unreadable', 'Google did not say how long the video is; name a window with video.start and video.end', false)

  const slot = await free.slot({ seconds, tokens: fit.tokens }, d.now())
  if (!slot.ok) return fail(slot.reason, slot.why, slot.reason === 'busy', slot.retryAfterMs)
  if (slot.waitMs > 0) {
    // The lease outlives the wait, so the pass leaves the job alone.
    await d.store.patch(id, { lease: { until: d.now() + slot.waitMs + 120_000, by: 'free' } })
    await d.sleep(slot.waitMs)
  }
  const call = await free.call(j.uid, d.now())
  if (!call.ok) return fail(call.reason, call.why, false)
  await d.store.patch(id, { ...asVideo({ status: 'creating', startedAt: d.now(), fps: fit.fps, seconds }), lease: { until: began + STALE_MS, by: 'free' } })
  const made = await googleCreate(key, videoRequests(callOf(j.ask, fit.fps)), d.google)
  if (!made.ok) return said(made, false)
  const iid = made.value.id
  await d.store.patch(id, asVideo({ status: 'running', google: { interactionId: iid } }))
  while (d.now() - began < RUN_MS) {
    await d.sleep(POLL_MS)
    const got = await googleGet(key, iid, d.google)
    if (!got.ok) {
      if (got.transient) continue
      return said(got, false)
    }
    const i = got.value
    if (i.status === 'in_progress' || i.status === 'queued') continue
    await googleDeleteInteraction(key, iid, d.google)
    const usage = i.usage ? { usage: i.usage } : {}
    if (i.block) return end({ status: 'failed', reason: 'content', error: safeText(`Google refused this video or question: ${i.block.detail}`), retryable: false, ...usage })
    if ((i.status !== 'completed' && i.status !== 'incomplete') || !i.text.trim()) return end({ status: 'failed', reason: 'google', error: safeText(`Google ended without an answer: ${i.errors[0]?.message ?? i.status}`), retryable: true, ...usage })
    return end({ status: 'done', answer: i.text, ...(i.status === 'incomplete' ? { incomplete: true } : {}), ...(j.ask.outputSchema ? schemaCheck(i.text, j.ask.outputSchema) : {}), ...usage })
  }
  await googleCancel(key, iid, d.google)
  return fail('timeout', 'Google did not finish in time', true)
}

/** The job as its caller reads it (GET /v1/ask/video/{id}). `saw: "link"`: Google opened the link itself. */
export function freeVideoView(id: string, j: FreeVideoJob): Record<string, unknown> {
  return {
    kind: 'video',
    video_id: id,
    channel: 'free',
    status: j.status,
    finished: !open(j),
    model: j.ask.model,
    fingerprint: j.fingerprint,
    ...(j.requestId ? { requestId: j.requestId } : {}),
    createdAt: new Date(j.createdAt).toISOString(),
    ...(j.startedAt !== undefined ? { startedAt: new Date(j.startedAt).toISOString() } : {}),
    ...(j.finishedAt !== undefined ? { finishedAt: new Date(j.finishedAt).toISOString() } : {}),
    ...(j.answer !== undefined ? { answer: j.answer, answeredBy: 'free', saw: 'link' } : {}),
    ...(j.incomplete ? { incomplete: true } : {}),
    ...(j.schemaOk !== undefined ? { schemaOk: j.schemaOk } : {}),
    ...(j.schemaErrors ? { schemaErrors: j.schemaErrors } : {}),
    ...(j.fps !== undefined ? { fps: j.fps } : {}),
    ...(j.seconds !== undefined ? { seconds: j.seconds } : {}),
    ...(j.usage ? { usage: j.usage } : {}),
    costUsd: 0,
    trains: true,
    ...(j.reason ? { reason: j.reason } : {}),
    ...(j.error ? { error: j.error } : {}),
    ...(j.retryable !== undefined ? { retryable: j.retryable } : {}),
    ...(j.retryAfter ? { retryAfter: j.retryAfter } : {}),
  }
}
