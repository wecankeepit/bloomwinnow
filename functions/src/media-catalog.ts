/**
 * The media catalog (docs/run-contract.md §13.6): Artificial Analysis's media lists beside
 * the language list, each entry matched to the ids a provider actually serves.
 *
 *   fetchAAMedia     AA's eleven /media/…/models/free lists (11 requests of the 100 a day)
 *   fetchFalModels   fal's public endpoint list, per category, paced (keyless, rate-limited)
 *   matchMedia       AA entry → OpenRouter id and fal endpoint id, by slug, maker+name or name
 *
 * AA gives names only, never callable ids. A route is recorded only when the provider's own
 * list has that id; how it was matched is kept on the route. An AA model with no route is
 * listed gray ("no route yet"). Attribution: artificialanalysis.ai.
 */
import type { ModelInput } from './catalog-types.js'

export type MediaCategory =
  | 'text-to-image'
  | 'image-editing'
  | 'text-to-video'
  | 'image-to-video'
  | 'text-to-video-audio'
  | 'image-to-video-audio'
  | 'text-to-speech'
  | 'speech-to-speech'
  | 'speech-to-text'
  | 'music-instrumental'
  | 'music-with-vocals'

export type { MediaWire } from './catalog-types.js'
import type { MediaWire } from './catalog-types.js'

/** A route's listed unit price, where the provider's public list gives one (prices differ per provider). */
export interface MediaPrice {
  usd: number
  unit: 'image' | 'second' | '1k characters' | 'minute' | 'track'
}

export interface MediaRoute {
  /** 'free': an OpenRouter ":free" media model on bloomwinnow's key ($0). */
  root: 'openrouter@api' | 'fal@api' | 'free'
  /**
   * The wire the seat runs on: 'chat' for a model that is also a chat model (it produces
   * media on the chat wire and can judge and synthesize, so it is not answers-only); else
   * the dedicated generation wire.
   */
  wire: 'chat' | MediaWire
  price?: MediaPrice
  /** The provider's own callable id: an OpenRouter model id or a fal endpoint id. */
  model: string
  /**
   * How it was matched: 'exact-id' (an OpenRouter model AA does not list: its own id),
   * 'slug' (AA's slug equals the provider id's name part, normalized), 'maker+name', or
   * 'name' (the name alone, unique among the candidates).
   */
  how: 'exact-id' | 'slug' | 'maker+name' | 'name'
}

/** One AA media model (system/catalog `media`). */
export interface MediaEntry {
  /** 'aa:<category>:<AA id>' (one AA model can sit in several categories), or 'or:<id>' for an OpenRouter media model AA does not list. */
  id: string
  name: string
  maker: string
  slug?: string
  category: MediaCategory
  /** AA's score for the category: elo (+ ci95), or the category's own fields (bba, fdb, tauVoice, wer). Absent: AA does not list it (unranked). */
  score?: Record<string, number>
  /** What it outputs. */
  out: Array<'image' | 'video' | 'audio' | 'speech' | 'text'>
  /** Inputs besides a text prompt that the category needs. */
  in?: ModelInput[]
  /** Absent: no wire in this phase (it needs audio input, §13.7 step 3). */
  wire?: MediaWire
  /** The category needs an image or audio prompt (attachments as seat input are §13.7 step 3). */
  needs?: 'image' | 'audio'
  routes: MediaRoute[]
}

interface CategoryDef {
  category: MediaCategory
  /** Path under https://artificialanalysis.ai/api/v2/media/ */
  path: string
  out: MediaEntry['out']
  wire?: MediaWire
  needs?: 'image' | 'audio'
  in?: ModelInput[]
  /** OpenRouter output modality its models carry (models?output_modalities=all). */
  or?: string
  /** fal categories its endpoints sit in. */
  fal: string[]
}

