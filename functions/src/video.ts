import { createHash } from 'node:crypto'
import { storageHost } from './askimages.js'
import type { Sub } from './subseats.js'
import type { GeneralMark } from './generalask.js'
import { OUTPUT_SCHEMA_DEPTH, OUTPUT_SCHEMA_MAX, URGENCIES, VIDEO_SUB, VIDEO_YT, type Urgency } from './frontdoor.js'

// ---------------------------------------------------------------- limits

export const VIDEO_DEFAULT_MODEL = 'gemini-3.8-flash'
/** Seconds: Google reads up to about three hours of video with audio at low resolution. */
export const VIDEO_MAX_S = 10_800
export const VIDEO_FPS_MIN = 0.1
/** Google's maximum: `fps` is in (0, 24]. */
export const VIDEO_FPS_MAX = 24
/** §15.22 `need.time`: a precision of this many seconds or less is a tight one. */
export const TIGHT_PRECISION_S = 1
export const PAID_FPS_TIGHT = 10

/** §15.22 what a `need.time` asks of a video's timing: tight is a precision of 1 s or less, or any frameExact (required or preferred). */
export const timeTight = (t: GeneralMark['time'] | undefined): boolean => !!t && ((t.precisionS !== undefined && t.precisionS <= TIGHT_PRECISION_S) || t.frameExact !== undefined)

/**
 * §15.22 the rate the paid call is sent: `video.fps` when the ask gave it (it wins), else PAID_FPS_TIGHT for a tight `need.time` on a static call,
 * else none (Google's own default, 1 a second). An agentic call takes no fps.
 */
export function paidFpsOf(ask: { video: { fps?: number; processing: string }; general?: Pick<GeneralMark, 'time'> }): number | undefined {
  if (ask.video.fps !== undefined) return ask.video.fps
  if (ask.video.processing !== 'static') return undefined
  return timeTight(ask.general?.time) ? PAID_FPS_TIGHT : undefined
}
export const VIDEO_PROMPT_MAX = 100_000
export const VIDEO_OUTPUT_DEFAULT = 16_384
export const VIDEO_OUTPUT_MAX = 65_536
/** A file the caller downloaded, streamed to the Files API. */
export const VIDEO_FILE_MAX_BYTES = 1024 * 1024 * 1024
export const VIDEO_FETCH_MS = 480_000
export const VIDEO_REDIRECTS_MAX = 3
/** The Files API's own wait for a file to become ACTIVE. */
export const VIDEO_FILE_ACTIVE_MS = 150_000
export const VIDEO_MIMES = ['video/mp4', 'video/mpeg', 'video/mpg', 'video/mov', 'video/avi', 'video/x-flv', 'video/webm', 'video/wmv', 'video/3gpp'] as const
export const VIDEO_MIME_ALIASES: Readonly<Record<string, (typeof VIDEO_MIMES)[number]>> = {
  'video/quicktime': 'video/mov',
  'video/x-msvideo': 'video/avi',
  'video/msvideo': 'video/avi',
  'video/x-ms-wmv': 'video/wmv',
  'video/x-m4v': 'video/mp4',
  'video/m4v': 'video/mp4',
  'video/3gp': 'video/3gpp',
}
/** A content type as Google names it, or undefined when it is not one Google takes. */
export const videoMimeOf = (raw: string | undefined): (typeof VIDEO_MIMES)[number] | undefined => {
  const m = (raw ?? '').split(';')[0]!.trim().toLowerCase()
  return (VIDEO_MIMES as readonly string[]).includes(m) ? (m as (typeof VIDEO_MIMES)[number]) : VIDEO_MIME_ALIASES[m]
}
export const VIDEO_RESOLUTIONS = ['low', 'medium', 'high'] as const
export const VIDEO_PROCESSINGS = ['static', 'agentic'] as const
export type VideoResolution = (typeof VIDEO_RESOLUTIONS)[number]
export type VideoProcessing = (typeof VIDEO_PROCESSINGS)[number]

export const VIDEO_ASK_MAX_USD = 15
export const VIDEO_MONTH_USD = 30
export const VIDEO_GOOGLE_ACCOUNT = 'google-77069c3b'

export const GOOGLE_API = 'https://generativelanguage.googleapis.com'
export const API_REVISION = '2026-05-20'

// ---------------------------------------------------------------- prices

export interface PricePoint {
  /** First day (UTC, YYYY-MM-DD) these figures apply; the last point before today is the one in force. */
  from: string
  /** USD per million tokens: input (text, image, video; and audio too where the page names no separate rate) and output (thinking included). */
  inUsd: number
  outUsd: number
  /**
   * §15.21 USD per million AUDIO input tokens, recorded ONLY where Google's pricing page names an audio rate for the model (a page figure labelled
   * "audio", or "text / image / video / audio"). Absent: the page names none, and an audio ask on that model is refused (`unknown_price`), never guessed.
   * The video ask does not read it.
   */
  audioInUsd?: number
}

export const VIDEO_PRICES_SOURCE = 'https://ai.google.dev/gemini-api/docs/pricing'
export const VIDEO_PRICES_READ = '2026-12-15'
/** A table older than this is refused in words, so a changed price cannot quietly under-estimate. */
export const VIDEO_PRICES_STALE_DAYS = 120
export const VIDEO_PRICES: Readonly<Record<string, readonly PricePoint[]>> = {
  'gemini-3.8-flash': [
    { from: '2000-01-01', inUsd: 0.75, outUsd: 3.75, audioInUsd: 0.75 },
    { from: '2027-01-01', inUsd: 1.5, outUsd: 7.5, audioInUsd: 1.5 },
  ],
  'gemini-3.6-flash': [
    { from: '2000-01-01', inUsd: 0.75, outUsd: 3.75, audioInUsd: 0.75 },
    { from: '2027-01-01', inUsd: 1.5, outUsd: 7.5, audioInUsd: 1.5 },
  ],
  // The page names audio outright here: "Input price ... $0.30 (text / image / video / audio)".
  'gemini-3.5-flash-lite': [{ from: '2000-01-01', inUsd: 0.3, outUsd: 2.5, audioInUsd: 0.3 }],
  'gemini-4-hydrogen': [{ from: '2000-01-01', inUsd: 1.5, outUsd: 7.5, audioInUsd: 1.5 }],
  'gemini-4-neon': [{ from: '2000-01-01', inUsd: 3, outUsd: 15, audioInUsd: 3 }],
  'gemini-4-carbon': [{ from: '2000-01-01', inUsd: 4, outUsd: 20, audioInUsd: 4 }],
}

const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10)

export type PriceResult = { ok: true; inUsd: number; outUsd: number } | { ok: false; why: string }

