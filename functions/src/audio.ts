import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { TRANSFER, type OutboxFile } from './bridgefiles.js'
import { FILE_ALONE, REQUEST_FILES, bridgeTakes, chatFor, refusingLine, siteSearchOf, takesOf, takesStep, type RequestBody, type SiteCatalog } from './bridgeseats.js'
import { answerJson, schemaCheck, schemaPrompt } from './frontdoor.js'
import { NONE_TOOL, isProgram, programBody, withModes } from './programseats.js'
import { storageHost } from './askimages.js'
import { providerOf } from './subseats.js'
import type { PaymentRecord } from './paidkey.js'
import type { GeneralMark } from './generalask.js'
import { GOOGLE_API, VIDEO_ASK_MAX_USD, VIDEO_MAX_S, VIDEO_OUTPUT_DEFAULT, VIDEO_OUTPUT_MAX, VIDEO_PRICES, VIDEO_PRICES_SOURCE, VIDEO_PRICES_STALE_DAYS, type Refusal, type VideoRequests, type VideoUsage } from './video.js'


export type AudioChannel = 'cli' | 'web'
export type AudioVendor = 'google' | 'nous' | 'openai' | 'anthropic'
export const AUDIO_REFUSAL_SKIPS: readonly AudioVendor[] = ['google']
export const AUDIO_CHANNELS: readonly AudioChannel[] = ['cli', 'web']

export const AUDIO_ORDER: ReadonlyArray<{ readonly site: string; readonly channel: AudioChannel; readonly vendor: AudioVendor }> = [
  { site: 'antigravity', channel: 'cli', vendor: 'google' },
  { site: 'hermes', channel: 'cli', vendor: 'nous' },
  { site: 'codex', channel: 'cli', vendor: 'openai' },
  { site: 'gemini.google.com', channel: 'web', vendor: 'google' },
  { site: 'claude.ai', channel: 'web', vendor: 'anthropic' },
]

export const AUDIO_PART_MAX_S = 900
export const AUDIO_PART_SLACK_S = 1
/** A reply's time may run this far past the part's length and is held to it (a model rounds its last end up). */
export const AUDIO_TIME_SLACK_S = 1
/** The caller's note, at most. */
export const AUDIO_PROMPT_MAX = 2000
export const AUDIO_WHY_MAX = 500
/** A job open this long ends `timeout` (five seats in turn, each with the bridge's own deadline). */
export const AUDIO_JOB_MAX_MS = 3 * 3600_000

/** The types taken: MP3, M4A (MP4 audio) and WAV. The aliases are the same formats under the names a link may carry. */
export const AUDIO_MIMES = ['audio/mpeg', 'audio/mp4', 'audio/wav'] as const
export const AUDIO_MIME_ALIASES: Readonly<Record<string, (typeof AUDIO_MIMES)[number]>> = {
  'audio/mp3': 'audio/mpeg',
  'audio/m4a': 'audio/mp4',
  'audio/x-m4a': 'audio/mp4',
  'audio/x-wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'audio/vnd.wave': 'audio/wav',
}
export const audioMimeOf = (s: string): (typeof AUDIO_MIMES)[number] | undefined => {
  const t = s.split(';')[0]!.trim().toLowerCase()
  return (AUDIO_MIMES as readonly string[]).includes(t) ? (t as (typeof AUDIO_MIMES)[number]) : AUDIO_MIME_ALIASES[t]
}
export const audioExtOf = (mime: string): string => (mime === 'audio/mpeg' ? 'mp3' : mime === 'audio/mp4' ? 'm4a' : 'wav')

/** What the seat is asked to answer with: segments in seconds from the start of THIS file. */
export const AUDIO_SCHEMA = JSON.stringify({ type: 'array', items: { type: 'object', properties: { start: { type: 'number' }, end: { type: 'number' }, text: { type: 'string' } }, required: ['text'] } })

// ---------------------------------------------------------------- the ask

export interface AudioSpec {
  /** The caller's link (a Google Cloud Storage host, signed); reduced to its host on the job once it has been used. */
  url: string
  /** The part's absolute start in seconds of the original. */
  startS: number
  mime?: (typeof AUDIO_MIMES)[number]
}

export interface AudioAsk {
  /** The groups of seats asked, never reordered: cli (antigravity, hermes, codex) and/or web (gemini chat, claude.ai chat). Empty for `channel: "api"` alone. */
  channels: AudioChannel[]
  /** `api` is in the channel list (always last): the paid call follows the seats, or is the whole ask. Needs `capUsd` (a measure does not). */
  paid: boolean
  /** The most the paid call may cost (dollars, above 0, at most VIDEO_ASK_MAX_USD); with `paid`. */
  capUsd?: number
  /** The Gemini model of the paid call, when the caller named one (`audio.model`); else the cheapest the table prices for audio (audioDefaultModel). */
  model?: string
  /** The paid call's output limit, and the output allowance in its estimate. */
  maxOutputTokens: number
  /** Price the paid call (count its tokens) and answer, free: no job, nothing sent to a model. */
  measure: boolean
  /** The caller's note beside the fixed instruction (a language, say). */
  prompt?: string
  audio: AudioSpec
  requestId?: string
  retryOf?: string
  why?: string
  /** §15.22 the ask was made with `need`: what it said, so a read of the job answers in the general shape. Set by the general ask after the ask is read. */
  general?: GeneralMark
  /** §15.22 slice 3: the plans the operator's scheme lists; a seat of another plan is passed over. Absent: every plan (set by the general ask only). */
  plans?: readonly string[]
  urgency: 'interactive' | 'batch'
}