export const CATEGORIES: CategoryDef[] = [
  { category: 'text-to-image', path: 'text-to-image', out: ['image'], wire: 'image', or: 'image', fal: ['text-to-image'] },
  { category: 'image-editing', path: 'image-editing', out: ['image'], wire: 'image', needs: 'image', in: ['image'], or: 'image', fal: ['image-to-image'] },
  { category: 'text-to-video', path: 'text-to-video', out: ['video'], wire: 'video', or: 'video', fal: ['text-to-video'] },
  { category: 'image-to-video', path: 'image-to-video', out: ['video'], wire: 'video', needs: 'image', in: ['image'], or: 'video', fal: ['image-to-video'] },
  { category: 'text-to-video-audio', path: 'text-to-video-audio', out: ['video'], wire: 'video', or: 'video', fal: ['text-to-video'] },
  { category: 'image-to-video-audio', path: 'image-to-video-audio', out: ['video'], wire: 'video', needs: 'image', in: ['image'], or: 'video', fal: ['image-to-video'] },
  { category: 'text-to-speech', path: 'text-to-speech', out: ['speech'], wire: 'speech', or: 'speech', fal: ['text-to-speech'] },
  { category: 'speech-to-speech', path: 'speech-to-speech', out: ['speech'], needs: 'audio', in: ['audio'], fal: ['speech-to-speech', 'audio-to-audio'] },
  { category: 'speech-to-text', path: 'speech-to-text', out: ['text'], needs: 'audio', in: ['audio'], or: 'transcription', fal: ['speech-to-text'] },
  { category: 'music-instrumental', path: 'music/instrumental', out: ['audio'], wire: 'music', or: 'audio', fal: ['text-to-audio'] },
  { category: 'music-with-vocals', path: 'music/with-vocals', out: ['audio'], wire: 'music', or: 'audio', fal: ['text-to-audio'] },
]

/** The fal categories the catalog reads (each paged, paced). */
export const FAL_CATEGORIES = [...new Set(CATEGORIES.flatMap((c) => c.fal))]

// ---------------------------------------------------------------- fetching

export interface AAMediaModel {
  id: string
  name: string
  slug?: string
  model_creator?: { id?: string; name?: string }
  elo?: number | null
  ci_95?: number | null
  bba_score?: number | null
  fdb_score?: number | null
  tau_voice_score?: number | null
  aa_wer_index?: number | null
}

/** AA's media lists, one request each. A list that fails is reported and left empty. */
export async function fetchAAMedia(key: string, fetchImpl: typeof fetch = fetch): Promise<Map<MediaCategory, AAMediaModel[]>> {
  const out = new Map<MediaCategory, AAMediaModel[]>()
  for (const c of CATEGORIES) {
    try {
      const r = await fetchImpl(`https://artificialanalysis.ai/api/v2/media/${c.path}/models/free`, { headers: { 'x-api-key': key }, signal: AbortSignal.timeout(40_000) })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      const body = (await r.json()) as { data?: AAMediaModel[] } | AAMediaModel[]
      out.set(c.category, Array.isArray(body) ? body : (body.data ?? []))
    } catch (e) {
      console.warn(`AA media ${c.path}: ${(e as Error).message}; left empty`)
      out.set(c.category, [])
    }
  }
  return out
}

export interface FalModel {
  id: string
  name: string
  category: string
}

/**
 * fal's public endpoint list per category (keyless). Its rate limit answers 429 after a few
 * quick pages, so pages are spaced and a 429 waits and retries.
 */
