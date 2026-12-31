import { createHash, randomBytes } from 'node:crypto'
import { Timestamp } from 'firebase-admin/firestore'
import { HttpsError } from 'firebase-functions/v2/https'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { TERMINAL } from './bridgeseats.js'
import { laneOfSeat } from './programseats.js'
import { clearOutbox, outboxPath, type OutboxFile } from './bridgefiles.js'
import { ASK_AUDIO, FRONT_DOOR } from './frontdoor.js'
import { storageHost } from './askimages.js'
import { paymentRecord, spendRow } from './paidkey.js'
import { VIDEO_ASK_MAX_USD, VIDEO_FETCH_MS, VIDEO_MONTH_USD, VIDEO_OUTPUT_DEFAULT, VIDEO_PRICES_SOURCE, VIDEO_REDIRECTS_MAX, googleCount, googleCreate, googleDeleteFile, googleDeleteInteraction, googleGet, googleUpload, errorFields, safeText, videoMoney, type GoogleFile } from './video.js'
import { VIDEO_HOLD_MS, VIDEO_HOLD_POLL_MS, VIDEO_KEEP_MS, VIDEO_LEASE_MS, VIDEO_POLL_MS, VIDEO_STEP_MS, VIDEO_WEB_POLL_MS, VIDEO_OPEN, resets, utcMonthStart, type StepResult, type VideoDeps, type VideoJob, type VideoWho } from './videojob.js'
import { FileRefused, holdBudget, releaseBudget, schemeOf, siteSub } from './videojob.js'
import { bridgeAway, meter, replyShapeOf, webOutcome, type VideoWebDeps, type WebAnswer } from './videoweb.js'
import {
  AUDIO_JOB_MAX_MS,
  AUDIO_MIMES,
  AUDIO_ORDER,
  AUDIO_PART_MAX_S,
  AUDIO_PART_SLACK_S,
  AUDIO_REFUSAL_SKIPS,
  AUDIO_PRICES_READ,
  AUDIO_SCHEMA,
  audioBody,
  audioCostOf,
  audioDefaultModel,
  audioEstimate,
  audioExtOf,
  audioFingerprint,
  audioMimeOf,
  audioPlan,
  audioPriceOf,
  audioPrompt,
  audioRepairBody,
  audioRepairRequestId,
  audioRequestId,
  audioRequests,
  audioView,
  googleAudioMime,
  seatOf,
  segmentsOf,
  type AudioAsk,
  type AudioCall,
  type AudioChannel,
  type AudioJob,
  type AudioMeasured,
  type AudioPaidOption,
  type AudioPassed,
  type AudioReason,
  type AudioSeat,
  type AudioSpec,
  type AudioVendor,
} from './audio.js'

const vendorName = (v: AudioVendor) => (v === 'google' ? 'Google' : v === 'nous' ? 'Nous' : v === 'openai' ? 'OpenAI' : 'Anthropic')

/** An audio file cap on what is fetched at all (a part is 15 minutes: even WAV at 44.1 kHz stereo is about 160 MB). */
export const AUDIO_FILE_MAX_BYTES = 200 * 1024 * 1024
/** How much of a reply that failed the format is kept as `rawReply`. */
const RAW_REPLY_MAX = 2000

const REQUEST_HASH = (keyId: string, requestId: string) => `${keyId.slice(0, 16)}-${createHash('sha256').update(requestId).digest('hex').slice(0, 24)}`
const refuse = (why: string, code: 'invalid-argument' | 'failed-precondition' | 'resource-exhausted' = 'invalid-argument') => new HttpsError(code, why)

type Patch = Partial<AudioJob>
const patchOf = (d: VideoDeps, id: string, p: Patch) => d.store.patch(id, p as unknown as Partial<VideoJob>)
const getOf = async (d: VideoDeps, id: string): Promise<AudioJob | undefined> => {
  const j = (await d.store.get(id)) as unknown as AudioJob | undefined
  return j && j.kind === 'audio' ? j : undefined
}
const isOpen = (j: Pick<AudioJob, 'status'>) => (VIDEO_OPEN as readonly string[]).includes(j.status)

// ---------------------------------------------------------------- start

export type AudioStarted = { job: { id: string; job: AudioJob }; again?: true }

/**
 * POST /v1/ask with kind audio, after the ask has been read (audioAskOf). `retryOf` is checked before anything is written: the job must be
 * the caller's, an audio job, done, and not retried already (one retry each: the new job's id is made from it, so a second one finds the
 * first). The rejection is then recorded on the first job as that seat's error, with the caller's `why` and `retriedBy`; the new job starts at
 * the seat AFTER the one that answered, and its passedOver carries the first job's and names the rejected seat.
 */
export async function startAudio(d: VideoDeps, who: VideoWho, ask: AudioAsk): Promise<AudioStarted> {
  if (ask.measure) throw refuse('a measure is not a job: it is answered by measureAudioAsk')
  // The paid call is in the list (and so needs its price, key and cap) whether or not it is reached, as a video ask's is.
  let paidModel: string | undefined
  if (ask.paid) {
    const m = await paidModelOf(d, ask)
    if ('why' in m) throw refuse(m.why)
    paidModel = m.model
    const key = await d.key(who.uid, { purpose: 'list', ...schemeOf(ask) })
    if (!key.ok) throw refuse(key.why, 'failed-precondition')
    // The month's limit is the paid call's: with api alone it is reached at once (checked again when a list moves on to api).
    if (ask.channels.length === 0) {
      const spent = await d.store.spentSince(who.uid, utcMonthStart(d.now()))
      if (spent >= VIDEO_MONTH_USD) throw refuse(`this month's paid spend (video and audio) on this account (${videoMoney(spent)}) has reached the monthly limit of ${videoMoney(VIDEO_MONTH_USD)} (UTC calendar month); it resets on ${resets(d.now())}`, 'resource-exhausted')
    }
  }
  let first: AudioJob | undefined
  let from = 0
  let carried: AudioPassed[] = []
  let id = ask.requestId ? REQUEST_HASH(who.id, ask.requestId) : randomBytes(12).toString('hex')
  if (ask.retryOf) {
    first = await getOf(d, ask.retryOf)
    if (!first || first.uid !== who.uid) throw refuse('retryOf is not an audio ask of yours')
    if (first.status !== 'done') throw refuse(`retryOf is an ask that is ${first.status === 'refused' || first.status === 'failed' ? first.status : 'not finished'}: only an answer that was given (status done) can be rejected`, 'failed-precondition')
    if (first.retriedBy) {
      const prior = ask.requestId ? await getOf(d, id) : undefined
      if (prior && prior.uid === who.uid && prior.retryOf === ask.retryOf) return { job: { id, job: prior }, again: true }
      throw refuse('retryOf is an ask that was already retried', 'failed-precondition')
    }
    if (first.at === undefined || !AUDIO_ORDER[first.at]) throw refuse('retryOf is an ask whose answering seat is not recorded', 'failed-precondition')
    const e = AUDIO_ORDER[first.at]!
    from = first.at + 1
    // One retry each, whatever the requestId: the id is the first job's.
    if (!ask.requestId) id = `rt-${ask.retryOf}`.slice(0, 80)
    carried = [...first.passedOver, { site: e.site, channel: e.channel, why: `rejected by the caller: ${ask.why!}`, rejected: true, retriedBy: id }]
  }
  const now = d.now()
  const job: AudioJob = {
    kind: 'audio',
    uid: who.uid,
    keyId: who.id,
    label: who.label,
    ...(ask.requestId ? { requestId: ask.requestId } : {}),
    channel: ask.channels[0] ?? 'api',
    channels: ask.channels,
    ...(ask.paid ? { paid: true as const, capUsd: ask.capUsd!, model: paidModel!, maxOutputTokens: ask.maxOutputTokens, ...(ask.channels.length === 0 ? { leg: 'api' as const } : {}) } : {}),
    fingerprint: audioFingerprint(ask),
    status: 'queued',
    createdAt: now,
    ask: { ...(ask.prompt ? { prompt: ask.prompt } : {}), audio: ask.audio, urgency: ask.urgency, ...(ask.general ? { general: ask.general } : {}), ...(ask.plans ? { plans: ask.plans } : {}) },
    ...(ask.retryOf ? { retryOf: ask.retryOf, why: ask.why! } : {}),
    from,
    passedOver: carried,
    expireAt: Timestamp.fromMillis(now + VIDEO_KEEP_MS),
  }
  const made = await d.store.create(id, job as unknown as VideoJob)
  if (made === 'exists') {
    const prior = await getOf(d, id)
    if (prior && prior.uid === who.uid) return { job: { id, job: prior }, again: true }
    throw refuse('that requestId is already in use', 'failed-precondition')
  }
  if (first) {
    const rejected = carried[carried.length - 1]!
    await patchOf(d, ask.retryOf!, { retriedBy: id, passedOver: [...first.passedOver, rejected] })
  }
  return { job: { id, job } }
}