export const AUDIO_ASK_FIELDS = ['kind', 'audio', 'prompt', 'channel', 'requestId', 'retryOf', 'why', 'urgency', 'wait', 'spend', 'measure', 'maxOutputTokens'] as const
const AUDIO_LINE = `audio is { url, start?, mime?, model? }: url is an https link to one part of audio on Google Cloud Storage (storage.googleapis.com, firebasestorage.googleapis.com or *.storage.googleapis.com), start is where the part begins in the original, in seconds (default 0), mime is one of ${AUDIO_MIMES.join(', ')} when the link does not say, model (the paid call only) is a priced Gemini model id`
const CHANNEL_LINE = 'channel is "cli", "web", "api" or a list of them in order: ["cli","web"], ["web","api"], ["cli","api"] or ["cli","web","api"] (cli is antigravity, hermes, codex; web is gemini.google.com, claude.ai; api is the paid call, on your own Google key, and may come only last)'

const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined)
const given = (v: unknown) => v !== undefined && v !== null

/**
 * The ask's channel field as the groups of seats it names, and whether the paid call is in it; refused in words. `api` alone, or last of a list
 * (nothing is sent to a paid seat and then back to a subscription); anywhere else is refused.
 */
export function audioChannelsOf(raw: unknown): { channels: AudioChannel[]; api: boolean } | { refuse: string } {
  const list = Array.isArray(raw) ? raw : [raw]
  if (!list.length || list.length > AUDIO_CHANNELS.length + 1) return { refuse: CHANNEL_LINE }
  const out: Array<AudioChannel | 'api'> = []
  for (const c of list) {
    if (c !== 'api' && !(AUDIO_CHANNELS as readonly unknown[]).includes(c)) return { refuse: CHANNEL_LINE }
    if (out.includes(c as AudioChannel)) return { refuse: `channel names ${String(c)} twice` }
    out.push(c as AudioChannel | 'api')
  }
  const at = out.indexOf('api')
  if (at >= 0 && at !== out.length - 1) return { refuse: 'in channel, api (the paid call) may come only last: nothing is sent to a paid seat and then back to a subscription' }
  return { channels: AUDIO_CHANNELS.filter((c) => out.includes(c)), api: at >= 0 }
}

/** The ask read, or the words that refuse it. Run only while ASK_AUDIO is on. Never echoes the link. */
export function audioAskOf(raw: unknown, where: string): AudioAsk | { refuse: string } {
  const a = obj(raw)
  if (!a) return { refuse: `${where} takes a JSON object` }
  const extra = Object.keys(a).filter((k) => !(AUDIO_ASK_FIELDS as readonly string[]).includes(k))
  if (extra.length) return { refuse: `${where} with kind audio takes ${AUDIO_ASK_FIELDS.join(', ')}; not ${extra.slice(0, 5).join(', ')}` }
  if (a.kind !== 'audio') return { refuse: 'kind is audio' }
  const au = obj(a.audio)
  if (!au) return { refuse: AUDIO_LINE }
  const badKey = Object.keys(au).filter((k) => !['url', 'start', 'mime', 'model'].includes(k))
  if (badKey.length) return { refuse: `audio takes url, start, mime and model; not ${badKey.slice(0, 5).join(', ')}` }
  if (typeof au.url !== 'string' || !au.url.trim() || au.url.length > 2048) return { refuse: AUDIO_LINE }
  let u: URL
  try {
    u = new URL(au.url.trim())
  } catch {
    return { refuse: `audio.url is not a link. ${AUDIO_LINE}` }
  }
  if (u.protocol !== 'https:') return { refuse: 'audio.url must be https' }
  if (u.username || u.password || u.port) return { refuse: 'audio.url takes no credentials or port' }
  if (!storageHost(u.hostname.toLowerCase())) return { refuse: `audio.url on ${u.hostname.slice(0, 80)} is not taken: ${AUDIO_LINE}` }
  let startS = 0
  if (given(au.start)) {
    if (typeof au.start !== 'number' || !Number.isFinite(au.start) || au.start < 0 || au.start > VIDEO_MAX_S) return { refuse: `audio.start is a number of seconds from 0 to ${VIDEO_MAX_S}` }
    startS = au.start
  }
  let mime: AudioSpec['mime']
  if (given(au.mime)) {
    const m = typeof au.mime === 'string' ? audioMimeOf(au.mime) : undefined
    if (!m) return { refuse: `audio.mime is one of ${AUDIO_MIMES.join(', ')} (or ${Object.keys(AUDIO_MIME_ALIASES).join(', ')}); no other type is taken` }
    mime = m
  }
  let channels: AudioChannel[] = [...AUDIO_CHANNELS]
  let paid = false
  if (given(a.channel)) {
    const c = audioChannelsOf(a.channel)
    if ('refuse' in c) return c
    channels = c.channels
    paid = c.api
  }
  // The paid call's own fields (§15.21 the api leg): its model, its output limit, its cap, and the free measure of it. A subscription seat costs nothing per ask, so none of them goes without api.
  let model: string | undefined
  if (given(au.model)) {
    if (!paid) return { refuse: 'audio.model goes with api in channel: only the paid call names a model' }
    if (typeof au.model !== 'string' || !/^[a-z0-9][a-z0-9.-]{2,60}$/.test(au.model)) return { refuse: 'audio.model is a Gemini model id, such as gemini-3.5-flash-lite' }
    model = au.model
  }
  let maxOutputTokens = VIDEO_OUTPUT_DEFAULT
  if (given(a.maxOutputTokens)) {
    if (!paid) return { refuse: 'maxOutputTokens goes with api in channel: it is the paid call\'s output limit' }
    if (typeof a.maxOutputTokens !== 'number' || !Number.isInteger(a.maxOutputTokens) || a.maxOutputTokens < 1 || a.maxOutputTokens > VIDEO_OUTPUT_MAX) return { refuse: `maxOutputTokens is a whole number from 1 to ${VIDEO_OUTPUT_MAX}` }
    maxOutputTokens = a.maxOutputTokens
  }
  const measure = given(a.measure) ? a.measure : false
  if (typeof measure !== 'boolean') return { refuse: 'measure is true or false' }
  if (measure && !paid) return { refuse: 'measure prices the paid call (api); a subscription seat costs nothing per ask, so there is nothing to measure. Add api to channel to measure it' }
  let capUsd: number | undefined
  if (given(a.spend)) {
    if (!paid) return { refuse: 'spend goes with api in channel: only the paid call costs anything' }
    const s = obj(a.spend)
    const cap = s && Object.keys(s).length === 1 ? s.capUsd : undefined
    if (typeof cap !== 'number' || !Number.isFinite(cap) || cap <= 0) return { refuse: `spend is { capUsd: <dollars above 0, at most ${VIDEO_ASK_MAX_USD}> }` }
    if (cap > VIDEO_ASK_MAX_USD) return { refuse: `spend.capUsd is at most ${VIDEO_ASK_MAX_USD} dollars for an audio ask` }
    capUsd = cap
  } else if (paid && !measure) return { refuse: `an audio ask with api in channel must carry spend: { capUsd: <dollars, at most ${VIDEO_ASK_MAX_USD}> }: the paid call is billed per token on your own Google key. To see the cost first, send measure: true (free)` }
  let prompt: string | undefined
  if (given(a.prompt)) {
    if (typeof a.prompt !== 'string') return { refuse: 'prompt is text' }
    const t = a.prompt.trim()
    if (t.length > AUDIO_PROMPT_MAX) return { refuse: `prompt is over ${AUDIO_PROMPT_MAX} characters` }
    if (t) prompt = t
  }
  let requestId: string | undefined
  if (given(a.requestId)) {
    if (typeof a.requestId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(a.requestId)) return { refuse: 'requestId is up to 128 characters of letters, digits and . _ : -' }
    requestId = a.requestId
  }
  let retryOf: string | undefined
  let why: string | undefined
  if (given(a.retryOf)) {
    if (typeof a.retryOf !== 'string' || !/^[A-Za-z0-9-]{1,80}$/.test(a.retryOf)) return { refuse: 'retryOf is the audio_id of an earlier ask' }
    if (measure) return { refuse: 'retryOf is a real ask, not a measure' }
    retryOf = a.retryOf
    if (typeof a.why !== 'string' || !a.why.trim()) return { refuse: 'why is required with retryOf: say, in your words, why the first answer was not accepted' }
    if (a.why.trim().length > AUDIO_WHY_MAX) return { refuse: `why is at most ${AUDIO_WHY_MAX} characters` }
    why = a.why.trim()
  } else if (given(a.why)) return { refuse: 'why goes with retryOf' }
  let urgency: AudioAsk['urgency'] = 'batch'
  if (given(a.urgency)) {
    if (a.urgency !== 'interactive' && a.urgency !== 'batch') return { refuse: 'urgency is interactive (a seat that is away is passed over at once) or batch (the default: a seat that is only away is waited for)' }
    urgency = a.urgency
  }
  return { channels, paid, ...(capUsd !== undefined ? { capUsd } : {}), ...(model ? { model } : {}), maxOutputTokens, measure, ...(prompt ? { prompt } : {}), audio: { url: u.toString(), startS, ...(mime ? { mime } : {}) }, ...(requestId ? { requestId } : {}), ...(retryOf ? { retryOf, why: why! } : {}), urgency }
}

