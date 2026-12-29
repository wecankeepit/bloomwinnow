import { DOWNLOAD_LANE, type DownloadBody } from './bridgeseats.js'
import { safeText, type VideoSpec } from './video.js'

export const YT_HEIGHT = 720
export const YT_DEFAULT_SECONDS = 3600
export const YT_MAX_SECONDS = 10_800
/** The download request's lane and the bytes it may hold: ONE of each, here, so the request and the job say the same. */
export const YT_LANE = DOWNLOAD_LANE
/** Where the downloaded video is kept, and the request that asks for it: both the job's, so a step that runs twice finds them. */
export const ytObject = (uid: string, jobId: string) => `video-in/${uid}/${jobId}`
export const ytRequestId = (jobId: string) => `brq_video_${jobId}_dl`

export const maxDurationOf = (v: Pick<VideoSpec, 'startS' | 'endS'>): number => {
  const windowed = v.startS !== undefined || v.endS !== undefined
  return Math.min(YT_MAX_SECONDS, Math.max(windowed ? YT_MAX_SECONDS : YT_DEFAULT_SECONDS, Math.ceil(v.endS ?? 0)))
}

export const ytBody = (v: Pick<VideoSpec, 'url' | 'startS' | 'endS'>, uploadUrl: string): DownloadBody => ({ url: v.url, uploadUrl, maxHeight: YT_HEIGHT, maxDurationSec: maxDurationOf(v) })

export const DOWNLOAD_PENDING_MS = 60 * 60_000
export const DOWNLOAD_WORKING_MS = 60 * 60_000

const tsMs = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : (v as { toMillis?: () => number } | undefined)?.toMillis?.())

/**
 * Whether a download request that is still waiting has waited too long, in words: still not claimed 60 minutes after it was written
 * (`at`), or claimed (`working`, `startedAt`) more than 60 minutes ago. undefined while it is within its time. Pure.
 */
export function downloadLate(rec: Record<string, unknown>, at: number, now: number): string | undefined {
  const claimed = String(rec.status) === 'working' ? (tsMs(rec.startedAt) ?? undefined) : undefined
  if (claimed !== undefined) return now - claimed > DOWNLOAD_WORKING_MS ? `the download did not finish within ${DOWNLOAD_WORKING_MS / 60_000} minutes of your bridge starting it` : undefined
  if (String(rec.status) === 'working') return undefined
  return now - at > DOWNLOAD_PENDING_MS ? `your bridge did not start the download within ${DOWNLOAD_PENDING_MS / 60_000} minutes (it was busy with other downloads, which share one count and run one at a time)` : undefined
}

export interface Downloaded {
  bytes: number
  sha256: string
  durationSec?: number
  container?: string
}

export interface DownloadFailure {
  /** `refused`: the link or the video is not one it will take (final: no answer is sent); `failed`: it did not happen. */
  status: 'refused' | 'failed'
  error: string
  /** `failed` only: trying again can help, and (a count that is used up, YouTube stopped) when. */
  retryable?: boolean
  retryAfter?: string
}

export type DownloadOutcome = { state: 'waiting' } | { state: 'done'; video: Downloaded } | ({ state: 'failed' } & DownloadFailure)

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined)

export function downloadOutcome(rec: Record<string, unknown>, now = Date.now()): DownloadOutcome {
  const status = String(rec.status ?? '')
  if (status === 'open' || status === 'queued' || status === 'working' || status === 'running') return { state: 'waiting' }
  if (status === 'done') {
    const resp = obj(rec.response)
    const v = obj(resp?.video) ?? resp
    const bytes = num(v?.bytes)
    const sha = typeof v?.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(v.sha256) ? v.sha256.toLowerCase() : undefined
    if (!v || !bytes || bytes <= 0 || !sha) return { state: 'failed', status: 'failed', error: 'your bridge answered the download without the stored video\'s size and hash, so nothing was checked or sent', retryable: true }
    const durationSec = num(v.durationSec)
    const container = typeof v.container === 'string' && /^[a-z0-9]{2,8}$/i.test(v.container) ? v.container.toLowerCase() : undefined
    return { state: 'done', video: { bytes, sha256: sha, ...(durationSec !== undefined && durationSec >= 0 ? { durationSec } : {}), ...(container ? { container } : {}) } }
  }
  if (status === 'expired' || status === 'cancelled') {
    const e = obj(rec.error)
    return { state: 'failed', status: 'failed', error: safeText(e?.message, 300) || 'the download was not answered in time (your bridge did not take it, or it ran out of time)', retryable: true }
  }
  const e = obj(rec.error)
  const detail = obj(e?.detail)
  const code = typeof e?.code === 'string' ? e.code : ''
  const kind = typeof detail?.kind === 'string' ? detail.kind : ''
  const words = safeText(e?.message, 300) || safeText(code, 60) || 'the download failed'
  const after = num(e?.retryAfterSec) ?? num(detail?.retryAfterSec)
  const when = (secs: number | undefined) => (secs !== undefined && secs > 0 ? new Date(now + Math.min(secs, 86_400 * 2) * 1000).toISOString() : undefined)
  if (code === 'rate_limited' || code === 'challenge') {
    const at = when(after)
    const site = code === 'challenge' || kind === 'site'
    const line = site ? 'YouTube stopped downloads for the rest of the day (the local day of the machine that downloads); try again tomorrow' : 'the day\'s 20 downloads (shared with the other projects that download) are used'
    return { state: 'failed', status: 'failed', error: `${words} (${line}${at ? `; try again after ${at}` : ''})`.slice(0, 500), retryable: true, ...(at ? { retryAfter: at } : {}) }
  }
  if (['invalid', 'not_found', 'too_long', 'too_large'].includes(code)) return { state: 'failed', status: 'refused', error: words }
  const at = when(after)
  return { state: 'failed', status: 'failed', error: at ? `${words} (try again after ${at})` : words, retryable: true, ...(at ? { retryAfter: at } : {}) }
}

/** What the download leg needs from the world. */
export interface YtDeps {
  /** A resumable upload session on the default bucket for `path` (content type video/mp4, no fixed length): its URI. Never logged. */
  session(path: string): Promise<string>
  /** The object's size, or undefined when it is not there. */
  stat(path: string): Promise<{ size: number } | undefined>
  /** The object's sha256, read as a stream (never held whole). */
  sha256(path: string): Promise<string>
  /** An https link the file way and ffmpeg can read the object at (a Firebase download token link), made when asked and never stored. */
  url(path: string): Promise<string>
  remove(path: string): Promise<void>
  /** bridgeseats.enqueue with route `video` in the download lane: the one request. */
  enqueue(uid: string, rid: string, body: DownloadBody, turn: { cid: string; tid: string; eventId: string; peerId: string }): Promise<'open' | 'queued' | 'exists' | 'expired' | 'cancelled'>
}
