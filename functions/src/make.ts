import type { MediaGen } from './catalog.js'
import { safeText } from './video.js'

/** Our own bound on one clip; a model's own is usually far less. */
export const SECONDS_MAX = 180

export interface Shape {
  seconds?: number
  /** "9:16" */
  aspect?: string
  /** "720p", "4k": compared without regard to case, sent as the model spells it. */
  resolution?: string
  sound?: boolean
}
export type Settings = { fields: Record<string, unknown> } | { refuse: string }

const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined)
const given = (v: unknown): boolean => v !== undefined && v !== null
const same = (a: unknown, b: unknown): boolean => String(a).toLowerCase() === String(b).toLowerCase()

export function shapeOf(raw: unknown): { shape: Shape } | { refuse: string } {
  if (!given(raw)) return { shape: {} }
  const o = obj(raw)
  if (!o) return { refuse: 'shape is an object: seconds, aspect, resolution, sound' }
  const extra = Object.keys(o).filter((k) => !['seconds', 'aspect', 'resolution', 'sound'].includes(k))
  if (extra.length) return { refuse: `shape takes seconds, aspect, resolution and sound; not ${safeText(extra.join(', '), 80)}` }
  const shape: Shape = {}
  if (given(o.seconds)) {
    if (typeof o.seconds !== 'number' || !Number.isInteger(o.seconds) || o.seconds < 1 || o.seconds > SECONDS_MAX) return { refuse: `shape.seconds is a whole number from 1 to ${SECONDS_MAX}` }
    shape.seconds = o.seconds
  }
  if (given(o.aspect)) {
    if (typeof o.aspect !== 'string' || !/^\d{1,2}:\d{1,2}$/.test(o.aspect)) return { refuse: 'shape.aspect is written like "9:16"' }
    shape.aspect = o.aspect
  }
  if (given(o.resolution)) {
    if (typeof o.resolution !== 'string' || !/^(\d{3,4}p|\dk)$/i.test(o.resolution)) return { refuse: 'shape.resolution is written like "720p" or "4k"' }
    shape.resolution = o.resolution
  }
  if (given(o.sound)) {
    if (typeof o.sound !== 'boolean') return { refuse: 'shape.sound is true or false' }
    shape.sound = o.sound
  }
  return { shape }
}

const notOffered = (what: string, asked: unknown, offers: readonly unknown[] | undefined): { refuse: string } => ({
  refuse: offers?.length ? `this model does not make ${what} ${String(asked)}; it offers ${offers.map(String).join(', ')}` : `this model does not say which ${what} it makes, so ${String(asked)} cannot be promised`,
})

/** OpenRouter's /videos fields. A list the model does not publish cannot promise the setting, so asking for one is refused. */
export function orSettings(gen: MediaGen, shape: Shape): Settings {
  if (gen.wire !== 'video') return { refuse: 'this model does not make video' }
  const fields: Record<string, unknown> = {}
  if (shape.seconds !== undefined) {
    if (!gen.durations?.includes(shape.seconds)) return notOffered('a length in seconds of', shape.seconds, gen.durations)
    fields.duration = shape.seconds
  }
  if (shape.aspect !== undefined) {
    if (!gen.aspectRatios?.includes(shape.aspect)) return notOffered('the aspect', shape.aspect, gen.aspectRatios)
    fields.aspect_ratio = shape.aspect
  }
  if (shape.resolution !== undefined) {
    const hit = gen.resolutions?.find((r) => same(r, shape.resolution))
    if (hit === undefined) return notOffered('the resolution', shape.resolution, gen.resolutions)
    fields.resolution = hit
  }
  if (shape.sound !== undefined) {
    if (shape.sound && gen.audio !== true) return { refuse: 'this model makes no sound' }
    // Some models always make sound and refuse `false`; only the provider can say, so it is sent and its refusal stands (a refused submit is not billed).
    if (shape.sound || gen.audio === true) fields.generate_audio = shape.sound
  }
  return { fields }
}

/** fal's names for each setting, the first one an endpoint has. */
const FAL_NAMES = { seconds: ['duration'], aspect: ['aspect_ratio'], resolution: ['resolution'], sound: ['generate_audio'] } as const