// ---------------------------------------------------------------- the paid leg: price, requests, estimate, bill

export const AUDIO_PRICES_READ = '2026-12-18'
/** Google's audio tokens a second (the audio understanding page): the reference part's size for the default model. */
export const AUDIO_TOKENS_PER_S = 32

export type AudioPrice = { ok: true; model: string; inUsd: number; audioInUsd: number; outUsd: number } | { ok: false; why: string }

const dayOfMs = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const round6 = (n: number) => Math.round(n * 1e6) / 1e6

/** The models the table gives an audio input rate on a day, cheapest first (by the reference part: a full part's audio plus the default output allowance). */
export function audioPricedModels(now = Date.now()): string[] {
  const today = dayOfMs(now)
  const cost = (p: { audioInUsd: number; outUsd: number }) => (AUDIO_PART_MAX_S * AUDIO_TOKENS_PER_S * p.audioInUsd + VIDEO_OUTPUT_DEFAULT * p.outUsd) / 1_000_000
  return Object.entries(VIDEO_PRICES)
    .flatMap(([model, points]) => {
      const p = [...points].reverse().find((x) => x.from <= today) ?? points[0]!
      return p.audioInUsd === undefined ? [] : [{ model, c: cost({ audioInUsd: p.audioInUsd, outUsd: p.outUsd }) }]
    })
    .sort((a, b) => a.c - b.c || a.model.localeCompare(b.model))
    .map((x) => x.model)
}

/** The model an audio ask gets when it names none: the cheapest the table prices for audio (never a model chosen by name in code). Undefined only when the table is stale or has none. */
export const audioDefaultModel = (now = Date.now(), read = AUDIO_PRICES_READ): string | undefined => (audioPriceOf(audioPricedModels(now)[0] ?? '', now, read).ok ? audioPricedModels(now)[0] : undefined)

