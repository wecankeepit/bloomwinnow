import { REQUEST_ID, REQUEST_ID_LINE } from './frontdoor.js'
import { VIDEO_PRICES_STALE_DAYS, safeText } from './video.js'

export const SPEAK_TEXT_MAX = 4_000
export const SPEAK_STYLE_MAX = 300
export const SPEAK_FIELDS = ['need', 'text', 'voice', 'spend', 'requestId', 'wait'] as const
const VOICE_KEYS = ['model', 'name', 'id', 'style'] as const
const SPEND_KEYS = ['allowPaid', 'capUsd'] as const

/** The reason code of an ask with no voice, and its words: what a caller branches on. */
export const NO_SUB_SPEECH = 'no_sub_speech'
export const NO_SUB_SPEECH_WHY =
  'none of your subscriptions gives speech through bloomwinnow yet, and a paid voice is never picked for you: name voice.model (GET /v1/voices lists them) with spend.allowPaid true and spend.capUsd'

export type SpeakProvider = 'google' | 'fal' | 'deepinfra' | 'fish'

/** USD per a million characters, UTF-8 bytes, or tokens (text in, audio out), from a day on (UTC): the last row whose day has come is the price. */
export type SpeakRate = { from: string } & ({ per1mChars: number } | { per1mBytes: number } | { inPer1m: number; outPer1m: number })

export interface VoiceModel {
  title: string
  provider: SpeakProvider
  /** The service's own name for the model or endpoint. */
  model: string
  /** `free`: the service bills nothing for it (its own limits apply). */
  tier: 'paid' | 'free'
  rates: readonly SpeakRate[]
  /** The page the price was read on, and the day (UTC). */
  source: string
  read: string
  /** The ready voices this ask may name; the first is used when none is named. Empty: a voice `id` is required. */
  voices: readonly string[]
  /** What `voice.id` is, when the model takes one (a voice made beforehand at the service). */
  takesId?: string
  takesStyle?: true
  note?: string
}

const GEMINI_VOICES = ['Kore', 'Zephyr', 'Puck', 'Charon', 'Fenrir', 'Leda', 'Orus', 'Aoede', 'Callirrhoe', 'Autonoe', 'Enceladus', 'Iapetus', 'Umbriel', 'Algieba', 'Despina', 'Erinome', 'Algenib', 'Rasalgethi', 'Laomedeia', 'Achernar', 'Alnilam', 'Schedar', 'Gacrux', 'Pulcherrima', 'Achird', 'Zubenelgenubi', 'Vindemiatrix', 'Sadachbia', 'Sadaltager', 'Sulafat'] as const