// ---------------------------------------------------------------- the part

/** Why the part could not be found or taken: its status (nothing was sent either way) and its reason. */
export class AudioFetchError extends Error {
  constructor(
    message: string,
    readonly reason: AudioReason,
    readonly status: 'refused' | 'failed',
    readonly retryable?: boolean,
  ) {
    super(message)
  }
}

export interface AudioSource {
  res: Response
  /** The link the object answered at (every hop already a Google Cloud Storage host). */
  url: string
  size: number
  mime: (typeof AUDIO_MIMES)[number]
}

/**
 * The caller's part, found: https and Google Cloud Storage hosts only at every hop, a length, a type of MP3, M4A or WAV. A link that does not
 * open (expired, refused) is `expired_link`; a file that is not one of the types, has no length, or is over the cap is refused in words.
 * The body is the response's stream, never read here. Never logs or returns the link.
 */
export async function fetchAudio(d: Pick<VideoDeps, 'source'>, spec: Pick<AudioSpec, 'url' | 'mime'>): Promise<AudioSource> {
  const signal = AbortSignal.timeout(VIDEO_FETCH_MS)
  let url = spec.url
  let res: Response | undefined
  for (let hop = 0; hop <= VIDEO_REDIRECTS_MAX; hop++) {
    let u: URL
    try {
      u = new URL(url)
    } catch {
      throw new AudioFetchError('the audio file link is not a link', 'bad_file', 'refused')
    }
    if (u.protocol !== 'https:' || !storageHost(u.hostname.toLowerCase())) throw new AudioFetchError(`the audio file was sent to ${u.hostname.slice(0, 60)}, which is not a Google Cloud Storage host`, 'bad_file', 'refused')
    try {
      res = await d.source(url, { redirect: 'manual', signal })
    } catch (e) {
      throw new AudioFetchError(`the audio file could not be fetched (${safeText((e as Error)?.name, 40)}); the link may have expired`, 'expired_link', 'failed', true)
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      url = new URL(res.headers.get('location')!, url).toString()
      res = undefined
      continue
    }
    break
  }
  if (!res) throw new AudioFetchError('the audio file link redirected too many times', 'bad_file', 'refused')
  if (!res.ok || !res.body) {
    if ([400, 401, 403].includes(res.status)) throw new AudioFetchError(`the audio file could not be fetched (${res.status}): the link has expired or is refused; send a new one`, 'expired_link', 'failed', true)
    throw new AudioFetchError(`the audio file could not be fetched (${res.status})`, 'bad_file', 'refused')
  }
  const size = Number(res.headers.get('content-length'))
  if (!Number.isFinite(size) || size <= 0) throw new AudioFetchError('the audio file answered without a length', 'bad_file', 'refused')
  if (size > AUDIO_FILE_MAX_BYTES) throw new AudioFetchError(`the audio file is over ${Math.round(AUDIO_FILE_MAX_BYTES / 1024 / 1024)} MB; a part is at most 15 minutes`, 'bad_file', 'refused')
  const stated = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
  const known = stated ? audioMimeOf(stated) : undefined
  const generic = !stated || stated === 'application/octet-stream' || stated === 'binary/octet-stream'
  if (!known && !generic) throw new AudioFetchError(`the audio file is of type ${stated.slice(0, 40)}; only ${AUDIO_MIMES.join(', ')} are taken`, 'bad_mime', 'refused')
  if (known && spec.mime && known !== spec.mime) throw new AudioFetchError(`the link says ${known} and audio.mime says ${spec.mime}`, 'bad_mime', 'refused')
  const mime = known ?? spec.mime
  if (!mime) throw new AudioFetchError('the audio file states no type; send audio.mime, one of ' + AUDIO_MIMES.join(', '), 'bad_mime', 'refused')
  return { res, url, size, mime }
}

/** The part's type, size and length read once, before any seat: refused in words when it is too long or its length cannot be read. */
async function prepare(d: VideoDeps, spec: AudioSpec): Promise<{ file: NonNullable<AudioJob['file']> } | { end: Patch }> {
  let src: AudioSource
  try {
    src = await fetchAudio(d, spec)
  } catch (e) {
    if (e instanceof AudioFetchError) return { end: { status: e.status, reason: e.reason, error: e.message, ...(e.retryable !== undefined ? { retryable: e.retryable } : {}) } }
    throw e
  }
  await src.res.body?.cancel().catch(() => {})
  const sec = await d.audio?.duration(src.url)
  if (sec === undefined || !Number.isFinite(sec) || sec <= 0) return { end: { status: 'refused', reason: 'unknown_length', error: 'the length of the audio could not be read, so it cannot be held to the 15 minutes a part may be; send an MP3, M4A or WAV file with its length in its header' } }
  if (sec > AUDIO_PART_MAX_S + AUDIO_PART_SLACK_S) return { end: { status: 'refused', reason: 'part_too_long', error: `the part is ${Math.round(sec)} s long; a part is at most ${AUDIO_PART_MAX_S / 60} minutes (send parts of 10 minutes with a few seconds of overlap)` } }
  return { file: { mime: src.mime, bytes: src.size, durationSec: Math.round(sec * 1000) / 1000 } }
}