/** The model's price for audio on a day, or the words that refuse it (never a guess). */
export function audioPriceOf(model: string, now = Date.now(), read = AUDIO_PRICES_READ): AudioPrice {
  const age = (now - Date.parse(`${read}T00:00:00Z`)) / 86_400_000
  if (age > VIDEO_PRICES_STALE_DAYS) return { ok: false, why: `bloomwinnow's price table for Gemini audio was read on ${read} (${VIDEO_PRICES_SOURCE}) and is over ${VIDEO_PRICES_STALE_DAYS} days old, so an audio ask on the paid route is refused until it is read again` }
  const points = Object.hasOwn(VIDEO_PRICES, model) ? VIDEO_PRICES[model] : undefined
  const priced = audioPricedModels(now)
  const named = priced.length ? `priced for audio: ${priced.join(', ')}` : 'no model is priced for audio'
  if (!points) return { ok: false, why: `no price is known for the model ${model.slice(0, 60)}, so it is refused rather than guessed (${named})` }
  const today = dayOfMs(now)
  const p = [...points].reverse().find((x) => x.from <= today) ?? points[0]!
  if (p.audioInUsd === undefined) return { ok: false, why: `Google's pricing page (read ${read}) names no audio input price for ${model}, so it is refused rather than guessed (${named})` }
  return { ok: true, model, inUsd: p.inUsd, audioInUsd: p.audioInUsd, outUsd: p.outUsd }
}

/** The mime type Google is told (its list of audio types names M4A as audio/m4a; MP3 and WAV as they are). */
export const googleAudioMime = (mime: string): string => (mime === 'audio/mp4' ? 'audio/m4a' : mime)

export interface AudioCall {
  /** The Files API uri. */
  uri: string
  mime: string
  model: string
  prompt: string
  maxOutputTokens: number
}

/**
 * The ONE function that builds the measurement and the real call (as videoRequests does): both carry the same audio part and the same prompt
 * (audioPrompt) and the same format (AUDIO_SCHEMA, as the seats' prompt carries it; the call also sends it as its response format).
 */
export function audioRequests(c: AudioCall): VideoRequests {
  const mime = googleAudioMime(c.mime)
  return {
    count: { url: `${GOOGLE_API}/v1beta/models/${encodeURIComponent(c.model)}:countTokens`, body: { contents: [{ role: 'user', parts: [{ fileData: { fileUri: c.uri, mimeType: mime } }, { text: c.prompt }] }] } },
    call: {
      url: `${GOOGLE_API}/v1beta/interactions`,
      body: {
        model: c.model,
        input: [{ type: 'audio', uri: c.uri, mime_type: mime }, { type: 'text', text: c.prompt }],
        background: true,
        store: true,
        generation_config: { max_output_tokens: c.maxOutputTokens },
        response_format: { type: 'text', mime_type: 'application/json', schema: JSON.parse(AUDIO_SCHEMA) as unknown },
      },
    },
  }
}

/** The worst case before the call: the counted audio at the audio rate, the rest of the input at the text rate, and the whole output allowance. */
export function audioEstimate(c: { tokens: number; byModality: { audio?: number } }, maxOutputTokens: number, p: { inUsd: number; audioInUsd: number; outUsd: number }): { inputCostUsd: number; estimatedCostUsd: number } {
  const audio = Math.min(c.byModality.audio ?? c.tokens, c.tokens)
  const inputCostUsd = round6((audio * p.audioInUsd + (c.tokens - audio) * p.inUsd) / 1_000_000)
  return { inputCostUsd, estimatedCostUsd: round6(inputCostUsd + (maxOutputTokens * p.outUsd) / 1_000_000) }
}

/** The bill from Google's usage: audio input at the audio rate (all input, when Google reports no split: the dearer side), other input at the text rate, output and thinking as output. */
export function audioCostOf(u: Pick<VideoUsage, 'inputTokens' | 'outputTokens' | 'thoughtTokens' | 'toolUseTokens' | 'inputByModality'>, p: { inUsd: number; audioInUsd: number; outUsd: number }): number {
  const input = u.inputTokens + u.toolUseTokens
  const audio = Math.min(u.inputByModality.audio ?? input, input)
  return round6((audio * p.audioInUsd + (input - audio) * p.inUsd + (u.outputTokens + u.thoughtTokens) * p.outUsd) / 1_000_000)
}

/** The part's fingerprint: its link without the signature, its start (for comparing runs of the same part). */
export function audioFingerprint(a: Pick<AudioAsk, 'audio'>): string {
  let url = a.audio.url
  try {
    const u = new URL(url)
    url = `${u.origin}${u.pathname}`
  } catch {
    /* a link already reduced to its host */
  }
  return createHash('sha256').update(JSON.stringify([url, a.audio.startS])).digest('hex').slice(0, 24)
}

// ---------------------------------------------------------------- the seats

/** A seat of the order that the bridge's catalogs publish for audio. */
export interface AudioSeat {
  site: string
  /** The catalog's label, for words. */
  name: string
  mode: string
  channel: AudioChannel
  /** A program surface (its request is a program's) rather than a chat site. */
  program: boolean
  /** The most bytes one audio file may be (`takes.bytesByKind.audio`, else `takes.bytes`, else §13's 50 MB). */
  maxBytes: number
  refusing?: string
}

const labelOf = (cat: SiteCatalog | undefined, site: string) => (typeof cat?.label === 'string' && cat.label.trim() ? cat.label.trim().slice(0, 60) : site)

