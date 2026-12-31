/**
 * §15.20 a video ask as a job: the parts that touch Firestore, the key, the spend rows and the clock.
 * The pure and Google-facing parts are in video.ts.
 *
 *   startVideo     POST /v1/ask kind video: refuse in words what can be refused without Google, answer a
 *                  measure in the same request, or write the job (`videoAsks/{id}`, admin SDK only) and 202
 *   stepVideo      one invocation's work on a job under a lease: measure, estimate, refuse over the cap,
 *                  create the background interaction ONCE, poll, finish (usage, cost, spend row, deletes)
 *   pollDue        the five-minute pass (checkLongRuns) continuing jobs a trigger could not finish in its time
 *   runVideoAsk    the Cloud Function that starts a job's first invocation
 *   videoView      the job as its caller reads it
 *
 * The key is the calling account's own `google` key (§15.20): the sealed one first when PAYMENTS_PROFILE is
 * on and the profile offers it, else the stored one, never a system key, never another payer. It is held in
 * memory for one invocation and never written to the job, a log, an event or a spend row.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { FieldValue, Timestamp, getFirestore, type Firestore } from 'firebase-admin/firestore'
import { logger } from 'firebase-functions/v2'
import { onDocumentCreated } from 'firebase-functions/v2/firestore'
import { HttpsError } from 'firebase-functions/v2/https'
import { defaultValue } from './keyring.js'
import { PAYMENTS_PROFILE, keyMissing } from './payg.js'
import { paidKeyForCall, paymentRecord, sealSecretOpt, sealSecrets, sealSecretValue, spendCollection, spendRow, type PaidKey, type PaidKeyDeps, type PaymentRecord, type SpendRow } from './paidkey.js'
import { ASK_AUDIO, ASK_VIDEO, FRONT_DOOR, VIDEO_FREE, VIDEO_SUB, VIDEO_YT, schemaCheck } from './frontdoor.js'
import { monthOf } from './paidcalls.js'
import { paidSelfOn } from './paidself.js'
import { asCatalog, isProgram, laneOfSeat, withModes } from './programseats.js'
import { defaultBucketName, storageBlobs } from './artifacts.js'
import { TERMINAL, bridgeProblem, closeRequest, enqueue, requestsOf, type SiteCatalog } from './bridgeseats.js'
import { dbReader, readCatalog, readCatalogs } from './bridgemerge.js'
import { DOWNLOAD_PENDING_MS, DOWNLOAD_WORKING_MS, YT_LANE, downloadLate, downloadOutcome, ytBody, ytObject, ytRequestId, type DownloadFailure, type YtDeps } from './videoyt.js'
import { clearOutbox } from './bridgefiles.js'
import { firestoreFreeShare, freeVideoView, stepFree, type FreeVideoJob, type FreeVideoShare } from './freevideo.js'
import { GOOGLE_AI_STUDIO_KEY } from './sources.js'
import { audioView, ffmpegDuration, type AudioJob } from './audio.js'
import { CutRefused, REPAIR_QUOTE_MAX, defaultCutter, ffmpegBin, repairBody, repairRequestId, replyShapeOf, stageVideo, webBody, heardOf, webOutcome, webPlan, webRefOf, webRequestId, windowLine, withAsked, type VideoWebDeps, type WebAnswer } from './videoweb.js'
import { FramesRefused, defaultSheeter, framesFpsOf, framesPlan, framesPrompt, repairQuestion, sheetPath, type AskRead, type FramesChannel, type FramesDeps, type FramesInfo, type FramesStep, type Sheet } from './videoframes.js'
import { providerOf, type Sub } from './subseats.js'
import { storageHost } from './askimages.js'
import {
  type VideoChannel,
  VIDEO_AGENTIC_OVERRUN,
  VIDEO_AGENTIC_OVERRUN_SEEN,
  VIDEO_ASK_MAX_USD,
  budgetOf,
  VIDEO_DEFAULT_MODEL,
  VIDEO_MONTH_USD,
  WEB_YOUTUBE_WHY,
  requestFingerprint,
  VIDEO_FRAME_TOKENS,
  VIDEO_SAW_ORDER,
  type VideoSaw,
  agenticEstimate,
  VIDEO_FETCH_MS,
  VIDEO_FILE_MAX_BYTES,
  VIDEO_GOOGLE_ACCOUNT,
  VIDEO_MIMES,
  videoMimeOf,
  VIDEO_REDIRECTS_MAX,
  costOf,
  estimate,
  googleCount,
  googleCancel,
  googleCreate,
  googleDeleteFile,
  googleDeleteInteraction,
  googleGet,
  googleUpload,
  paidFpsOf,
  priceOf,
  errorFields,
  safeText,
  videoMoney,
  videoRequests,
  type GoogleFetch,
  type GoogleFile,
  type Refusal,
  type VideoAsk,
  type VideoCall,
  type VideoSpec,
  type VideoUsage,
} from './video.js'

// ---------------------------------------------------------------- the job

export type VideoStatus = 'queued' | 'measuring' | 'creating' | 'running' | 'done' | 'refused' | 'failed'
export const VIDEO_OPEN: readonly VideoStatus[] = ['queued', 'measuring', 'creating', 'running']

/** Our own refusals' reasons (status refused: nothing was sent to the model), and `over_cap_stopped`, the one reason of a FAILED job: the call was running and was cancelled when its usage so far passed the cap. */
export type RefusedReason = 'over_cap_stopped' | 'over_cap' | 'month_cap' | 'unknown_price' | 'no_key' | 'key_unusable' | 'bad_file' | 'link_unreadable' | 'unknown_length' | 'file_refused'

/** §15.20 VIDEO_SUB: a channel of the ask's list that was passed over, and why, in words. */
export interface PassedOver {
  channel: VideoChannel
  /** §15.20 frames: which way was passed over (the file, or frames on this channel); absent on a list's own channels. */
  way?: VideoSaw
  /** §15.20 the walk: the site of the file seat passed over for a seat error, when another file seat followed it. */
  site?: string
  why: string
}

/** §15.20 the frames way's own state while it runs: what was sent, which channel is asked, and the run. Removed when the job ends. */
export interface FramesState {
  info: FramesInfo
  /** The channels to try in order (FRAMES_CHANNELS, the ones with a seat that can take sheets), and the one in use. */
  channels: FramesChannel[]
  /** §15.20 the asks to make when they are not one per channel (a plan avoided, or after a Google content refusal), parallel to `channels`. */
  steps?: FramesStep[]
  at: number
  /** The sheets in Storage, in order, while the job needs them. */
  names: string[]
  /** The ordinary ask: its conversation and turn, the channel, and whether it is the repair's. */
  run?: { cid: string; tid: string; channel: FramesChannel; repair?: true }
  /** The plan that answered (for the repair's `first`). */
  sub?: string
}

/** §15.20 2b the download's own state (see VideoJob.dl). */
export interface DownloadState {
  requestId: string
  /** `video-in/{uid}/{jobId}` in the default bucket. */
  object: string
  at: number
  answeredAt?: number
  bytes?: number
  sha256?: string
  durationSec?: number
  container?: string
  /** The object matched its answer: the file way and frames take it as a file of ours. */
  staged?: true
  /** How many times the pass asked the trigger again to stage it. */
  tries?: number
}

export interface Measured {
  tokens: number
  estimatedCostUsd: number
  inputCostUsd: number
  basis: 'count' | 'static' | 'agentic-calibrated'
  byModality?: Record<string, number>
  /** An agentic call: the static-based figure, and the minutes the calibrated one was figured on. */
  staticEstimatedCostUsd?: number
  agenticMinutes?: number
}

export interface PaidOption {
  /** One plain sentence: why the subscriptions did not answer (the seats' own words stay in `passedOver`). */
  why: string
  /** The estimate from a free measure of the same request (the model and defaults a channel `api` ask gets). */
  model?: string
  estimatedCostUsd?: number
  /** What the caps are checked against: the estimate, times VIDEO_AGENTIC_OVERRUN for an agentic ask (`overrun` says so). The suggested cap covers it. */
  budgetUsd?: number
  overrun?: number
  tokens?: number
  basis?: Measured['basis']
  /** This account's video spend this month (UTC) against the monthly limit, and whether the estimate would pass each limit. */
  month?: { spentUsd: number; limitUsd: number }
  wouldPass?: { askLimit: boolean; monthLimit: boolean }
  /** The body to send again, as a new ask: channel `api`, a suggested cap and `retryOf` this job. A file's link is a note to send the link again. */
  ask?: Record<string, unknown>
  /** No estimate could be made: the reason, in words (no key, an unknown or stale price, an unknown length, Google refused the count). */
  unavailable?: string
}

export interface VideoJob {
  uid: string
  keyId: string
  label: string
  requestId?: string
  /** §15.20 for comparing runs of the same request through other channels or models: the channel, and the fingerprint of the channel-neutral request. */
  channel: VideoChannel
  fingerprint: string
  status: VideoStatus
  createdAt: number
  /** When the paid call was sent (the create); durationMs is finishedAt minus this. */
  startedAt?: number
  finishedAt?: number
  durationMs?: number
  /** The request without the key: what was asked (a file's url is replaced by its host once it is fetched). */
  ask: Omit<VideoAsk, 'measure' | 'requestId'> & { capUsd: number }
  measured?: Measured
  google?: { interactionId?: string; fileName?: string; fileUri?: string; fileMime?: string }
  payment?: PaymentRecord
  answer?: string
  schemaOk?: boolean
  schemaErrors?: string[]
  incomplete?: boolean
  usage?: VideoUsage
  costUsd?: number
  overCap?: boolean
  reason?: RefusedReason
  error?: string
  refusal?: Refusal
  /** A failed job: false when Google refused the content (a caller must not send it again unchanged), true when the failure was transient. */
  retryable?: boolean
  /** §15.20 VIDEO_SUB, channel web: the one bridge request this job wrote (its id, site and mode). */
  web?: { requestId: string; site: string; mode: string; /** The model the request named, and why (a program with no default of its own: insteadLine), kept for the answer. */ model?: string; instead?: string }
  /** §15.20 which kind of seat the subscription leg asked: a program surface (the answer's `answeredBy` is `cli`) or a chat site (`web`). */
  surface?: 'program' | 'web'
  seat?: { surface: string; mode: string; model?: string; /** The program had no default model and was asked at its level 3 (insteadLine). */ instead?: string; level?: string; default?: true; defaultModel?: string; defaultEffort?: string; site?: string; sub?: string; tools?: unknown[]; searched?: boolean | null }
  /** §15.20 channel web: what the seat saw: `file`, the whole file we sent (cut to the window when one was asked for), or `frames`, contact sheets of it. */
  saw?: VideoSaw
  /** §15.20 saw frames: the rate actually used (frames a second), the frames and sheets sent, and whether a transcript line was inside the window (`heard`). */
  fps?: number
  frames?: number
  sheets?: number
  heard?: boolean
  dl?: DownloadState
  source?: { downloaded: true; bytes: number; sha256: string; durationSec?: number }
  /** §15.20 2b a job that waited for a download and then moved on to its next channel: when that channel's own time starts (the 45 minutes count from here, not from the ask). */
  legFrom?: number
  retryAfter?: string
  /** §15.20 saw frames: the seats the placement passed over for the ask that answered (site and reason). */
  placedPassedOver?: Array<{ site: string; reason: string }>
  /** §15.20 the ways tried so far (the file, then frames), so a list never goes back. */
  tried?: VideoSaw[]
  /** §15.20 plans skipped on the job's own account: `google` after a Google seat refused on content grounds (the other Google seats, on both ways, are not asked). Added to the ask's `avoid`. */
  vendorSkip?: Sub[]
  /** §15.20 the Google seat's content refusal that set `vendorSkip`: what the job ends with when no non-Google seat can take the contact sheets. */
  skipRefusal?: { site: string; error: string; refusal?: Refusal }
  /** §15.20 the walk: the sites the file way already tried and passed over (a seat error), in order; the next file seat is the first not in it. */
  fileSkip?: string[]
  /** §15.20 the walk: when the file way started (its first seat's request); the file way as a whole has VIDEO_FILE_WALK_MS from here while the sheets are still to come. */
  fileFrom?: number
  /** §15.20 the walk: the job went back to `queued` for the trigger to stage the next file seat (n seats passed over; `at` when; `tries` times asked again). */
  walk?: { n: number; at: number; tries?: number; /** The way the trigger is to start: absent is the next file seat, `frames` is the contact sheets (handed off with too little of the invocation left). */ next?: 'frames' }
  fr?: FramesState
  /** §15.20 channel web: the seat's own `usage` when it reported one (a program's words; a site chat reports none), shown as `usage` on the read. */
  seatUsage?: Record<string, unknown>
  cut?: unknown
  /** §15.20 channel web: the window's start in seconds (0 with no window): add it to a time in the answer to get the time in the whole video. */
  offsetSeconds?: number
  /** §15.20 channel web: request fields a subscription seat does not apply (the paid call's: fps, resolution, agentic processing), when the ask named them. */
  ignored?: string[]
  /** §15.20 VIDEO_SUB: the channels of the ask's list that were passed over, in order. */
  passedOver?: PassedOver[]
  /** §15.20 paidOption: written when the job ends with no answer on the subscriptions and `api` was not in its list (never started by us). */
  paidOption?: PaidOption
  /** §15.20 paidOption: this job is the paid retry of that earlier job (the caller's `retryOf`); and, on the earlier one, the job that retried it. */
  retryOf?: string
  retriedBy?: string
  /** §15.20 channel web: a reply that failed the caller's schema, held while the one repair request is out (it is the answer if the repair fails too). */
  repair?: { reply: string; errors: string[] }
  /** §15.20 channel web: the answer is the repair request's (the first reply did not fit the schema). */
  repaired?: boolean
  /** §15.20 channel web: when the answer fails the schema, what it looks like: `json-invalid` (JSON that does not parse or does not fit) or `prose` (no JSON at all). Final: never a fall over. */
  replyShape?: 'json-invalid' | 'prose'
  /** §15.20 channel web: when the answer fails the schema, the reply's first 2000 characters (the answer itself holds it whole). */
  rawReply?: string
  /** §15.20 channel web: `offsetSeconds` is where the clip really starts in the original (measured by ffmpeg), not the asked start. */
  offsetExact?: boolean
  lease?: { until: number; by: string }
  /** When a job a trigger could not finish is polled next (checkLongRuns' pass). */
  pollAt?: number
  expireAt?: Timestamp
}

/** How long a finished job's record is kept. */
export const VIDEO_KEEP_MS = 90 * 24 * 3600_000
/** A job still open after this long fails, saying so. */
export const VIDEO_JOB_MAX_MS = 45 * 60_000
export const VIDEO_DL_EXTRA_MS = (DOWNLOAD_PENDING_MS + DOWNLOAD_WORKING_MS)
const maxMsOf = (j: Pick<VideoJob, 'dl'>) => VIDEO_JOB_MAX_MS + (j.dl ? VIDEO_DL_EXTRA_MS : 0)
/** One invocation polls for this long (the function's timeout is 540 s). */
export const VIDEO_STEP_MS = 480_000
export const VIDEO_POLL_MS = 5_000
export const VIDEO_LEASE_MS = 120_000

const REQUEST_HASH = (keyId: string, requestId: string) => `${keyId.slice(0, 16)}-${createHash('sha256').update(requestId).digest('hex').slice(0, 24)}`

// ---------------------------------------------------------------- the store

export interface VideoStore {
  get(id: string): Promise<VideoJob | undefined>
  /** Writes the job unless one with this id exists: 'exists' then. */
  create(id: string, job: VideoJob): Promise<'created' | 'exists'>
  patch(id: string, patch: Partial<VideoJob>): Promise<void>
  /**
   * §15.20 2b the patch AND one marker document `videoAsks/{id}/stage/{name}`, created in the same transaction: the stage trigger
   * (runVideoStage) fires on the marker, once per download answered (or asked again), not on every write of the job. A store without
   * it (a test's) only patches.
   */
  stage?(id: string, patch: Partial<VideoJob>, name: string): Promise<void>
  /** Takes the lease when the job is open and its lease is free or lapsed; the job as it was read, else undefined. */
  lease(id: string, by: string, now: number): Promise<VideoJob | undefined>
  /** The open jobs a pass should look at. */
  open(limit: number): Promise<Array<{ id: string; job: VideoJob }>>
  /** The account's paid-call spend since `sinceMs` (its `spend` rows with step video, and, §15.21, step audio: one monthly limit). */
  spentSince(uid: string, sinceMs: number): Promise<number>
  addSpend(uid: string, id: string, row: SpendRow): Promise<void>
  /**
   * §15.30 sets a paid call's budget aside in the month before it is sent (`askMonths/{uid}_{YYYY-MM}` `held`), in ONE transaction with the check: the spend rows plus what other open calls
   * hold. `release` lets it go when the call's cost is known or it was never sent; a call that may have been billed without a cost stays held. Absent (a test's store): no hold.
   */
  hold?(uid: string, id: string, usd: number, limitUsd: number, now: number): Promise<{ ok: boolean; spentUsd: number }>
  release?(uid: string, id: string, heldAt: number): Promise<void>
}