export const VOICE_MODELS: Readonly<Record<string, VoiceModel>> = {
  'google/gemini-3.8-flash-tts': {
    title: 'Google: Gemini 3.8 Flash TTS',
    provider: 'google',
    model: 'gemini-3.8-flash-tts',
    tier: 'paid',
    rates: [
      { from: '2026-01-01', inPer1m: 0.5, outPer1m: 9 },
      { from: '2027-01-01', inPer1m: 1, outPer1m: 18 },
    ],
    source: 'https://aistudio.google.com/docs/pricing',
    read: '2026-12-27',
    voices: GEMINI_VOICES,
    takesStyle: true,
  },
  'google/gemini-3.8-flash-lite-tts': {
    title: 'Google: Gemini 3.8 Flash-Lite TTS',
    provider: 'google',
    model: 'gemini-3.8-flash-lite-tts',
    tier: 'paid',
    rates: [
      { from: '2026-01-01', inPer1m: 0.5, outPer1m: 6 },
      { from: '2027-01-01', inPer1m: 1, outPer1m: 12 },
    ],
    source: 'https://aistudio.google.com/docs/pricing',
    read: '2026-12-27',
    voices: GEMINI_VOICES,
    takesStyle: true,
  },
  'deepinfra/hexgrad/Kokoro-82M': {
    title: 'DeepInfra: Kokoro 82M',
    provider: 'deepinfra',
    model: 'hexgrad/Kokoro-82M',
    tier: 'paid',
    rates: [{ from: '2026-01-01', per1mChars: 0.99 }],
    source: 'https://deepinfra.com/hexgrad/Kokoro-82M',
    read: '2026-12-27',
    voices: ['af_heart'],
  },
  'fal/elevenlabs/turbo-v2.5': {
    title: 'fal: ElevenLabs Turbo v2.5',
    provider: 'fal',
    model: 'fal-ai/elevenlabs/tts/turbo-v2.5',
    tier: 'paid',
    rates: [{ from: '2026-01-01', per1mChars: 50 }],
    source: 'https://fal.ai/models/fal-ai/elevenlabs/tts/turbo-v2.5/llms.txt',
    read: '2026-12-27',
    voices: ['Rachel'],
  },
  'fal/elevenlabs/tts/eleven-v3': {
    title: 'fal: ElevenLabs Eleven v3',
    provider: 'fal',
    model: 'fal-ai/elevenlabs/tts/eleven-v3',
    tier: 'paid',
    rates: [{ from: '2026-01-01', per1mChars: 100 }],
    source: 'https://fal.ai/models/fal-ai/elevenlabs/tts/eleven-v3',
    read: '2026-12-27',
    voices: ['Rachel'],
  },
  'fal/qwen-3-tts/text-to-speech/1.7b': {
    title: 'fal: Qwen3-TTS 1.7B',
    provider: 'fal',
    model: 'fal-ai/qwen-3-tts/text-to-speech/1.7b',
    tier: 'paid',
    rates: [{ from: '2026-01-01', per1mChars: 90 }],
    source: 'https://fal.ai/models/fal-ai/qwen-3-tts/text-to-speech/1.7b/llms.txt',
    read: '2026-12-27',
    voices: ['Ryan'],
    takesId: 'the https address of the voice embedding file fal made for a cloned voice',
  },
  'fish/s3-pro': {
    title: 'Fish Audio: S3 Pro',
    provider: 'fish',
    model: 's3-pro',
    tier: 'paid',
    rates: [{ from: '2026-01-01', per1mBytes: 15 }],
    source: 'https://docs.fish.audio/developer-guide/models-pricing/pricing-and-rate-limits.md',
    read: '2026-12-27',
    voices: [],
    takesId: 'the id of a voice at Fish Audio (reference_id)',
  },
  'fish/s3-pro-free': {
    title: 'Fish Audio: S3 Pro, free tier',
    provider: 'fish',
    model: 's3-pro-free',
    tier: 'free',
    rates: [{ from: '2026-01-01', per1mBytes: 0 }],
    source: 'https://docs.fish.audio/developer-guide/models-pricing/pricing-and-rate-limits.md',
    read: '2026-12-27',
    voices: [],
    takesId: 'the id of a voice at Fish Audio (reference_id)',
    note: 'Fish offers it for testing, with fair-use limits; when it refuses, nothing moves to the paid tier by itself',
  },
}

export const RETIRED: Readonly<Record<string, string>> = {
  'gemini-3.1-flash-tts-preview': 'google/gemini-3.8-flash-tts',
  'gemini-2.5-flash-preview-tts': 'google/gemini-3.8-flash-lite-tts',
}

export interface SpeakAsk {
  text: string
  model: string
  /** The ready voice, or `id`: exactly one of them. */
  name?: string
  id?: string
  style?: string
  allowPaid: boolean
  capUsd?: number
  requestId: string
}

const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined)
const given = (v: unknown) => v !== undefined && v !== null

/** The raw body asks for speech: `need` is an object whose output is audio. */
export const isSpeakBody = (raw: unknown): boolean => obj(obj(raw)?.need)?.out === 'audio'

export type SpeakRefusal = { refuse: string; reason?: typeof NO_SUB_SPEECH }