/** The part streamed to the bridge outbox as file 1 of request `rid` (never held whole in memory), checked against the seat's own size cap. */
async function stageAudio(d: Pick<VideoDeps, 'source'>, w: Pick<VideoWebDeps, 'blobs'>, o: { uid: string; rid: string; spec: AudioSpec; seat: AudioSeat }): Promise<OutboxFile> {
  const src = await fetchAudio(d, o.spec)
  if (src.size > o.seat.maxBytes) {
    await src.res.body?.cancel().catch(() => {})
    throw new FileRefused(`the audio file is ${Math.round(src.size / 1024 / 1024)} MB; ${o.seat.name} takes audio files of at most ${Math.round(o.seat.maxBytes / 1024 / 1024)} MB`)
  }
  const path = outboxPath(o.uid, o.rid, 1)
  const writer = w.blobs.writer
  if (!writer) throw new Error('the blob store cannot write a stream')
  try {
    const m = meter(o.seat.maxBytes)
    await pipeline(Readable.fromWeb(src.res.body as never), m.t, await writer(path, src.mime))
    const got = m.done()
    if (!got.bytes) throw new FileRefused('the audio file was empty')
    return { n: 1, kind: 'audio', mime: src.mime, bytes: got.bytes, sha256: got.sha256, name: `audio.${audioExtOf(src.mime)}`, path }
  } catch (e) {
    await w.blobs.remove(path).catch(() => {})
    throw e
  }
}

// ---------------------------------------------------------------- one invocation's work

const hostOnly = (a: AudioJob['ask']): AudioJob['ask'] => {
  try {
    return { ...a, audio: { ...a.audio, url: `https://${safeText(new URL(a.audio.url).hostname, 80)}/…` } }
  } catch {
    return a
  }
}

async function endAudio(d: VideoDeps, id: string, j: AudioJob, patch: Patch) {
  const now = d.now()
  // §15.21 paidOption: a job that ended with every seat passed over and no `api` in its list says what the paid call would cost (never started).
  if (patch.status === 'failed' && patch.reason === 'order_exhausted' && !j.paid && !j.skipRefusal && !patch.paidOption) {
    const paidOption = await audioPaidOptionOf(d, j, patch).catch((e) => {
      d.warn('audio paid option failed', { id, error: safeText((e as Error)?.name, 60) })
      return undefined
    })
    if (paidOption) patch = { ...patch, paidOption }
  }
  const startedAt = j.startedAt ?? (await getOf(d, id))?.startedAt
  await patchOf(d, id, { ...patch, ask: hostOnly(j.ask), web: undefined, repair: undefined, finishedAt: now, ...(startedAt !== undefined ? { durationMs: Math.max(0, now - startedAt) } : {}), lease: undefined, pollAt: undefined })
  await releaseBudget(d, j.uid, id, startedAt, patch.costUsd !== undefined)
}

/**
 * One invocation's work on an audio job (the trigger's, or the pass's), under the lease stepVideo took. Never throws: what goes wrong ends
 * the job in words. A job whose switch is off, or whose bridge is absent, ends `not_on` / `internal`.
 */
export async function stepAudio(d: VideoDeps, id: string, j0: VideoJob, by: string, o: { budgetMs?: number; canStage?: boolean } = {}, started = d.now()): Promise<StepResult> {
  // One hold window per invocation, whatever seats it walks through (an away bridge is away for every seat); the five-minute pass holds none: it looks again next time.
  const run: AudioRun = { started, hold: o.canStage !== false, until: started + (o.budgetMs ?? VIDEO_STEP_MS) }
  let j = j0 as unknown as AudioJob
  try {
    if (!(d.audioOn ?? (FRONT_DOOR && ASK_AUDIO))) {
      await endAudio(d, id, j, { status: 'failed', reason: 'not_on', error: 'audio asks are not switched on' })
      return { status: 'failed', open: false }
    }
    const w = d.web
    // The paid leg (`api` alone, or the seats exhausted) needs no bridge.
    if (!w && j.leg !== 'api') {
      await endAudio(d, id, j, { status: 'failed', reason: 'internal', error: 'the bridge is not available to this run' })
      return { status: 'failed', open: false }
    }
    if (started - j.createdAt > AUDIO_JOB_MAX_MS) {
      const said = `the audio ask was open for more than ${Math.round(AUDIO_JOB_MAX_MS / 60_000)} minutes and was stopped`
      if (j.web && w) await w.close(j.uid, j.web.requestId, said).catch(() => {})
      await endAudio(d, id, j, { status: 'failed', reason: 'timeout', error: said, retryable: j.leg !== 'api' })
      return { status: 'failed', open: false }
    }
    if (j.leg === 'api') return await stepPaid(d, id, j, by, run.until)
    if (j.status === 'queued' || j.status === 'measuring') {
      const r = await beginAudio(d, id, j, w!, by, run)
      if ('done' in r) return r.done
      j = (await getOf(d, id)) ?? j
    }
    return await pollAudio(d, id, j, w!, by, run.until, run)
  } catch (e) {
    d.warn('audio job step failed', { id, ...errorFields(e) })
    await endAudio(d, id, j, { status: 'failed', reason: 'internal', error: 'something went wrong on our side while running the audio ask' }).catch(() => {})
    return { status: 'failed', open: false }
  }
}

/** One invocation's own clock: when it started and whether it may wait for a bridge that is only away (the trigger may; the pass does not). */
interface AudioRun {
  started: number
  hold: boolean
  /** When this invocation stops reading (the paid leg's poll is held to it too). */
  until: number
}

/** The seat errors that are only passed over (not the seats the catalog never offered): what the job records as `passedOver`. */
const realPasses = (p: AudioPassed[]) => p.filter((x) => !x.notInOrder)