const FIELD_DELETE = FieldValue.delete()

export function firestoreVideoStore(db: Firestore): VideoStore {
  const ref = (id: string) => db.doc(`videoAsks/${id}`)
  return {
    get: async (id) => (await ref(id).get()).data() as VideoJob | undefined,
    create: async (id, job) =>
      db.runTransaction(async (tx) => {
        if ((await tx.get(ref(id))).exists) return 'exists' as const
        tx.set(ref(id), job)
        return 'created' as const
      }),
    patch: async (id, patch) => {
      await ref(id).update(Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, v === undefined ? FIELD_DELETE : v])))
    },
    stage: async (id, patch, name) => {
      const fields = Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, v === undefined ? FIELD_DELETE : v]))
      await db.runTransaction(async (tx) => {
        tx.update(ref(id), fields)
        // `expireAt` so a TTL policy on the `stage` collection group can clear it, as the job's own is.
        tx.set(ref(id).collection('stage').doc(name), { at: Timestamp.now(), expireAt: Timestamp.fromMillis(Date.now() + VIDEO_KEEP_MS) })
      })
    },
    lease: async (id, by, now) =>
      db.runTransaction(async (tx) => {
        const snap = await tx.get(ref(id))
        const j = snap.data() as VideoJob | undefined
        if (!j || !VIDEO_OPEN.includes(j.status)) return undefined
        if (j.lease && j.lease.until > now && j.lease.by !== by) return undefined
        tx.update(ref(id), { lease: { until: now + VIDEO_LEASE_MS, by } })
        return j
      }),
    open: async (limit) => {
      const s = await db.collection('videoAsks').where('status', 'in', [...VIDEO_OPEN]).limit(limit).get()
      return s.docs.map((d) => ({ id: d.id, job: d.data() as VideoJob }))
    },
    spentSince: async (uid, sinceMs) => {
      const s = await db.collection(spendCollection(uid)).where('at', '>=', Timestamp.fromMillis(sinceMs)).get()
      return s.docs.reduce((n, d) => {
        const x = d.data() as Partial<SpendRow>
        // One monthly limit for the paid calls of both kinds: an audio ask's spend rows (step audio) count with the video asks'.
        return n + ((x.step === 'video' || x.step === 'audio') && typeof x.costUsd === 'number' ? x.costUsd : 0)
      }, 0)
    },
    addSpend: async (uid, id, row) => {
      await db.doc(`${spendCollection(uid)}/${id}`).set(row)
    },
    hold: (uid, id, usd, limitUsd, now) =>
      db.runTransaction(async (tx) => {
        const doc = db.doc(`askMonths/${uid}_${monthOf(now)}`)
        const [cur, rows] = await Promise.all([tx.get(doc), tx.get(db.collection(spendCollection(uid)).where('at', '>=', Timestamp.fromMillis(utcMonthStart(now))))])
        const held = Object.entries((cur.get('held') as Record<string, unknown> | undefined) ?? {}).reduce((n, [k, v]) => n + (k !== id && typeof v === 'number' ? v : 0), 0)
        const spentUsd = held + rows.docs.reduce((n, r) => n + (['video', 'audio'].includes(r.get('step') as string) && typeof r.get('costUsd') === 'number' ? (r.get('costUsd') as number) : 0), 0)
        if (spentUsd + usd > limitUsd) return { ok: false, spentUsd }
        tx.set(doc, { uid, held: { [id]: usd }, updatedAt: Timestamp.fromMillis(now) }, { merge: true })
        return { ok: true, spentUsd }
      }),
    release: async (uid, id, heldAt) => void (await db.doc(`askMonths/${uid}_${monthOf(heldAt)}`).set({ uid, held: { [id]: FIELD_DELETE } }, { merge: true })),
  }
}

// ---------------------------------------------------------------- what a run needs

export interface VideoDeps {
  store: VideoStore
  /** Google's API (the key goes in the headers of what this is called with). */
  google: GoogleFetch
  /** A caller's Google Cloud Storage object. */
  source: (url: string, init: { redirect: 'manual'; signal: AbortSignal }) => Promise<Response>
  /** The account's key for one Google call: see resolveKey. */
  key: (uid: string, o: { estimateUsd?: number; purpose?: 'call' | 'list'; scheme?: boolean }) => Promise<PaidKey>
  now: () => number
  sleep: (ms: number) => Promise<void>
  warn: (message: string, data: Record<string, unknown>) => void
  /** §15.20 VIDEO_SUB: the web leg's world (the bridge's catalogs, outbox and queue); absent: `web` is not taken. */
  web?: VideoWebDeps
  /** §15.20 VIDEO_SUB as this run reads it (tests pass their own). */
  sub?: boolean
  /** §15.20 2b VIDEO_YT as this run reads it (tests pass their own). */
  yt?: boolean
  /** §15.31 the free way's key and daily share, and VIDEO_FREE as this run reads it (tests pass their own). */
  free?: FreeVideoShare
  freeOn?: boolean
  /** §15.21 the audio ask's part reader: the length of the audio at a link, in seconds, or undefined (ffmpeg in production; a test passes its own). */
  audio?: { duration(url: string): Promise<number | undefined> }
  /** §15.21 ASK_AUDIO (and the front door) as this run reads it (tests pass their own). */
  audioOn?: boolean
}

export async function webProblem(db: Firestore, uid: string, site: string, now = Date.now()): Promise<string | undefined> {
  const cat = asCatalog(await readCatalog(dbReader(db), uid, site, now), site)
  return bridgeProblem(db, uid, false, now, [site], undefined, isProgram(cat) ? new Map([[site, cat?.label]]) : new Map())
}

/** The web leg on the real Firestore and Storage: the bridge's own functions, unchanged. */
export function firestoreWeb(db: Firestore): VideoWebDeps {
  return {
    catalogs: async (uid) => (await readCatalogs(dbReader(db), uid)).map((x) => asCatalog(x.data, x.id)).filter((x): x is SiteCatalog => !!x),
    problem: (uid, site) => webProblem(db, uid, site),
    blobs: storageBlobs(),
    enqueue: (uid, rid, body, turn, lane) => enqueue(db, uid, rid, body, turn, Date.now(), lane),
    request: async (uid, rid) => (await requestsOf(db, uid).doc(rid).get()).data(),
    close: (uid, rid, why) => closeRequest(db, requestsOf(db, uid).doc(rid), 'cancelled', why),
    cut: defaultCutter,
    frames: firestoreFrames(db),
    yt: firestoreYt(db),
  }
}

/**
 * §15.20 2b the download on Google Cloud Storage and the queue: the session is opened with the Functions' own credentials (the
 * Admin SDK's createResumableUpload: `X-Upload-Content-Type: video/mp4`, no length), the object is read as a stream for its
 * hash, and the file way reads it through a Firebase download token set on the object (no signing, no IAM change). The request
 * is written with route `video` in the download lane.
 */
export function firestoreYt(db: Firestore, bucket = defaultBucketName()): YtDeps {
  const file = async (path: string) => (await import('firebase-admin/storage')).getStorage().bucket(bucket).file(path)
  return {
    session: async (path) => (await (await file(path)).createResumableUpload({ metadata: { contentType: 'video/mp4' } }))[0],
    stat: async (path) => {
      const f = await file(path)
      if (!(await f.exists())[0]) return undefined
      return { size: Number((await f.getMetadata())[0].size) || 0 }
    },
    sha256: async (path) => {
      const h = createHash('sha256')
      for await (const c of (await file(path)).createReadStream({ validation: false })) h.update(c as Buffer)
      return h.digest('hex')
    },
    url: async (path) => {
      const f = await file(path)
      const meta = (await f.getMetadata())[0].metadata as Record<string, unknown> | undefined
      let token = String(meta?.firebaseStorageDownloadTokens ?? '').split(',')[0]
      if (!token) {
        token = randomUUID()
        await f.setMetadata({ metadata: { firebaseStorageDownloadTokens: token } })
      }
      return `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodeURIComponent(path)}?alt=media&token=${token}`
    },
    remove: async (path) => void (await (await file(path)).delete({ ignoreNotFound: true })),
    enqueue: (uid, rid, body, turn) => enqueue(db, uid, rid, body, turn, Date.now(), YT_LANE, 'video'),
  }
}

/**
 * §15.20 the frames way on the real front door: the ordinary ask (startAsk, claimed by requestId through frontStart so a step that
 * restarts finds its run), read as the simple ask reads a run (simpleView), stopped with stopTurn. api.ts is loaded when first
 * used (it imports this module). The sheets are checked against the front door's own image limits (count, size) first, as links
 * fetched for an ask are; urgency is interactive, so a seat that is out comes back at once and the leg moves on.
 */
export function firestoreFrames(db: Firestore): FramesDeps {
  return {
    sheeter: defaultSheeter({ bin: () => ffmpegBin() }),
    ask: async (who, a) => {
      const [api, runs, keys, acting, front, imgs] = await Promise.all([import('./api.js'), import('./run.js'), import('./apikeys.js'), import('./acting.js'), import('./frontdoor.js'), import('./askimages.js')])
      const images = a.images ?? []
      const fetched = images.map((s) => ({ n: s.n, mime: s.mime, size: s.bytes.length, sha256: createHash('sha256').update(s.bytes).digest('hex'), name: `sheet-${s.n}.jpg`, bytes: s.bytes }))
      if (fetched.length > imgs.IMAGES_MAX || fetched.some((x) => x.size > imgs.IMAGE_BYTES_MAX) || fetched.reduce((n, x) => n + x.size, 0) > imgs.IMAGES_TOTAL_MAX) throw new HttpsError('invalid-argument', 'the contact sheets are over the images an ask takes')
      const caller = { uid: who.uid, id: who.keyId, label: who.label, dailyLimit: 0, usedToday: 0, acting: [], actingLimit: 0, actingUsedToday: 0 }
      const ask = { prompt: a.prompt, panel: 1, channel: a.channel, urgency: 'interactive' as const, requestId: a.requestId, ...(a.outputSchema ? { outputSchema: a.outputSchema } : {}), ...(a.first ? { first: a.first as never } : {}) }
      const deps = { startTurn: runs.startTurn, keyRun: keys.withKeyRun, acting: acting.API_ACTING, keyActing: keys.withKeyActing }
      const r = await api.frontStart(db, caller, ask, (x) => api.startAsk(db, caller, x, deps, () => {}, { fetched, noteOut: true, ...(a.subs ? { only: a.subs } : {}), ...(a.avoid?.length ? { avoid: a.avoid } : {}), ...(a.backup ? { backup: true as const } : {}) }), front.FRONT_DOOR, () => {})
      if ('held' in r) throw new HttpsError('unavailable', 'the ask was held, which a video ask does not use')
      return r.run
    },
    read: async (uid, cid, tid) => {
      const [api, simple] = await Promise.all([import('./api.js'), import('./simpleask.js')])
      const v = simple.simpleView(await api.readRun(db, uid, cid, tid, true))
      const s = v.seats[0]
      return { finished: v.finished, status: v.status, ...(v.answer ? { answer: v.answer } : {}), errors: v.errors, ...(s ? { seat: { ...(s.sub ? { sub: s.sub } : {}), ...(s.site ? { site: s.site } : {}), ...(s.harness ? { harness: s.harness } : {}), ...(s.surface ? { surface: s.surface } : {}), ...(s.model ? { model: s.model } : {}), ...(s.instead ? { instead: s.instead } : {}), fellBack: s.fellBack, ...(s.by === 'default' ? { default: true as const } : {}), ...(s.passedOver ? { passedOver: s.passedOver } : {}) } } : {}) }
    },
    stop: async (uid, cid, tid) => {
      const runs = await import('./run.js')
      await runs.stopTurn(uid, cid, tid)
    },
  }
}

/**
 * The account's key: its own stored `google` key, or while PAYMENTS_PROFILE is on and the profile offers one,
 * the sealed copy first (paidKeyForCall, §16.2 B3: the offered entry's daily cap is checked against the
 * estimate; the stored key serves only when opening the sealed one fails, and says so). No key: refused in
 * words. There is no system key to fall to.
 */
/** §15.22 slice 3: a general ask asks for the key the operator's scheme names (paidkey.ts `scheme`); an old-field ask does not. */
export const schemeOf = (a: { general?: unknown }): { scheme?: true } => (a.general ? { scheme: true } : {})

export function keyFromAccount(db: Firestore, payments: boolean = PAYMENTS_PROFILE, more: Partial<PaidKeyDeps> = {}): VideoDeps['key'] {
  return async (uid, o) => {
    const secrets = (await db.doc(`users/${uid}/private/secrets`).get()).data()
    const stored = defaultValue(secrets?.google)
    if (payments) return paidKeyForCall({ db, secret: sealSecretValue, ...more }, { uid, provider: 'google', stored, label: 'Google AI key (a Gemini API key)', accountId: VIDEO_GOOGLE_ACCOUNT, ...(o.estimateUsd !== undefined ? { estimateUsd: o.estimateUsd } : {}), ...(o.purpose ? { purpose: o.purpose } : {}), ...(o.scheme ? { scheme: true } : {}) })
    return stored ? { ok: true, key: stored, from: 'store' } : { ok: false, why: keyMissing('google', 'Google AI key (a Gemini API key)') }
  }
}

export function videoDeps(db: Firestore, o: Partial<VideoDeps> = {}): VideoDeps {
  return {
    store: firestoreVideoStore(db),
    web: firestoreWeb(db),
    free: firestoreFreeShare(db),
    freeOn: VIDEO_FREE,
    audio: { duration: async (url) => ((bin) => (bin ? ffmpegDuration({ bin })(url) : undefined))(await ffmpegBin()) },
    google: (url, init) => fetch(url, init as RequestInit),
    source: (url, init) => fetch(url, init),
    key: keyFromAccount(db),
    now: Date.now,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    warn: (m, d) => logger.warn(m, d),
    ...o,
  }
}

export const utcDayStart = (ms: number) => Date.UTC(new Date(ms).getUTCFullYear(), new Date(ms).getUTCMonth(), new Date(ms).getUTCDate())
/** The first instant of the UTC calendar month `ms` is in, and of the next (when the monthly limit resets). */
export const utcMonthStart = (ms: number) => Date.UTC(new Date(ms).getUTCFullYear(), new Date(ms).getUTCMonth(), 1)
export const utcNextMonthStart = (ms: number) => Date.UTC(new Date(ms).getUTCFullYear(), new Date(ms).getUTCMonth() + 1, 1)
export const resets = (ms: number) => `${new Date(utcNextMonthStart(ms)).toISOString().slice(0, 10)} 00:00 UTC`

// ---------------------------------------------------------------- the file route

export class FileRefused extends Error {}

/**
 * §15.20 the caller's link could not be read at all (not the file: the link): the fetch failed, the link answered an error status,
 * or it redirected in a loop. A kind of FileRefused so a caller that does not know it still reads it as a file problem, but the
 * jobs end on it at once (no next way, no next channel, no paid option: each would fetch the same link). `retryable` is true for a
 * network error, a 5xx, a 408 or a 429 (asking again may work), false for the rest (the link is dead or not allowed: sign a fresh one).
 */
export class LinkUnreadable extends FileRefused {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message)
  }
}

/** A caller's file link followed to the object: its response (not read), the link it ended at, its length and its type. */
export interface SourceFile {
  res: Response
  /** The link the object answered at (every hop already checked to be a Google Cloud Storage host). */
  url: string
  size: number
  mime: (typeof VIDEO_MIMES)[number]
}

/**
 * The caller's file, found: https and Google Cloud Storage hosts only at every hop, at most VIDEO_REDIRECTS_MAX hops,
 * a type from the list, a length known and within VIDEO_FILE_MAX_BYTES. The body is the response's stream, never read
 * here. Never logs or returns the url in a message.
 */
export async function fetchSource(d: Pick<VideoDeps, 'source'>, spec: VideoSpec): Promise<SourceFile> {
  const signal = AbortSignal.timeout(VIDEO_FETCH_MS)
  let url = spec.url
  let res: Response | undefined
  for (let hop = 0; hop <= VIDEO_REDIRECTS_MAX; hop++) {
    let u: URL
    try {
      u = new URL(url)
    } catch {
      throw new FileRefused('the video file link is not a link')
    }
    if (u.protocol !== 'https:' || !storageHost(u.hostname.toLowerCase())) throw new FileRefused(`the video file was sent to ${u.hostname.slice(0, 60)}, which is not a Google Cloud Storage host`)
    try {
      res = await d.source(url, { redirect: 'manual', signal })
    } catch (e) {
      throw new LinkUnreadable(`the link could not be fetched (${safeText((e as Error)?.name, 40) || 'a network error'}); it may have expired, or the network failed: ask again, or sign a fresh link`, true)
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      url = new URL(res.headers.get('location')!, url).toString()
      res = undefined
      continue
    }
    break
  }
  if (!res) throw new LinkUnreadable('the link redirected too many times: sign a fresh link', false)
  if (!res.ok) {
    const transient = res.status >= 500 || res.status === 408 || res.status === 429
    const gone = res.status === 401 || res.status === 403 || res.status === 404 || res.status === 410
    throw new LinkUnreadable(`the link answered ${res.status}${gone ? ': it may have expired; sign a fresh one' : transient ? ': the storage service had trouble; ask again' : ': sign a fresh link'}`, transient)
  }
  if (!res.body) throw new FileRefused('the video file link answered without a body')
  const size = Number(res.headers.get('content-length'))
  if (!Number.isFinite(size) || size <= 0) throw new FileRefused('the video file answered without a length')
  if (size > VIDEO_FILE_MAX_BYTES) throw new FileRefused(`the video file is over ${Math.round(VIDEO_FILE_MAX_BYTES / 1024 / 1024)} MB`)
  const stated = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
  const mime = spec.mime ?? videoMimeOf(stated)
  if (!mime) throw new FileRefused(`the video file is ${stated ? `of type ${stated.slice(0, 40)}` : 'of no stated type'}; send mime, one of ${VIDEO_MIMES.join(', ')}`)
  return { res, url, size, mime: mime as SourceFile['mime'] }
}