/** The model's price on a day, or the words that refuse it. */
export function priceOf(model: string, now = Date.now(), read = VIDEO_PRICES_READ): PriceResult {
  const points = Object.hasOwn(VIDEO_PRICES, model) ? VIDEO_PRICES[model] : undefined
  if (!points) return { ok: false, why: `no price is known for the model ${model.slice(0, 60)}, so it is refused rather than guessed (priced: ${Object.keys(VIDEO_PRICES).join(', ')})` }
  const age = (now - Date.parse(`${read}T00:00:00Z`)) / 86_400_000
  if (age > VIDEO_PRICES_STALE_DAYS) return { ok: false, why: `bloomwinnow's price table for Gemini was read on ${read} (${VIDEO_PRICES_SOURCE}) and is over ${VIDEO_PRICES_STALE_DAYS} days old, so a video ask is refused until it is read again` }
  const today = dayOf(now)
  const p = [...points].reverse().find((x) => x.from <= today) ?? points[0]!
  return { ok: true, inUsd: p.inUsd, outUsd: p.outUsd }
}

/** Google's `usage` as one shape (tokens as Google reports them). */
export interface VideoUsage {
  inputTokens: number
  outputTokens: number
  thoughtTokens: number
  toolUseTokens: number
  cachedTokens: number
  totalTokens: number
  inputByModality: { video?: number; audio?: number; text?: number; image?: number; document?: number }
}

const nat = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0)

export function usageOf(raw: unknown): VideoUsage | undefined {
  const u = obj(raw)
  if (!u) return undefined
  const by: VideoUsage['inputByModality'] = {}
  for (const m of Array.isArray(u.input_tokens_by_modality) ? u.input_tokens_by_modality : []) {
    const o = obj(m)
    const k = typeof o?.modality === 'string' ? o.modality.toLowerCase() : ''
    if (k === 'video' || k === 'audio' || k === 'text' || k === 'image' || k === 'document') by[k] = (by[k] ?? 0) + nat(o?.tokens)
  }
  const out: VideoUsage = {
    inputTokens: nat(u.total_input_tokens),
    outputTokens: nat(u.total_output_tokens),
    thoughtTokens: nat(u.total_thought_tokens),
    toolUseTokens: nat(u.total_tool_use_tokens),
    cachedTokens: nat(u.total_cached_tokens),
    totalTokens: nat(u.total_tokens),
    inputByModality: by,
  }
  return out.inputTokens || out.outputTokens || out.thoughtTokens || out.toolUseTokens || out.totalTokens ? out : undefined
}

/** The usage at the table's prices: input and tool-use (loaded frames) as input, output and thinking as output, cached as input. */
export function costOf(u: Pick<VideoUsage, 'inputTokens' | 'outputTokens' | 'thoughtTokens' | 'toolUseTokens'>, p: { inUsd: number; outUsd: number }): number {
  return round6(((u.inputTokens + u.toolUseTokens) * p.inUsd + (u.outputTokens + u.thoughtTokens) * p.outUsd) / 1_000_000)
}

export const VIDEO_AGENTIC_CALIBRATION = {
  perMinuteUsd: 0.17,
  baseUsd: 0.1,
  minUsd: 0.35,
  source: 'vid2lang packages/shared/src/pricing.ts estimateEyesUsd',
  read: '2026-12-15',
} as const

export function agenticEstimate(minutes: number): number {
  const c = VIDEO_AGENTIC_CALIBRATION
  return round6(Math.max(c.minUsd, c.perMinuteUsd * minutes + c.baseUsd))
}

export const VIDEO_FRAME_TOKENS: Record<VideoResolution, number> = { low: 70, medium: 70, high: 280 }

export const VIDEO_AGENTIC_OVERRUN = 3
/** The worst overrun measured so far (the figure above), for the words that explain the budget. */
export const VIDEO_AGENTIC_OVERRUN_SEEN = 2.75

/** What to budget for a call before it is made: the estimate, times VIDEO_AGENTIC_OVERRUN when it is agentic. */
export function budgetOf(processing: VideoProcessing, estimatedCostUsd: number): number {
  return processing === 'agentic' ? round6(estimatedCostUsd * VIDEO_AGENTIC_OVERRUN) : estimatedCostUsd
}

/** The worst case before a call: the measured input and the whole output allowance. */
export function estimate(tokens: number, maxOutputTokens: number, p: { inUsd: number; outUsd: number }): { inputCostUsd: number; estimatedCostUsd: number } {
  const inputCostUsd = round6((tokens * p.inUsd) / 1_000_000)
  return { inputCostUsd, estimatedCostUsd: round6(inputCostUsd + (maxOutputTokens * p.outUsd) / 1_000_000) }
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6
const money = (n: number) => `$${n < 0.01 ? n.toFixed(4) : n.toFixed(2)}`
export { money as videoMoney }

// ---------------------------------------------------------------- the ask

const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined)
const given = (v: unknown) => v !== undefined && v !== null

/** What a video ask is, once read: one normalized request (VideoCall) and what the job needs around it. */
export type VideoChannel = 'api' | 'web' | 'cli'
export const VIDEO_CHANNELS: readonly VideoChannel[] = ['api', 'web', 'cli']
export const VIDEO_CHANNELS_BUILT: readonly VideoChannel[] = ['api']

/** §15.20 why a YouTube link is passed over on `web` (said in the job's `passedOver`, or in the refusal when `web` is the only channel). */
export const WEB_YOUTUBE_WHY = 'a YouTube link is not watched on a subscription seat yet'

/**
 * §15.20 VIDEO_SUB: the ways a subscription seat can be given a video. `file`: the video file itself (cut to its window), to a
 * seat that watches files (gemini's chat). `frames`: contact sheets of frames (and a transcript, when the caller has one), as
 * ordinary images, to any seat that takes images (programs and chat sites). `accept` on the ask names the ways it takes; left
 * out it takes both. THE ORDER they are tried in is VIDEO_SAW_ORDER, one constant: the file seat first (it watches the real
 * video, with its sound), then frames, then, if the list names it, the paid call.
 */
export type VideoSaw = 'file' | 'frames'
export const VIDEO_SAWS: readonly VideoSaw[] = ['file', 'frames']
export const VIDEO_SAW_ORDER: readonly VideoSaw[] = ['file', 'frames']
export const ACCEPT_LINE = `accept is a list of ${VIDEO_SAWS.map((x) => `"${x}"`).join(' and ')} (default both): file sends the video file to a seat that watches files; frames sends contact sheets of its frames, as images, to any seat that takes images`

export const VIDEO_AVOID_NAMES: Readonly<Record<string, Sub>> = { google: 'google', openai: 'openai', opencode: 'opencode', claude: 'anthropic', anthropic: 'anthropic', hermes: 'nous', nous: 'nous' }
export const VIDEO_AVOID_PLANS = ['google', 'openai', 'opencode', 'claude', 'hermes'] as const
export const AVOID_LINE = `avoid is a list of plans whose seats are left out: ${Object.keys(VIDEO_AVOID_NAMES).join(', ')} (no name twice; at least one)`