async function beginAudio(d: VideoDeps, id: string, j: AudioJob, w: VideoWebDeps, by: string, run: AudioRun): Promise<{ done: StepResult } | { running: true }> {
  await patchOf(d, id, { status: 'measuring' })
  const found = await ensureFile(d, id, j)
  if ('done' in found) return found
  j = found.job
  for (;;) {
    const skip = j.skipRefusal && j.vendorSkip?.length ? j.vendorSkip.map((vendor) => ({ vendor, because: `${vendorName(vendor)} refused the audio on content grounds (${j.skipRefusal!.site}), so its other seats are skipped` })) : undefined
    const go = () => audioPlan(w, j.uid, { channels: j.channels, from: j.from, ...(j.ask.plans ? { plans: j.ask.plans } : {}), bytes: j.file!.bytes, away: bridgeAway, ...(skip ? { skip } : {}) })
    let plan = await go()
    while (!plan.ok && plan.away && j.ask.urgency === 'batch' && run.hold && d.now() - run.started + VIDEO_HOLD_POLL_MS <= VIDEO_HOLD_MS) {
      await d.sleep(VIDEO_HOLD_POLL_MS)
      await patchOf(d, id, { lease: { until: d.now() + VIDEO_LEASE_MS, by } })
      plan = await go()
    }
    if (!plan.ok && plan.away && j.ask.urgency === 'batch') {
      // Only away, and this invocation's window is spent: the pass looks again (the plan, from the same place, then).
      await patchOf(d, id, { status: 'queued', lease: undefined, pollAt: d.now() + 60_000, from: j.from, passedOver: j.passedOver })
      return { done: { status: 'running', open: true } }
    }
    if (!plan.ok) {
      const passedOver = [...j.passedOver, ...plan.passed]
      // A content refusal never goes on to another seat of its own vendor, and never to api: when no seat of another vendor was asked after it (none was in
      // play, so nothing was exhausted by errors), the job ends with that refusal, as a refusal in the one seat that has the audio would.
      const refusal = j.skipRefusal
      if (refusal && !passedOver.slice(refusal.passes).some((p) => !p.notInOrder && !p.skipped)) {
        await endAudio(d, id, j, { status: 'failed', reason: 'refused', error: refusal.error, ...(refusal.refusal ? { refusal: refusal.refusal } : {}), retryable: false, passedOver })
        return { done: { status: 'failed', open: false } }
      }
      // §15.21 the api leg: the seats are exhausted by their errors (or none is in play), and the ask listed `api` last: the paid call, never before.
      if (j.paid) {
        await patchOf(d, id, { passedOver, leg: 'api', channel: 'api', from: AUDIO_ORDER.length, at: undefined, web: undefined, seat: undefined, surface: undefined, repair: undefined, status: 'measuring', lease: { until: d.now() + VIDEO_LEASE_MS, by } })
        const fresh = (await getOf(d, id)) ?? { ...j, passedOver, leg: 'api' as const, channel: 'api' as const }
        return { done: await stepPaid(d, id, fresh, by, run.until) }
      }
      await endAudio(d, id, j, { status: 'failed', reason: 'order_exhausted', error: `no subscription seat is left: ${passedOver.map((p) => p.why).join('; ')}`, passedOver, retryable: false })
      return { done: { status: 'failed', open: false } }
    }
    const { seat, cat, index } = plan
    const passedOver = [...j.passedOver, ...realPasses(plan.passed)]
    const rid = audioRequestId(id, index)
    // A step that died after it wrote the request finds it again (its id is the job's and the seat's place): nothing is staged twice.
    const had = await w.request(j.uid, rid)
    if (!had) {
      let file: OutboxFile
      try {
        file = await stageAudio(d, w, { uid: j.uid, rid, spec: j.ask.audio, seat })
      } catch (e) {
        if (e instanceof AudioFetchError) {
          await endAudio(d, id, j, { status: e.status, reason: e.reason, error: e.message, passedOver, ...(e.retryable !== undefined ? { retryable: e.retryable } : {}) })
          return { done: { status: e.status, open: false } }
        }
        if (e instanceof FileRefused) {
          // This seat cannot take the file (its size): the next one is tried, in words.
          j = { ...j, from: index + 1, passedOver: [...passedOver, { site: seat.site, channel: seat.channel, why: e.message }] }
          await patchOf(d, id, { from: j.from, passedOver: j.passedOver })
          continue
        }
        throw e
      }
      await patchOf(d, id, { lease: { until: d.now() + VIDEO_LEASE_MS, by } })
      // §14.11 a program seat's request queues in its own lane (its catalog `parallel`), a web site's in the one web slot.
      await w.enqueue(j.uid, rid, audioBody(j.ask.prompt, seat, cat, file), { cid: '', tid: id, eventId: '', peerId: 'audio' }, laneOfSeat(seat.site, cat))
    }
    await patchOf(d, id, { status: 'running', at: index, from: index, passedOver, channel: seat.channel, surface: seat.program ? 'program' : 'web', web: { requestId: rid, site: seat.site, mode: seat.mode }, ...(j.startedAt ? {} : { startedAt: d.now() }) })
    return { running: true }
  }
}

/** Reads the open request until it closes (or this invocation's time is up: the pass reads it again), then settles it. */
async function pollAudio(d: VideoDeps, id: string, j: AudioJob, w: VideoWebDeps, by: string, until: number, run: AudioRun): Promise<StepResult> {
  const ref = j.web
  if (!ref) {
    await endAudio(d, id, j, { status: 'failed', reason: 'internal', error: 'the job had no request to read' })
    return { status: 'failed', open: false }
  }
  for (;;) {
    const rec = await w.request(j.uid, ref.requestId)
    if (!rec) {
      await endAudio(d, id, j, { status: 'failed', reason: 'internal', error: 'the bridge no longer has the request', retryable: true })
      return { status: 'failed', open: false }
    }
    if (TERMINAL.has(String(rec.status ?? ''))) return finishAudio(d, id, j, w, by, rec, until, run)
    if (d.now() + VIDEO_WEB_POLL_MS >= until) {
      await patchOf(d, id, { pollAt: d.now() + 60_000, lease: undefined })
      return { status: 'running', open: true }
    }
    await d.sleep(VIDEO_WEB_POLL_MS)
    await patchOf(d, id, { lease: { until: d.now() + VIDEO_LEASE_MS, by } })
  }
}

async function finishAudio(d: VideoDeps, id: string, j: AudioJob, w: VideoWebDeps, by: string, rec: Record<string, unknown>, until: number, run: AudioRun): Promise<StepResult> {
  // The request is closed: its outbox goes now (the close trigger does it too; this is the same, again).
  await clearOutbox(w.blobs, j.uid, j.web!.requestId, (rec.body as Record<string, unknown> | undefined)?.files).catch(() => {})
  if (String(rec.status) === 'running') {
    await endAudio(d, id, j, { status: 'failed', reason: 'internal', error: 'the site answered running, which an audio ask does not use' })
    return { status: 'failed', open: false }
  }
  return settleAudio(d, id, j, w, by, webOutcome(rec, j.web!.site, j.web!.mode), until, run)
}

/**
 * An answer of the seat in use settled: a reply that fits the format is the job's answer; one that does not gets ONE repair request (final
 * either way, never a fall over); a content refusal is final (`refused`); any other failure is that seat's error and the next seat is tried.
 */