/** `v` as this schema property spells it, or undefined where the property does not say it takes it. */
function fits(prop: Record<string, unknown>, v: string | number | boolean): { ok: true; as: unknown } | { ok: false; offers?: unknown[] } {
  const ways = [prop, ...(Array.isArray(prop.anyOf) ? prop.anyOf : [])].map(obj).filter((x): x is Record<string, unknown> => !!x)
  let offers: unknown[] | undefined
  for (const w of ways) {
    if (Array.isArray(w.enum)) {
      const hit = w.enum.find((e) => same(e, v))
      if (hit !== undefined) return { ok: true, as: hit }
      offers = w.enum
    } else if (typeof v === 'boolean' && w.type === 'boolean') return { ok: true, as: v }
    else if (typeof v === 'number' && (w.type === 'integer' || w.type === 'number')) {
      const { minimum: lo, maximum: hi } = w
      // Without both ends the endpoint has not said what it takes.
      if (typeof lo !== 'number' || typeof hi !== 'number') continue
      if (v >= lo && v <= hi) return { ok: true, as: v }
      offers = [`${lo} to ${hi}`]
    }
  }
  return { ok: false, ...(offers ? { offers } : {}) }
}

/** The properties of a fal endpoint's input, from its public OpenAPI document (the one falPromptField reads). */
export function falInputProps(openapi: unknown): Record<string, Record<string, unknown>> | undefined {
  const schemas = obj(obj(obj(openapi)?.components)?.schemas)
  const input = schemas && Object.entries(schemas).find(([k]) => /Input$/.test(k))?.[1]
  const props = obj(obj(input)?.properties)
  if (!props) return undefined
  return Object.fromEntries(Object.entries(props).flatMap(([k, v]) => (obj(v) ? [[k, obj(v)!]] : [])))
}

/** A fal endpoint's input fields. Each endpoint has its own, so its schema decides the name, the spelling ("5" or 5) and the choices. */
export function falSettings(openapi: unknown, shape: Shape): Settings {
  const props = falInputProps(openapi)
  if (!props) return { refuse: 'the endpoint\'s schema could not be read, so its settings are not known' }
  const fields: Record<string, unknown> = {}
  const words = { seconds: 'a length in seconds of', aspect: 'the aspect', resolution: 'the resolution', sound: 'sound set to' } as const
  for (const k of ['seconds', 'aspect', 'resolution', 'sound'] as const) {
    const v = shape[k]
    if (v === undefined) continue
    const name = FAL_NAMES[k].find((n) => props[n])
    if (!name) return notOffered(words[k], v, undefined)
    const f = fits(props[name]!, v)
    if (!f.ok) return notOffered(words[k], v, f.offers)
    fields[name] = f.as
  }
  return { fields }
}

// ---------------------------------------------------------------- cost

/** Rounded up to a hundredth of a cent: an estimate checked against a cap never rounds down. The small step back takes off float noise. */
const up = (usd: number): number => Math.ceil(usd * 1e4 - 1e-6) / 1e4

/** One price a second × the length. Unknown without both: a model's own default length is not guessed. */
export const perSecondCostOf = (usdPerSecond: number | undefined, seconds: number | undefined): number | undefined =>
  usdPerSecond !== undefined && Number.isFinite(usdPerSecond) && usdPerSecond > 0 && seconds !== undefined ? up(usdPerSecond * seconds) : undefined

export function orCostOf(gen: Pick<MediaGen, 'pricing'> & { resolutions?: readonly string[] }, shape: Shape): number | undefined {
  const all = Object.entries(gen.pricing ?? {}).flatMap(([k, v]) => {
    const usd = Number(v) / (/^cents_/.test(k) ? 100 : 1)
    return /second/.test(k) && Number.isFinite(usd) ? [{ usd, res: /_(\d{3,4}p|\dk)$/i.exec(k)?.[1] }] : []
  })
  const plain = all.filter((x) => x.res === undefined)
  const priced = all.filter((x) => x.res !== undefined)
  const plainOk = (gen.resolutions?.length ?? 0) <= 1 || priced.length > 0
  const named = priced.filter((x) => shape.resolution !== undefined && same(x.res, shape.resolution))
  const able = named.length ? named : shape.resolution !== undefined ? (plainOk ? plain : []) : plainOk ? all : priced.length ? priced : []
  return able.length ? perSecondCostOf(Math.max(...able.map((x) => x.usd)), shape.seconds) : undefined
}