/** §15.20 a transcript line: seconds in the ORIGINAL video's timeline. */
export interface TranscriptLine {
  start: number
  end: number
  text: string
}
/** `video.transcript`: at most this many bytes of JSON (200 KB), and this many lines of at most TRANSCRIPT_LINE_MAX characters. */
export const TRANSCRIPT_MAX_BYTES = 200 * 1024
export const TRANSCRIPT_LINES_MAX = 20_000
export const TRANSCRIPT_LINE_MAX = 2000
export const TRANSCRIPT_LINE = `video.transcript is a list of { start, end, text }: seconds in the original video (start before end), and what was said; at most ${TRANSCRIPT_MAX_BYTES / 1024} KB as JSON`

export interface VideoAsk {
  /** The channel it starts on (the first of `channels`, or the next when the first is passed over at the start); recorded on the job for comparison. */
  channel: VideoChannel
  /** §15.20 VIDEO_SUB: the channels in the order asked (one word is a list of one). `api` may come only last. */
  channels: VideoChannel[]
  prompt: string
  video: VideoSpec
  /** The model; the default is gemini-3.8-flash. */
  model: string
  maxOutputTokens: number
  /** The caller's cap in USD (a real ask); absent on a measure. */
  capUsd?: number
  outputSchema?: string
  requestId?: string
  measure: boolean
  urgency?: Urgency
  /** §15.20 VIDEO_SUB: the ways a subscription seat may be given the video (only on a list that names `web`); absent otherwise. */
  accept?: VideoSaw[]
  /** §15.20 the caller named `cli` and not `web`: the subscription leg (channel web, internally) is given only to program surfaces. */
  programsOnly?: true
  /** §15.20 `avoid`: the plans (provider ids) whose seats neither way may use; only on a list that names `web`. */
  avoid?: Sub[]
  /** §15.22 the ask was made with `need`: what it said, so a read of the job answers in the general shape. Set by the general ask after the ask is read. */
  general?: GeneralMark
  /** §15.20 paidOption: this ask is the paid (channel api) retry of an earlier job of the caller's that ended on a subscription with a `paidOption`. */
  retryOf?: string
}

export interface VideoSpec {
  source: 'youtube' | 'file'
  /** YouTube: the canonical watch url. File: the caller's Google Cloud Storage url (never logged). */
  url: string
  /** File: the caller's `mime`, when given. */
  mime?: string
  startS?: number
  endS?: number
  fps?: number
  resolution: VideoResolution
  processing: VideoProcessing
  /** §15.20 VIDEO_SUB: what was said, in the original video's timeline; read only by a `frames` run (there is no speech model here). */
  transcript?: TranscriptLine[]
}

export const VIDEO_ASK_FIELDS = ['prompt', 'kind', 'video', 'spend', 'outputSchema', 'maxOutputTokens', 'requestId', 'measure', 'channel', 'wait'] as const
/** §15.20 VIDEO_SUB on: `urgency` too (the caller's, as on a front-door text ask). */
export const VIDEO_ASK_FIELDS_SUB = [...VIDEO_ASK_FIELDS, 'urgency', 'accept', 'avoid', 'retryOf'] as const
export const VIDEO_LINE =
  'video is { url, start?, end?, fps?, resolution?, processing?, model? }: url a public YouTube link or an https link to a video file on Google Cloud Storage (storage.googleapis.com, firebasestorage.googleapis.com or *.storage.googleapis.com); start and end are seconds (0 to 10800, start before end); fps is 0.1 to 24; resolution is low (the default), medium or high; processing is static (the default) or agentic (no fps; start and end then only say which window you ask about, for the cost estimate: they are not sent to Google, so name the window in the prompt too)'

const YT_ID = /^[A-Za-z0-9_-]{11}$/
const YT_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be', 'www.youtu.be'])

/** A YouTube link's id, or undefined: watch?v=, youtu.be/, /shorts/, /live/, /embed/. */
export function youtubeId(u: URL): string | undefined {
  if (!YT_HOSTS.has(u.hostname.toLowerCase())) return undefined
  const parts = u.pathname.split('/').filter(Boolean)
  if (u.hostname.toLowerCase().endsWith('youtu.be')) return parts.length === 1 && YT_ID.test(parts[0]!) ? parts[0] : undefined
  if (parts.length === 1 && parts[0] === 'watch') {
    const v = u.searchParams.get('v')
    return v && YT_ID.test(v) ? v : undefined
  }
  if (parts.length === 2 && ['shorts', 'live', 'embed'].includes(parts[0]!) && YT_ID.test(parts[1]!)) return parts[1]
  return undefined
}

const sec = (v: unknown, name: string): number | string => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > VIDEO_MAX_S) return `${name} is a number of seconds from 0 to ${VIDEO_MAX_S}`
  return v
}

/** The `video` field read, or the words that refuse it. Never echoes the url. */
export function videoOf(raw: unknown): { video: VideoSpec; model?: string } | { refuse: string } {
  const v = obj(raw)
  if (!v) return { refuse: VIDEO_LINE }
  const extra = Object.keys(v).filter((k) => !['url', 'start', 'end', 'fps', 'resolution', 'processing', 'model', 'mime', 'transcript'].includes(k))
  if (extra.length) return { refuse: `video takes url, start, end, fps, resolution, processing, model, mime and transcript; not ${extra.slice(0, 5).join(', ')}` }
  if (typeof v.url !== 'string' || !v.url.trim() || v.url.length > 2048) return { refuse: VIDEO_LINE }
  let u: URL
  try {
    u = new URL(v.url.trim())
  } catch {
    return { refuse: `video.url is not a link. ${VIDEO_LINE}` }
  }
  if (u.protocol !== 'https:') return { refuse: 'video.url must be https' }
  if (u.username || u.password || u.port) return { refuse: 'video.url takes no credentials or port' }
  let source: VideoSpec['source']
  let url: string
  const id = youtubeId(u)
  if (id) {
    source = 'youtube'
    url = `https://www.youtube.com/watch?v=${id}`
  } else if (storageHost(u.hostname.toLowerCase())) {
    source = 'file'
    url = u.toString()
  } else if (YT_HOSTS.has(u.hostname.toLowerCase())) return { refuse: 'video.url is a YouTube link without a video id (watch?v=…, youtu.be/…, /shorts/…); playlists and channels are not taken' }
  else return { refuse: `video.url on ${u.hostname.slice(0, 80)} is not taken: ${VIDEO_LINE}` }
  let mime: string | undefined
  if (given(v.mime)) {
    if (source === 'youtube') return { refuse: 'video.mime is for a file; a YouTube link has none' }
    const named = typeof v.mime === 'string' ? videoMimeOf(v.mime) : undefined
    if (!named) return { refuse: `video.mime is one of ${VIDEO_MIMES.join(', ')} (or ${Object.keys(VIDEO_MIME_ALIASES).join(', ')})` }
    mime = named
  }
  const out: VideoSpec = { source, url, resolution: 'low', processing: 'static', ...(mime ? { mime } : {}) }
  if (given(v.processing)) {
    if (!(VIDEO_PROCESSINGS as readonly unknown[]).includes(v.processing)) return { refuse: 'video.processing is static (the default) or agentic' }
    out.processing = v.processing as VideoProcessing
  }
  if (given(v.resolution)) {
    if (!(VIDEO_RESOLUTIONS as readonly unknown[]).includes(v.resolution)) return { refuse: 'video.resolution is low (the default), medium or high' }
    out.resolution = v.resolution as VideoResolution
  }
  for (const k of ['start', 'end'] as const) {
    if (!given(v[k])) continue
    const n = sec(v[k], `video.${k}`)
    if (typeof n === 'string') return { refuse: n }
    out[k === 'start' ? 'startS' : 'endS'] = n
  }
  if (out.startS !== undefined && out.endS !== undefined && out.endS <= out.startS) return { refuse: 'video.end must be after video.start' }
  if (out.startS !== undefined && out.endS === undefined && out.startS >= VIDEO_MAX_S) return { refuse: `video.start is a number of seconds from 0 to ${VIDEO_MAX_S}` }
  if (given(v.fps)) {
    if (typeof v.fps !== 'number' || !Number.isFinite(v.fps) || v.fps < VIDEO_FPS_MIN || v.fps > VIDEO_FPS_MAX) return { refuse: `video.fps is from ${VIDEO_FPS_MIN} to ${VIDEO_FPS_MAX}` }
    out.fps = v.fps
  }
  if (out.processing === 'agentic' && out.fps !== undefined) return { refuse: 'video.processing agentic takes no fps (Google documents fps and offsets for static processing only)' }
  let model: string | undefined
  if (given(v.model)) {
    if (typeof v.model !== 'string' || !/^[a-z0-9][a-z0-9.-]{2,60}$/.test(v.model)) return { refuse: 'video.model is a Gemini model id, such as gemini-3.8-flash' }
    model = v.model
  }
  if (given(v.transcript)) {
    const t = transcriptOf(v.transcript)
    if (typeof t === 'string') return { refuse: t }
    out.transcript = t
  }
  return { video: out, ...(model ? { model } : {}) }
}