async function settleAudio(d: VideoDeps, id: string, j: AudioJob, w: VideoWebDeps, by: string, a: WebAnswer, until: number, run: AudioRun): Promise<StepResult> {
  const at = j.at!
  const e = AUDIO_ORDER[at]!
  const planOf = await siteSub(w, j.uid, e.site)
  const common: Patch = { seat: { ...a.seat, site: e.site, ...(planOf ? { sub: planOf } : {}) }, channel: e.channel, surface: e.channel === 'cli' ? 'program' : 'web', ...(a.usage ? { seatUsage: a.usage } : {}) }
  const dur = j.file!.durationSec
  const startS = j.ask.audio.startS
  const finalAnswer = async (reply: string, repaired?: boolean): Promise<StepResult> => {
    const p = segmentsOf(reply, { startS, durationSec: dur })
    await endAudio(d, id, j, {
      status: 'done',
      answer: reply,
      segments: p.segments,
      timed: p.timed,
      schemaOk: p.schemaOk,
      ...(p.schemaErrors ? { schemaErrors: p.schemaErrors } : {}),
      ...(p.schemaOk ? {} : { replyShape: replyShapeOf(reply, AUDIO_SCHEMA) ?? 'prose', rawReply: reply.slice(0, RAW_REPLY_MAX) }),
      ...(repaired !== undefined ? { repaired } : {}),
      ...common,
    })
    return { status: 'done', open: false }
  }
  // The one repair request did not come back: the first reply is the answer, as it was.
  if (j.repair && a.status !== 'done') return finalAnswer(j.repair.reply, false)
  if (a.status === 'done') {
    const p = segmentsOf(a.answer!, { startS, durationSec: dur })
    if (!p.schemaOk && !j.repair && (await repairAudio(d, id, j, w, by, a.answer!, p.schemaErrors ?? []))) {
      await patchOf(d, id, { pollAt: d.now() + 60_000, lease: undefined })
      return { status: 'running', open: true }
    }
    return finalAnswer(a.answer!, j.repair ? true : undefined)
  }
  const skipsVendor = a.final && AUDIO_REFUSAL_SKIPS.includes(e.vendor) && !j.vendorSkip?.includes(e.vendor)
  if (a.final && !skipsVendor) {
    await endAudio(d, id, j, { status: 'failed', reason: 'refused', error: a.error, ...(a.refusal ? { refusal: a.refusal } : {}), retryable: false, passedOver: j.passedOver, ...common })
    return { status: 'failed', open: false }
  }
  const passedOver: AudioPassed[] = [
    ...j.passedOver,
    a.final
      ? { site: e.site, channel: e.channel, why: `${a.seat.surface}: refused on content grounds${a.refusal ? ` (${a.refusal.kind})` : ''}; ${vendorName(e.vendor)}'s other seats are skipped: ${safeText(a.error, 200)}`, contentRefusal: true }
      : { site: e.site, channel: e.channel, why: `${a.seat.surface}: ${a.error ?? 'failed'}` },
  ]
  const skip: Patch = skipsVendor ? { vendorSkip: [...(j.vendorSkip ?? []), e.vendor], skipRefusal: { site: e.site, error: safeText(a.error ?? 'refused', 300), ...(a.refusal ? { refusal: a.refusal } : {}), passes: passedOver.length } } : {}
  await patchOf(d, id, { ...skip, passedOver, from: at + 1, at: undefined, web: undefined, seat: undefined, surface: undefined, repair: undefined, status: 'queued' })
  const fresh = (await getOf(d, id)) ?? { ...j, ...skip, passedOver, from: at + 1 }
  // The invocation's own clock goes on: the next seat's wait for an away bridge is what is left of ITS window, not a new one.
  const r = await beginAudio(d, id, fresh, w, by, run)
  if ('done' in r) return r.done
  return pollAudio(d, id, (await getOf(d, id)) ?? fresh, w, by, until, run)
}

/** The one repair request, to the same seat in a new chat with no file; false when it could not be written (the first reply stands). */
async function repairAudio(d: VideoDeps, id: string, j: AudioJob, w: VideoWebDeps, by: string, reply: string, errors: string[]): Promise<boolean> {
  const at = j.at!
  const e = AUDIO_ORDER[at]!
  const cats = await w.catalogs(j.uid)
  const s = seatOf(cats, e)
  if ('why' in s || (await w.problem(j.uid, s.site))) return false
  const rid = audioRepairRequestId(id, at)
  const body = audioRepairBody(j.ask.prompt, s, cats.find((c) => c.site === s.site), reply, errors)
  await patchOf(d, id, { repair: { reply, errors }, web: { requestId: rid, site: s.site, mode: s.mode }, lease: { until: d.now() + VIDEO_LEASE_MS, by } })
  await w.enqueue(j.uid, rid, body, { cid: '', tid: id, eventId: '', peerId: 'audio' }, laneOfSeat(s.site, cats.find((c) => c.site === s.site)))
  return true
}

// ---------------------------------------------------------------- the part, found once

/** The part's type, size and length, found once (before any seat, or before the paid call of an `api`-alone ask); the job's end when it cannot be taken. */
async function ensureFile(d: VideoDeps, id: string, j: AudioJob): Promise<{ job: AudioJob } | { done: StepResult }> {
  if (j.file) return { job: j }
  const p = await prepare(d, j.ask.audio)
  if ('end' in p) {
    // The paid leg names a link that cannot be read as video does (`link_unreadable`).
    const end: Patch = j.paid && j.channels.length === 0 && p.end.reason === 'expired_link' ? { ...p.end, reason: 'link_unreadable' } : p.end
    await endAudio(d, id, j, end)
    return { done: { status: end.status as 'refused' | 'failed', open: false } }
  }
  await patchOf(d, id, { file: p.file })
  return { job: { ...j, file: p.file } }
}

// ---------------------------------------------------------------- the api leg (§15.21)

/** The model of a paid ask: the caller's, or the cheapest the table prices for audio; and its price, or the words that refuse it (a price is never guessed). */
async function paidModelOf(d: Pick<VideoDeps, 'now'>, ask: Pick<AudioAsk, 'model'>): Promise<{ model: string } | { why: string }> {
  const model = ask.model ?? audioDefaultModel(d.now())
  if (!model) return { why: (audioPriceOf('', d.now()) as { why: string }).why }
  const price = audioPriceOf(model, d.now())
  return price.ok ? { model } : { why: price.why }
}

type MeasureOut = { ok: true; measured: AudioMeasured; call: AudioCall; file: GoogleFile; price: { inUsd: number; audioInUsd: number; outUsd: number } } | { ok: false; reason: AudioReason; why: string; file?: GoogleFile; retryable?: boolean }

/** The caller's part, found (fetchAudio's checks) and streamed to Google's Files API. Never logs or returns the link. */
async function uploadAudio(d: VideoDeps, key: string, spec: Pick<AudioSpec, 'url' | 'mime'>): Promise<GoogleFile> {
  const src = await fetchAudio(d, spec)
  const up = await googleUpload(key, { body: src.res.body!, size: src.size, mime: googleAudioMime(src.mime), name: 'audio' }, d.google, { sleep: d.sleep, now: d.now })
  if (!up.ok) throw new FileRefused(`Google refused the audio file: ${up.message}`)
  return up.value
}