export function seatOf(cats: ReadonlyArray<SiteCatalog>, e: (typeof AUDIO_ORDER)[number]): AudioSeat | { why: string } {
  const found = cats.find((c) => c.site === e.site)
  // A program that publishes no modes (`modes: []`, its `takes` at the top: antigravity, codex, hermes) is read as its one implicit mode.
  const cat = found ? withModes(found) : undefined
  if (!cat) return { why: `${e.site}: not on your bridge` }
  if (isProgram(cat) !== (e.channel === 'cli')) return { why: `${labelOf(cat, e.site)}: is ${isProgram(cat) ? 'a program' : 'a chat site'} on your bridge, not a ${e.channel === 'cli' ? 'program' : 'chat site'}` }
  let why = `${labelOf(cat, e.site)}: its catalog lists no mode that takes audio`
  for (const m of cat.modes) {
    const t = takesOf(cat, m.id)
    if (!t) continue
    if (!t.kinds.includes('audio')) why = `${labelOf(cat, e.site)}: its catalog's takes list no audio`
    else if (!t.hearsKinds?.includes('audio')) why = `${labelOf(cat, e.site)}: its catalog does not say it hears audio (takes.hears)`
    else if (!t.chats.includes('ordinary')) why = `${labelOf(cat, e.site)}: takes audio only in a temporary chat, which this ask does not use`
    else if (!takesStep(cat, m.id, 'respond')) why = `${labelOf(cat, e.site)}: takes no respond step`
    else if (!bridgeTakes(cat, m.id, 'respond', { root: `${cat.site}@bridge`, tools: [] })?.kinds.includes('audio')) why = `${labelOf(cat, e.site)}: the bridge takes no audio file for it`
    else return { site: cat.site, name: labelOf(cat, e.site), mode: m.id, channel: e.channel, program: isProgram(cat), maxBytes: t.bytesByKind?.audio ?? t.bytes ?? TRANSFER.perArtifact, ...(refusingLine(cat, m.id) ? { refusing: refusingLine(cat, m.id)! } : {}) }
  }
  return { why }
}

export const audioSeats = (cats: ReadonlyArray<SiteCatalog>): AudioSeat[] => AUDIO_ORDER.flatMap((e) => {
  const s = seatOf(cats, e)
  return 'why' in s ? [] : [s]
})

/** What a plan from `from` found: the seat to ask next, or every pass on the way (in words) and whether any was only away. */
export type AudioPlan = { ok: true; seat: AudioSeat; cat: SiteCatalog; index: number; passed: AudioPassed[] } | { ok: false; passed: AudioPassed[]; away?: true; index: number }

/** A seat that was passed over (its error), or whose answer the caller rejected. */
export interface AudioPassed {
  site: string
  channel: AudioChannel
  why: string
  /** The seat answered and the caller rejected it with retryOf: its `why` is the caller's words. */
  rejected?: true
  /** The job the rejection started. */
  retriedBy?: string
  /** The seat was never in play: its catalog does not publish audio hearing (said when the order is exhausted). */
  notInOrder?: true
  /** The seat refused the audio on content grounds (its vendor's other seats are then skipped, see AUDIO_REFUSAL_SKIPS). */
  contentRefusal?: true
  /** The seat was not asked: its vendor's seat refused the audio on content grounds before it. */
  skipped?: true
}

/**
 * The next seat to ask, from `from` in the order, among the groups the ask names: a seat the catalogs do not put in play, one the file is
 * too big for, and one the bridge cannot take it now (`problem`) are passed over, each with its words. A seat that is only away is
 * `away`: the caller may wait for it (urgency batch). Pure but for the two functions it is given.
 */
export async function audioPlan(w: { catalogs(uid: string): Promise<SiteCatalog[]>; problem(uid: string, site: string): Promise<string | undefined> }, uid: string, o: { channels: readonly AudioChannel[]; from: number; plans?: readonly string[]; bytes?: number; away?: (problem: string) => boolean; skip?: ReadonlyArray<{ vendor: AudioVendor; because: string }> }): Promise<AudioPlan> {
  const cats = (await w.catalogs(uid)).map(withModes)
  const passed: AudioPassed[] = []
  let away = false
  // The seats before `from` were asked (or rejected) already and are named by the job; the ones the catalogs never put in play are named here, so an exhausted order names every seat.
  for (let i = 0; i < o.from && i < AUDIO_ORDER.length; i++) {
    const e = AUDIO_ORDER[i]!
    const s = o.channels.includes(e.channel) ? seatOf(cats, e) : undefined
    if (s && 'why' in s) passed.push({ site: e.site, channel: e.channel, why: s.why, notInOrder: true })
  }
  for (let i = o.from; i < AUDIO_ORDER.length; i++) {
    const e = AUDIO_ORDER[i]!
    if (!o.channels.includes(e.channel)) continue
    const s = seatOf(cats, e)
    if ('why' in s) {
      passed.push({ site: e.site, channel: e.channel, why: s.why, notInOrder: true })
      continue
    }
    if (o.plans) {
      const cat = cats.find((c) => c.site === s.site)
      const plan = cat ? providerOf(cat)?.sub : undefined
      if (!plan || !o.plans.includes(plan)) {
        passed.push({ site: e.site, channel: e.channel, why: `${s.name}: its plan is not in your scheme`, notInOrder: true })
        continue
      }
    }
    // A vendor whose seat refused the audio on content grounds is not asked again, by its other seats: passed over, in words.
    const skipped = o.skip?.find((k) => k.vendor === e.vendor)
    if (skipped) {
      passed.push({ site: e.site, channel: e.channel, why: `${s.name}: not asked: ${skipped.because}`, skipped: true })
      continue
    }
    if (o.bytes !== undefined && o.bytes > s.maxBytes) {
      passed.push({ site: e.site, channel: e.channel, why: `${s.name}: takes audio files of at most ${Math.round(s.maxBytes / 1024 / 1024)} MB; this one is ${Math.round(o.bytes / 1024 / 1024)} MB` })
      continue
    }
    if (s.refusing) {
      passed.push({ site: e.site, channel: e.channel, why: `${s.name}: ${s.refusing}` })
      continue
    }
    const problem = await w.problem(uid, s.site)
    if (problem) {
      passed.push({ site: e.site, channel: e.channel, why: `${s.name}: ${problem}` })
      if (o.away?.(problem)) away = true
      continue
    }
    return { ok: true, seat: s, cat: cats.find((c) => c.site === s.site)!, index: i, passed }
  }
  return { ok: false, passed, ...(away ? { away: true as const } : {}), index: AUDIO_ORDER.length }
}