/** The ask read, or the refusal in words. */
export function speakAskOf(raw: unknown, where: string): SpeakAsk | SpeakRefusal {
  const a = obj(raw)
  if (!a) return { refuse: `${where} takes a JSON object` }
  const extra = Object.keys(a).filter((k) => !(SPEAK_FIELDS as readonly string[]).includes(k))
  if (extra.length) return { refuse: `${where} with need.out audio takes ${SPEAK_FIELDS.join(', ')}; not ${safeText(extra.slice(0, 5).join(', '), 100)}` }
  const extraNeed = Object.keys(obj(a.need) ?? {}).filter((k) => k !== 'out')
  if (extraNeed.length) return { refuse: `need takes only out ("audio") for speech; not ${safeText(extraNeed.slice(0, 5).join(', '), 60)}` }
  if (typeof a.text !== 'string' || !a.text.trim() || a.text.length > SPEAK_TEXT_MAX) return { refuse: `text is required: the words to read aloud, 1 to ${SPEAK_TEXT_MAX} characters (send a longer text in parts)` }
  if (!given(a.voice)) return { refuse: NO_SUB_SPEECH_WHY, reason: NO_SUB_SPEECH }
  const v = obj(a.voice)
  if (!v) return { refuse: `voice is { ${VOICE_KEYS.join(', ')} }` }
  const badVoice = Object.keys(v).filter((k) => !(VOICE_KEYS as readonly string[]).includes(k))
  if (badVoice.length) return { refuse: `voice takes ${VOICE_KEYS.join(', ')}; not ${safeText(badVoice.slice(0, 5).join(', '), 60)}` }
  if (!given(v.model)) return { refuse: NO_SUB_SPEECH_WHY, reason: NO_SUB_SPEECH }
  if (typeof v.model !== 'string') return { refuse: 'voice.model is one of the ids GET /v1/voices lists' }
  const gone = v.model.replace(/^google\//, '')
  if (Object.hasOwn(RETIRED, gone)) return { refuse: `voice.model ${gone} is not offered: Google listed it for shutdown from November 17, 2026; name ${RETIRED[gone]} instead` }
  if (!Object.hasOwn(VOICE_MODELS, v.model)) return { refuse: `voice.model ${safeText(v.model, 80)} is not offered; the voices are ${Object.keys(VOICE_MODELS).join(', ')}` }
  const m = VOICE_MODELS[v.model]!
  for (const k of ['name', 'id', 'style'] as const) if (given(v[k]) && (typeof v[k] !== 'string' || !(v[k] as string).trim())) return { refuse: `voice.${k} is text` }
  if (given(v.name) && given(v.id)) return { refuse: 'voice names one voice: name (a ready one) or id (one made beforehand), not both' }
  let name: string | undefined
  let id: string | undefined
  if (given(v.id)) {
    id = v.id as string
    if (!m.takesId) return { refuse: `${v.model} takes no voice.id; its voices are ${m.voices.join(', ')}` }
    if (m.provider === 'fal') {
      if (!httpsUrl(id)) return { refuse: `voice.id for ${v.model} is ${m.takesId}` }
    } else if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return { refuse: `voice.id for ${v.model} is ${m.takesId}` }
  } else if (given(v.name)) {
    name = v.name as string
    if (!m.voices.includes(name)) return { refuse: m.voices.length ? `voice.name ${safeText(name, 40)} is not one of ${v.model}'s voices: ${m.voices.join(', ')}` : `${v.model} has no ready voices here: send voice.id, ${m.takesId}` }
  } else if (m.voices.length) name = m.voices[0]
  else return { refuse: `${v.model} needs voice.id: ${m.takesId}` }
  if (given(v.style)) {
    if (!m.takesStyle) return { refuse: `voice.style is for the Gemini voices only, not ${v.model}` }
    if ((v.style as string).length > SPEAK_STYLE_MAX) return { refuse: `voice.style is at most ${SPEAK_STYLE_MAX} characters` }
  }
  const s = given(a.spend) ? obj(a.spend) : {}
  if (!s) return { refuse: 'spend is { allowPaid: true | false, capUsd: <dollars above 0> }' }
  const badSpend = Object.keys(s).filter((k) => !(SPEND_KEYS as readonly string[]).includes(k))
  if (badSpend.length) return { refuse: `spend takes ${SPEND_KEYS.join(', ')} for speech; not ${safeText(badSpend.slice(0, 5).join(', '), 60)}` }
  if (given(s.allowPaid) && typeof s.allowPaid !== 'boolean') return { refuse: 'spend.allowPaid is true or false' }
  if (given(s.capUsd) && !(typeof s.capUsd === 'number' && Number.isFinite(s.capUsd) && s.capUsd > 0)) return { refuse: 'spend.capUsd is a number of dollars above 0' }
  if (m.tier === 'paid' && (s.allowPaid !== true || !given(s.capUsd))) return { refuse: `${v.model} costs money: send spend.allowPaid true and spend.capUsd, the most you accept paying for this text, in dollars` }
  if (typeof a.requestId !== 'string' || !REQUEST_ID.test(a.requestId)) return { refuse: given(a.requestId) ? REQUEST_ID_LINE : 'requestId is required: a text is never read, or paid for, twice under one requestId. Send one of your own (up to 128 characters of letters, digits and . _ : -)' }
  return {
    text: a.text,
    model: v.model,
    ...(name ? { name } : {}),
    ...(id ? { id } : {}),
    ...(given(v.style) ? { style: v.style as string } : {}),
    allowPaid: s.allowPaid === true,
    ...(given(s.capUsd) ? { capUsd: s.capUsd as number } : {}),
    requestId: a.requestId,
  }
}

function httpsUrl(s: string): boolean {
  if (s.length > 2000) return false
  try {
    const u = new URL(s)
    return u.protocol === 'https:' && !u.username && !u.password
  } catch {
    return false
  }
}

// ---------------------------------------------------------------- price

/** Google: 25 audio tokens a second. Speech runs at about 15 letters a second; a character outside Latin script is counted as several, since one can be a whole syllable or word. */
const audioTokens = (text: string): number => {
  let n = 0
  for (const c of text) n += c.codePointAt(0)! < 0x250 ? 2.5 : 6.25
  return Math.ceil(n)
}
/** Google's output limit for these models. */
const GEMINI_OUT_MAX = 16_384
/** The most audio a Gemini call may make (sent with it, so the model cannot run on): twice what the text should take. */
export const geminiMaxTokens = (text: string): number => Math.min(GEMINI_OUT_MAX, Math.max(1_000, 2 * audioTokens(text)))

const up = (usd: number): number => Math.max(0, Math.ceil(usd * 1e6 - 1e-6)) / 1e6

/** The rate in force on the day, or undefined before the first. */
export const rateAt = (m: Pick<VoiceModel, 'rates'>, now: number): SpeakRate | undefined => [...m.rates].reverse().find((r) => now >= Date.parse(`${r.from}T00:00:00Z`))

export type SpeakPrice = { ok: true; estimateUsd: number; /** What is held to the caps and reserved: the most the call can cost. */ budgetUsd: number; basis: string } | { ok: false; why: string }

export function speakPrice(model: string, text: string, style: string | undefined, now: number, table: Readonly<Record<string, VoiceModel>> = VOICE_MODELS): SpeakPrice {
  const m = table[model]!
  if (!((now - Date.parse(`${m.read}T00:00:00Z`)) / 86_400_000 <= VIDEO_PRICES_STALE_DAYS)) return { ok: false, why: `bloomwinnow's price for ${model} was read on ${m.read} (${m.source}) and is over ${VIDEO_PRICES_STALE_DAYS} days old, so it is refused until it is read again` }
  const r = rateAt(m, now)
  if (!r) return { ok: false, why: `bloomwinnow has no price for ${model} on this day` }
  const from = `${m.source}, read ${m.read}`
  if ('per1mChars' in r) {
    const usd = up((text.length * r.per1mChars) / 1e6)
    return { ok: true, estimateUsd: usd, budgetUsd: usd, basis: `${from}: $${r.per1mChars} a million characters × ${text.length}` }
  }
  if ('per1mBytes' in r) {
    const bytes = Buffer.byteLength(text, 'utf8')
    const usd = up((bytes * r.per1mBytes) / 1e6)
    return { ok: true, estimateUsd: usd, budgetUsd: usd, basis: `${from}: $${r.per1mBytes} a million bytes of text × ${bytes}` }
  }
  const tin = Buffer.byteLength(text + (style ?? ''), 'utf8')
  const cost = (out: number) => up((tin * r.inPer1m + out * r.outPer1m) / 1e6)
  return { ok: true, estimateUsd: cost(audioTokens(text)), budgetUsd: cost(geminiMaxTokens(text)), basis: `${from}: $${r.inPer1m} a million tokens in and $${r.outPer1m} out, 25 tokens a second of speech; at most ${geminiMaxTokens(text)} tokens of it` }
}

/** What a Gemini call cost by the tokens Google reported, at the rate of the day. */
export function geminiCost(model: string, tokensIn: number, tokensOut: number, now: number): number | undefined {
  const r = rateAt(VOICE_MODELS[model]!, now)
  return r && 'inPer1m' in r ? up((tokensIn * r.inPer1m + tokensOut * r.outPer1m) / 1e6) : undefined
}

/** For a list: what a thousand Latin characters come to. */
export function usdPer1kChars(model: string, now: number): number | undefined {
  const p = speakPrice(model, 'a'.repeat(1000), undefined, now)
  return p.ok ? p.estimateUsd : undefined
}

// ---------------------------------------------------------------- each service's request

/** One direct call (Google, DeepInfra, Fish). fal goes through its queue (speakjob.ts) with `falFields`. The key is a header, never in the address. */
export function speakRequest(a: Pick<SpeakAsk, 'text' | 'model' | 'name' | 'id' | 'style'>, key: string): { url: string; headers: Record<string, string>; body: unknown } {
  const m = VOICE_MODELS[a.model]!
  const json = { 'Content-Type': 'application/json' }
  if (m.provider === 'google')
    return {
      url: `https://generativelanguage.googleapis.com/v1beta/models/${m.model}:generateContent`,
      headers: { ...json, 'x-goog-api-key': key },
      // The 3.8 shape (Google's speech page): a style goes in the part's own field; written into the text it would be read aloud.
      body: {
        contents: [{ role: 'user', parts: [{ text: a.text, ...(a.style ? { speech_metadata: { style: a.style } } : {}) }] }],
        generationConfig: { responseModalities: ['AUDIO'], maxOutputTokens: geminiMaxTokens(a.text), speechConfig: { voiceConfig: { voice: a.name } } },
      },
    }
  if (m.provider === 'deepinfra') return { url: `https://api.deepinfra.com/v1/inference/${m.model}`, headers: { ...json, Authorization: `Bearer ${key}` }, body: { text: a.text, voice: a.name, output_format: 'wav' } }
  if (m.provider === 'fish') return { url: 'https://api.fish.audio/v1/tts', headers: { ...json, Authorization: `Bearer ${key}`, model: m.model }, body: { text: a.text, reference_id: a.id, format: 'mp3' } }
  throw new Error(`${a.model} is not one direct call`)
}

/** What goes beside `text` in a fal voice's queue request. Qwen's default length limit cuts a long text, so its largest is sent. */
export function falFields(a: Pick<SpeakAsk, 'model' | 'name' | 'id'>): Record<string, unknown> {
  const voice = a.id ? { speaker_voice_embedding_file_url: a.id } : { voice: a.name }
  return a.model === 'fal/qwen-3-tts/text-to-speech/1.7b' ? { ...voice, max_new_tokens: 8192 } : voice
}

// ---------------------------------------------------------------- each service's answer

export interface SpeakAnswer {
  bytes?: Buffer
  /** As the service says it; a headerless PCM answer needs its rate from here. */
  mime?: string
  tokensIn?: number
  tokensOut?: number
  /** Why there is no audio, or why what came is not whole. */
  why?: string
}

export function geminiAnswer(j: unknown): SpeakAnswer {
  const r = obj(j) ?? {}
  const c = obj((Array.isArray(r.candidates) ? r.candidates : [])[0]) ?? {}
  const parts = obj(c.content)?.parts
  const data = (Array.isArray(parts) ? parts : []).map((p) => obj(obj(p)?.inlineData)).find((d) => typeof d?.data === 'string' && d.data)
  const u = obj(r.usageMetadata) ?? {}
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined)
  const tokens = { ...(n(u.promptTokenCount) !== undefined ? { tokensIn: n(u.promptTokenCount) } : {}), ...(n(u.candidatesTokenCount) !== undefined ? { tokensOut: n(u.candidatesTokenCount) } : {}) }
  const end = typeof c.finishReason === 'string' ? c.finishReason : undefined
  const blocked = obj(r.promptFeedback)?.blockReason
  if (!data) return { ...tokens, why: `Google returned no audio${end || blocked ? ` (${safeText(String(end ?? blocked), 40)})` : ''}` }
  // Audio cut at the length limit is not the text read aloud: it is said, not passed off as whole.
  if (end === 'MAX_TOKENS') return { ...tokens, why: 'the voice ran past the length this text should take and was cut off' }
  return { bytes: Buffer.from(data.data as string, 'base64'), ...(typeof data.mimeType === 'string' ? { mime: data.mimeType } : {}), ...tokens }
}