/**
 * countTokens on the paid request's audio part (the part uploaded first), and the worst-case cost: the counted audio at the audio rate, the rest
 * of the input at the text rate, the whole output allowance. Free: no spend row. `reuse`: a file a retried step already uploaded. The paid leg's
 * and the measure's one function, so what a measure says is what the call is checked against.
 */
async function measurePaid(d: VideoDeps, key: string, o: { spec: Pick<AudioSpec, 'url' | 'mime'>; model: string; maxOutputTokens: number; note?: string }, reuse?: GoogleFile): Promise<MeasureOut> {
  const price = audioPriceOf(o.model, d.now())
  if (!price.ok) return { ok: false, reason: 'unknown_price', why: price.why }
  let file = reuse
  if (!file) {
    try {
      file = await uploadAudio(d, key, o.spec)
    } catch (e) {
      if (e instanceof AudioFetchError) return { ok: false, reason: e.reason === 'expired_link' ? 'link_unreadable' : e.reason, why: e.message, ...(e.retryable !== undefined ? { retryable: e.retryable } : {}) }
      if (e instanceof FileRefused) return { ok: false, reason: 'bad_file', why: e.message }
      throw e
    }
  }
  const call: AudioCall = { uri: file.uri, mime: file.mime, model: o.model, prompt: audioPrompt(o.note), maxOutputTokens: o.maxOutputTokens }
  const counted = await googleCount(key, audioRequests(call), d.google)
  if (!counted.ok) return { ok: false, reason: 'key_unusable', why: `Google refused the measurement: ${counted.message}`, file }
  const est = audioEstimate(counted.value, o.maxOutputTokens, price)
  const byModality = Object.keys(counted.value.byModality).length ? { byModality: counted.value.byModality as Record<string, number> } : {}
  return { ok: true, price, call, file, measured: { tokens: counted.value.tokens, ...est, ...byModality } }
}

/** What the cap and the month are checked against: the estimate (an audio call has no agentic mode, so there is no overrun to add). */
const budgetOfAudio = (m: AudioMeasured) => m.estimatedCostUsd

/**
 * `measure: true` with api (§15.21): the part counted by Google (free: nothing is asked of the model, no job, no spend row; the uploaded copy is
 * deleted) and the call priced. Refused in words when the price or the key is missing, the part cannot be taken, or Google refuses the count.
 */
export async function measureAudioAsk(d: VideoDeps, who: VideoWho, ask: AudioAsk): Promise<Record<string, unknown>> {
  const m = await paidModelOf(d, ask)
  if ('why' in m) throw refuse(m.why)
  const price = audioPriceOf(m.model, d.now())
  if (!price.ok) throw refuse(price.why)
  const key = await d.key(who.uid, { purpose: 'list', ...schemeOf(ask) })
  if (!key.ok) throw refuse(key.why, 'failed-precondition')
  // The part's length is held to the 15 minutes a part may be before it is counted, as for any ask.
  const p = await prepare(d, ask.audio)
  if ('end' in p) throw refuse(p.end.error ?? 'the audio part cannot be taken', p.end.status === 'failed' ? 'failed-precondition' : 'invalid-argument')
  const got = await measurePaid(d, key.key, { spec: ask.audio, model: m.model, maxOutputTokens: ask.maxOutputTokens, ...(ask.prompt ? { note: ask.prompt } : {}) })
  if (got.ok || got.file) await googleDeleteFile(key.key, (got.ok ? got.file : got.file!).name, d.google).catch(() => false)
  if (!got.ok) throw refuse(got.why, got.reason === 'bad_file' || got.reason === 'bad_mime' || (got.reason === 'link_unreadable' && !got.retryable) || got.reason === 'unknown_price' ? 'invalid-argument' : 'failed-precondition')
  return {
    kind: 'audio',
    measure: true,
    model: m.model,
    durationSec: p.file.durationSec,
    tokens: got.measured.tokens,
    ...(got.measured.byModality ? { tokensByModality: got.measured.byModality } : {}),
    estimatedCostUsd: got.measured.estimatedCostUsd,
    // What the cap and the monthly limit are checked against: the estimate itself (audio has no agentic mode). Send spend.capUsd at or above it.
    budgetUsd: budgetOfAudio(got.measured),
    inputCostUsd: got.measured.inputCostUsd,
    maxOutputTokens: ask.maxOutputTokens,
    price: { audioInputPerMTokUsd: price.audioInUsd, inputPerMTokUsd: price.inUsd, outputPerMTokUsd: price.outUsd, source: VIDEO_PRICES_SOURCE, read: AUDIO_PRICES_READ },
  }
}

/** A refusal of ours on the paid leg: in words, nothing sent to the model. */
async function refusedPaid(d: VideoDeps, id: string, j: AudioJob, key: string, reason: AudioReason, error: string, file?: GoogleFile) {
  if (file) await googleDeleteFile(key, file.name, d.google).catch(() => false)
  await endAudio(d, id, j, { status: 'refused', reason, error, google: undefined })
}

/** The paid leg's work in one invocation: begin (measure, check, create), then read the call until it ends or this invocation's time does. */
async function stepPaid(d: VideoDeps, id: string, j: AudioJob, by: string, until: number): Promise<StepResult> {
  if (j.status === 'creating') {
    // The paid create may have happened and not been recorded: never repeated.
    await endAudio(d, id, j, { status: 'failed', error: 'the start was interrupted after the call may have been sent; nothing was retried, so as not to charge twice. Check Google AI Studio for it, or ask again' })
    return { status: 'failed', open: false }
  }
  if (j.status === 'queued' || j.status === 'measuring') {
    const found = await ensureFile(d, id, j)
    if ('done' in found) return found.done
    const r = await beginPaid(d, id, found.job)
    if (r !== 'running') return { status: r, open: false }
    j = (await getOf(d, id)) ?? j
  }
  return pollPaid(d, id, j, by, until)
}