/** `video.transcript` read: lines sorted by start; the words that refuse it otherwise. Never echoes the text. */
export function transcriptOf(raw: unknown): TranscriptLine[] | string {
  if (!Array.isArray(raw) || !raw.length) return TRANSCRIPT_LINE
  if (raw.length > TRANSCRIPT_LINES_MAX) return `video.transcript has at most ${TRANSCRIPT_LINES_MAX} lines`
  if (JSON.stringify(raw).length > TRANSCRIPT_MAX_BYTES) return `video.transcript is over ${TRANSCRIPT_MAX_BYTES / 1024} KB as JSON`
  const out: TranscriptLine[] = []
  for (const [i, x] of raw.entries()) {
    const o = obj(x)
    if (!o || Object.keys(o).some((k) => !['start', 'end', 'text'].includes(k))) return `video.transcript[${i}] is { start, end, text }`
    if (typeof o.start !== 'number' || typeof o.end !== 'number' || !Number.isFinite(o.start) || !Number.isFinite(o.end) || o.start < 0 || o.end < o.start || o.end > VIDEO_MAX_S) return `video.transcript[${i}] start and end are seconds from 0 to ${VIDEO_MAX_S}, start not after end`
    if (typeof o.text !== 'string' || !o.text.trim()) return `video.transcript[${i}].text is the words said`
    if (o.text.length > TRANSCRIPT_LINE_MAX) return `video.transcript[${i}].text is over ${TRANSCRIPT_LINE_MAX} characters`
    out.push({ start: o.start, end: o.end, text: o.text.trim() })
  }
  return out.sort((a, b) => a.start - b.start || a.end - b.end)
}

const depth = (v: unknown, d = 0): number => (v && typeof v === 'object' ? Math.max(d, ...Object.values(v).map((x) => depth(x, d + 1))) : d)

export function channelsOf(raw: unknown): { channels: VideoChannel[]; programsOnly?: true } | { refuse: string } {
  const list = Array.isArray(raw) ? raw : [raw]
  if (!list.length || list.length > VIDEO_CHANNELS.length) return { refuse: `channel is one of ${VIDEO_CHANNELS.join(', ')}, or a list of them in order` }
  const out: VideoChannel[] = []
  for (const c of list) {
    if (typeof c !== 'string' || !(VIDEO_CHANNELS as readonly string[]).includes(c)) return { refuse: `channel is one of ${VIDEO_CHANNELS.join(', ')}, or a list of them in order` }
    if (out.includes(c as VideoChannel)) return { refuse: `channel names ${c} twice` }
    out.push(c as VideoChannel)
  }
  const programsOnly = out.includes('cli') && !out.includes('web')
  const mapped = [...new Set(out.map((c) => (c === 'cli' ? 'web' : c)))] as VideoChannel[]
  out.splice(0, out.length, ...mapped)
  const at = out.indexOf('api')
  if (at >= 0 && at !== out.length - 1) return { refuse: 'in channel, api (the paid call) may come only last: nothing is sent to a paid seat and then back to a subscription' }
  return { channels: out, ...(programsOnly ? { programsOnly: true as const } : {}) }
}

/**
 * The ask's body (kind video) read, or the words that refuse it. Run only while ASK_VIDEO is on.
 * `real` is false for a measure (no cap needed). Unknown fields are refused by name.
 */