// ---------------------------------------------------------------- the request

/** What the seat is told, before the format: a verbatim transcript, not a summary, in seconds from the start of THIS file. */
export function audioPrompt(note?: string): string {
  return (
    'Transcribe the speech in the audio file attached to this message, word for word. This is a verbatim transcript: write down every word that is said, in the language it is said in, and leave nothing out. ' +
    'Do not summarize, paraphrase, shorten, translate, correct or comment, and do not describe the file. ' +
    'Split the transcript into segments, each a sentence or a phrase of at most about 30 seconds, in the order they are said. ' +
    "Give each segment's start and end as numbers of seconds from the start of THIS file (0 is the first moment of this file, not of any longer recording). Where nobody speaks, write no segment." +
    (note ? `\n\nA note from the person who sent it: ${note}` : '')
  )
}

/** The request's id: the job's and the seat's place in the order, so a step that runs twice writes (and finds) the one request. */
export const audioRequestId = (jobId: string, index: number) => `brq_audio_${jobId}_${index}`
export const audioRepairRequestId = (jobId: string, index: number) => `brq_audio_${jobId}_${index}_repair`

/** The one bridge request: respond, an ordinary chat as by hand (a program has none), no tools but a program's own default, no model named, the file. */
export function audioBody(note: string | undefined, seat: AudioSeat, cat: SiteCatalog | undefined, file: OutboxFile): RequestBody {
  // A site whose web search cannot be turned off is asked for its acceptance (acceptSiteSearch, below) and still told to answer from the file alone.
  const alone = !seat.program && siteSearchOf(cat, seat.mode).acceptSiteSearch ? `${FILE_ALONE}\n\n` : ''
  const content = schemaPrompt(`${alone}${audioPrompt(note)}`, AUDIO_SCHEMA)
  // A program's request is a program's (programBody: its default tools open the file, no `chat`, no model named); a site's is the web seat's.
  if (seat.program) return programBody({ site: seat.site, catalog: cat, mode: seat.mode, step: 'respond', seat: { route: seat.mode, tools: undefined, model: undefined, permissions: undefined }, input: [{ role: 'user', content }], files: [file], grounding: false, images: true, own: true })
  const chat = chatFor('respond', cat, seat.mode, { root: `${seat.site}@bridge`, tools: [] })
  return { site: seat.site, mode: seat.mode, tools: [], ...(chat ? { chat } : {}), input: [{ role: 'user', content }], step: 'respond', deadline_ms: null, ...siteSearchOf(cat, seat.mode), [REQUEST_FILES]: [file] }
}

/** How much of a reply the repair request quotes back. */
export const AUDIO_REPAIR_QUOTE_MAX = 30_000

/** The one repair: a new chat, no file (the audio is not sent twice), the reply and its errors quoted, the same format asked again. */
export function audioRepairBody(note: string | undefined, seat: AudioSeat, cat: SiteCatalog | undefined, reply: string, errors: string[]): RequestBody {
  const content = schemaPrompt(`You were asked this about an audio file (you heard it; it is not attached again):\n\n${audioPrompt(note)}\n\nYour reply was:\n\n${reply.slice(0, AUDIO_REPAIR_QUOTE_MAX)}\n\nThat reply does not fit the format asked for (${errors.slice(0, 5).join('; ') || 'it is not the JSON asked for'}). Give the same transcript again, in the format.`, AUDIO_SCHEMA)
  if (seat.program) return programBody({ site: seat.site, catalog: cat, mode: seat.mode, step: 'respond', seat: { route: seat.mode, tools: [NONE_TOOL], model: undefined, permissions: undefined }, input: [{ role: 'user', content }], grounding: false })
  const chat = chatFor('respond', cat, seat.mode, { root: `${seat.site}@bridge`, tools: [] })
  return { site: seat.site, mode: seat.mode, tools: [], ...(chat ? { chat } : {}), input: [{ role: 'user', content }], step: 'respond', deadline_ms: null, ...siteSearchOf(cat, seat.mode) }
}

// ---------------------------------------------------------------- the answer

export interface AudioSegment {
  start: number
  end: number
  text: string
}

export interface Parsed {
  schemaOk: boolean
  schemaErrors?: string[]
  /** In absolute seconds of the original (the part's start added). */
  segments: AudioSegment[]
  /** True only when the seat's times are monotonic and inside [0, the part's length]; else one segment spans the part. */
  timed: boolean
}

const r3 = (n: number) => Math.round(n * 1000) / 1000

/**
 * The reply as segments. A reply that fits the format is read; its times are kept only when monotonic (each segment ends at or after
 * its start, and none starts before the one before) and inside the part (0 to its length, with AUDIO_TIME_SLACK_S of rounding that is
 * held to the length), and not all one instant; then `start` is added to each. Otherwise (times that do not hold, or a reply that is
 * not the format at all) ONE segment spans the part with the text, and `timed` is false. Pure.
 */