async function beginPaid(d: VideoDeps, id: string, j: AudioJob): Promise<'running' | 'refused' | 'failed'> {
  const first = await d.key(j.uid, { purpose: 'list', ...schemeOf(j.ask) })
  if (!first.ok) {
    await endAudio(d, id, j, { status: 'refused', reason: 'no_key', error: first.why, google: undefined })
    return 'refused'
  }
  const key = first.key
  const payment0 = paymentRecord(first)
  await patchOf(d, id, { status: 'measuring', ...(payment0 ? { payment: payment0 } : {}) })
  const reuse = j.google?.fileUri && j.google.fileName ? { name: j.google.fileName, uri: j.google.fileUri, mime: j.google.fileMime ?? j.ask.audio.mime ?? 'audio/mpeg' } : undefined
  const m = await measurePaid(d, key, { spec: j.ask.audio, model: j.model!, maxOutputTokens: j.maxOutputTokens!, ...(j.ask.prompt ? { note: j.ask.prompt } : {}) }, reuse)
  if (!m.ok) {
    // A link that cannot be read for a moment (a network error, a 5xx) is a failure the caller may ask again after; a dead link is a refusal.
    if (m.reason === 'link_unreadable' && m.retryable) {
      await endAudio(d, id, j, { status: 'failed', reason: 'link_unreadable', error: m.why, retryable: true, google: undefined })
      return 'failed'
    }
    await refusedPaid(d, id, j, key, m.reason, m.why, m.file)
    return 'refused'
  }
  await patchOf(d, id, { google: { fileName: m.file.name, fileUri: m.file.uri, fileMime: m.file.mime }, measured: m.measured })
  const est = m.measured.estimatedCostUsd
  const budget = budgetOfAudio(m.measured)
  const capUsd = j.capUsd!
  const withM = { ...j, measured: m.measured }
  if (budget > capUsd) {
    await refusedPaid(d, id, withM, key, 'over_cap', `the estimated cost of this call, ${videoMoney(est)} (${m.measured.tokens.toLocaleString('en-US')} input tokens measured by Google, plus up to ${j.maxOutputTokens!.toLocaleString('en-US')} output tokens at ${j.model}'s price), is over your cap of ${videoMoney(capUsd)}; nothing was sent to the model`, m.file)
    return 'refused'
  }
  const spent = await d.store.spentSince(j.uid, utcMonthStart(d.now()))
  if (spent + budget > VIDEO_MONTH_USD) {
    await refusedPaid(d, id, withM, key, 'month_cap', `this account's paid spend this month (UTC; video and audio together) is ${videoMoney(spent)}; adding this call's estimate of ${videoMoney(est)} would pass the monthly limit of ${videoMoney(VIDEO_MONTH_USD)}; it resets on ${resets(d.now())}; nothing was sent to the model`, m.file)
    return 'refused'
  }
  // The key again, now with the budget: a sealed entry's own daily cap (onebrowser) is checked against it.
  const paid = await d.key(j.uid, { estimateUsd: budget, ...schemeOf(j.ask) })
  if (!paid.ok) {
    await refusedPaid(d, id, withM, key, 'key_unusable', paid.why, m.file)
    return 'refused'
  }
  const payment = paymentRecord(paid)
  // 'creating' is written BEFORE the paid call; a job found in it later is never created again.
  const startedAt = d.now()
  const over = await holdBudget(d, j.uid, id, budget, startedAt)
  if (over) {
    await refusedPaid(d, id, withM, key, 'month_cap', over, m.file)
    return 'refused'
  }
  await patchOf(d, id, { status: 'creating', startedAt, ...(payment ? { payment } : {}) })
  const made = await googleCreate(paid.key, audioRequests(m.call), d.google)
  if (!made.ok) {
    await releaseBudget(d, j.uid, id, startedAt, !made.transient || made.status === 429)
    await googleDeleteFile(paid.key, m.file.name, d.google).catch(() => false)
    await endAudio(d, id, withM, { status: 'failed', error: `Google refused the call: ${made.message}`, ...(made.refusal ? { refusal: made.refusal, costUsd: 0 } : {}), retryable: !made.refusal && !!made.transient, google: undefined })
    return 'failed'
  }
  await patchOf(d, id, { status: 'running', google: { interactionId: made.value.id, fileName: m.file.name, fileUri: m.file.uri, fileMime: m.file.mime } })
  return 'running'
}

/** Poll the interaction until it ends or this invocation's time does (then `pollAt`, for the five-minute pass). */
async function pollPaid(d: VideoDeps, id: string, j: AudioJob, by: string, until: number): Promise<StepResult> {
  const interactionId = j.google?.interactionId
  if (!interactionId) {
    await endAudio(d, id, j, { status: 'failed', reason: 'internal', error: 'the job had no interaction to read' })
    return { status: 'failed', open: false }
  }
  const first = await d.key(j.uid, { purpose: 'list', ...schemeOf(j.ask) })
  if (!first.ok) {
    await endAudio(d, id, j, { status: 'failed', reason: 'no_key', error: `the key to read the answer is no longer available (${safeText(first.why, 200)}); the call may have been billed` })
    return { status: 'failed', open: false }
  }
  const key = first.key
  let bad = 0
  for (;;) {
    const got = await googleGet(key, interactionId, d.google)
    if (got.ok) {
      bad = 0
      const i = got.value
      if (i.status === 'completed' || i.status === 'incomplete') return finishPaid(d, id, j, key, i, i.status === 'incomplete')
      if (i.status === 'failed' || i.status === 'cancelled') return failPaid(d, id, j, key, i)
      if (i.status === 'requires_action' || i.status === 'requires_continuation') {
        await endAudio(d, id, j, { status: 'failed', error: `Google's interaction ended in the state ${safeText(i.status, 40)}, which an audio ask does not use` })
        return { status: 'failed', open: false }
      }
    } else if (!got.transient && got.status !== 404) {
      await endAudio(d, id, j, { status: 'failed', error: `Google refused the read of the answer: ${got.message}`, ...(got.refusal ? { refusal: got.refusal } : {}) })
      return { status: 'failed', open: false }
    } else if (got.status === 404) {
      await endAudio(d, id, j, { status: 'failed', error: 'Google no longer has the interaction (it may have been deleted); the call may have been billed' })
      return { status: 'failed', open: false }
    } else if (++bad >= 6) {
      await patchOf(d, id, { pollAt: d.now() + 60_000, lease: undefined })
      return { status: 'running', open: true }
    }
    if (d.now() + VIDEO_POLL_MS >= until) {
      await patchOf(d, id, { pollAt: d.now() + 60_000, lease: undefined })
      return { status: 'running', open: true }
    }
    await d.sleep(VIDEO_POLL_MS)
    await patchOf(d, id, { lease: { until: d.now() + VIDEO_LEASE_MS, by } })
  }
}

/** The usage, its cost, its spend row (step audio: counted with the video asks in the month): written for any call Google answered with usage. */
async function recordPaid(d: VideoDeps, id: string, j: AudioJob, usage: NonNullable<AudioJob['usage']> | undefined): Promise<{ costUsd?: number; overCap?: boolean }> {
  if (!usage) return {}
  const price = audioPriceOf(j.model!, d.now())
  // A table that has gone stale since the job began: the cost is not guessed; the row says so.
  const costUsd = price.ok ? audioCostOf(usage, price) : undefined
  const row = spendRow({
    at: d.now(),
    accountId: j.payment?.from === 'sealed' && j.payment.accountId ? j.payment.accountId : 'store',
    provider: 'google',
    model: j.model!,
    usage: { prompt: usage.inputTokens + usage.toolUseTokens, completion: usage.outputTokens + usage.thoughtTokens },
    ...(costUsd !== undefined ? { estimateUsd: costUsd } : {}),
    requestId: id,
    step: 'audio',
  })
  await d.store.addSpend(j.uid, id, row).catch((e) => d.warn('audio spend row write failed', { id, error: safeText((e as Error)?.message, 80) }))
  return { ...(costUsd !== undefined ? { costUsd, overCap: costUsd > j.capUsd! } : {}) }
}