export async function fetchFalModels(fetchImpl: typeof fetch = fetch, pauseMs = 1500): Promise<FalModel[]> {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const all: FalModel[] = []
  for (const category of FAL_CATEGORIES) {
    let cursor: string | null = null
    let pages = 0
    do {
      const url = `https://api.fal.ai/v1/models?limit=100&category=${encodeURIComponent(category)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
      let r: Response | undefined
      for (let t = 0; t < 4; t++) {
        r = await fetchImpl(url, { signal: AbortSignal.timeout(30_000) })
        if (r.status !== 429) break
        await sleep(5_000 * (t + 1))
      }
      if (!r?.ok) {
        console.warn(`fal models ${category}: HTTP ${r?.status}; kept what was read`)
        break
      }
      const j = (await r.json()) as { models?: Array<{ endpoint_id: string; metadata?: { display_name?: string; category?: string; status?: string } }>; has_more?: boolean; next_cursor?: string | null }
      for (const m of j.models ?? []) if ((m.metadata?.status ?? 'active') === 'active') all.push({ id: m.endpoint_id, name: m.metadata?.display_name ?? m.endpoint_id, category: m.metadata?.category ?? category })
      cursor = j.has_more ? (j.next_cursor ?? null) : null
      if (cursor) await sleep(pauseMs)
    } while (cursor && ++pages < 20)
    await sleep(pauseMs)
  }
  return all
}

// ---------------------------------------------------------------- matching

/** Lower case, parentheticals dropped ("(max)", "(768p)"), runs of anything else one space. */
export const normName = (s = '') => s.toLowerCase().replace(/\(.*?\)/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim()
const tight = (s = '') => normName(s).replace(/ /g, '')
/** fal display names carry the category ("Wan 3.0 Text to Video", "[text-to-video]"); drop it. */
const CATEGORY_WORDS = /\b(text|image|audio|video|speech) to (video|image|speech|audio)\b/g
export const falName = (name: string) =>
  normName(name.replace(/\[(text|image)[- ]to[- ](video|image)\]/gi, ''))
    .replace(CATEGORY_WORDS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
/** A fal endpoint id as a slug: owner 'fal-ai' and category segments dropped ("fal-ai/pixverse/v6/text-to-video" → "pixversev6"). */
export const falSlug = (id: string) =>
  id
    .split('/')
    .filter((seg, i) => !(i === 0 && seg === 'fal-ai') && !/^(text|image|audio)-to-(video|image|speech|audio)$/.test(seg))
    .join('')
    .replace(/[^a-z0-9]/gi, '')
    .toLowerCase()

export interface ORMediaModel {
  id: string
  name: string
  out: string[]
  in?: string[]
  /** From /models pricing (speech: per character) or /videos/models pricing_skus. */
  price?: MediaPrice
  /** OpenRouter lists it at $0 with a ":free" id. */
  free?: boolean
}

/**
 * A model's listed unit price. Speech: /models `pricing.prompt` is USD per input character.
 * Video: pricing_skus in USD ("duration_seconds_with_audio") or cents ("cents_per_video_
 * output_second_480p") per second; the SKU without a resolution suffix when there is one
 * (what a request without a resolution gets), else the cheapest. Images: no per-image price
 * is listed (only per-token image_output), so none.
 */
export function orPrice(out: readonly string[], pricing: { prompt?: string } | undefined, skus: Record<string, string> | undefined): MediaPrice | undefined {
  if (out.includes('text')) return undefined
  if (out.includes('speech')) {
    const perChar = Number(pricing?.prompt)
    return Number.isFinite(perChar) && perChar >= 0 ? { usd: Math.round(perChar * 1000 * 1e6) / 1e6, unit: '1k characters' } : undefined
  }
  if (out.includes('video') && skus && Object.keys(skus).length) {
    const usd = (k: string) => Number(skus[k]) / (/^cents_/.test(k) ? 100 : 1)
    const keys = Object.keys(skus).filter((k) => /second/.test(k) && Number.isFinite(usd(k)))
    if (!keys.length) return undefined
    const plain = keys.find((k) => !/_(\d{3,4}p|4k|\d+k)$/i.test(k))
    const pick = plain ?? keys.reduce((a, b) => (usd(b) < usd(a) ? b : a))
    return { usd: Math.round(usd(pick) * 1e6) / 1e6, unit: 'second' }
  }
  return undefined
}

/** One AA model's route on OpenRouter, among the models with the category's output. */
export function matchOpenRouter(a: AAMediaModel, all: ORMediaModel[]): MediaRoute | undefined {
  // The same model offered as a chat model and as a media-only id: the chat one wins.
  const candidates = [...all].sort((x, y) => Number(!x.out.includes('text')) - Number(!y.out.includes('text')))
  const route = (m: ORMediaModel, how: MediaRoute['how']): MediaRoute => orRoute(m, how)
  const slug = tight(a.slug ?? '')
  const maker = tight(a.model_creator?.name ?? '')
  const name = normName(a.name)
  const tail = (id: string) => tight(id.split('/').slice(1).join('/').replace(/:free$/, ''))
  const bySlug = slug ? candidates.find((m) => tail(m.id) === slug) : undefined
  if (bySlug) return route(bySlug, 'slug')
  const sameName = candidates.filter((m) => name && normName(m.name.replace(/^[^:]+:\s*/, '')) === name)
  const vendor = (id: string) => tight(id.split('/')[0])
  const byMaker = maker ? sameName.find((m) => vendor(m.id).startsWith(maker) || maker.startsWith(vendor(m.id))) : undefined
  if (byMaker) return route(byMaker, 'maker+name')
  if (sameName.length === 1 && name.length >= 4) return route(sameName[0]!, 'name')
  return undefined
}

/** An OpenRouter model as a route: its wire (chat when it is a chat model) and listed price. */
export function orRoute(m: ORMediaModel, how: MediaRoute['how']): MediaRoute {
  const wire = orWireOf(m.out) ?? 'chat'
  return { root: 'openrouter@api', model: m.id, how, wire, ...(m.price ? { price: m.price } : {}) }
}

/** A ":free" OpenRouter media model is also offered on the `free` root, at $0 (§13.6). */
const freeRoute = (r: MediaRoute, or: ORMediaModel[]): MediaRoute | undefined =>
  r.root === 'openrouter@api' && r.wire !== 'chat' && r.model.endsWith(':free') && or.find((m) => m.id === r.model)?.free
    ? { root: 'free', model: r.model, how: r.how, wire: r.wire, price: { usd: 0, unit: r.price?.unit ?? '1k characters' } }
    : undefined

/** One AA model's route on fal, among the endpoints in the category's fal categories. */
export function matchFal(a: AAMediaModel, candidates: FalModel[], wire: MediaWire = 'image'): MediaRoute | undefined {
  const slug = tight(a.slug ?? '')
  const maker = tight(a.model_creator?.name ?? '')
  const name = normName(a.name)
  // Shortest id first: the plain endpoint before its /fast, /turbo or /edit siblings.
  const sorted = [...candidates].sort((x, y) => x.id.length - y.id.length || (x.id < y.id ? -1 : 1))
  const bySlug = slug ? sorted.find((m) => falSlug(m.id) === slug || falSlug(m.id) === maker + slug) : undefined
  if (bySlug) return { root: 'fal@api', model: bySlug.id, how: 'slug', wire }
  const byName = name.length >= 4 ? sorted.filter((m) => falName(m.name) === name) : []
  if (byName.length) return { root: 'fal@api', model: byName[0]!.id, how: 'name', wire }
  return undefined
}

const scoreOf = (m: AAMediaModel): Record<string, number> => {
  const s: Record<string, number> = {}
  const put = (k: string, v: number | null | undefined) => {
    if (typeof v === 'number' && Number.isFinite(v)) s[k] = v
  }
  put('elo', m.elo)
  put('ci95', m.ci_95)
  put('bba', m.bba_score)
  put('fdb', m.fdb_score)
  put('tauVoice', m.tau_voice_score)
  put('wer', m.aa_wer_index)
  return s
}

/** Every AA media entry with its routes, best score first within each category. */
export function matchMedia(aa: Map<MediaCategory, AAMediaModel[]>, or: ORMediaModel[], fal: FalModel[]): MediaEntry[] {
  const out: MediaEntry[] = []
  for (const c of CATEGORIES) {
    const orC = c.or ? or.filter((m) => m.out.includes(c.or!)) : []
    const falC = fal.filter((m) => c.fal.includes(m.category))
    for (const a of aa.get(c.category) ?? []) {
      // A category with no generation wire yet (speech-to-text, speech-to-speech: audio input,
      // §13.7 step 3) gets no route on either provider: listed, "no route yet".
      const viaOr = c.wire ? matchOpenRouter(a, orC) : undefined
      // fal: only endpoints matched to an AA entry (its full list is too large to show); a
      // category with no generation wire (speech-to-text, speech-to-speech) gets no fal route.
      const viaFal = c.wire ? matchFal(a, falC, c.wire) : undefined
      const routes = [viaOr, viaOr && freeRoute(viaOr, or), viaFal].filter((r): r is MediaRoute => !!r)
      const e: MediaEntry = {
        id: `aa:${c.category}:${a.id}`,
        name: a.name,
        maker: a.model_creator?.name ?? '',
        category: c.category,
        score: scoreOf(a),
        out: c.out,
        routes,
      }
      if (a.slug) e.slug = a.slug
      if (c.in) e.in = c.in
      if (c.wire) e.wire = c.wire
      if (c.needs) e.needs = c.needs
      out.push(e)
    }
  }
  // OpenRouter media models AA does not list: entries too, unranked, with their one route.
  const routed = new Set(out.flatMap((e) => e.routes.filter((r) => r.root === 'openrouter@api').map((r) => r.model)))
  for (const m of or) {
    const wire = orWireOf(m.out)
    if (!wire || routed.has(m.id)) continue
    const c = CATEGORIES.find((x) => x.wire === wire && !x.needs && (wire !== 'video' || x.category === 'text-to-video'))!
    const inputs = (m.in ?? []).filter((x): x is ModelInput => ['image', 'audio', 'video', 'file'].includes(x))
    out.push({
      id: `or:${m.id}`,
      name: m.name.replace(/^[^:]+:\s*/, ''),
      maker: m.id.split('/')[0] ?? '',
      category: c.category,
      out: c.out,
      ...(inputs.length ? { in: inputs } : {}),
      wire,
      routes: [orRoute(m, 'exact-id'), freeRoute(orRoute(m, 'exact-id'), or)].filter((r): r is MediaRoute => !!r),
    })
  }
  return out
}

/** The category's wire for a model a provider serves, from its OpenRouter outputs (no text: a media endpoint). */
export function orWireOf(out: readonly string[] | undefined): MediaWire | undefined {
  const o = out ?? ['text']
  if (o.includes('text')) return undefined // chat models (image+text, audio+text) stay on the chat wire
  if (o.includes('image')) return 'image'
  if (o.includes('video')) return 'video'
  if (o.includes('speech')) return 'speech'
  return undefined
}