/** Why a paid make may not start; undefined when it may. The caller's own yes and cap are both needed (§15.22 `spend`), and an unknown price is a no. */
export function spendProblem(estimateUsd: number | undefined, spend: { allowPaid?: boolean; capUsd?: number }): string | undefined {
  if (spend.allowPaid !== true) return 'this maker costs money per video: send spend.allowPaid true and spend.capUsd'
  if (typeof spend.capUsd !== 'number' || !Number.isFinite(spend.capUsd) || spend.capUsd <= 0) return 'spend.capUsd is an amount in dollars above 0'
  if (estimateUsd === undefined) return 'the price is not known, so it cannot be held to a cap: name shape.seconds, or a model with a listed price per second'
  if (estimateUsd > spend.capUsd) return `this could cost $${estimateUsd}, over the cap of $${spend.capUsd}`
  return undefined
}

// ---------------------------------------------------------------- the state every maker is read into

/** `run` names what the next check asks about. `failed` is the maker's own end: a make is never sent again by itself, because a second one is a second video. */
export type MakeState =
  | { state: 'running'; run?: string; note: string }
  | { state: 'made'; url: string; seconds?: number }
  | { state: 'failed'; error: string }


export const HEYGEN_API = 'https://api.heygen.com/v3'
export const HEYGEN_PROMPT_MAX = 10_000

/** POST /video-agents. Length is asked for in the prompt (it has no field for it), so it is approximate and the file is measured after. */
export function heygenBody(prompt: string, shape: Shape): { body: Record<string, unknown> } | { refuse: string } {
  if (shape.resolution !== undefined || shape.sound !== undefined) return { refuse: 'HeyGen\'s Video Agent takes seconds and aspect only' }
  if (shape.aspect !== undefined && shape.aspect !== '9:16' && shape.aspect !== '16:9') return notOffered('the aspect', shape.aspect, ['9:16', '16:9'])
  const text = shape.seconds !== undefined ? `${prompt.trim()}\n\nLength: about ${shape.seconds} seconds.` : prompt.trim()
  if (!prompt.trim() || text.length > HEYGEN_PROMPT_MAX) return { refuse: `the prompt is 1 to ${HEYGEN_PROMPT_MAX} characters` }
  // `generate` is one-shot; `private` and `incognito_mode` keep the video and its prompt out of the workspace and the agent's memory (HeyGen defaults to neither).
  return { body: { prompt: text, mode: 'generate', visibility: 'private', incognito_mode: true, ...(shape.aspect ? { orientation: shape.aspect === '9:16' ? 'portrait' : 'landscape' } : {}) } }
}

const failure = (o: Record<string, unknown> | undefined, fallback: string): string => {
  const e = obj(o?.error)
  return `HeyGen: ${safeText(e?.message ?? o?.failure_message ?? e?.code ?? o?.failure_code ?? fallback)}`
}

/**
 * GET /video-agents/{session}. Read the session first: it can hold a video_id whose render never started while it waits for an answer nobody will
 * give. `run` is the video to poll next.
 */
export function heygenSession(raw: unknown): MakeState {
  const d = obj(obj(raw)?.data)
  const status = d?.status
  if (status === 'failed') return { state: 'failed', error: failure(d, 'the session failed') }
  if (status === 'waiting_for_input') return { state: 'failed', error: 'HeyGen: it stopped to ask a question, and a make answers none' }
  const video = typeof d?.video_id === 'string' && d.video_id ? d.video_id : undefined
  if (status === 'completed' && !video) return { state: 'failed', error: 'HeyGen: the session ended with no video' }
  return { state: 'running', ...(video ? { run: video } : {}), note: safeText(status ?? 'no status', 40) }
}

/** GET /videos/{id}. The link is signed and short-lived, so it is fetched at once and never stored. */
export function heygenVideo(raw: unknown): MakeState {
  const d = obj(obj(raw)?.data)
  if (d?.status === 'failed') return { state: 'failed', error: failure(d, 'the video failed') }
  if (d?.status !== 'completed') return { state: 'running', note: safeText(d?.status ?? 'no status', 40) }
  if (typeof d.video_url !== 'string' || !d.video_url.startsWith('https://')) return { state: 'failed', error: 'HeyGen: the video finished without a link to it' }
  return { state: 'made', url: d.video_url, ...(typeof d.duration === 'number' && d.duration > 0 ? { seconds: d.duration } : {}) }
}