/** The caller's file, streamed to Google's Files API (fetchSource's checks first). Never logs or returns the url. */
export async function uploadSourceFile(d: VideoDeps, key: string, spec: VideoSpec): Promise<GoogleFile> {
  const src = await fetchSource(d, spec)
  const up = await googleUpload(key, { body: src.res.body!, size: src.size, mime: src.mime, name: 'video' }, d.google, { sleep: d.sleep, now: d.now })
  if (!up.ok) throw new FileRefused(`Google refused the video file: ${up.message}`)
  return up.value
}

// ---------------------------------------------------------------- measure

type MeasureOut = { ok: true; measured: Measured; call: VideoCall; file?: GoogleFile; price: { inUsd: number; outUsd: number } } | { ok: false; reason: RefusedReason; why: string; file?: GoogleFile; retryable?: boolean }

const callOf = (ask: Pick<VideoAsk, 'prompt' | 'video' | 'model' | 'maxOutputTokens' | 'outputSchema' | 'general'>, file?: GoogleFile): VideoCall => ({
  uri: file ? file.uri : ask.video.url,
  ...(file ? { mime: file.mime } : {}),
  ...(ask.video.startS !== undefined ? { startS: ask.video.startS } : {}),
  ...(ask.video.endS !== undefined ? { endS: ask.video.endS } : {}),
  ...(paidFpsOf(ask) !== undefined ? { fps: paidFpsOf(ask) } : {}),
  resolution: ask.video.resolution,
  processing: ask.video.processing,
  model: ask.model,
  prompt: ask.prompt,
  maxOutputTokens: ask.maxOutputTokens,
  ...(ask.outputSchema ? { outputSchema: ask.outputSchema } : {}),
})

/**
 * countTokens on the request's video part (a file uploaded first), and the worst-case cost. Free: no spend
 * row. `reuse`: a file a retried step already uploaded.
 */
export async function measureVideo(d: VideoDeps, key: string, ask: Pick<VideoAsk, 'prompt' | 'video' | 'model' | 'maxOutputTokens' | 'outputSchema'>, reuse?: GoogleFile): Promise<MeasureOut> {
  const price = priceOf(ask.model, d.now())
  if (!price.ok) return { ok: false, reason: 'unknown_price', why: price.why }
  let file = reuse
  if (ask.video.source === 'file' && !file) {
    try {
      file = await uploadSourceFile(d, key, ask.video)
    } catch (e) {
      if (e instanceof LinkUnreadable) return { ok: false, reason: 'link_unreadable', why: e.message, retryable: e.retryable }
      if (e instanceof FileRefused) return { ok: false, reason: 'bad_file', why: e.message }
      throw e
    }
  }
  const call = callOf(ask, file)
  const counted = await googleCount(key, videoRequests(call), d.google)
  if (!counted.ok) return { ok: false, reason: 'key_unusable', why: `Google refused the measurement: ${counted.message}`, ...(file ? { file } : {}) }
  const est = estimate(counted.value.tokens, ask.maxOutputTokens, price)
  const byModality = Object.keys(counted.value.byModality).length ? { byModality: counted.value.byModality as Record<string, number> } : {}
  if (ask.video.processing !== 'agentic') return { ok: true, price, call, ...(file ? { file } : {}), measured: { tokens: counted.value.tokens, ...est, basis: 'count', ...byModality } }
  // Agentic: the static count is a lower bound, so the estimate is the larger of it and the calibrated one, over the window's minutes.
  const v = ask.video
  const frame = VIDEO_FRAME_TOKENS[v.resolution]
  const length = counted.value.byModality.video ? counted.value.byModality.video / frame : undefined
  let seconds: number | undefined
  if (v.endS !== undefined) seconds = v.endS - (v.startS ?? 0)
  else if (length !== undefined) seconds = length - (v.startS ?? 0)
  if (seconds === undefined || seconds <= 0) return { ok: false, reason: 'unknown_length', why: `the length of the video is not known (Google's count gave no video tokens), so an agentic call, whose cost grows with the window it looks at, cannot be estimated; give start and end, the window you ask about`, ...(file ? { file } : {}) }
  if (length !== undefined && v.endS === undefined) seconds = Math.min(seconds, length)
  const minutes = Math.round((seconds / 60) * 1e6) / 1e6
  const calibrated = agenticEstimate(minutes)
  const larger = calibrated > est.estimatedCostUsd
  return { ok: true, price, call, ...(file ? { file } : {}), measured: { tokens: counted.value.tokens, ...est, estimatedCostUsd: larger ? calibrated : est.estimatedCostUsd, basis: larger ? 'agentic-calibrated' : 'static', staticEstimatedCostUsd: est.estimatedCostUsd, agenticMinutes: minutes, ...byModality } }
}

// ---------------------------------------------------------------- the start (the API's part)

/**
 * §15.20 whether the web channel can take this ask now: by the file (a site that watches files, window within its length) or, when the
 * ask accepts it, by frames (a site or program that takes images); in words when neither. `waits`: only a bridge that is away.
 */
async function startPlan(d: VideoDeps, uid: string, ask: Pick<VideoAsk, 'video' | 'accept' | 'programsOnly' | 'avoid'>): Promise<{ ok: true } | { ok: false; why: string; waits?: true }> {
  if (!(d.sub ?? VIDEO_SUB) || !d.web) return { ok: false, why: 'video on a subscription is not switched on' }
  if (ask.video.source === 'youtube' && !ytOn(d)) return { ok: false, why: WEB_YOUTUBE_WHY }
  const accept = (ask.accept ?? ['file']).filter((x) => x === 'file' || d.web!.frames)
  const why: string[] = []
  let waits = false
  if (accept.includes('file')) {
    const p = await webPlan(d.web, uid, ask.video, { programsOnly: !!ask.programsOnly, ...(ask.avoid?.length ? { avoid: ask.avoid } : {}) })
    if (p.ok) return { ok: true }
    why.push(`file: ${p.why}`)
    if ('waits' in p && p.waits) waits = true
  }
  if (accept.includes('frames') && d.web.frames) {
    const p = await framesPlan(d.web, uid, { programsOnly: !!ask.programsOnly, ...(ask.avoid?.length ? { avoid: ask.avoid } : {}) })
    if (p.ok) return { ok: true }
    why.push(`frames: ${p.why}`)
    if ('waits' in p && p.waits) waits = true
  }
  // One way only (the file): its own words, as before.
  return { ok: false, why: why.length === 1 && accept[0] === 'file' ? why[0]!.replace(/^file: /, '') : why.join('; ') || 'frames are not available on this server', ...(waits ? { waits: true as const } : {}) }
}

export interface VideoWho {
  uid: string
  id: string
  label: string
}

export type Started = { measure: Record<string, unknown> } | { job: { id: string; job: VideoJob }; again?: true }

const refuse = (why: string, code: 'invalid-argument' | 'failed-precondition' | 'resource-exhausted' = 'invalid-argument') => new HttpsError(code, why)

/**
 * POST /v1/ask with kind video, after the ask has been read (videoAskOf). Refused in words before any job
 * or call: an unknown or stale price, no key, today's video spend already at the limit. A measure is
 * answered here. A real ask writes the job (a requestId already seen within the job's life is that job)
 * and returns; `runVideoAsk` starts it.
 */
export async function startVideo(d: VideoDeps, who: VideoWho, ask: VideoAsk): Promise<Started> {
  // §15.20 VIDEO_SUB: a list's first channel, `web`, is taken when the bridge can take this file now; else it is passed over, in words, to the next (a `web`-only ask is refused with the words).
  let channel: VideoChannel = ask.channel
  const passedOver: PassedOver[] = []
  if (channel === 'web') {
    const plan = await startPlan(d, who.uid, ask)
    // `urgency: batch` (the default for `web`): a bridge that is only away is waited for (the job's trigger holds it, VIDEO_HOLD_MS); interactive passes over at once.
    if (!plan.ok && !('waits' in plan && plan.waits && ask.urgency === 'batch')) {
      const next = ask.channels[ask.channels.indexOf('web') + 1]
      if (!next) throw refuse(`${plan.why}; nothing was sent`, 'failed-precondition')
      passedOver.push({ channel: 'web', why: plan.why })
      channel = next
    }
  }
  // The paid call is in the list (and so needs its price, key and cap) whether or not it is reached.
  const paid = ask.channels.includes('api')
  const price = priceOf(ask.model, d.now())
  if (paid && !price.ok) throw refuse(price.why)
  const key = paid ? await d.key(who.uid, { purpose: 'list', ...schemeOf(ask) }) : undefined
  if (key && !key.ok) throw refuse(key.why, 'failed-precondition')
  if (ask.measure) {
    if (!price.ok || !key?.ok) throw refuse('measure prices the paid call (api)')
    const m = await measureVideo(d, key.key, ask)
    if (m.file) void googleDeleteFile(key.key, m.file.name, d.google)
    if (!m.ok) throw refuse(m.why, m.reason === 'bad_file' || (m.reason === 'link_unreadable' && !m.retryable) || m.reason === 'unknown_price' || m.reason === 'unknown_length' ? 'invalid-argument' : 'failed-precondition')
    return {
      measure: {
        kind: 'video',
        measure: true,
        model: ask.model,
        tokens: m.measured.tokens,
        ...(m.measured.byModality ? { tokensByModality: m.measured.byModality } : {}),
        estimatedCostUsd: m.measured.estimatedCostUsd,
        // What the cap and the monthly limit are checked against: the estimate, times VIDEO_AGENTIC_OVERRUN for an agentic ask. Send spend.capUsd at or above it.
        budgetUsd: budgetOf(ask.video.processing, m.measured.estimatedCostUsd),
        ...(ask.video.processing === 'agentic' ? { overrun: VIDEO_AGENTIC_OVERRUN } : {}),
        inputCostUsd: m.measured.inputCostUsd,
        maxOutputTokens: ask.maxOutputTokens,
        basis: m.measured.basis,
        ...(m.measured.staticEstimatedCostUsd !== undefined ? { staticEstimatedCostUsd: m.measured.staticEstimatedCostUsd, agenticMinutes: m.measured.agenticMinutes } : {}),
        price: { inputPerMTokUsd: price.inUsd, outputPerMTokUsd: price.outUsd, source: 'https://ai.google.dev/gemini-api/docs/pricing', read: '2026-12-15' },
      },
    }
  }
  // The month's limit is the paid call's: a subscription seat costs nothing per ask (it is checked again if the list moves on to api).
  const spent = channel === 'api' ? await d.store.spentSince(who.uid, utcMonthStart(d.now())) : 0
  if (spent >= VIDEO_MONTH_USD) throw refuse(`this month's video spend on this account (${videoMoney(spent)}) has reached the monthly limit of ${videoMoney(VIDEO_MONTH_USD)} (UTC calendar month); it resets on ${resets(d.now())}`, 'resource-exhausted')
  // §15.20 paidOption: the paid retry of a job that ended on the subscriptions. The first job must be the caller's, ended with no answer, and carry the offer.
  let first: VideoJob | undefined
  let id = ask.requestId ? REQUEST_HASH(who.id, ask.requestId) : randomBytes(12).toString('hex')
  if (ask.retryOf) {
    first = await d.store.get(ask.retryOf)
    if (!first || first.uid !== who.uid || (first as unknown as { kind?: string }).kind === 'audio') throw refuse('retryOf is not a video ask of yours')
    if (first.status !== 'failed' && first.status !== 'refused') throw refuse(`retryOf is a video ask that is ${done(first) ? first.status : 'not finished'}: only one that ended with no answer, and carries a paidOption, can be retried on the paid route`, 'failed-precondition')
    if (!first.paidOption) throw refuse('retryOf is a video ask with no paidOption: it was not a subscription ask that ended with no answer', 'failed-precondition')
    if (!ask.requestId) id = `rt-${ask.retryOf}`.slice(0, 80)
    if (first.retriedBy && first.retriedBy !== id) throw refuse('retryOf is a video ask that was already retried', 'failed-precondition')
  }
  const now = d.now()
  const { measure: _m, requestId: _r, retryOf: _t, ...rest } = ask
  const job: VideoJob = {
    uid: who.uid,
    keyId: who.id,
    label: who.label,
    ...(ask.requestId ? { requestId: ask.requestId } : {}),
    ...(ask.retryOf ? { retryOf: ask.retryOf } : {}),
    channel,
    fingerprint: requestFingerprint(ask),
    status: 'queued',
    createdAt: now,
    ask: { ...rest, capUsd: ask.capUsd ?? 0 },
    ...(passedOver.length ? { passedOver } : {}),
    ...(channel === 'web' ? ignoredOf(ask.video) : {}),
    expireAt: Timestamp.fromMillis(now + VIDEO_KEEP_MS),
  }
  const made = await d.store.create(id, job)
  if (made === 'exists') {
    const prior = await d.store.get(id)
    if (prior && prior.uid === who.uid) return { job: { id, job: prior }, again: true }
    throw refuse('that requestId is already in use', 'failed-precondition')
  }
  if (first) await d.store.patch(ask.retryOf!, { retriedBy: id })
  return { job: { id, job } }
}

// ---------------------------------------------------------------- one invocation's work

const ytOn = (d: Pick<VideoDeps, 'yt' | 'sub' | 'web'>): boolean => (d.yt ?? VIDEO_YT) && (d.sub ?? VIDEO_SUB) && !!d.web?.yt
const done = (j: VideoJob): boolean => !VIDEO_OPEN.includes(j.status)

/** Keep only what is not the caller's link once it has been used: the url of a file is reduced to its host. */
const hostOnly = (a: VideoJob['ask']): VideoJob['ask'] => (a.video.source === 'file' ? { ...a, video: { ...a.video, url: `https://${safeText(new URL(a.video.url).hostname, 80)}/…` } } : a)

/** §15.30 holds a paid call's budget in the month just before it is sent; undefined: it may go. */
export async function holdBudget(d: VideoDeps, uid: string, id: string, usd: number, now: number): Promise<string | undefined> {
  if (!paidSelfOn() || !d.store.hold) return undefined
  const h = await d.store.hold(uid, id, usd, VIDEO_MONTH_USD, now)
  return h.ok ? undefined : `this account's paid spend this month (UTC; video and audio together) is ${videoMoney(h.spentUsd)}, counting calls still running; this call's ${videoMoney(usd)} would pass the monthly limit of ${videoMoney(VIDEO_MONTH_USD)}; nothing was sent`
}
/** The other end: only a call that was sent (`startedAt`) holds anything, and it is let go when its cost is known. */
export async function releaseBudget(d: VideoDeps, uid: string, id: string, heldAt: number | undefined, costKnown: boolean): Promise<void> {
  if (!paidSelfOn() || !d.store.release || heldAt === undefined || !costKnown) return
  await d.store.release(uid, id, heldAt).catch((e) => d.warn('month hold not released', { id, ...errorFields(e) }))
}

async function endJob(d: VideoDeps, id: string, j: VideoJob, patch: Partial<VideoJob>) {
  const now = d.now()
  // §15.20 frames: the sheets kept for the next channel's ask are not needed any more.
  const fr = j.fr ?? (await d.store.get(id))?.fr
  if (fr) {
    await dropSheets(d, { fr })
    patch = { ...patch, fr: undefined }
  }
  // §15.20 2b the downloaded video is not kept; a job that downloaded keeps the caller's own YouTube link as it was asked (j.ask may hold the file view of it).
  const dl = j.dl ?? (await d.store.get(id))?.dl
  if (dl) {
    await dropDownload(d, { dl })
    patch = { ...patch, dl: undefined }
  }
  const asked = dl ? (await d.store.get(id))?.ask : undefined
  // §15.20 paidOption: a subscription job that ends with no answer says why and what the paid route would cost (never started).
  if ((patch.status === 'failed' || patch.status === 'refused') && !patch.paidOption) {
    const paidOption = await paidOptionOf(d, id, { ...j, ask: asked ?? j.ask }, patch).catch((e) => {
      d.warn('video paid option failed', { id, ...errorFields(e) })
      return undefined
    })
    if (paidOption) patch = { ...patch, paidOption }
  }
  // The call's own time, from the create (a refused job sent nothing, so has none).
  const startedAt = j.startedAt ?? (await d.store.get(id))?.startedAt
  await d.store.patch(id, { ...patch, ask: asked ?? hostOnly(j.ask), finishedAt: now, ...(startedAt !== undefined ? { durationMs: Math.max(0, now - startedAt) } : {}), lease: undefined, pollAt: undefined })
  await releaseBudget(d, j.uid, id, startedAt, patch.costUsd !== undefined)
}