export function videoAskOf(raw: unknown, where: string, o: { sub?: boolean; yt?: boolean } = {}): VideoAsk | { refuse: string } {
  const a = obj(raw)
  if (!a) return { refuse: `${where} takes a JSON object` }
  const sub = o.sub ?? VIDEO_SUB
  const yt = sub && (o.yt ?? VIDEO_YT)
  const fields: readonly string[] = sub ? VIDEO_ASK_FIELDS_SUB : VIDEO_ASK_FIELDS
  const extra = Object.keys(a).filter((k) => !fields.includes(k))
  if (extra.length) return { refuse: `${where} with kind video takes ${fields.join(', ')}; not ${extra.slice(0, 5).join(', ')}` }
  if (a.kind !== 'video') return { refuse: 'kind is video' }
  const prompt = typeof a.prompt === 'string' ? a.prompt.trim() : ''
  if (!prompt) return { refuse: 'prompt is required: what to ask about the video' }
  if (prompt.length > VIDEO_PROMPT_MAX) return { refuse: `prompt is over ${VIDEO_PROMPT_MAX} characters` }
  const v = videoOf(a.video)
  if ('refuse' in v) return v
  let channels: VideoChannel[] = ['api']
  let programsOnly = false
  if (given(a.channel)) {
    if (sub) {
      const r = channelsOf(a.channel)
      if ('refuse' in r) return r
      channels = r.channels
      programsOnly = !!r.programsOnly
    } else {
      if (typeof a.channel !== 'string' || !(VIDEO_CHANNELS as readonly string[]).includes(a.channel)) return { refuse: `channel is ${VIDEO_CHANNELS.join(', ')}` }
      if (!(VIDEO_CHANNELS_BUILT as readonly string[]).includes(a.channel)) return { refuse: `channel ${a.channel} is not built yet: video on a subscription (through onebrowser) comes later; only api, a direct paid call to Google on your own key, is` }
      channels = [a.channel as VideoChannel]
    }
  }
  const channel = channels[0]!
  const paid = channels.includes('api')
  // §15.20 the ways a subscription seat is given the video (a list that names `web`): both by default.
  let accept: VideoSaw[] | undefined
  if (given(a.accept)) {
    if (!channels.includes('web')) return { refuse: 'accept goes with channel web (the ways a subscription seat is given the video)' }
    if (!Array.isArray(a.accept) || !a.accept.length || a.accept.length > VIDEO_SAWS.length || a.accept.some((x) => !(VIDEO_SAWS as readonly unknown[]).includes(x)) || new Set(a.accept).size !== a.accept.length) return { refuse: ACCEPT_LINE }
    accept = VIDEO_SAW_ORDER.filter((x) => (a.accept as unknown[]).includes(x))
  } else if (channels.includes('web')) accept = [...VIDEO_SAW_ORDER]
  // §15.20 avoid: plans left out of both ways. The paid call is Google's, so google cannot be avoided on a list that ends in it.
  let avoid: Sub[] | undefined
  if (given(a.avoid)) {
    if (!channels.includes('web')) return { refuse: 'avoid goes with channel web (the plans whose subscription seats are left out)' }
    if (!Array.isArray(a.avoid) || !a.avoid.length || a.avoid.length > Object.keys(VIDEO_AVOID_NAMES).length || a.avoid.some((x) => typeof x !== 'string' || !Object.hasOwn(VIDEO_AVOID_NAMES, x))) return { refuse: AVOID_LINE }
    const subs = a.avoid.map((x) => VIDEO_AVOID_NAMES[x as string]!)
    if (new Set(subs).size !== subs.length) return { refuse: AVOID_LINE }
    if (subs.includes('google') && paid) return { refuse: 'avoid google cannot go with api in channel: the paid call is Google\'s own model. Leave api out of channel, or google out of avoid' }
    avoid = subs
  }
  if (v.video.transcript) {
    if (!channels.includes('web')) return { refuse: 'video.transcript is read by a subscription seat (channel web): the paid call hears the sound itself. Leave it out, or add web to channel' }
    if (v.video.source === 'youtube' && !yt) return { refuse: 'video.transcript goes with a video file link: a YouTube link is not read on a subscription seat yet' }
  }
  const measure = given(a.measure) ? a.measure : false
  if (typeof measure !== 'boolean') return { refuse: 'measure is true or false' }
  if (!paid) {
    // §15.20 a subscription seat only (VIDEO_SUB): a file, watched as the site watches it, and nothing to price.
    if (v.video.source === 'youtube' && !yt) return { refuse: WEB_YOUTUBE_WHY + ': send a link to a video file on Google Cloud Storage, or add api to channel (["web","api"]) to have the paid call watch it' }
    if (measure) return { refuse: 'measure prices the paid call (api); a subscription seat costs nothing per ask, so there is nothing to measure. Add api to channel to measure it' }
    // §15.20 video.fps, video.resolution and processing agentic are the paid call's own settings: a subscription seat watches the file as the site does and applies none,
    // so on a list with no api they are not refused but recorded on the job as `ignored` (videojob ignoredOf), and used only if the list reaches api.
  }
  let capUsd: number | undefined
  if (given(a.spend)) {
    const s = obj(a.spend)
    const cap = s && Object.keys(s).length === 1 ? s.capUsd : undefined
    if (typeof cap !== 'number' || !Number.isFinite(cap) || cap <= 0) return { refuse: `spend is { capUsd: <dollars above 0, at most ${VIDEO_ASK_MAX_USD}> }` }
    if (cap > VIDEO_ASK_MAX_USD) return { refuse: `spend.capUsd is at most ${VIDEO_ASK_MAX_USD} dollars for a video ask` }
    capUsd = cap
  } else if (!measure && paid) return { refuse: `a video ask must carry spend: { capUsd: <dollars, at most ${VIDEO_ASK_MAX_USD}> }: it is paid per token on your own Google key. To see the cost first, send measure: true (free)` }
  let maxOutputTokens = VIDEO_OUTPUT_DEFAULT
  if (given(a.maxOutputTokens)) {
    if (typeof a.maxOutputTokens !== 'number' || !Number.isInteger(a.maxOutputTokens) || a.maxOutputTokens < 1 || a.maxOutputTokens > VIDEO_OUTPUT_MAX) return { refuse: `maxOutputTokens is a whole number from 1 to ${VIDEO_OUTPUT_MAX}` }
    maxOutputTokens = a.maxOutputTokens
  }
  let outputSchema: string | undefined
  if (given(a.outputSchema)) {
    const s = a.outputSchema
    if (typeof s !== 'object' || Array.isArray(s)) return { refuse: 'outputSchema is a JSON Schema object' }
    const text = JSON.stringify(s)
    if (text.length > OUTPUT_SCHEMA_MAX) return { refuse: `outputSchema is over ${OUTPUT_SCHEMA_MAX} characters as JSON` }
    if (depth(s) > OUTPUT_SCHEMA_DEPTH) return { refuse: `outputSchema is nested more than ${OUTPUT_SCHEMA_DEPTH} levels deep` }
    outputSchema = text
  }
  let urgency: Urgency | undefined
  if (given(a.urgency)) {
    if (!(URGENCIES as readonly unknown[]).includes(a.urgency)) return { refuse: 'urgency is interactive (a subscription seat that is away is passed over at once) or batch (the default for channel web: its seat is waited for)' }
    urgency = a.urgency as Urgency
  } else if (sub && channel === 'web') urgency = 'batch'
  let requestId: string | undefined
  if (given(a.requestId)) {
    if (typeof a.requestId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(a.requestId)) return { refuse: 'requestId is up to 128 characters of letters, digits and . _ : -' }
    requestId = a.requestId
  }
  // §15.20 paidOption: the paid retry of a job that ended on a subscription. Only the paid call alone (the caller chooses to pay by sending it), never measured.
  let retryOf: string | undefined
  if (given(a.retryOf)) {
    if (typeof a.retryOf !== 'string' || !/^[A-Za-z0-9-]{1,80}$/.test(a.retryOf)) return { refuse: 'retryOf is the video_id of an earlier video ask of yours' }
    if (channels.length !== 1 || channels[0] !== 'api') return { refuse: "retryOf goes with channel api alone: it is the paid call you send after reading the earlier job's paidOption" }
    if (measure) return { refuse: "retryOf is a real ask, not a measure: the earlier job's paidOption already holds the estimate" }
    retryOf = a.retryOf
  }
  return { channel, channels, prompt, video: v.video, model: v.model ?? VIDEO_DEFAULT_MODEL, maxOutputTokens, measure, ...(capUsd !== undefined ? { capUsd } : {}), ...(outputSchema ? { outputSchema } : {}), ...(requestId ? { requestId } : {}), ...(urgency ? { urgency } : {}), ...(accept ? { accept } : {}), ...(programsOnly ? { programsOnly: true as const } : {}), ...(avoid ? { avoid } : {}), ...(retryOf ? { retryOf } : {}) }
}