export function deepinfraAnswer(j: unknown): SpeakAnswer {
  const audio = obj(j)?.audio
  if (typeof audio !== 'string' || !audio) return { why: 'DeepInfra returned no audio' }
  return { bytes: Buffer.from(audio.slice(audio.indexOf(',') + 1), 'base64') }
}

/** WAV or MP3 by the file's own bytes; undefined for anything else. */
export function sniffAudio(b: Buffer): { ext: 'wav' | 'mp3'; mime: string } | undefined {
  if (b.length > 44 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WAVE') return { ext: 'wav', mime: 'audio/wav' }
  if (b.length > 4 && (b.toString('latin1', 0, 3) === 'ID3' || (b[0] === 0xff && (b[1]! & 0xe6) === 0xe2))) return { ext: 'mp3', mime: 'audio/mpeg' }
  return undefined
}

/** A WAV's length from its own header: the data size over the bytes a second. A size the writer left open is read as the rest of the file. */
export function wavSeconds(b: Buffer): number | undefined {
  let rate = 0
  for (let at = 12; at + 8 <= b.length; ) {
    const id = b.toString('latin1', at, at + 4)
    const size = b.readUInt32LE(at + 4)
    if (id === 'fmt ' && at + 20 <= b.length) rate = b.readUInt32LE(at + 16)
    if (id === 'data') return rate > 0 ? Math.round((Math.min(size, b.length - at - 8) / rate) * 100) / 100 : undefined
    at += 8 + size + (size % 2)
  }
  return undefined
}