/** §15.20 the paid call's own request fields, when the ask named them: a subscription seat watches the file as the site does and applies none. */
const ignoredOf = (v: VideoSpec): { ignored?: string[] } => {
  const names = [v.fps !== undefined ? 'video.fps' : '', v.processing === 'agentic' ? 'video.processing' : '', v.resolution !== 'low' ? 'video.resolution' : ''].filter(Boolean)
  return names.length ? { ignored: names } : {}
}

/** The seats and ways a job tried, as a short phrase: "the file way's 2 seats (a, b) and the contact sheets". The seat open when the job ended is not in passedOver yet, so it is added. */
function passedWords(j: Pick<VideoJob, 'passedOver' | 'web' | 'saw' | 'tried'>): string {
  const list = j.passedOver ?? []
  const file = [...new Set([...list.filter((x) => x.way === 'file' || (!x.way && x.site)).map((x) => x.site), ...(j.web && j.saw !== 'frames' ? [j.web.site] : [])].filter(Boolean))] as string[]
  const frames = j.saw === 'frames' || list.some((x) => x.way === 'frames') || (j.tried ?? []).includes('frames')
  const parts = [file.length ? `${file.length === 1 ? "the file way's seat" : `the file way's ${file.length} seats`} (${file.slice(0, 6).join(', ')})` : '', frames ? 'the contact sheets' : ''].filter(Boolean)
  return parts.join(' and ')
}

/**
 * §15.20 paidOption. A job on the subscriptions that ended without an answer, whose list had no `api`: why, in one sentence, and what the
 * paid route would cost, from a FREE measure of the same request (the model and defaults a channel `api` ask gets) on the account's Google
 * key; the Google file the measure uploads is deleted. Nothing is paid or started here. Left out when the paid route would refuse the same
 * input (a file that cannot be read before anything was sent). Never throws past the caller's catch.
 */
async function paidOptionOf(d: VideoDeps, id: string, j: VideoJob, end: Partial<VideoJob>): Promise<PaidOption | undefined> {
  if (j.channel !== 'web' || (j.ask.channels ?? [j.channel]).includes('api')) return undefined
  const v = j.ask.video
  if ((end.reason === 'bad_file' || end.reason === 'link_unreadable') && v.source === 'file') return undefined
  const refusal = end.refusal && end.refusal.kind !== 'seat_error' ? end.refusal : undefined
  const tried = passedWords(j)
  const why = refusal
    ? `${j.seat?.site ? `The subscription seat ${j.seat.site}` : 'A subscription seat'} refused the video on content grounds (${refusal.kind}); the paid route is Google's own model and may judge it differently, and it costs money.`
    : tried
      ? `No subscription seat answered: ${tried} did not, and none is left to try.`
      : `No subscription seat answered: ${safeText(end.error ?? j.error ?? 'the ask ended with no answer', 200)}.`
  const model = j.ask.model
  const price = priceOf(model, d.now())
  if (!price.ok) return { why, unavailable: price.why }
  const key = await d.key(j.uid, { purpose: 'list', ...schemeOf(j.ask) })
  if (!key.ok) return { why, unavailable: `no estimate: ${safeText(key.why, 200)}` }
  const m = await measureVideo(d, key.key, j.ask)
  if (m.file) await googleDeleteFile(key.key, m.file.name, d.google).catch(() => false)
  if (!m.ok) return { why, unavailable: `no estimate: ${safeText(m.why, 300)}` }
  const est = m.measured.estimatedCostUsd
  const budget = budgetOf(j.ask.video.processing, est)
  const spent = await d.store.spentSince(j.uid, utcMonthStart(d.now()))
  // A suggested cap: the budget (the estimate, times VIDEO_AGENTIC_OVERRUN when agentic, or the whole output allowance for a static call) with a fifth over, to the cent, never above the per-ask limit.
  // The paid call checks its cap against the budget, so a cap under it would be refused over_cap.
  const capUsd = Math.min(VIDEO_ASK_MAX_USD, Math.max(0.01, Math.ceil(budget * 1.2 * 100) / 100))
  const body: Record<string, unknown> = {
    kind: 'video',
    prompt: j.ask.prompt,
    video: {
      url: v.source === 'file' ? 'the same link you sent (send a fresh one if it has expired)' : v.url,
      ...(v.startS !== undefined ? { start: v.startS } : {}),
      ...(v.endS !== undefined ? { end: v.endS } : {}),
      ...(v.fps !== undefined ? { fps: v.fps } : {}),
      ...(v.resolution !== 'low' ? { resolution: v.resolution } : {}),
      ...(v.processing !== 'static' ? { processing: v.processing } : {}),
      ...(model !== VIDEO_DEFAULT_MODEL ? { model } : {}),
    },
    channel: 'api',
    spend: { capUsd },
    ...(j.ask.outputSchema ? { outputSchema: JSON.parse(j.ask.outputSchema) as unknown } : {}),
    maxOutputTokens: j.ask.maxOutputTokens,
    retryOf: id,
  }
  return {
    why,
    model,
    estimatedCostUsd: est,
    budgetUsd: budget,
    ...(j.ask.video.processing === 'agentic' ? { overrun: VIDEO_AGENTIC_OVERRUN } : {}),
    tokens: m.measured.tokens,
    basis: m.measured.basis,
    month: { spentUsd: Math.round(spent * 1e6) / 1e6, limitUsd: VIDEO_MONTH_USD },
    wouldPass: { askLimit: budget <= VIDEO_ASK_MAX_USD, monthLimit: spent + budget <= VIDEO_MONTH_USD },
    ask: body,
  }
}

/** A refusal of ours: in words, nothing sent to the model. */
async function refused(d: VideoDeps, id: string, j: VideoJob, reason: RefusedReason, error: string, cleanup?: { key: string; file?: string }) {
  if (cleanup?.file) await googleDeleteFile(cleanup.key, cleanup.file, d.google)
  await endJob(d, id, j, { status: 'refused', reason, error, google: undefined })
}

export interface StepResult {
  status: VideoStatus | 'skipped'
  /** True when the job is still open and a later pass should poll it. */
  open: boolean
}

/**
 * One invocation's work on a job (the trigger's, or the pass's). Takes the lease; a job another invocation
 * holds, or one already finished, is skipped. Never throws: what goes wrong ends the job in words.
 */
export async function stepVideo(d: VideoDeps, id: string, o: { budgetMs?: number; by?: string; canStage?: boolean } = {}): Promise<StepResult> {
  const by = o.by ?? randomBytes(6).toString('hex')
  const started = d.now()
  let j = await d.store.lease(id, by, started)
  if (!j) return { status: 'skipped', open: false }
  // §15.31 a free YouTube job likewise: freevideo.ts's steps.
  if ((j as unknown as { kind?: string }).kind === 'freevideo') return stepFree(d, id, j, o)
  // §15.21 an audio job is a `videoAsks` document of its own kind: the lease, the trigger and this pass are shared, the steps are audiojob.ts's.
  if ((j as unknown as { kind?: string }).kind === 'audio') return (await import('./audiojob.js')).stepAudio(d, id, j, by, o, started)
  try {
    if (started - (j.legFrom ?? j.createdAt) > maxMsOf(j)) {
      const said = `the video ask was open for more than ${Math.round(maxMsOf(j) / 60_000)} minutes and was stopped`
      if (j.channel === 'web' && j.web) await d.web?.close(j.uid, j.web.requestId, said).catch(() => {})
      if (j.dl && !j.dl.answeredAt) await d.web?.close(j.uid, j.dl.requestId, said).catch(() => {})
      if (j.fr?.run) await d.web?.frames?.stop?.(j.uid, j.fr.run.cid, j.fr.run.tid).catch(() => {})
      await endJob(d, id, j, { status: 'failed', error: said, ...(j.channel === 'web' ? { retryable: true } : {}) })
      return { status: 'failed', open: false }
    }
    if (j.channel === 'web') return await stepWeb(d, id, j, by, started, o)
    if (j.status === 'creating') {
      // The paid create may have happened and not been recorded: never repeated.
      await endJob(d, id, j, { status: 'failed', error: 'the start was interrupted after the call may have been sent; nothing was retried, so as not to charge twice. Check Google AI Studio for it, or ask again' })
      return { status: 'failed', open: false }
    }
    const first = await d.key(j.uid, { purpose: 'list', ...schemeOf(j.ask) })
    if (!first.ok) {
      await refused(d, id, j, 'no_key', first.why)
      return { status: 'refused', open: false }
    }
    const payment = paymentRecord(first)
    if (payment) await d.store.patch(id, { payment })
    if (j.status === 'queued' || j.status === 'measuring') {
      const r = await begin(d, id, j, first.key)
      if (r !== 'running') return { status: r, open: false }
      j = (await d.store.get(id)) ?? j
    }
    return await poll(d, id, j, first.key, started + (o.budgetMs ?? VIDEO_STEP_MS), by)
  } catch (e) {
    d.warn('video job step failed', { id, ...errorFields(e) })
    await endJob(d, id, j, { status: 'failed', error: 'something went wrong on our side while running the video ask' }).catch(() => {})
    return { status: 'failed', open: false }
  }
}

// ---------------------------------------------------------------- the web leg (§15.20, VIDEO_SUB)

/** How often a waiting web job reads its request, and how long a job may sit unstaged before the pass gives up on its trigger. */
export const VIDEO_WEB_POLL_MS = 5_000
export const VIDEO_STAGE_STALE_MS = 10 * 60_000
/**
 * §15.20 the walk's time. The job has VIDEO_JOB_MAX_MS (45 minutes) in all, and the sheets (the way after the file) need their share, so while
 * the sheets are still to come the file way, ALL its seats together, has 25 minutes from its first request: a seat's own request is open 900 s
 * at most, so one seat uses at most 15 of them, and a seat that is started later has what is left (never more than its 900 s), closed by us when
 * the 25 minutes end (a `deadline` seat error, passed over in words). A seat is started only with 5 minutes or more left. With no sheets to come
 * (the ask accepts only the file) there is no such reserve: the job's 45 minutes are the limit. The 20 minutes after the file way are the sheets'.
 */
export const VIDEO_FILE_WALK_MS = 25 * 60_000
export const VIDEO_FILE_SEAT_MIN_MS = 5 * 60_000
/**
 * §15.20 the sheets are staged (the video read and decoded, the sheets made and uploaded, the ask started) by the invocation that is
 * running when the file way ends; with less than this left of its poll budget (480 s of the function's 540) they are handed to a fresh
 * trigger instead (the job `queued` with a stage marker), never started on a clock the function would end in the middle of.
 */
export const VIDEO_FRAMES_START_MS = 120_000
/** The end of this invocation's poll (absolute ms): `until` when a settle knows it, else the invocation's start plus its budget. */
const untilOf = (d: VideoDeps, o: { budgetMs?: number }, until?: number): number => until ?? d.now() + (o.budgetMs ?? VIDEO_STEP_MS)
/** `urgency: batch` on a web leg: how long one invocation waits for a bridge that is only away, and how often it looks. */
/** How much of a reply that failed the schema is kept as `rawReply`. */
export const RAW_REPLY_MAX = 2000
export const VIDEO_HOLD_MS = 150_000
/**
 * The function's own limit (runVideoAsk, 540 s). The wait counts from the START of the invocation and stops at VIDEO_HOLD_MS,
 * so what is left (540 - 150 = 390 s) holds the worst case of staging: the probe (at most 60 s), the cut (CUT_MS, 240 s) and the
 * stream of what it wrote to the outbox; a whole file streams with no cut. (A bridge still away after that moves the list on, or
 * ends the job "nothing was sent": the five-minute pass cannot stage.)
 */
export const VIDEO_TRIGGER_MS = 540_000
export const VIDEO_HOLD_POLL_MS = 30_000

const keepPassed = (j: VideoJob) => ({ ...(j.passedOver ? { passedOver: j.passedOver } : {}) })

/** The channel after `web` in the ask's list, or undefined when web was the last. */
const afterWeb = (j: VideoJob): VideoChannel | undefined => {
  const list = j.ask.channels ?? [j.channel]
  return list[list.indexOf('web') + 1]
}

/** The ways this job's subscription seat may still be given the video, in VIDEO_SAW_ORDER (a job with no `accept` takes the file only). */
export const waysLeft = (j: Pick<VideoJob, 'ask' | 'tried'>, o: { frames: boolean }): VideoSaw[] =>
  VIDEO_SAW_ORDER.filter((x) => (j.ask.accept ?? ['file']).includes(x) && !(j.tried ?? []).includes(x) && (x !== 'frames' || (o.frames && j.ask.video.source === 'file')))

/** §15.20 the plans neither way may use: the ask's `avoid`, and `google` once a Google seat refused on content grounds. */
export const avoidOf = (j: Pick<VideoJob, 'ask' | 'vendorSkip'>): Sub[] => [...new Set([...(j.ask.avoid ?? []), ...(j.vendorSkip ?? [])])]

/** §15.20 2b the downloaded video, removed from Storage (the job no longer needs it). */
async function dropDownload(d: VideoDeps, j: Pick<VideoJob, 'dl'>) {
  if (j.dl && d.web?.yt) await d.web.yt.remove(j.dl.object).catch(() => {})
}

/** The sheets of a job, removed from Storage (it no longer needs them). */
async function dropSheets(d: VideoDeps, j: Pick<VideoJob, 'fr'>) {
  if (j.fr?.names.length && d.web) await Promise.all(j.fr.names.map((n) => d.web!.blobs.remove(n).catch(() => {})))
}

/**
 * The web leg gave up (a file it cannot take, a site error): the list goes on to its next channel, with the reason said in
 * `passedOver`, or, when `web` was the only one left, the job ends with `end`. Only reached before a paid call is made, and
 * the paid channel was named in the list with its cap (videoAskOf), so nothing paid is ever started that was not asked for.
 */
async function leaveWeb(d: VideoDeps, id: string, j: VideoJob, by: string, o: { budgetMs?: number; canStage?: boolean }, why: string, end: Partial<VideoJob>): Promise<StepResult> {
  const next = afterWeb(j)
  if (!next) {
    await endJob(d, id, j, { ...end, ...keepPassed(j) })
    return { status: (end.status ?? 'failed') as VideoStatus, open: false }
  }
  const passedOver = [...(j.passedOver ?? []), { channel: 'web' as VideoChannel, ...(j.saw === 'frames' ? { way: 'frames' as VideoSaw } : {}), why }]
  await dropSheets(d, j)
  await dropDownload(d, j)
  if (j.dl && !j.dl.answeredAt) await d.web?.close(j.uid, j.dl.requestId, 'the video ask moved on without the download').catch(() => {})
  await d.store.patch(id, { channel: next, status: 'queued', passedOver, ...(j.dl ? { legFrom: d.now() } : {}), dl: undefined, source: undefined, retryAfter: undefined, web: undefined, seat: undefined, seatUsage: undefined, saw: undefined, surface: undefined, cut: undefined, offsetSeconds: undefined, offsetExact: undefined, ignored: undefined, startedAt: undefined, fr: undefined, tried: undefined, fileSkip: undefined, fileFrom: undefined, walk: undefined, fps: undefined, frames: undefined, sheets: undefined, heard: undefined, placedPassedOver: undefined, repair: undefined, vendorSkip: undefined, skipRefusal: undefined })
  return stepVideo(d, id, { ...o, by })
}

/**
 * §15.20 the caller's link could not be read (LinkUnreadable): the job ends at once, whatever way or channel it was on. Every other way and
 * channel would fetch the same link, and the paid route needs it too, so none is tried and no paid option is made. A dead link is refused
 * (`retryable: false`: send a fresh one); a transient fault (a network error, a 5xx) is failed with `retryable: true`. `reason` is `link_unreadable`.
 */
async function linkEnd(d: VideoDeps, id: string, j: VideoJob, e: LinkUnreadable): Promise<StepResult> {
  const end: Partial<VideoJob> = { status: e.retryable ? 'failed' : 'refused', reason: 'link_unreadable', error: `${e.message}; nothing was sent`, retryable: e.retryable, ...keepPassed(j) }
  await endJob(d, id, j, end)
  return { status: end.status as VideoStatus, open: false }
}

/**
 * A way (the file, or frames) did not work: the next way the ask accepts is tried (VIDEO_SAW_ORDER: the file seat, then frames),
 * with the reason in `passedOver`; with none left, the list's next channel (leaveWeb). Staging sheets reads and decodes the video,
 * so only the trigger does it: the five-minute pass (`canStage` false) says so and moves on.
 */
async function nextWay(d: VideoDeps, id: string, j: VideoJob, w: VideoWebDeps, by: string, o: { budgetMs?: number; canStage?: boolean }, started: number, way: VideoSaw, why: string, end: Partial<VideoJob>): Promise<StepResult> {
  const tried = [...(j.tried ?? []), way]
  const left = waysLeft({ ask: j.ask, tried }, { frames: !!w.frames })
  if (!left.includes('frames')) return leaveWeb(d, id, { ...j, tried }, by, o, why, end)
  const passedOver = [...(j.passedOver ?? []), { channel: 'web' as VideoChannel, way, why }]
  if (o.canStage === false) return leaveWeb(d, id, { ...j, tried, passedOver }, by, o, `frames: contact sheets are made only when the ask starts, not from the background pass`, end)
  // Too little of this invocation is left to stage the sheets: the job goes back to `queued` with a marker the stage trigger fires on (as the walk's
  // next file seat does from the pass), and a fresh invocation, with its whole budget, makes them.
  // (A budget under that is a caller that wants only the start, and is not handed off.)
  const budget = o.budgetMs ?? VIDEO_STEP_MS
  if (budget >= VIDEO_FRAMES_START_MS && started + budget - d.now() < VIDEO_FRAMES_START_MS) {
    await stageWrite(d, id, { tried, passedOver, web: undefined, repair: undefined, status: 'queued', walk: { n: 0, at: d.now(), next: 'frames' }, lease: undefined }, 'frames1')
    return { status: 'running', open: true }
  }
  await d.store.patch(id, { tried, passedOver, web: undefined })
  const fresh = await withFile(w, (await d.store.get(id)) ?? { ...j, tried, passedOver })
  const r = await beginFrames(d, id, fresh, w, by, o, started)
  if ('done' in r) return r.done
  await d.store.patch(id, { pollAt: d.now() + VIDEO_WEB_POLL_MS })
  // The sheets' poll runs to the END of the invocation that began, not a fresh budget from now.
  return pollWeb(d, id, await withFile(w, (await d.store.get(id)) ?? fresh), w, started + (o.budgetMs ?? VIDEO_STEP_MS), by, o)
}

async function stepWeb(d: VideoDeps, id: string, j: VideoJob, by: string, started: number, o: { budgetMs?: number; canStage?: boolean }): Promise<StepResult> {
  const w = d.web
  if (!(d.sub ?? VIDEO_SUB) || !w) {
    await endJob(d, id, j, { status: 'failed', error: 'video on a subscription is not switched on' })
    return { status: 'failed', open: false }
  }
  j = await withFile(w, j)
  if (j.status === 'queued' || j.status === 'measuring') {
    // Staging (the download, the cut, the sheets) is the trigger's work (it has the memory for it); the five-minute pass only gives up on a trigger that died.
    if (o.canStage === false) {
      // §15.20 2b a download that was answered waits for the trigger that stages it: its time counts from the answer.
      if (started - Math.max(j.dl?.answeredAt ?? j.createdAt, j.walk?.at ?? 0) > VIDEO_STAGE_STALE_MS) {
        // §15.20 the walk: the next file seat waits for the trigger too; asked again twice, then the job ends (the seats passed over are in `passedOver`).
        if (j.walk && !j.dl?.answeredAt) {
          if ((j.walk.tries ?? 0) < 2) {
            const tries = (j.walk.tries ?? 0) + 1
            await stageWrite(d, id, { walk: { ...j.walk, tries, at: started }, lease: undefined }, `${j.walk.next === 'frames' ? 'frames' : 'walk'}${j.walk.next === 'frames' ? 1 : j.walk.n}r${tries}`)
            return { status: 'running', open: true }
          }
          await endJob(d, id, j, { status: 'failed', error: `${j.walk.next === 'frames' ? 'the contact sheets were not started' : 'the next file seat was not started'}: the start was interrupted; the seats passed over are in passedOver, so ask again`, retryable: true, ...keepPassed(j) })
          return { status: 'failed', open: false }
        }
        // The file is ours, in the bucket: the trigger is asked again (the answer's time moves, the change fires it) twice before the job gives up.
        if (j.dl?.answeredAt && (j.dl.tries ?? 0) < 2) {
          await stageWrite(d, id, { dl: { ...j.dl, tries: (j.dl.tries ?? 0) + 1, answeredAt: started }, lease: undefined }, `go${(j.dl.tries ?? 0) + 1}`)
          return { status: 'running', open: true }
        }
        await endJob(d, id, j, { status: 'failed', error: 'the start was interrupted before the video was sent to the seat; nothing was sent, so ask again', retryable: true })
        return { status: 'failed', open: false }
      }
      // The pass lets go of the job, so the trigger a marker just fired is not skipped for a lease the pass holds.
      await d.store.patch(id, { lease: undefined })
      return { status: 'running', open: true }
    }
    const r = await beginWeb(d, id, j, w, by, o, started)
    if ('done' in r) return r.done
    j = await withFile(w, (await d.store.get(id)) ?? j)
  }
  return pollWeb(d, id, j, w, started + (o.budgetMs ?? VIDEO_STEP_MS), by, o)
}

/** Waits for a bridge that is only away (urgency batch), up to VIDEO_HOLD_MS from the start of this invocation; the last plan is returned. */
async function holdWhile<P extends { ok: boolean; waits?: true }>(d: VideoDeps, id: string, j: VideoJob, by: string, started: number, plan: () => Promise<P>, first: P): Promise<{ plan: P; waited: string }> {
  let cur = first
  const heldFrom = d.now()
  while (!cur.ok && cur.waits && j.ask.urgency === 'batch' && d.now() - started + VIDEO_HOLD_POLL_MS <= VIDEO_HOLD_MS) {
    await d.sleep(VIDEO_HOLD_POLL_MS)
    await d.store.patch(id, { lease: { until: d.now() + VIDEO_LEASE_MS, by } })
    cur = await plan()
  }
  return { plan: cur, waited: d.now() > heldFrom ? ` (waited ${Math.round((d.now() - heldFrom) / 1000)} s for it)` : '' }
}

/** queued → the first way the ask accepts (the file, else frames): its request written; or the job's end, or the list's next channel. */
async function beginWeb(d: VideoDeps, id: string, j: VideoJob, w: VideoWebDeps, by: string, o: { budgetMs?: number; canStage?: boolean }, started: number): Promise<{ done: StepResult } | { running: true }> {
  await d.store.patch(id, { status: 'measuring' })
  const rid = webRequestId(id, j.fileSkip?.length ?? 0)
  // A step that died after it wrote the request finds it again (the id is the job's): nothing is staged or written twice.
  // (A request of the file way already tried is that way's, closed: never read as the one to wait for.)
  const had = (j.tried ?? []).includes('file') ? undefined : await w.request(j.uid, rid)
  if (had) {
    const b = (had.body ?? {}) as { site?: unknown; mode?: unknown }
    await d.store.patch(id, { status: 'running', web: { requestId: rid, site: String(b.site ?? ''), mode: String(b.mode ?? '') } })
    return { running: true }
  }
  // Frames already started (the step died after its ask began): the ask is read, not started again.
  if (j.fr?.run) {
    await d.store.patch(id, { status: 'running' })
    return { running: true }
  }
  if (j.ask.video.source === 'youtube') {
    if (!ytOn(d)) return { done: await leaveWeb(d, id, j, by, o, WEB_YOUTUBE_WHY, { status: 'failed', error: `${WEB_YOUTUBE_WHY}; nothing was sent`, retryable: false }) }
    if (!j.dl?.answeredAt) return { done: await beginDownload(d, id, j, w, by, o, started) }
    const s = j.dl.staged ? { job: await withFile(w, j) } : await stageDownload(d, id, j, w, by, o)
    if ('done' in s) return s
    j = s.job
  }
  const ways = waysLeft(j, { frames: !!w.frames })
  if (!ways.length) return { done: await leaveWeb(d, id, j, by, o, 'the ask accepts no way left to give a subscription seat the video', { status: 'failed', error: 'no way is left to give a subscription seat the video; nothing was sent', retryable: false }) }
  if (ways[0] === 'frames') return beginFrames(d, id, j, w, by, o, started)
  return beginFile(d, id, j, w, by, o, started)
}

/** The file way: the file (cut to its window) in the outbox and the one request written. */
async function beginFile(d: VideoDeps, id: string, j: VideoJob, w: VideoWebDeps, by: string, o: { budgetMs?: number; canStage?: boolean }, started: number): Promise<{ done: StepResult } | { running: true }> {
  const rid = webRequestId(id, j.fileSkip?.length ?? 0)
  const planOf = () => webPlan(w, j.uid, j.ask.video, { programsOnly: !!j.ask.programsOnly, ...(j.fileSkip?.length ? { skip: j.fileSkip } : {}), ...(avoidOf(j).length ? { avoid: avoidOf(j) } : {}) })
  const held = await holdWhile(d, id, j, by, started, planOf, await planOf())
  const plan = held.plan
  if (!plan.ok) {
    const why = `${plan.why}${held.waited}`
    return { done: await nextWay(d, id, j, w, by, o, started, 'file', why, { status: 'failed', error: `${why}; nothing was sent`, retryable: true }) }
  }
  let staged
  try {
    staged = await stageVideo(d, w, { uid: j.uid, rid, spec: j.ask.video, seat: plan.seat })
  } catch (e) {
    if (e instanceof LinkUnreadable) return { done: await linkEnd(d, id, j, e) }
    if (e instanceof FileRefused || e instanceof CutRefused) return { done: await nextWay(d, id, j, w, by, o, started, 'file', e.message, { status: 'refused', reason: 'bad_file', error: e.message }) }
    throw e
  }
  await d.store.patch(id, { lease: { until: d.now() + VIDEO_LEASE_MS, by } })
  const body = webBody(j.ask, plan.seat, plan.cat, staged.file, staged.startS)
  const heard = heardOf(j.ask.video, plan.seat, staged.startS)
  const now = d.now()
  // The seats the plan passed over on its way to this one (a program the bridge could not take, a mode it is refusing, a window too long) are in passedOver, in words.
  const seen = new Set((j.passedOver ?? []).map((x) => `${x.channel}|${x.way ?? ''}|${x.why}`))
  const planned = plan.passed.map((x): PassedOver => ({ channel: x.program ? 'cli' : 'web', way: 'file', why: safeText(x.why, 300) })).filter((x) => !seen.has(`${x.channel}|${x.way}|${x.why}`))
  await d.store.patch(id, { ...(planned.length ? { passedOver: [...(j.passedOver ?? []), ...planned] } : {}), ...(j.fileFrom === undefined ? { fileFrom: now } : {}), walk: undefined, web: webRefOf(rid, plan.seat), saw: 'file', surface: plan.seat.program ? 'program' : 'web', heard, offsetSeconds: staged.startS ?? j.ask.video.startS ?? 0, ...(staged.startS !== undefined ? { offsetExact: true } : {}), startedAt: now })
  // §14.11 a program seat's request queues in its own lane (its catalog `parallel`), a web site's in the one web slot.
  await w.enqueue(j.uid, rid, body, { cid: '', tid: id, eventId: '', peerId: 'video' }, laneOfSeat(plan.seat.site, plan.cat))
  await d.store.patch(id, { status: 'running' })
  return { running: true }
}

// ---------------------------------------------------------------- a YouTube link on a subscription (§15.20 2b, VIDEO_YT)

/** §15.20 2b the job's patch and the stage trigger's marker in one write (a store with no marker, a test's, only patches). */
const stageWrite = (d: VideoDeps, id: string, patch: Partial<VideoJob>, name: string) => (d.store.stage ? d.store.stage(id, patch, name) : d.store.patch(id, patch))

/** The job as a video file of ours (the downloaded object, at a link made now and never stored) once it is staged; else as it is. In memory only. */
const withFile = async (w: VideoWebDeps, j: VideoJob): Promise<VideoJob> =>
  j.dl?.staged && w.yt ? { ...j, ask: { ...j.ask, video: { ...j.ask.video, source: 'file', url: await w.yt.url(j.dl.object), mime: j.dl.container === 'webm' ? 'video/webm' : 'video/mp4' } } } : j

async function failDownload(d: VideoDeps, id: string, j: VideoJob, by: string, o: { budgetMs?: number; canStage?: boolean }, f: DownloadFailure): Promise<StepResult> {
  const why = `the YouTube download: ${f.error}`
  const end: Partial<VideoJob> =
    f.status === 'refused'
      ? { status: 'refused', reason: 'bad_file', error: f.error }
      : { status: 'failed', error: `${f.error}; nothing was sent`, retryable: f.retryable ?? true, refusal: { kind: 'seat_error', detail: safeText(f.error, 300) }, ...(f.retryAfter ? { retryAfter: f.retryAfter } : {}) }
  return leaveWeb(d, id, j, by, o, why, end)
}

async function beginDownload(d: VideoDeps, id: string, j: VideoJob, w: VideoWebDeps, by: string, o: { budgetMs?: number; canStage?: boolean }, started: number): Promise<StepResult> {
  const yt = w.yt!
  const rid = ytRequestId(id)
  const object = ytObject(j.uid, id)
  const had = await w.request(j.uid, rid)
  if (!had) {
    const held = await holdWhile(d, id, j, by, started, () => startPlan(d, j.uid, j.ask), await startPlan(d, j.uid, j.ask))
    if (!held.plan.ok) {
      const why = `${held.plan.why}${held.waited}`
      return leaveWeb(d, id, j, by, o, why, { status: 'failed', error: `${why}; nothing was sent`, retryable: true })
    }
    let uri: string
    try {
      uri = await yt.session(object)
    } catch (e) {
      d.warn('video download session failed', { id, error: safeText((e as Error)?.name, 60) })
      return leaveWeb(d, id, j, by, o, 'a place to put the downloaded video could not be opened on our side', { status: 'failed', error: 'a place to put the downloaded video could not be opened on our side; nothing was sent', retryable: true })
    }
    await d.store.patch(id, { dl: { requestId: rid, object, at: d.now() }, lease: { until: d.now() + VIDEO_LEASE_MS, by } })
    await yt.enqueue(j.uid, rid, ytBody(j.ask.video, uri), { cid: '', tid: id, eventId: '', peerId: 'video' })
  } else if (!j.dl) await d.store.patch(id, { dl: { requestId: rid, object, at: d.now() } })
  await d.store.patch(id, { status: 'running', startedAt: j.startedAt ?? d.now(), pollAt: d.now() + VIDEO_HOLD_POLL_MS })
  return pollDownload(d, id, (await d.store.get(id)) ?? j, w, by, o)
}

async function pollDownload(d: VideoDeps, id: string, j: VideoJob, w: VideoWebDeps, by: string, o: { budgetMs?: number; canStage?: boolean }): Promise<StepResult> {
  const dl = j.dl!
  const rec = await w.request(j.uid, dl.requestId)
  if (!rec) return failDownload(d, id, j, by, o, { status: 'failed', error: 'the bridge no longer has the download request', retryable: true })
  const out = downloadOutcome(rec, d.now())
  if (out.state === 'waiting') {
    // Still waiting too long (not claimed in 60 minutes, or working over 60 from the claim): cancelled, and the job goes on or ends, retryable.
    const late = downloadLate(rec, dl.at, d.now())
    if (late) {
      await w.close(j.uid, dl.requestId, late).catch(() => {})
      return failDownload(d, id, j, by, o, { status: 'failed', error: late, retryable: true })
    }
    await d.store.patch(id, { pollAt: d.now() + VIDEO_HOLD_POLL_MS, lease: undefined })
    return { status: 'running', open: true }
  }
  if (out.state === 'failed') return failDownload(d, id, j, by, o, out)
  const answeredAt = d.now()
  await stageWrite(d, id, { status: 'queued', dl: { ...dl, answeredAt, bytes: out.video.bytes, sha256: out.video.sha256, ...(out.video.durationSec !== undefined ? { durationSec: out.video.durationSec } : {}), ...(out.video.container ? { container: out.video.container } : {}) }, pollAt: undefined, lease: undefined }, 'go')
  return { status: 'running', open: true }
}

async function stageDownload(d: VideoDeps, id: string, j: VideoJob, w: VideoWebDeps, by: string, o: { budgetMs?: number; canStage?: boolean }): Promise<{ done: StepResult } | { job: VideoJob }> {
  const yt = w.yt!
  const dl = j.dl!
  let why: string | undefined
  const st = await yt.stat(dl.object)
  if (!st) why = 'the downloaded video is not in our storage (the upload did not arrive)'
  else if (st.size !== dl.bytes) why = `the downloaded video in our storage is ${st.size} bytes; your bridge said it uploaded ${dl.bytes}`
  else if ((await yt.sha256(dl.object)) !== dl.sha256) why = 'the downloaded video in our storage does not match the hash your bridge gave'
  if (why) {
    return { done: await leaveWeb(d, id, j, by, o, why, { status: 'failed', error: `${why}; nothing was sent`, retryable: true }) }
  }
  const staged: DownloadState = { ...dl, staged: true }
  await d.store.patch(id, { dl: staged, source: { downloaded: true, bytes: dl.bytes!, sha256: dl.sha256!, ...(dl.durationSec !== undefined ? { durationSec: dl.durationSec } : {}) }, lease: { until: d.now() + VIDEO_LEASE_MS, by } })
  return { job: await withFile(w, { ...j, dl: staged }) }
}

// ---------------------------------------------------------------- the frames way (§15.20, VIDEO_SUB, accept frames)

const whoOf = (j: VideoJob) => ({ uid: j.uid, keyId: j.keyId, label: j.label })
const surfaceChannel = (s: 'program' | 'web' | undefined): VideoChannel => (s === 'program' ? 'cli' : 'web')
const surfaceOf = (c: VideoChannel): 'program' | 'web' => (c === 'cli' ? 'program' : 'web')

/**
 * The frames way: a bridge that takes images now (waited for, as the file's, under urgency batch), the file found (the same checks
 * and hosts), contact sheets made from it (ffmpeg reads the window; @napi-rs/canvas tiles it; each tile carries its absolute
 * time), kept in Storage for the next channel's ask, and one ordinary front-door ask with the sheets started on the first channel.
 */
async function beginFrames(d: VideoDeps, id: string, j: VideoJob, w: VideoWebDeps, by: string, o: { budgetMs?: number; canStage?: boolean }, started: number): Promise<{ done: StepResult } | { running: true }> {
  const f = w.frames
  // §15.20 after a Google content refusal the job ends on that refusal when no non-Google seat can take the sheets (its error says both).
  const fail = async (why: string, end: Partial<VideoJob>) => ({ done: await nextWay(d, id, j, w, by, o, started, 'frames', why, j.skipRefusal ? skipEnd(j.skipRefusal, why) : end) })
  if (!f) return fail('contact sheets are not available on this server', { status: 'failed', error: 'contact sheets are not available on this server; nothing was sent', retryable: false })
  const avoid = avoidOf(j)
  const planOf = () => framesPlan(w, j.uid, { programsOnly: !!j.ask.programsOnly, ...(avoid.length ? { avoid } : {}), ...(j.vendorSkip?.includes('google') ? { afterGoogleRefusal: true } : {}) })
  const held = await holdWhile(d, id, j, by, started, planOf, await planOf())
  const plan = held.plan
  if (!plan.ok) {
    const why = `frames: ${plan.why}${held.waited}`
    return fail(why, { status: 'failed', error: `${why}; nothing was sent`, retryable: true })
  }
  // The seats the ask avoids are named in passedOver, once.
  const seen = new Set((j.passedOver ?? []).map((x) => `${x.way ?? ''}|${x.why}`))
  const avoidedWords = plan.avoided.map((x) => safeText(x, 300)).filter((x) => !seen.has(`frames|${x}`))
  if (avoidedWords.length) {
    j = { ...j, passedOver: [...(j.passedOver ?? []), ...avoidedWords.map((why): PassedOver => ({ channel: 'web', way: 'frames', why }))] }
    await d.store.patch(id, { passedOver: j.passedOver })
  }
  const spec = j.ask.video
  let set
  try {
    const src = await fetchSource(d, spec)
    await src.res.body?.cancel().catch(() => {})
    set = await f.sheeter({ url: src.url, ...(spec.startS !== undefined ? { startS: spec.startS } : {}), ...(spec.endS !== undefined ? { endS: spec.endS } : {}), maxSheets: plan.maxSheets, maxBytes: plan.maxBytes, fps: framesFpsOf(j.ask.general?.time), ...(spec.transcript ? { transcript: spec.transcript } : {}) })
  } catch (e) {
    if (e instanceof LinkUnreadable) return { done: await linkEnd(d, id, j, e) }
    if (e instanceof FileRefused || e instanceof FramesRefused) return fail(`frames: ${e.message}`, { status: 'refused', reason: 'bad_file', error: e.message })
    throw e
  }
  const names: string[] = []
  try {
    for (const s of set.sheets) {
      const path = sheetPath(j.uid, id, s.n)
      await w.blobs.save(path, s.bytes, s.mime)
      names.push(path)
    }
  } catch (e) {
    await Promise.all(names.map((n) => w.blobs.remove(n).catch(() => {})))
    throw e
  }
  const fr: FramesState = { info: set.info, channels: plan.channels, ...(plan.steps ? { steps: plan.steps } : {}), at: 0, names }
  await d.store.patch(id, { lease: { until: d.now() + VIDEO_LEASE_MS, by }, walk: undefined, fr, saw: 'frames', fps: Number(set.info.fps.toFixed(4)), frames: set.info.frames, sheets: set.sheets.length, heard: set.heard, offsetSeconds: set.info.startS, offsetExact: true, startedAt: d.now() })
  const r = await askFrames(d, id, { ...j, fr }, w, by)
  return 'why' in r ? fail(`frames: ${r.why}`, { status: 'failed', error: `${r.why}; nothing was answered`, retryable: true }) : { running: true }
}

async function askFrames(d: VideoDeps, id: string, j: VideoJob, w: VideoWebDeps, by: string): Promise<{ ok: true } | { why: string }> {
  const f = w.frames!
  const fr = j.fr!
  const sheets: Sheet[] = []
  const said: string[] = []
  for (let i = fr.at; i < fr.channels.length; i++) {
    const channel = fr.channels[i]!
    if (!sheets.length) {
      for (const [k, path] of fr.names.entries()) {
        const bytes = await w.blobs.load(path)
        sheets.push({ n: k + 1, mime: 'image/jpeg', bytes, sha256: '', from: 0, to: 0, tiles: 0 })
      }
    }
    try {
      // §15.20 an ask per step: the same channel may come twice (Codex and OpenCode, then Claude Code, after a Google refusal), so a repeat is told apart by its place.
      const step = fr.steps?.[i]
      const requestId = fr.channels.indexOf(channel) === i ? `video:${id}:${channel}` : `video:${id}:${channel}:${i}`
      const run = await f.ask(whoOf(j), { channel, prompt: framesPrompt(fr.info, j.ask.prompt, j.ask.video.transcript), ...(j.ask.outputSchema ? { outputSchema: j.ask.outputSchema } : {}), requestId, images: sheets, ...(step?.subs ? { subs: step.subs } : {}), ...(step?.avoid ? { avoid: step.avoid } : {}), ...(j.vendorSkip?.includes('google') ? { backup: true as const } : {}) })
      await d.store.patch(id, { fr: { ...fr, at: i, run: { ...run, channel } }, surface: surfaceOf(channel), status: 'running', lease: { until: d.now() + VIDEO_LEASE_MS, by } })
      return { ok: true }
    } catch (e) {
      if (!(e instanceof HttpsError)) throw e
      said.push(`${channel === 'cli' ? 'programs' : 'chat sites'}: ${safeText(e.message, 300)}`)
      await d.store.patch(id, { passedOver: [...((await d.store.get(id))?.passedOver ?? []), { channel: channel === 'cli' ? 'cli' : 'web', way: 'frames', why: safeText(e.message, 300) }] })
    }
  }
  return { why: said.join('; ') }
}

/** A frames run that ended in no answer: the next channel is asked with the same sheets; with none left, the next way (nextWay). */
async function failFrames(d: VideoDeps, id: string, j: VideoJob, w: VideoWebDeps, by: string, o: { budgetMs?: number; canStage?: boolean }, why: string, end: Partial<VideoJob>, until?: number): Promise<StepResult> {
  const fr = j.fr!
  const started = d.now()
  if (fr.at + 1 < fr.channels.length) {
    const channel = fr.channels[fr.at]!
    await d.store.patch(id, { passedOver: [...(j.passedOver ?? []), { channel: channel === 'cli' ? 'cli' : 'web', way: 'frames', why }], fr: { ...fr, at: fr.at + 1, run: undefined } })
    const next = (await d.store.get(id)) ?? j
    const r = await askFrames(d, id, next, w, by)
    if ('ok' in r) return until !== undefined ? pollFrames(d, id, (await d.store.get(id)) ?? next, w, until, by, o) : { status: 'running', open: true }
    return nextWay(d, id, next, w, by, o, started, 'frames', r.why, end)
  }
  return nextWay(d, id, j, w, by, o, started, 'frames', why, end)
}

/** The frames run, read: finished or not; an answer or the words it failed in. */
async function pollFrames(d: VideoDeps, id: string, j: VideoJob, w: VideoWebDeps, until: number, by: string, o: { budgetMs?: number; canStage?: boolean }): Promise<StepResult> {
  const run = j.fr?.run
  if (!run || !w.frames) {
    await endJob(d, id, j, { status: 'failed', error: 'the job had no run to read' })
    return { status: 'failed', open: false }
  }
  for (;;) {
    let v: AskRead
    try {
      v = await w.frames.read(j.uid, run.cid, run.tid)
    } catch (e) {
      if (e instanceof HttpsError && e.code === 'not-found') {
        await endJob(d, id, j, { status: 'failed', error: 'the run no longer exists', retryable: true })
        return { status: 'failed', open: false }
      }
      throw e
    }
    if (v.finished) return finishFrames(d, id, j, w, v, by, o, until)
    if (d.now() + VIDEO_WEB_POLL_MS >= until) {
      await d.store.patch(id, { pollAt: d.now() + 60_000, lease: undefined })
      return { status: 'running', open: true }
    }
    await d.sleep(VIDEO_WEB_POLL_MS)
    await d.store.patch(id, { lease: { until: d.now() + VIDEO_LEASE_MS, by } })
  }
}

/** A finished frames run as the web leg's answer (the seat read from the run's own view), then settled as any web answer is. */
async function finishFrames(d: VideoDeps, id: string, j: VideoJob, w: VideoWebDeps, v: AskRead, by: string, o: { budgetMs?: number; canStage?: boolean }, until?: number): Promise<StepResult> {
  const s = v.seat
  // The contact sheets' run view does not carry the seat's `by.tools`: what it used is not known (searched null).
  const seat: WebAnswer['seat'] = { surface: s?.harness ?? s?.site ?? 'seat', mode: s?.surface ?? 'web', ...(s?.model ? { model: s.model } : {}), ...(s?.instead ? { instead: s.instead } : {}), ...(s?.default ? { default: true as const } : {}), ...(s?.site ? { site: s.site } : {}), ...(s?.sub ? { sub: s.sub } : {}), searched: null }
  const a: WebAnswer = v.answer
    ? { status: 'done', answer: v.answer, seat }
    : { status: 'failed', error: safeText(v.errors.join('; ') || `the run ended ${v.status} with no answer`, 400), refusal: { kind: 'seat_error', detail: safeText(v.errors.join('; ') || v.status, 300) }, retryable: true, seat }
  return settleWeb(d, id, j, w, a, by, o, { ...(s?.sub ? { sub: s.sub } : {}), ...(s?.passedOver?.length ? { passed: s.passedOver } : {}), ...(s?.surface ? { surface: s.surface } : {}) }, until)
}

/** Read the request until it closes or this invocation's budget ends (then pollAt, for the five-minute pass). */
async function pollWeb(d: VideoDeps, id: string, j: VideoJob, w: VideoWebDeps, until: number, by: string, o: { budgetMs?: number; canStage?: boolean }): Promise<StepResult> {
  if (j.fr?.run) return pollFrames(d, id, j, w, until, by, o)
  if (j.dl && !j.dl.answeredAt) return pollDownload(d, id, j, w, by, o)
  const ref = j.web
  if (!ref) {
    await endJob(d, id, j, { status: 'failed', error: 'the job had no request to read' })
    return { status: 'failed', open: false }
  }
  for (;;) {
    const rec = await w.request(j.uid, ref.requestId)
    if (!rec) {
      await endJob(d, id, j, { status: 'failed', error: 'the bridge no longer has the request', retryable: true })
      return { status: 'failed', open: false }
    }
    const status = String(rec.status ?? '')
    if (TERMINAL.has(status)) return finishWeb(d, id, j, w, rec, by, o, until)
    const cap = fileWalkEnd(j, w)
    if (cap !== undefined && d.now() >= cap && j.saw !== 'frames') {
      const words = `deadline: the file way's ${Math.round(VIDEO_FILE_WALK_MS / 60_000)} minutes were spent before ${ref.site} answered, so its request was closed and the contact sheets are next`
      await w.close(j.uid, ref.requestId, words).catch(() => {})
      await clearOutbox(w.blobs, j.uid, ref.requestId, (rec.body as Record<string, unknown> | undefined)?.files).catch(() => {})
      const seat: WebAnswer['seat'] = { surface: ref.site, mode: ref.mode, searched: null }
      return settleWeb(d, id, j, w, { status: 'failed', error: words, refusal: { kind: 'seat_error', detail: words }, retryable: true, seat }, by, o, {}, until)
    }
    if (d.now() + VIDEO_WEB_POLL_MS >= until) {
      await d.store.patch(id, { pollAt: d.now() + 60_000, lease: undefined })
      return { status: 'running', open: true }
    }
    await d.sleep(VIDEO_WEB_POLL_MS)
    await d.store.patch(id, { lease: { until: d.now() + VIDEO_LEASE_MS, by } })
  }
}

/** §15.20 the walk: when the file way's time ends (absolute ms), or undefined when nothing is reserved (no sheets to come, or a job from before the walk). */
function fileWalkEnd(j: VideoJob, w: VideoWebDeps): number | undefined {
  if (j.fileFrom === undefined) return undefined
  return waysLeft({ ask: j.ask, tried: j.tried }, { frames: !!w.frames }).includes('frames') ? j.fileFrom + VIDEO_FILE_WALK_MS : undefined
}

async function finishWeb(d: VideoDeps, id: string, j: VideoJob, w: VideoWebDeps, rec: Record<string, unknown>, by: string, o: { budgetMs?: number; canStage?: boolean }, until?: number): Promise<StepResult> {
  // The request is closed: its outbox goes now (the close trigger does it too; this is the same, again).
  await clearOutbox(w.blobs, j.uid, j.web!.requestId, (rec.body as Record<string, unknown> | undefined)?.files).catch(() => {})
  if (String(rec.status) === 'running') {
    await endJob(d, id, j, { status: 'failed', error: 'the site answered running, which a video ask does not use' })
    return { status: 'failed', open: false }
  }
  return settleWeb(d, id, j, w, withAsked(webOutcome(rec, j.web!.site, j.web!.mode), j.web), by, o, {}, until)
}

/** What a frames answer adds to the job's end: the plan that answered, the seats the placement passed over, the surface that answered (its channel). */
interface FramesExtra {
  sub?: string
  passed?: Array<{ site: string; reason: string }>
  surface?: 'program' | 'web'
}

/**
 * An answer of the web leg (the file's request, or the frames' run) settled: a reply that fits is the job's answer; one that does not
 * gets ONE repair request; a content refusal is final; a failure moves on (the next channel, the next way, the list's next channel).
 */
async function settleWeb(d: VideoDeps, id: string, j: VideoJob, w: VideoWebDeps, a: WebAnswer, by: string, o: { budgetMs?: number; canStage?: boolean }, x: FramesExtra = {}, until?: number): Promise<StepResult> {
  const frames = j.saw === 'frames'
  // §15.22 the answer names the seat's site and plan (`answeredBy.surface`, `.plan`): a file seat's `seat` has only the site as `surface`, so both are recorded here (a frames run's already carry them).
  const seat = frames || !j.web ? a.seat : { ...a.seat, site: j.web.site, ...(await siteSub(w, j.uid, j.web.site).then((s) => (s ? { sub: s } : {}))) }
  const common = { seat, ...(a.cut !== undefined ? { cut: a.cut } : {}), ...(a.usage ? { seatUsage: a.usage } : {}), web: undefined, repair: undefined, ...keepPassed(j), ...(frames && x.passed ? { placedPassedOver: x.passed } : {}) }
  // A frames answer's channel is the surface that answered (programs are `cli`); the ask's list is unchanged.
  const answered = frames && x.surface ? { channel: surfaceChannel(x.surface) } : {}
  const schema = j.ask.outputSchema
  if (j.repair && a.status !== 'done') {
    // The one repair request did not come back: the first reply is the answer, as it was, and it did not fit.
    const check = schemaCheck(j.repair.reply, schema!)
    await endJob(d, id, j, { status: 'done', answer: j.repair.reply, costUsd: 0, schemaOk: check.schemaOk, ...(check.schemaErrors ? { schemaErrors: check.schemaErrors } : {}), ...(check.schemaOk ? {} : { replyShape: replyShapeOf(j.repair.reply, schema!), rawReply: j.repair.reply.slice(0, RAW_REPLY_MAX) }), repaired: false, ...common, ...answered })
    return { status: 'done', open: false }
  }
  if (a.status === 'done') {
    const check = schema ? schemaCheck(a.answer!, schema) : undefined
    if (check && !check.schemaOk && !j.repair && (await repairWeb(d, id, j, w, a.answer!, check.schemaErrors ?? [], by, x.sub))) {
      await d.store.patch(id, { pollAt: d.now() + 60_000, lease: undefined })
      return { status: 'running', open: true }
    }
    await endJob(d, id, j, { status: 'done', answer: a.answer, costUsd: 0, ...(check ? { schemaOk: check.schemaOk, ...(check.schemaErrors ? { schemaErrors: check.schemaErrors } : {}), ...(check.schemaOk ? {} : { replyShape: replyShapeOf(a.answer!, schema!), rawReply: a.answer!.slice(0, RAW_REPLY_MAX) }) } : {}), ...(j.repair ? { repaired: true } : {}), ...common, ...answered })
    return { status: 'done', open: false }
  }
  // A content refusal is final (below); any other failure of a file seat (it was refused the file, or errored: unavailable for allowance, busy,
  // crashed, auth_required, a deadline) walks to the next file seat, and to the sheets only when no seat is left.
  const began = untilOf(d, o, until) - (o.budgetMs ?? VIDEO_STEP_MS)
  if (a.status === 'refused') return frames ? nextWay(d, id, j, w, by, o, began, 'file', a.error!, { status: 'refused', reason: 'file_refused', error: a.error, ...common }) : walkFile(d, id, j, w, by, o, a, { status: 'refused', reason: 'file_refused', error: a.error, ...common }, until)
  // A content refusal is final: it would refuse on the API too, and cost money (classifyWebFailure is the one place that says so).
  if (a.final) {
    const final: Partial<VideoJob> = { status: 'failed', error: a.error, ...(a.refusal ? { refusal: a.refusal } : {}), retryable: false, costUsd: 0, ...common }
    // §15.20 a GOOGLE seat's content refusal does not end the job: the other Google seats are skipped, and the contact sheets go to the non-Google seats.
    const skipped = await skipGoogle(d, id, j, w, a, by, o, x, final, began)
    if (skipped) return skipped
    await endJob(d, id, j, final)
    return { status: 'failed', open: false }
  }
  const end = { status: 'failed' as const, error: a.error, ...(a.refusal ? { refusal: a.refusal } : {}), retryable: a.retryable === true, costUsd: 0, ...common }
  if (frames && j.fr) return failFrames(d, id, j, w, by, o, a.error!, end, until)
  return frames ? nextWay(d, id, j, w, by, o, began, 'file', a.error!, end) : walkFile(d, id, j, w, by, o, a, end, until)
}

/** §15.20 what a job ends with when a Google seat refused on content grounds and no non-Google seat could take the contact sheets: the refusal, final, with the reason the sheets went nowhere. */
const skipEnd = (r: NonNullable<VideoJob['skipRefusal']>, why: string): Partial<VideoJob> => ({
  status: 'failed',
  error: safeText(`${r.error}; no other plan could take it either: ${why}`, 400),
  ...(r.refusal ? { refusal: r.refusal } : {}),
  retryable: false,
  costUsd: 0,
})

/** The plan of the seat that answered: a frames run's own (`x.sub`), else the file seat's catalog's (providerOf). Undefined when the catalog does not say. */
async function answeredSub(w: VideoWebDeps, j: VideoJob, x: FramesExtra): Promise<Sub | undefined> {
  if (j.saw === 'frames') return x.sub as Sub | undefined
  const site = j.web?.site
  return site ? siteSub(w, j.uid, site) : undefined
}

/** The plan a site's catalog says it belongs to (providerOf), or undefined when the catalog does not say or cannot be read. Never throws. */
export async function siteSub(w: Pick<VideoWebDeps, 'catalogs'>, uid: string, site: string): Promise<Sub | undefined> {
  try {
    const cat = (await w.catalogs(uid)).map(withModes).find((c) => c.site === site)
    return cat ? providerOf(cat)?.sub : undefined
  } catch {
    return undefined
  }
}

async function skipGoogle(d: VideoDeps, id: string, j: VideoJob, w: VideoWebDeps, a: WebAnswer, by: string, o: { budgetMs?: number; canStage?: boolean }, x: FramesExtra, final: Partial<VideoJob>, began: number): Promise<StepResult | undefined> {
  if (j.saw === 'frames' || j.vendorSkip?.includes('google') || j.ask.avoid?.includes('google')) return undefined
  if (!waysLeft({ ask: j.ask, tried: [...(j.tried ?? []), 'file'] }, { frames: !!w.frames }).includes('frames')) return undefined
  if ((await answeredSub(w, j, x)) !== 'google') return undefined
  const site = j.web?.site ?? 'a Google seat'
  const why = `Google refused on content grounds; the other Google seats were skipped (${site}: ${safeText(a.error, 200)})`
  const skipRefusal = { site, error: safeText(a.error ?? 'refused', 300), ...(a.refusal ? { refusal: a.refusal } : {}) }
  const vendorSkip: Sub[] = ['google']
  const tried: VideoSaw[] = [...(j.tried ?? []), 'file']
  const passedOver: PassedOver[] = [...(j.passedOver ?? []), { channel: 'web', way: 'file', site, why }]
  // A seat's own words end the file way here, not a later seat's: the next way is the sheets.
  await d.store.patch(id, { vendorSkip, skipRefusal })
  if (o.canStage === false) {
    // The five-minute pass cannot make sheets: the trigger does, from a marker (as the walk's hand-off does).
    await stageWrite(d, id, { tried, passedOver, vendorSkip, skipRefusal, web: undefined, repair: undefined, status: 'queued', walk: { n: 0, at: d.now(), next: 'frames' }, lease: undefined }, 'frames1')
    return { status: 'running', open: true }
  }
  return nextWay(d, id, { ...j, vendorSkip, skipRefusal }, w, by, o, began, 'file', why, final)
}

/**
 * §15.20 the walk. The file seat in use failed (not a content refusal): its words go in `passedOver` (channel `cli` for a program, `web`;
 * way `file`), its site in `fileSkip`, and the next file seat of the order is started: here when this is the trigger, else (the five-minute
 * pass cannot stage: it reads and cuts the video) the job goes back to `queued` with a marker the stage trigger fires on. With no seat left, or
 * less than 5 minutes of the file way's 25 (while the sheets are still to come), the way ends and the next way (the sheets) is tried as before.
 */
async function walkFile(d: VideoDeps, id: string, j: VideoJob, w: VideoWebDeps, by: string, o: { budgetMs?: number; canStage?: boolean }, a: WebAnswer, end: Partial<VideoJob>, until?: number): Promise<StepResult> {
  const site = j.web?.site
  const began = untilOf(d, o, until) - (o.budgetMs ?? VIDEO_STEP_MS)
  if (!site) return nextWay(d, id, j, w, by, o, began, 'file', a.error!, end)
  const skip = [...(j.fileSkip ?? []), site]
  const mine = { channel: (j.surface === 'program' ? 'cli' : 'web') as VideoChannel, way: 'file' as VideoSaw, site, why: safeText(a.error!, 300) }
  const passedOver = [...(j.passedOver ?? []), mine]
  const j2: VideoJob = { ...j, fileSkip: skip, passedOver }
  const cap = fileWalkEnd(j2, w)
  // The seat's own words go in passedOver by whichever way follows (nextWay writes the last seat's words itself when none other is left).
  if (cap !== undefined && cap - d.now() < VIDEO_FILE_SEAT_MIN_MS) return nextWay(d, id, j2, w, by, o, began, 'file', `the file way's ${Math.round(VIDEO_FILE_WALK_MS / 60_000)} minutes are nearly spent (less than ${Math.round(VIDEO_FILE_SEAT_MIN_MS / 60_000)} left), so no other file seat is started`, end)
  const plan = await webPlan(w, j.uid, j.ask.video, { programsOnly: !!j.ask.programsOnly, skip, ...(avoidOf(j).length ? { avoid: avoidOf(j) } : {}) })
  if (!plan.ok) return plan.exhausted ? nextWay(d, id, j, w, by, o, began, 'file', a.error!, end) : nextWay(d, id, j2, w, by, o, began, 'file', plan.why, end)
  // The next seat: back to `queued` (a step that dies here finds the job queued and starts the seat), the failed seat's request closed already.
  const gone = { web: undefined, repair: undefined, saw: undefined, surface: undefined, cut: undefined, offsetSeconds: undefined, offsetExact: undefined, heard: undefined, startedAt: undefined, seat: undefined, seatUsage: undefined, retryAfter: undefined }
  const patch = { status: 'queued' as const, passedOver, fileSkip: skip, walk: { n: skip.length, at: d.now() }, ...gone }
  if (o.canStage === false) {
    await stageWrite(d, id, { ...patch, lease: undefined }, `walk${skip.length}`)
    return { status: 'running', open: true }
  }
  await d.store.patch(id, patch)
  const fresh = await withFile(w, (await d.store.get(id)) ?? { ...j2, ...patch })
  const r = await beginFile(d, id, fresh, w, by, o, d.now())
  if ('done' in r) return r.done
  await d.store.patch(id, { pollAt: d.now() + VIDEO_WEB_POLL_MS })
  return pollWeb(d, id, await withFile(w, (await d.store.get(id)) ?? fresh), w, until ?? d.now() + (o.budgetMs ?? VIDEO_STEP_MS), by, o)
}

/**
 * A reply that does not fit the caller's schema may be a format slip or a model's refusal in prose. ONE repair request goes to the
 * same site (a new chat, no file, the reply and its errors quoted); its reply is the answer, fitting or not, and nothing falls over
 * to the paid call either way (a refusal would refuse there too). False when it could not be written: the first reply stands.
 * On frames it is a second ordinary ask, text only, naming the plan that answered (`first`) on the same channel.
 */
async function repairWeb(d: VideoDeps, id: string, j: VideoJob, w: VideoWebDeps, reply: string, errors: string[], by: string, sub?: string): Promise<boolean> {
  if (j.saw === 'frames') {
    const run = j.fr?.run
    if (!run || !w.frames) return false
    const said = `${windowLine(j.ask.video, j.offsetExact ? j.offsetSeconds : undefined) ?? ''}${j.ask.prompt}`
    try {
      const next = await w.frames.ask(whoOf(j), { channel: run.channel, prompt: repairQuestion(said, reply, errors, REPAIR_QUOTE_MAX), outputSchema: j.ask.outputSchema!, ...(sub ? { first: sub } : {}), ...(j.vendorSkip?.includes('google') ? { backup: true as const } : {}), requestId: `video:${id}:repair` })
      await d.store.patch(id, { repair: { reply, errors }, fr: { ...j.fr!, ...(sub ? { sub } : {}), run: { ...next, channel: run.channel, repair: true } }, lease: { until: d.now() + VIDEO_LEASE_MS, by } })
      return true
    } catch (e) {
      if (e instanceof HttpsError) return false
      throw e
    }
  }
  // The seat that answered is the first not already passed over (the walk's `fileSkip`).
  const plan = await webPlan(w, j.uid, j.ask.video, { programsOnly: !!j.ask.programsOnly, ...(j.fileSkip?.length ? { skip: j.fileSkip } : {}), ...(avoidOf(j).length ? { avoid: avoidOf(j) } : {}) })
  if (!plan.ok || plan.seat.site !== j.web!.site) return false
  const rid = repairRequestId(id)
  const body = repairBody(j.ask, plan.seat, plan.cat, reply, errors, j.offsetExact ? j.offsetSeconds : undefined)
  await d.store.patch(id, { repair: { reply, errors }, web: webRefOf(rid, plan.seat), lease: { until: d.now() + VIDEO_LEASE_MS, by } })
  await w.enqueue(j.uid, rid, body, { cid: '', tid: id, eventId: '', peerId: 'video' }, laneOfSeat(plan.seat.site, plan.cat))
  return true
}

/** queued/measuring → measured, estimated, checked, created. Returns 'running' when the interaction exists. */
async function begin(d: VideoDeps, id: string, j: VideoJob, key: string): Promise<'running' | 'refused' | 'failed'> {
  await d.store.patch(id, { status: 'measuring' })
  const reuse = j.google?.fileUri && j.google.fileName ? { name: j.google.fileName, uri: j.google.fileUri, mime: j.google.fileMime ?? j.ask.video.mime ?? 'video/mp4' } : undefined
  const m = await measureVideo(d, key, j.ask, reuse)
  if (!m.ok) {
    // §15.20 a link that cannot be read for a moment (a network error, a 5xx) is a failure the caller may ask again after; a dead link is a refusal.
    if (m.reason === 'link_unreadable' && m.retryable) {
      await endJob(d, id, j, { status: 'failed', reason: 'link_unreadable', error: m.why, retryable: true, google: undefined })
      return 'failed'
    }
    await refused(d, id, j, m.reason, m.why, { key, ...(m.file ? { file: m.file.name } : {}) })
    return 'refused'
  }
  if (m.file) await d.store.patch(id, { google: { fileName: m.file.name, fileUri: m.file.uri, fileMime: m.file.mime }, ask: hostOnly(j.ask) })
  const cleanup = { key, ...(m.file ? { file: m.file.name } : {}) }
  const est = m.measured.estimatedCostUsd
  // §15.20 the checks before the call are made against the BUDGET: the estimate, times VIDEO_AGENTIC_OVERRUN for an agentic ask (its real cost has run past its estimate).
  const budget = budgetOf(j.ask.video.processing, est)
  const budgeted = budget !== est
  const overrunWords = `agentic asks are budgeted at ${VIDEO_AGENTIC_OVERRUN}× their estimate (${videoMoney(budget)}), because their real cost has run up to ${VIDEO_AGENTIC_OVERRUN_SEEN}× the estimate`
  if (budget > j.ask.capUsd) {
    await d.store.patch(id, { measured: m.measured })
    await refused(d, id, { ...j, measured: m.measured }, 'over_cap', `the estimated cost of this call, ${videoMoney(est)} (${m.measured.tokens.toLocaleString('en-US')} input tokens measured by Google, plus up to ${j.ask.maxOutputTokens.toLocaleString('en-US')} output tokens at ${j.ask.model}'s price), ${budgeted ? `is not what is checked: ${overrunWords}, which is over your cap` : 'is over your cap'} of ${videoMoney(j.ask.capUsd)}; nothing was sent to the model`, cleanup)
    return 'refused'
  }
  const spent = await d.store.spentSince(j.uid, utcMonthStart(d.now()))
  if (spent + budget > VIDEO_MONTH_USD) {
    await d.store.patch(id, { measured: m.measured })
    await refused(d, id, { ...j, measured: m.measured }, 'month_cap', `this account's video spend this month (UTC) is ${videoMoney(spent)}; adding this call's ${budgeted ? `estimate of ${videoMoney(est)}, budgeted at ${VIDEO_AGENTIC_OVERRUN}× (${videoMoney(budget)}) because the real cost of an agentic ask has run up to ${VIDEO_AGENTIC_OVERRUN_SEEN}× its estimate,` : `estimate of ${videoMoney(est)}`} would pass the monthly limit of ${videoMoney(VIDEO_MONTH_USD)}; it resets on ${resets(d.now())}; nothing was sent to the model`, cleanup)
    return 'refused'
  }
  // The key again, now with the budget: a sealed entry's own daily cap (onebrowser) is checked against it.
  const paid = await d.key(j.uid, { estimateUsd: budget, ...schemeOf(j.ask) })
  if (!paid.ok) {
    await d.store.patch(id, { measured: m.measured })
    await refused(d, id, { ...j, measured: m.measured }, 'key_unusable', paid.why, cleanup)
    return 'refused'
  }
  const payment = paymentRecord(paid)
  // 'creating' is written BEFORE the paid call; a job found in it later is never created again.
  const startedAt = d.now()
  const over = await holdBudget(d, j.uid, id, budget, startedAt)
  if (over) {
    await refused(d, id, { ...j, measured: m.measured }, 'month_cap', over, cleanup)
    return 'refused'
  }
  await d.store.patch(id, { status: 'creating', startedAt, measured: m.measured, ...(payment ? { payment } : {}) })
  const made = await googleCreate(paid.key, videoRequests(m.call), d.google)
  if (!made.ok) {
    // A refusal in words started nothing; a lost or broken answer may have, and stays counted.
    await releaseBudget(d, j.uid, id, startedAt, !made.transient || made.status === 429)
    if (m.file) await googleDeleteFile(paid.key, m.file.name, d.google)
    await endJob(d, id, { ...j, measured: m.measured }, { status: 'failed', error: `Google refused the call: ${made.message}`, ...(made.refusal ? { refusal: made.refusal, costUsd: 0 } : {}), retryable: !made.refusal && !!made.transient, google: undefined })
    return 'failed'
  }
  await d.store.patch(id, { status: 'running', google: { interactionId: made.value.id, ...(m.file ? { fileName: m.file.name, fileUri: m.file.uri, fileMime: m.file.mime } : {}) } })
  return 'running'
}

/** Poll the interaction until it ends or this invocation's budget does (then pollAt, for the five-minute pass). */
async function poll(d: VideoDeps, id: string, j: VideoJob, firstKey: string, until: number, by: string): Promise<StepResult> {
  const interactionId = j.google?.interactionId
  if (!interactionId) {
    await endJob(d, id, j, { status: 'failed', error: 'the job had no interaction to read' })
    return { status: 'failed', open: false }
  }
  let key = firstKey
  let bad = 0
  for (;;) {
    const got = await googleGet(key, interactionId, d.google)
    if (got.ok) {
      bad = 0
      const i = got.value
      if (i.status === 'completed' || i.status === 'incomplete') return finish(d, id, j, key, i, i.status === 'incomplete')
      if (i.status === 'failed' || i.status === 'cancelled') return fail(d, id, j, key, i)
      if (i.status === 'requires_action' || i.status === 'requires_continuation') {
        await endJob(d, id, j, { status: 'failed', error: `Google's interaction ended in the state ${safeText(i.status, 40)}, which a video ask does not use` })
        return { status: 'failed', open: false }
      }
      // §15.20 a guard, not a guarantee: a running call whose usage so far (when Google reports any) already costs more than the cap is cancelled.
      if (i.usage) {
        const stopped = await stopIfOverCap(d, id, j, key, interactionId, i.usage)
        if (stopped) return stopped
      }
    } else if (!got.transient && !(got.status === 404)) {
      await endJob(d, id, j, { status: 'failed', error: `Google refused the read of the answer: ${got.message}`, ...(got.refusal ? { refusal: got.refusal } : {}) })
      return { status: 'failed', open: false }
    } else if (got.status === 404) {
      await endJob(d, id, j, { status: 'failed', error: 'Google no longer has the interaction (it may have been deleted); the call may have been billed' })
      return { status: 'failed', open: false }
    } else if (++bad >= 6) {
      await d.store.patch(id, { pollAt: d.now() + 60_000, lease: undefined })
      return { status: 'running', open: true }
    }
    if (d.now() + VIDEO_POLL_MS >= until) {
      await d.store.patch(id, { pollAt: d.now() + 60_000, lease: undefined })
      return { status: 'running', open: true }
    }
    await d.sleep(VIDEO_POLL_MS)
    await d.store.patch(id, { lease: { until: d.now() + VIDEO_LEASE_MS, by } })
  }
}

async function stopIfOverCap(d: VideoDeps, id: string, j: VideoJob, key: string, interactionId: string, usage: VideoUsage): Promise<StepResult | undefined> {
  const price = priceOf(j.ask.model, d.now())
  if (!price.ok || !(j.ask.capUsd > 0)) return undefined
  const costSoFar = costOf(usage, price)
  if (!(costSoFar > j.ask.capUsd)) return undefined
  if (!(await googleCancel(key, interactionId, d.google))) {
    d.warn('video cancel was not accepted', { id })
    return undefined
  }
  const cost = await recordCost(d, id, j, usage)
  await tidy(d, key, j)
  await endJob(d, id, j, {
    status: 'failed',
    reason: 'over_cap_stopped',
    error: `the call was stopped: its usage so far cost ${videoMoney(costSoFar)} (${(usage.inputTokens + usage.toolUseTokens).toLocaleString('en-US')} input and tool-use tokens, ${(usage.outputTokens + usage.thoughtTokens).toLocaleString('en-US')} output and thinking tokens), over your cap of ${videoMoney(j.ask.capUsd)}, so it was cancelled at Google. Google's documentation does not say a cancelled call is billed only for what it used, so the bill may be higher than this figure; no answer was kept`,
    usage,
    ...cost,
    overCap: true,
    retryable: false,
    google: undefined,
  })
  return { status: 'failed', open: false }
}

/** The usage, its cost, its spend row: written for any call Google answered with usage. */
async function recordCost(d: VideoDeps, id: string, j: VideoJob, usage: VideoUsage | undefined): Promise<{ costUsd?: number; overCap?: boolean }> {
  if (!usage) return {}
  const price = priceOf(j.ask.model, d.now())
  // A table that has gone stale or lost the model since the job began: the cost is not guessed; the row says so.
  const costUsd = price.ok ? costOf(usage, price) : undefined
  const row = spendRow({
    at: d.now(),
    accountId: j.payment?.from === 'sealed' && j.payment.accountId ? j.payment.accountId : 'store',
    provider: 'google',
    model: j.ask.model,
    usage: { prompt: usage.inputTokens + usage.toolUseTokens, completion: usage.outputTokens + usage.thoughtTokens },
    ...(costUsd !== undefined ? { estimateUsd: costUsd } : {}),
    requestId: id,
    step: 'video',
  })
  await d.store.addSpend(j.uid, id, row).catch((e) => d.warn('video spend row write failed', { id, error: safeText((e as Error)?.message, 80) }))
  return { ...(costUsd !== undefined ? { costUsd, overCap: costUsd > j.ask.capUsd } : {}) }
}

async function tidy(d: VideoDeps, key: string, j: VideoJob) {
  if (j.google?.interactionId) await googleDeleteInteraction(key, j.google.interactionId, d.google)
  if (j.google?.fileName) await googleDeleteFile(key, j.google.fileName, d.google)
}

async function finish(d: VideoDeps, id: string, j: VideoJob, key: string, i: { text: string; usage?: VideoUsage; block?: Refusal }, incomplete: boolean): Promise<StepResult> {
  const cost = await recordCost(d, id, j, i.usage)
  await tidy(d, key, j)
  if (i.block || !i.text) {
    await endJob(d, id, j, {
      status: 'failed',
      ...(i.block ? { refusal: i.block, error: `Google blocked the answer (${i.block.kind})` } : { error: 'Google answered with no text', refusal: { kind: 'other', detail: 'the answer had no text' } }),
      ...(i.usage ? { usage: i.usage } : {}),
      ...(i.block && !i.usage ? { costUsd: 0 } : {}),
      ...(i.block ? { retryable: false } : {}),
      ...cost,
      google: undefined,
    })
    return { status: 'failed', open: false }
  }
  const check = j.ask.outputSchema ? schemaCheck(i.text, j.ask.outputSchema) : undefined
  await endJob(d, id, j, {
    status: 'done',
    answer: i.text,
    ...(check ? { schemaOk: check.schemaOk, ...(check.schemaErrors ? { schemaErrors: check.schemaErrors } : {}) } : {}),
    ...(incomplete ? { incomplete: true } : {}),
    ...(i.usage ? { usage: i.usage } : {}),
    ...cost,
    google: undefined,
  })
  return { status: 'done', open: false }
}

async function fail(d: VideoDeps, id: string, j: VideoJob, key: string, i: { usage?: VideoUsage; block?: Refusal; errors: { code: string; message: string }[] }): Promise<StepResult> {
  const cost = await recordCost(d, id, j, i.usage)
  await tidy(d, key, j)
  const e = i.errors[0]
  await endJob(d, id, j, {
    status: 'failed',
    error: i.block ? `Google blocked the answer (${i.block.kind})` : e ? `Google ended the call: ${e.code ? `${e.code}: ` : ''}${e.message}`.slice(0, 400) : 'Google ended the call without an answer',
    ...(i.block ? { refusal: i.block, retryable: false } : {}),
    ...(i.usage ? { usage: i.usage } : {}),
    ...(i.block && !i.usage ? { costUsd: 0 } : {}),
    ...cost,
    google: undefined,
  })
  return { status: 'failed', open: false }
}

/** The five-minute pass: open jobs whose trigger could not finish in its time (or died), polled again. */
export async function pollDue(d: VideoDeps, o: { limit?: number } = {}): Promise<{ stepped: number }> {
  const now = d.now()
  const out = { stepped: 0 }
  for (const { id, job } of await d.store.open(o.limit ?? 10)) {
    const idle = (!job.lease || job.lease.until <= now) && (job.pollAt === undefined || job.pollAt <= now)
    if (!idle) continue
    out.stepped++
    await stepVideo(d, id, { budgetMs: 100_000, canStage: false })
  }
  return out
}

// ---------------------------------------------------------------- reading

/** Billed over estimated (`costUsd` / `measured.estimatedCostUsd`), for recalibrating the estimate; on the job read and the comparison record alike. */
const ratioOf = (j: VideoJob): { ratio?: number } =>
  j.costUsd !== undefined && j.measured && j.measured.estimatedCostUsd > 0 ? { ratio: Math.round((j.costUsd / j.measured.estimatedCostUsd) * 10_000) / 10_000 } : {}

/** The job as its caller reads it (also the 202 of the POST and MCP's result). */
export function videoView(id: string, j: VideoJob): Record<string, unknown> {
  if ((j as unknown as { kind?: string }).kind === 'freevideo') return freeVideoView(id, j as unknown as FreeVideoJob)
  if ((j as unknown as { kind?: string }).kind === 'audio') return audioView(id, j as unknown as AudioJob)
  return {
    kind: 'video',
    video_id: id,
    ...(j.ask.general ? { need: j.ask.general, ...(j.channel === 'api' ? { paidFps: paidFpsOf(j.ask) ?? (j.ask.video.processing === 'static' ? 1 : null) } : {}) } : {}),
    status: j.status === 'creating' || j.status === 'measuring' ? 'running' : j.status,
    finished: done(j),
    model: j.channel !== 'api' && j.seat?.model ? j.seat.model : j.ask.model,
    channel: j.channel,
    fingerprint: j.fingerprint,
    ...(j.requestId ? { requestId: j.requestId } : {}),
    ...(j.retryOf ? { retryOf: j.retryOf } : {}),
    ...(j.retriedBy ? { retriedBy: j.retriedBy } : {}),
    createdAt: new Date(j.createdAt).toISOString(),
    ...(j.startedAt ? { startedAt: new Date(j.startedAt).toISOString() } : {}),
    ...(j.finishedAt ? { finishedAt: new Date(j.finishedAt).toISOString() } : {}),
    ...(j.durationMs !== undefined ? { durationMs: j.durationMs } : {}),
    ...(j.measured ? { measured: { tokens: j.measured.tokens, estimatedCostUsd: j.measured.estimatedCostUsd, basis: j.measured.basis, ...(j.measured.staticEstimatedCostUsd !== undefined ? { staticEstimatedCostUsd: j.measured.staticEstimatedCostUsd, agenticMinutes: j.measured.agenticMinutes } : {}) } } : {}),
    ...(j.answer !== undefined ? { answer: j.answer } : {}),
    ...(j.schemaOk !== undefined ? { schemaOk: j.schemaOk } : {}),
    ...(j.schemaErrors ? { schemaErrors: j.schemaErrors } : {}),
    ...(j.incomplete ? { incomplete: true } : {}),
    ...(j.usage ? { usage: j.usage } : {}),
    ...(j.costUsd !== undefined ? { costUsd: j.costUsd } : {}),
    ...ratioOf(j),
    ...(j.overCap ? { overCap: true } : {}),
    ...(j.payment ? { payment: j.payment } : {}),
    ...(j.reason ? { reason: j.reason } : {}),
    ...(j.error ? { error: j.error } : {}),
    ...(j.refusal ? { refusal: j.refusal } : {}),
    ...(j.retryable !== undefined ? { retryable: j.retryable } : {}),
    ...(j.status === 'done' ? { answeredBy: j.channel === 'web' && j.surface === 'program' ? 'cli' : j.channel } : {}),
    fellOver: j.status === 'done' && j.channel === 'api' && !!j.passedOver?.length,
    ...(j.status === 'done' && j.channel !== 'api' && j.saw ? { way: j.saw } : {}),
    ...webView(j),
  }
}

/** §15.20 VIDEO_SUB: what a subscription run adds to the job's read (the fields are absent on a job that never went to the web leg). */
const webView = (j: VideoJob): Record<string, unknown> => ({
  ...(j.seat ? { seat: j.seat } : {}),
  ...(j.source ? { source: j.source } : {}),
  ...(j.retryAfter ? { retryAfter: j.retryAfter } : {}),
  ...(j.seatUsage ? { usage: j.seatUsage } : {}),
  ...(j.saw ? { saw: j.saw } : {}),
  ...(j.fps !== undefined ? { fps: j.fps } : {}),
  ...(j.frames !== undefined ? { frames: j.frames } : {}),
  ...(j.sheets !== undefined ? { sheets: j.sheets } : {}),
  ...(j.heard !== undefined ? { heard: j.heard } : {}),
  ...(j.placedPassedOver ? { placedPassedOver: j.placedPassedOver } : {}),
  ...(j.cut !== undefined ? { cut: j.cut } : {}),
  ...(j.offsetSeconds !== undefined ? { offsetSeconds: j.offsetSeconds } : {}),
  ...(j.ignored ? { ignored: j.ignored } : {}),
  ...(j.passedOver ? { passedOver: j.passedOver } : {}),
  ...(j.paidOption ? { paidOption: j.paidOption } : {}),
  ...(j.replyShape ? { replyShape: j.replyShape } : {}),
  ...(j.rawReply !== undefined ? { rawReply: j.rawReply } : {}),
  ...(j.offsetExact ? { offsetExact: true } : {}),
  ...(j.repaired !== undefined ? { repaired: j.repaired } : {}),
})

/**
 * The flat record of one run for comparing the same request through other channels or models (a later on-sub
 * run is matched to this baseline by `fingerprint`): channel, model, the answer, schemaOk, usage, cost and time.
 * Read from the job's own fields, so nothing is stored twice.
 */
export function comparisonOf(id: string, j: VideoJob) {
  return {
    video_id: id,
    fingerprint: j.fingerprint,
    channel: j.channel,
    model: j.ask.model,
    status: j.status,
    ...(j.answer !== undefined ? { answer: j.answer } : {}),
    ...(j.schemaOk !== undefined ? { schemaOk: j.schemaOk } : {}),
    ...(j.usage ? { usage: j.usage } : {}),
    ...(j.costUsd !== undefined ? { costUsd: j.costUsd } : {}),
    // For recalibrating the estimate: what was estimated before the call, on what basis, and billed over estimated.
    ...(j.measured ? { measured: { tokens: j.measured.tokens, estimatedCostUsd: j.measured.estimatedCostUsd, basis: j.measured.basis } } : {}),
    ...ratioOf(j),
    ...(j.durationMs !== undefined ? { durationMs: j.durationMs } : {}),
    ...(j.payment ? { payment: j.payment } : {}),
    ...(j.seat ? { seat: j.seat } : {}),
    ...(j.saw ? { saw: j.saw } : {}),
    ...(j.fps !== undefined ? { fps: j.fps } : {}),
    ...(j.heard !== undefined ? { heard: j.heard } : {}),
    ...(j.offsetSeconds !== undefined ? { offsetSeconds: j.offsetSeconds } : {}),
  }
}

/** GET /v1/ask/video/{id}: the caller's own job; another account's (or none) is not found. */
export async function readVideo(d: VideoDeps, uid: string, id: string, holdSeconds = 0): Promise<Record<string, unknown>> {
  const get = async () => {
    const j = /^[A-Za-z0-9-]{1,80}$/.test(id) ? await d.store.get(id) : undefined
    if (!j || j.uid !== uid || (j as unknown as { kind?: string }).kind === 'audio') throw new HttpsError('not-found', 'no such video ask')
    return j
  }
  let j = await get()
  const until = d.now() + holdSeconds * 1000
  while (!done(j) && d.now() + 2000 <= until) {
    await d.sleep(2000)
    j = await get()
  }
  return videoView(id, j)
}

// ---------------------------------------------------------------- the deployed function

/**
 * The trigger: a job written by POST /v1/ask starts here. 540 s is the longest an event function runs; the
 * call can take longer, so a job still open at 480 s is left for checkLongRuns' pass (pollDue). The seal
 * secret is declared only while PAYMENTS_PROFILE is on (sealSecretOpt is {} while off).
 */
export const runVideoAsk = onDocumentCreated(
  { document: 'videoAsks/{id}', region: 'us-central1', timeoutSeconds: 540, memory: '1GiB', retry: false, secrets: [...sealSecrets(), GOOGLE_AI_STUDIO_KEY] },
  async (event) => {
    // Only POST /v1/ask writes a job, and only while the switch is on; the trigger checks it too, so a job written any other way sends nothing.
    // §15.21 an audio job is started here too (its own switch is read in its step).
    if (!(FRONT_DOOR && (ASK_VIDEO || ASK_AUDIO))) return
    await stepVideo(videoDeps(getFirestore()), event.params.id)
  },
)

/**
 * §15.20 2b the trigger that stages a downloaded video: the five-minute pass reads the download's answer and, in ONE transaction, puts
 * the job back to `queued` (with `dl.answeredAt`) and creates a marker `videoAsks/{id}/stage/go` (`go1`, `go2` when the pass asks again
 * for a staging that never ran). This function fires once on that marker, not on every write of the job (the polls write it every few
 * seconds), and does what only a trigger can: the object read and hashed, the window cut, sheets made. 1 GiB and 540 s, as runVideoAsk.
 * Idempotent: a job that is not waiting to be staged (already staged, ended, or being staged by another invocation) is left alone.
 */
export const runVideoStage = onDocumentCreated(
  { document: 'videoAsks/{id}/stage/{marker}', region: 'us-central1', timeoutSeconds: 540, memory: '1GiB', retry: false, ...sealSecretOpt() },
  async (event) => {
    // A download's staging needs VIDEO_YT too; the walk's next file seat (§15.20) needs only the first three.
    if (!(FRONT_DOOR && ASK_VIDEO && VIDEO_SUB)) return
    const d = videoDeps(getFirestore())
    const j = await d.store.get(event.params.id)
    if (!waitsForStage(j) || (j?.dl && !VIDEO_YT)) return
    await stepVideo(d, event.params.id)
  },
)

/** A job a download was answered for and that is not yet staged: the stage trigger's condition. */
export const waitsForStage = (j: Partial<VideoJob> | undefined): boolean => j?.status === 'queued' && ((!!j.dl?.answeredAt && !j.dl.staged) || (!!j.walk && !j.web))