/**
 * A fingerprint of the channel-neutral request: the video (a file's link without its signature), its window, fps,
 * resolution and processing, the prompt, the schema and the output limit; NOT the channel or the model. The same
 * request answered through another channel or model has the same fingerprint, so runs can be compared.
 */
export function requestFingerprint(a: Pick<VideoAsk, 'prompt' | 'video' | 'maxOutputTokens' | 'outputSchema'>): string {
  const v = a.video
  let url = v.url
  if (v.source === 'file') {
    try {
      const u = new URL(v.url)
      url = `${u.origin}${u.pathname}`
    } catch {
      /* a link already reduced to its host */
    }
  }
  const canon = JSON.stringify([url, v.startS ?? null, v.endS ?? null, v.fps ?? null, v.resolution, v.processing, a.prompt, a.outputSchema ?? null, a.maxOutputTokens])
  return createHash('sha256').update(canon).digest('hex').slice(0, 24)
}

// ---------------------------------------------------------------- the one request object

/** What both Google bodies are built from: the resolved video (a file already uploaded has its Google uri) and the prompt. */
export interface VideoCall {
  /** The uri Google reads: the YouTube watch url, or a Files API uri. */
  uri: string
  /** Set for a file (its type); a YouTube link has none. */
  mime?: string
  startS?: number
  endS?: number
  fps?: number
  resolution: VideoResolution
  processing: VideoProcessing
  model: string
  prompt: string
  maxOutputTokens: number
  outputSchema?: string
}

const offset = (n: number) => `${Number.isInteger(n) ? n : Number(n.toFixed(3))}s`
const LEVEL: Record<VideoResolution, string> = { low: 'MEDIA_RESOLUTION_LOW', medium: 'MEDIA_RESOLUTION_MEDIUM', high: 'MEDIA_RESOLUTION_HIGH' }

export interface VideoRequests {
  /** POST /v1beta/models/{model}:countTokens, the generateContent shape (the only one countTokens takes). */
  count: { url: string; body: Record<string, unknown> }
  /** POST /v1beta/interactions, background. */
  call: { url: string; body: Record<string, unknown> }
}

/**
 * The ONE function that builds the measurement and the real call. Both carry the same video part (uri,
 * mime, offsets, fps, resolution): see videoPartOf, which reads it back out of either, and the test that
 * compares the two. `agentic` has no countTokens form: the count is the static whole video (a LOWER
 * bound of an agentic call's cost: see VIDEO_AGENTIC_CALIBRATION), and the call says `"processing": "agentic"`;
 * a start or end on an agentic ask is the caller's declared window for the estimate and is sent nowhere.
 */
export function videoRequests(c: VideoCall): VideoRequests {
  const static_ = c.processing === 'static'
  const meta = {
    ...(static_ && c.startS !== undefined ? { startOffset: offset(c.startS) } : {}),
    ...(static_ && c.endS !== undefined ? { endOffset: offset(c.endS) } : {}),
    ...(static_ && c.fps !== undefined ? { fps: c.fps } : {}),
  }
  const countPart: Record<string, unknown> = {
    fileData: { fileUri: c.uri, ...(c.mime ? { mimeType: c.mime } : {}) },
    ...(Object.keys(meta).length ? { videoMetadata: meta } : {}),
    mediaResolution: { level: LEVEL[c.resolution] },
  }
  const callPart: Record<string, unknown> = {
    type: 'video',
    uri: c.uri,
    ...(c.mime ? { mime_type: c.mime } : {}),
    resolution: c.resolution,
    processing: static_
      ? {
          type: 'static',
          ...(c.startS !== undefined ? { start_offset: offset(c.startS) } : {}),
          ...(c.endS !== undefined ? { end_offset: offset(c.endS) } : {}),
          ...(c.fps !== undefined ? { fps: c.fps } : {}),
        }
      : 'agentic',
  }
  let schema: unknown
  if (c.outputSchema) {
    try {
      schema = JSON.parse(c.outputSchema)
    } catch {
      schema = undefined
    }
  }
  return {
    count: { url: `${GOOGLE_API}/v1beta/models/${encodeURIComponent(c.model)}:countTokens`, body: { contents: [{ role: 'user', parts: [countPart, { text: c.prompt }] }] } },
    call: {
      url: `${GOOGLE_API}/v1beta/interactions`,
      body: {
        model: c.model,
        input: [callPart, { type: 'text', text: c.prompt }],
        background: true,
        store: true,
        generation_config: { max_output_tokens: c.maxOutputTokens },
        ...(schema !== undefined ? { response_format: { type: 'text', mime_type: 'application/json', schema } } : {}),
      },
    },
  }
}

/** The video part as either body says it, in one normalized shape: the test that the two are the same. */
export interface VideoPart {
  uri: string
  mime?: string
  startS?: number
  endS?: number
  fps?: number
  resolution: VideoResolution
  processing: VideoProcessing
}

const secs = (s: unknown): number | undefined => (typeof s === 'string' && /^\d+(\.\d+)?s$/.test(s) ? Number(s.slice(0, -1)) : undefined)
const RES_OF: Record<string, VideoResolution> = { MEDIA_RESOLUTION_LOW: 'low', MEDIA_RESOLUTION_MEDIUM: 'medium', MEDIA_RESOLUTION_HIGH: 'high' }

export function videoPartOf(which: 'count' | 'call', body: Record<string, unknown>): VideoPart | undefined {
  if (which === 'count') {
    const p = obj((obj((body.contents as unknown[])?.[0])?.parts as unknown[])?.[0])
    const fd = obj(p?.fileData)
    const md = obj(p?.videoMetadata)
    const res = RES_OF[String(obj(p?.mediaResolution)?.level)]
    if (!fd || typeof fd.fileUri !== 'string' || !res) return undefined
    return {
      uri: fd.fileUri,
      ...(typeof fd.mimeType === 'string' ? { mime: fd.mimeType } : {}),
      ...(secs(md?.startOffset) !== undefined ? { startS: secs(md?.startOffset)! } : {}),
      ...(secs(md?.endOffset) !== undefined ? { endS: secs(md?.endOffset)! } : {}),
      ...(typeof md?.fps === 'number' ? { fps: md.fps } : {}),
      resolution: res,
      // countTokens cannot say agentic: it is told apart by the caller, not by this body.
      processing: 'static',
    }
  }
  const p = obj((body.input as unknown[])?.[0])
  if (!p || p.type !== 'video' || typeof p.uri !== 'string') return undefined
  const proc = p.processing
  const po = obj(proc)
  return {
    uri: p.uri,
    ...(typeof p.mime_type === 'string' ? { mime: p.mime_type } : {}),
    ...(secs(po?.start_offset) !== undefined ? { startS: secs(po?.start_offset)! } : {}),
    ...(secs(po?.end_offset) !== undefined ? { endS: secs(po?.end_offset)! } : {}),
    ...(typeof po?.fps === 'number' ? { fps: po.fps } : {}),
    resolution: p.resolution as VideoResolution,
    processing: proc === 'agentic' ? 'agentic' : 'static',
  }
}