export function segmentsOf(reply: string, o: { startS: number; durationSec: number }): Parsed {
  const spanning = (text: string): AudioSegment[] => [{ start: r3(o.startS), end: r3(o.startS + o.durationSec), text }]
  const check = schemaCheck(reply, AUDIO_SCHEMA)
  const j = answerJson(reply)
  if (!check.schemaOk || !j.ok || !Array.isArray(j.value)) return { schemaOk: false, ...(check.schemaErrors ? { schemaErrors: check.schemaErrors } : {}), segments: spanning(reply.trim()), timed: false }
  const raw = (j.value as Array<{ start?: number; end?: number; text: string }>).map((s) => ({ start: s.start, end: s.end, text: s.text.trim() })).filter((s) => s.text)
  if (!raw.length) return { schemaOk: true, segments: [], timed: false }
  const timedRaw = raw as Array<{ start: number; end: number; text: string }>
  const inside = timedRaw.every((s, i) => typeof s.start === 'number' && typeof s.end === 'number' && Number.isFinite(s.start) && Number.isFinite(s.end) && s.start >= 0 && s.end >= s.start && s.end <= o.durationSec + AUDIO_TIME_SLACK_S && (i === 0 || s.start >= timedRaw[i - 1]!.start))
  const spread = inside && (raw.length === 1 || timedRaw.some((s) => s.start !== timedRaw[0]!.start))
  if (!inside || !spread) return { schemaOk: true, segments: spanning(raw.map((s) => s.text).join(' ')), timed: false }
  return { schemaOk: true, segments: timedRaw.map((s) => ({ start: r3(o.startS + s.start), end: r3(o.startS + Math.min(s.end, o.durationSec)), text: s.text })), timed: true }
}

// ---------------------------------------------------------------- the length

/** `Duration: 00:09:59.52` in ffmpeg's banner, in seconds; undefined for `N/A` or no line. */
export function parseDuration(text: string): number | undefined {
  const m = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(text)
  if (!m) return undefined
  const s = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
  return Number.isFinite(s) ? s : undefined
}

/**
 * The length of the audio at `url`, read by ffmpeg (the one we ship) from its input banner: the file is opened for its header, with no
 * output, so ffmpeg stops with an error that is not read (only the banner is). Only the protocols given are opened (https, as the link
 * is). Never returns ffmpeg's words (they could carry the signed link). undefined when it cannot be read.
 */
export function ffmpegDuration(o: { bin: string; protocols?: string; timeoutMs?: number }): (url: string) => Promise<number | undefined> {
  return (url) =>
    new Promise((resolve) => {
      let p
      try {
        p = spawn(o.bin, ['-nostdin', '-hide_banner', '-protocol_whitelist', o.protocols ?? 'https,tcp,tls,crypto', '-i', url], { stdio: ['ignore', 'ignore', 'pipe'], env: { PATH: process.env.PATH ?? '' } })
      } catch {
        return resolve(undefined)
      }
      let said = ''
      p.stderr.on('data', (b: Buffer) => {
        if (said.length < 16_000) said += b.toString('utf8')
      })
      const timer = setTimeout(() => {
        p.kill('SIGKILL')
        resolve(undefined)
      }, o.timeoutMs ?? 60_000)
      p.on('error', () => {
        clearTimeout(timer)
        resolve(undefined)
      })
      p.on('close', () => {
        clearTimeout(timer)
        resolve(parseDuration(said))
      })
    })
}

// ---------------------------------------------------------------- the job and its read

export type AudioStatus = 'queued' | 'measuring' | 'creating' | 'running' | 'done' | 'refused' | 'failed'

/** Why a job ended other than done. `order_exhausted` is only "no subscription seat is left"; every other end has its own. */
export type AudioReason = 'order_exhausted' | 'refused' | 'expired_link' | 'bad_mime' | 'bad_file' | 'part_too_long' | 'unknown_length' | 'timeout' | 'not_on' | 'internal' | 'over_cap' | 'month_cap' | 'unknown_price' | 'no_key' | 'key_unusable' | 'link_unreadable'

/** What the paid leg counted before it called (countTokens on the uploaded part): the estimate is the worst case, and the budget is what the cap and the month are checked against (the same figure: audio has no agentic mode). */
export interface AudioMeasured {
  tokens: number
  byModality?: Record<string, number>
  inputCostUsd: number
  estimatedCostUsd: number
}

/**
 * paidOption: written on an audio job that ended `order_exhausted` with no `api` in its list: why, what the paid call would cost (from a free
 * measure of the same part on the account's own Google key), and the body to send again. Nothing is paid or started by it.
 */
export interface AudioPaidOption {
  why: string
  model?: string
  estimatedCostUsd?: number
  budgetUsd?: number
  tokens?: number
  month?: { spentUsd: number; limitUsd: number }
  wouldPass?: { askLimit: boolean; monthLimit: boolean }
  ask?: Record<string, unknown>
  unavailable?: string
}