async function tidyPaid(d: VideoDeps, key: string, j: AudioJob) {
  if (j.google?.interactionId) await googleDeleteInteraction(key, j.google.interactionId, d.google)
  if (j.google?.fileName) await googleDeleteFile(key, j.google.fileName, d.google)
}

async function finishPaid(d: VideoDeps, id: string, j: AudioJob, key: string, i: { text: string; usage?: NonNullable<AudioJob['usage']>; block?: AudioJob['refusal'] }, incomplete: boolean): Promise<StepResult> {
  const cost = await recordPaid(d, id, j, i.usage)
  await tidyPaid(d, key, j)
  if (i.block || !i.text) {
    await endAudio(d, id, j, {
      status: 'failed',
      ...(i.block ? { reason: 'refused' as const, refusal: i.block, error: `Google blocked the answer (${i.block.kind})` } : { error: 'Google answered with no text', refusal: { kind: 'other' as const, detail: 'the answer had no text' } }),
      ...(i.usage ? { usage: i.usage } : {}),
      ...(i.block && !i.usage ? { costUsd: 0 } : {}),
      ...(i.block ? { retryable: false } : {}),
      ...cost,
      google: undefined,
    })
    return { status: 'failed', open: false }
  }
  const p = segmentsOf(i.text, { startS: j.ask.audio.startS, durationSec: j.file!.durationSec })
  await endAudio(d, id, j, {
    status: 'done',
    answer: i.text,
    segments: p.segments,
    timed: p.timed,
    schemaOk: p.schemaOk,
    ...(p.schemaErrors ? { schemaErrors: p.schemaErrors } : {}),
    ...(p.schemaOk ? {} : { replyShape: replyShapeOf(i.text, AUDIO_SCHEMA) ?? 'prose', rawReply: i.text.slice(0, RAW_REPLY_MAX) }),
    seat: { surface: 'api', mode: 'interactions', model: j.model },
    ...(incomplete ? { incomplete: true as const } : {}),
    ...(i.usage ? { usage: i.usage } : {}),
    ...cost,
    google: undefined,
  })
  return { status: 'done', open: false }
}

async function failPaid(d: VideoDeps, id: string, j: AudioJob, key: string, i: { usage?: NonNullable<AudioJob['usage']>; block?: AudioJob['refusal']; errors: { code: string; message: string }[] }): Promise<StepResult> {
  const cost = await recordPaid(d, id, j, i.usage)
  await tidyPaid(d, key, j)
  const e = i.errors[0]
  await endAudio(d, id, j, {
    status: 'failed',
    error: i.block ? `Google blocked the answer (${i.block.kind})` : e ? `Google ended the call: ${e.code ? `${e.code}: ` : ''}${e.message}`.slice(0, 400) : 'Google ended the call without an answer',
    ...(i.block ? { reason: 'refused' as const, refusal: i.block, retryable: false } : {}),
    ...(i.usage ? { usage: i.usage } : {}),
    ...(i.block && !i.usage ? { costUsd: 0 } : {}),
    ...cost,
    google: undefined,
  })
  return { status: 'failed', open: false }
}

/**
 * paidOption: a job that ended `order_exhausted` with no `api` in its list says why and what the paid call would cost, from a FREE measure of the
 * same part (the default model and output allowance a channel `api` ask gets) on the account's own Google key; the Google file the measure uploads is
 * deleted. Nothing is paid or started here. Never throws past the caller's catch. The body to send again is a NEW ask (`channel: "api"`, a cap covering
 * the budget): it carries no `retryOf`, which on an audio ask means rejecting a seat's answer.
 */
async function audioPaidOptionOf(d: VideoDeps, j: AudioJob, end: Patch): Promise<AudioPaidOption | undefined> {
  const sites = [...new Set((end.passedOver ?? j.passedOver).map((p) => p.site))]
  const why = `No subscription seat transcribed it${sites.length ? ` (${sites.slice(0, 6).join(', ')} did not)` : ''}, and none is left to try.`
  const model = audioDefaultModel(d.now())
  if (!model) return { why, unavailable: `no estimate: ${(audioPriceOf('', d.now()) as { why: string }).why}` }
  const key = await d.key(j.uid, { purpose: 'list', ...schemeOf(j.ask) })
  if (!key.ok) return { why, unavailable: `no estimate: ${safeText(key.why, 200)}` }
  const m = await measurePaid(d, key.key, { spec: j.ask.audio, model, maxOutputTokens: VIDEO_OUTPUT_DEFAULT, ...(j.ask.prompt ? { note: j.ask.prompt } : {}) })
  if (m.ok || m.file) await googleDeleteFile(key.key, (m.ok ? m.file : m.file!).name, d.google).catch(() => false)
  if (!m.ok) return { why, unavailable: `no estimate: ${safeText(m.why, 300)}` }
  const budget = budgetOfAudio(m.measured)
  const spent = await d.store.spentSince(j.uid, utcMonthStart(d.now()))
  // A suggested cap: the budget (the whole output allowance included) with a fifth over, to the cent, never above the per-ask limit. The paid call checks its cap against the budget.
  const capUsd = Math.min(VIDEO_ASK_MAX_USD, Math.max(0.01, Math.ceil(budget * 1.2 * 100) / 100))
  const a = j.ask.audio
  return {
    why,
    model,
    estimatedCostUsd: m.measured.estimatedCostUsd,
    budgetUsd: budget,
    tokens: m.measured.tokens,
    month: { spentUsd: Math.round(spent * 1e6) / 1e6, limitUsd: VIDEO_MONTH_USD },
    wouldPass: { askLimit: budget <= VIDEO_ASK_MAX_USD, monthLimit: spent + budget <= VIDEO_MONTH_USD },
    ask: {
      kind: 'audio',
      audio: { url: 'the same link you sent (send a fresh one if it has expired)', ...(a.startS ? { start: a.startS } : {}), ...(a.mime ? { mime: a.mime } : {}) },
      ...(j.ask.prompt ? { prompt: j.ask.prompt } : {}),
      channel: 'api',
      spend: { capUsd },
    },
  }
}

// ---------------------------------------------------------------- reading

/** GET /v1/ask/audio/{id}: the caller's own audio job; another account's, or a job of another kind, is not found. */
export async function readAudio(d: VideoDeps, uid: string, id: string, holdSeconds = 0): Promise<Record<string, unknown>> {
  const get = async () => {
    const j = /^[A-Za-z0-9-]{1,80}$/.test(id) ? await getOf(d, id) : undefined
    if (!j || j.uid !== uid) throw new HttpsError('not-found', 'no such audio ask')
    return j
  }
  let j = await get()
  const until = d.now() + holdSeconds * 1000
  while (isOpen(j) && d.now() + 2000 <= until) {
    await d.sleep(2000)
    j = await get()
  }
  return audioView(id, j)
}

export type { AudioChannel }