// ---------------------------------------------------------------- Google's blocks, typed

/** `seat_error`: a subscription seat's own error (§15.20 `web`): the site's or the bridge's words, in `detail`. */
export type RefusalKind = 'prohibited' | 'recitation' | 'safety' | 'blocked' | 'other' | 'seat_error'
export interface Refusal {
  kind: RefusalKind
  detail: string
}

const KEY_LIKE = /AIza[0-9A-Za-z_-]{20,}/g
/** Google's words, bounded and with anything key-shaped removed. */
export const safeText = (s: unknown, max = 300): string => String(s ?? '').replace(KEY_LIKE, '[key]').replace(/\s+/g, ' ').trim().slice(0, max)

export function errorFields(e: unknown): { error: string; message: string; stack: string } {
  const x = e as { name?: unknown; message?: unknown; stack?: unknown } | null | undefined
  const clean = (v: unknown, max: number) => safeText(String(v ?? '').replace(/https?:\/\/[^\s"')<>]+/g, '[link]'), max)
  return { error: safeText(x?.name, 60), message: clean(x?.message ?? (typeof e === 'string' ? e : ''), 400), stack: clean(String(x?.stack ?? '').split('\n').slice(0, 8).join(' | '), 1200) }
}

/**
 * A Google block as a typed refusal, or undefined when the code is not a block. Reads Interactions'
 * error codes (`prohibited_content`, a URI ending in it) and the generateContent names (`PROHIBITED_CONTENT`,
 * `promptFeedback.blockReason`, `finishReason`).
 */
export function refusalOf(code: unknown, message?: unknown): Refusal | undefined {
  const c = String(code ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '_')
  const has = (w: string) => new RegExp(`(^|_)${w}(_|$)`).test(c)
  const detail = safeText(message) || safeText(code)
  if (has('image') && has('prohibited') ) return { kind: 'prohibited', detail }
  if (has('image') && has('recitation')) return { kind: 'recitation', detail }
  if (has('image') && has('safety')) return { kind: 'safety', detail }
  if (has('image') && has('other')) return { kind: 'other', detail }
  if (has('prohibited') && has('content')) return { kind: 'prohibited', detail }
  if (has('recitation')) return { kind: 'recitation', detail }
  if (has('safety')) return { kind: 'safety', detail }
  if (has('blocklist') || has('spii') || has('language') || (has('content') && has('blocked')) || has('blocked')) return { kind: 'blocked', detail }
  if (c === 'other' || has('content_other')) return { kind: 'other', detail }
  return undefined
}

/** A blocked interaction's reasons wherever Google puts them: errors[], or generateContent-style fields if present. */
export function blockOf(i: Record<string, unknown>): Refusal | undefined {
  for (const e of Array.isArray(i.errors) ? i.errors : []) {
    const o = obj(e)
    const r = refusalOf(o?.code, o?.message)
    if (r) return r
  }
  const pf = obj(i.prompt_feedback) ?? obj(i.promptFeedback)
  const br = pf?.block_reason ?? pf?.blockReason
  if (typeof br === 'string' && br && br !== 'BLOCK_REASON_UNSPECIFIED') return refusalOf(br, pf?.block_reason_message ?? pf?.blockReasonMessage) ?? { kind: 'blocked', detail: safeText(br) }
  const fr = i.finish_reason ?? i.finishReason
  if (typeof fr === 'string' && fr && !['STOP', 'MAX_TOKENS', 'FINISH_REASON_UNSPECIFIED'].includes(fr.toUpperCase())) return refusalOf(fr) ?? { kind: 'other', detail: safeText(fr) }
  return undefined
}

// ---------------------------------------------------------------- Google, through a fetch

export type GoogleFetch = (url: string, init?: Record<string, unknown>) => Promise<Response>

export type GoogleResult<T> = { ok: true; value: T } | { ok: false; status: number; code: string; message: string; refusal?: Refusal; transient?: boolean }

const headers = (key: string, more: Record<string, string> = {}) => ({ 'x-goog-api-key': key, 'Api-Revision': API_REVISION, ...more })

async function asResult<T>(res: Response, ok: (j: Record<string, unknown>) => T): Promise<GoogleResult<T>> {
  let j: Record<string, unknown> = {}
  try {
    j = obj(await res.json()) ?? {}
  } catch {
    // An empty or non-JSON body: the status says it.
  }
  if (res.ok) return { ok: true, value: ok(j) }
  const e = obj(j.error) ?? {}
  const code = typeof e.code === 'string' ? e.code : typeof e.status === 'string' ? e.status.toLowerCase() : `http_${res.status}`
  const message = safeText(e.message) || `Google answered ${res.status}`
  let refusal = refusalOf(code, message)
  if (!refusal && res.status === 400) {
    const reasons = (Array.isArray(e.details) ? e.details : []).map((x) => String(obj(x)?.reason ?? '')).join(' ')
    const text = `${reasons} ${typeof e.message === 'string' ? e.message : ''}`.toLowerCase().replace(/[^a-z0-9]+/g, '_')
    if (/(^|_)prohibited_content(_|$)/.test(text)) refusal = { kind: 'prohibited', detail: message }
    else if (/(^|_)recitation(_|$)/.test(text)) refusal = { kind: 'recitation', detail: message }
  }
  return { ok: false, status: res.status, code, message, ...(refusal ? { refusal } : {}), ...(res.status === 429 || res.status >= 500 ? { transient: true } : {}) }
}

const failed = (e: unknown): GoogleResult<never> => ({ ok: false, status: 0, code: 'network', message: `Google could not be reached (${safeText((e as Error)?.name ?? 'error', 40)})`, transient: true })

export interface Counted {
  tokens: number
  byModality: { video?: number; audio?: number; text?: number; image?: number; document?: number }
}

export async function googleCount(key: string, r: VideoRequests, f: GoogleFetch): Promise<GoogleResult<Counted>> {
  try {
    const res = await f(r.count.url, { method: 'POST', headers: headers(key, { 'Content-Type': 'application/json' }), body: JSON.stringify(r.count.body) })
    return await asResult(res, (j) => {
      const by: Counted['byModality'] = {}
      for (const m of Array.isArray(j.promptTokensDetails) ? j.promptTokensDetails : []) {
        const o = obj(m)
        const k = typeof o?.modality === 'string' ? o.modality.toLowerCase() : ''
        if (k === 'video' || k === 'audio' || k === 'text' || k === 'image' || k === 'document') by[k] = (by[k] ?? 0) + nat(o?.tokenCount)
      }
      return { tokens: nat(j.totalTokens), byModality: by }
    })
  } catch (e) {
    return failed(e)
  }
}

export async function googleCreate(key: string, r: VideoRequests, f: GoogleFetch): Promise<GoogleResult<{ id: string; status: string }>> {
  try {
    const res = await f(r.call.url, { method: 'POST', headers: headers(key, { 'Content-Type': 'application/json' }), body: JSON.stringify(r.call.body) })
    const out = await asResult(res, (j) => ({ id: typeof j.id === 'string' ? j.id : '', status: typeof j.status === 'string' ? j.status : 'in_progress' }))
    return out.ok && !out.value.id ? { ok: false, status: 502, code: 'no_id', message: 'Google answered the create without an interaction id' } : out
  } catch (e) {
    return failed(e)
  }
}

export interface Interaction {
  status: string
  text: string
  usage?: VideoUsage
  block?: Refusal
  errors: { code: string; message: string }[]
}

/** The answer text: the `text` of the `model_output` steps' content, in order. */
export function answerTextOf(j: Record<string, unknown>): string {
  const out: string[] = []
  for (const s of Array.isArray(j.steps) ? j.steps : []) {
    const o = obj(s)
    if (o?.type !== 'model_output') continue
    for (const c of Array.isArray(o.content) ? o.content : []) {
      const t = obj(c)
      if (t?.type === 'text' && typeof t.text === 'string') out.push(t.text)
    }
  }
  return out.join('')
}

export async function googleGet(key: string, id: string, f: GoogleFetch): Promise<GoogleResult<Interaction>> {
  try {
    const res = await f(`${GOOGLE_API}/v1beta/interactions/${encodeURIComponent(id)}`, { method: 'GET', headers: headers(key) })
    return await asResult(res, (j) => {
      const block = blockOf(j)
      const usage = usageOf(j.usage)
      return {
        status: typeof j.status === 'string' ? j.status : 'in_progress',
        text: answerTextOf(j),
        ...(usage ? { usage } : {}),
        ...(block ? { block } : {}),
        errors: (Array.isArray(j.errors) ? j.errors : []).slice(0, 5).map((e) => ({ code: safeText(obj(e)?.code, 120), message: safeText(obj(e)?.message) })),
      }
    })
  } catch (e) {
    return failed(e)
  }
}

/**
 * Best effort: stops a running background interaction (`POST /v1beta/interactions/{id}/cancel`; its status goes to `cancelled`). Google's docs do not
 * say that a cancelled call is billed only for what it used. true when Google accepted the request. Never throws.
 */
export async function googleCancel(key: string, id: string, f: GoogleFetch): Promise<boolean> {
  try {
    return (await f(`${GOOGLE_API}/v1beta/interactions/${encodeURIComponent(id)}/cancel`, { method: 'POST', headers: headers(key) })).ok
  } catch {
    return false
  }
}

/** Best effort: the interaction (and its stored copy of the video's answer) is removed once read. Never throws. */
export async function googleDeleteInteraction(key: string, id: string, f: GoogleFetch): Promise<boolean> {
  try {
    return (await f(`${GOOGLE_API}/v1beta/interactions/${encodeURIComponent(id)}`, { method: 'DELETE', headers: headers(key) })).ok
  } catch {
    return false
  }
}

export async function googleDeleteFile(key: string, name: string, f: GoogleFetch): Promise<boolean> {
  try {
    if (!/^files\/[A-Za-z0-9_-]{1,80}$/.test(name)) return false
    return (await f(`${GOOGLE_API}/v1beta/${name}`, { method: 'DELETE', headers: { 'x-goog-api-key': key } })).ok
  } catch {
    return false
  }
}

/** A file kept at Google's Files API: its `uri` is the video part's. */
export interface GoogleFile {
  name: string
  uri: string
  mime: string
}

/**
 * Stream a body to the Files API (resumable upload, start then upload+finalize) and wait for ACTIVE.
 * `size` is the object's byte length (the finalize call carries its Content-Length). The body is never
 * held whole here: it is the stream the source answered with.
 */
export async function googleUpload(key: string, o: { body: unknown; size: number; mime: string; name: string }, f: GoogleFetch, wait: { sleep?: (ms: number) => Promise<void>; now?: () => number; activeMs?: number } = {}): Promise<GoogleResult<GoogleFile>> {
  const sleep = wait.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const now = wait.now ?? Date.now
  try {
    const start = await f(`${GOOGLE_API}/upload/v1beta/files`, {
      method: 'POST',
      headers: {
        'x-goog-api-key': key,
        'X-Goog-Upload-Protocol': 'resumable',
        'X-Goog-Upload-Command': 'start',
        'X-Goog-Upload-Header-Content-Length': String(o.size),
        'X-Goog-Upload-Header-Content-Type': o.mime,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ file: { display_name: o.name.slice(0, 60) } }),
    })
    const url = start.headers.get('x-goog-upload-url')
    if (!start.ok || !url) return await asResult(start, () => ({ name: '', uri: '', mime: o.mime })).then((r) => (r.ok ? { ok: false as const, status: 502, code: 'no_upload_url', message: 'Google gave no upload address for the file' } : r))
    const up = await f(url, { method: 'POST', headers: { 'Content-Length': String(o.size), 'X-Goog-Upload-Offset': '0', 'X-Goog-Upload-Command': 'upload, finalize' }, body: o.body, duplex: 'half' })
    const made = await asResult(up, (j) => {
      const file = obj(j.file) ?? {}
      return { name: typeof file.name === 'string' ? file.name : '', uri: typeof file.uri === 'string' ? file.uri : '', mime: typeof file.mimeType === 'string' ? file.mimeType : o.mime, state: String(file.state ?? '') }
    })
    if (!made.ok) return made
    if (!made.value.name || !made.value.uri) return { ok: false, status: 502, code: 'no_file', message: 'Google answered the upload without a file' }
    const until = now() + (wait.activeMs ?? VIDEO_FILE_ACTIVE_MS)
    let state = made.value.state
    while (state !== 'ACTIVE') {
      if (state === 'FAILED') return { ok: false, status: 422, code: 'file_failed', message: 'Google could not process the video file' }
      if (now() > until) return { ok: false, status: 504, code: 'file_not_active', message: 'Google had not finished processing the video file in time', transient: true }
      await sleep(3000)
      const got = await asResult(await f(`${GOOGLE_API}/v1beta/${made.value.name}`, { method: 'GET', headers: { 'x-goog-api-key': key } }), (j) => String(j.state ?? ''))
      if (!got.ok) return got
      state = got.value
    }
    return { ok: true, value: { name: made.value.name, uri: made.value.uri, mime: made.value.mime } }
  } catch (e) {
    return failed(e)
  }
}