/** The job document (`videoAsks/{id}` with `kind: 'audio'`): shared fields as VideoJob's, so the trigger, the lease and the pass serve both. */
export interface AudioJob {
  kind: 'audio'
  uid: string
  keyId: string
  label: string
  requestId?: string
  /** The channel of the seat that answered (or the first asked while it runs); `api` once the paid call is the leg in use. */
  channel: AudioChannel | 'api'
  channels: AudioChannel[]
  /** `api` is in the ask's list (always last). */
  paid?: true
  /** The paid call is the leg in use: set when the seats of the order are exhausted (at once for `api` alone). */
  leg?: 'api'
  capUsd?: number
  model?: string
  maxOutputTokens?: number
  measured?: AudioMeasured
  /** Google's own handles while the paid call runs (the uploaded part, the interaction). */
  google?: { interactionId?: string; fileName?: string; fileUri?: string; fileMime?: string }
  payment?: PaymentRecord
  usage?: VideoUsage
  costUsd?: number
  overCap?: boolean
  paidOption?: AudioPaidOption
  /** The paid call stopped at its output limit (Google's `incomplete`): the answer is what it had written. */
  incomplete?: true
  fingerprint: string
  status: AudioStatus
  createdAt: number
  /** When the first request was written; durationMs is finishedAt minus this. */
  startedAt?: number
  finishedAt?: number
  durationMs?: number
  /** What was asked, without the signed link once it has been used (its host stays). */
  ask: { prompt?: string; audio: AudioSpec; urgency: AudioAsk['urgency']; general?: GeneralMark; plans?: readonly string[] }
  retryOf?: string
  why?: string
  /** Set on the first job when a later ask rejected its answer: that job's id. */
  retriedBy?: string
  /** Where in AUDIO_ORDER the next seat is looked for. */
  from: number
  /** The seat in use (its place in AUDIO_ORDER) and its request. */
  at?: number
  web?: { requestId: string; site: string; mode: string }
  surface?: 'program' | 'web'
  seat?: { surface: string; mode: string; model?: string; level?: string; default?: true; defaultModel?: string; defaultEffort?: string; site?: string; sub?: string; tools?: unknown[]; searched?: boolean | null }
  /** The part as found: its type, size and length. */
  file?: { mime: string; bytes: number; durationSec: number }
  passedOver: AudioPassed[]
  /** A seat of these vendors refused the audio on content grounds: their other seats are not asked (AUDIO_REFUSAL_SKIPS). */
  vendorSkip?: AudioVendor[]
  /**
   * The first content refusal that set `vendorSkip`: what the job ends with (`refused`) when no seat of another vendor was asked after it. `passes` is the
   * length of `passedOver` just after the refusal's own entry, to tell the seats asked since from the ones merely skipped or never offered.
   */
  skipRefusal?: { site: string; error: string; refusal?: Refusal; passes: number }
  /** The one repair: the first reply, held while the repair request is out. */
  repair?: { reply: string; errors: string[] }
  repaired?: boolean
  answer?: string
  segments?: AudioSegment[]
  timed?: boolean
  schemaOk?: boolean
  schemaErrors?: string[]
  replyShape?: 'json-invalid' | 'prose'
  rawReply?: string
  seatUsage?: Record<string, unknown>
  reason?: AudioReason
  error?: string
  refusal?: Refusal
  retryable?: boolean
  lease?: { until: number; by: string }
  pollAt?: number
  expireAt?: unknown
}

/** The job as its caller reads it (the 202 of the POST, GET /v1/ask/audio/{id}, MCP's result). */
export function audioView(id: string, j: AudioJob): Record<string, unknown> {
  const done = j.status === 'done'
  return {
    kind: 'audio',
    audio_id: id,
    ...(j.ask.general ? { need: j.ask.general } : {}),
    status: j.status === 'measuring' || j.status === 'creating' ? 'running' : j.status,
    finished: j.status === 'done' || j.status === 'refused' || j.status === 'failed',
    channel: j.channel,
    channels: j.paid ? [...j.channels, 'api'] : j.channels,
    fingerprint: j.fingerprint,
    ...(j.requestId ? { requestId: j.requestId } : {}),
    ...(j.retryOf ? { retryOf: j.retryOf, why: j.why } : {}),
    ...(j.retriedBy ? { retriedBy: j.retriedBy } : {}),
    createdAt: new Date(j.createdAt).toISOString(),
    ...(j.startedAt ? { startedAt: new Date(j.startedAt).toISOString() } : {}),
    ...(j.finishedAt ? { finishedAt: new Date(j.finishedAt).toISOString() } : {}),
    ...(j.durationMs !== undefined ? { durationMs: j.durationMs } : {}),
    offsetSeconds: j.ask.audio.startS,
    ...(j.file ? { durationSec: j.file.durationSec } : {}),
    ...(done && j.segments ? { segments: j.segments, timed: j.timed === true } : {}),
    ...(done && j.answer !== undefined ? { answer: j.answer } : {}),
    ...(j.schemaOk !== undefined ? { schemaOk: j.schemaOk } : {}),
    ...(j.schemaErrors ? { schemaErrors: j.schemaErrors } : {}),
    ...(j.replyShape ? { replyShape: j.replyShape } : {}),
    ...(j.rawReply !== undefined ? { rawReply: j.rawReply } : {}),
    ...(j.repaired !== undefined ? { repaired: j.repaired } : {}),
    ...(j.seat ? { seat: j.seat } : {}),
    ...(done ? { answeredBy: j.leg === 'api' ? { channel: 'api', model: j.model } : j.surface === 'program' ? 'cli' : 'web' } : {}),
    ...(j.leg === 'api' ? { model: j.model } : {}),
    ...(j.leg === 'api' && j.measured ? { measured: { tokens: j.measured.tokens, ...(j.measured.byModality ? { tokensByModality: j.measured.byModality } : {}), estimatedCostUsd: j.measured.estimatedCostUsd, budgetUsd: j.measured.estimatedCostUsd } } : {}),
    ...(j.usage ? { usage: j.usage } : j.seatUsage ? { usage: j.seatUsage } : {}),
    costUsd: j.costUsd ?? 0,
    ...(j.costUsd !== undefined && j.measured && j.measured.estimatedCostUsd > 0 ? { ratio: Math.round((j.costUsd / j.measured.estimatedCostUsd) * 10_000) / 10_000 } : {}),
    ...(j.overCap !== undefined ? { overCap: j.overCap } : {}),
    ...(j.incomplete ? { incomplete: true } : {}),
    ...(j.paidOption ? { paidOption: j.paidOption } : {}),
    passedOver: j.passedOver,
    ...(j.reason ? { reason: j.reason } : {}),
    ...(j.error ? { error: j.error } : {}),
    ...(j.refusal ? { refusal: j.refusal } : {}),
    ...(j.retryable !== undefined ? { retryable: j.retryable } : {}),
  }
}

