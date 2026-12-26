/**
 * Media models in the picker (run contract §13.6): Artificial Analysis's media lists and
 * OpenRouter's media-only models, grouped by category, ranked by AA's score within one, and
 * never filled or suggested across categories.
 *
 * The catalog carries them as `system/catalog.media: MediaEntry[]`. A seat is
 * `{ root: '<provider>@api', model: <the provider's own id> }`, so each (entry, route) pair
 * becomes one catalog row keyed by that id (mediaRows); seat evaluation, paths and chips then
 * work as for any model. The rows remember their entry, so the picker shows one line per
 * entry with a chip per route. Pure, so it is tested without React.
 */
import type { ModelEntry } from './catalog'

export const MEDIA_CATEGORIES = [
  'text-to-image',
  'image-editing',
  'text-to-video',
  'image-to-video',
  'text-to-video-audio',
  'image-to-video-audio',
  'text-to-speech',
  'speech-to-speech',
  'speech-to-text',
  'music-instrumental',
  'music-with-vocals',
] as const
export type MediaCategory = (typeof MEDIA_CATEGORIES)[number]

/** Section titles in the picker. */
export const CATEGORY_LABEL: Record<MediaCategory, string> = {
  'text-to-image': 'text to image',
  'image-editing': 'image editing',
  'text-to-video': 'text to video',
  'image-to-video': 'image to video',
  'text-to-video-audio': 'text to video, with audio',
  'image-to-video-audio': 'image to video, with audio',
  'text-to-speech': 'text to speech',
  'speech-to-speech': 'speech to speech',
  'speech-to-text': 'speech to text',
  'music-instrumental': 'music, instrumental',
  'music-with-vocals': 'music, with vocals',
}

/**
 * What a seat cannot send yet (prompt attachments are §13.7 step 3): entries whose category
 * needs an image or audio prompt are listed gray with why.
 */
export const NEEDS_TEXT: Record<'image' | 'audio', string> = { image: 'needs an image prompt', audio: 'needs audio input' }

/** Roots a media route can name: the user's provider keys, or `free` where a host serves one free on the system key. */
export type MediaRoot = 'openrouter@api' | 'fal@api' | 'free'
/** The wire a route calls: 'chat' for chat models that also make media (they can judge and synthesize). */
export type MediaWire = 'chat' | 'image' | 'video' | 'speech' | 'music'
/** AA's score for a category, renamed by the backend: elo + ci95, wer (speech-to-text), bba/fdb/tauVoice (speech-to-speech). */
export type MediaScore = Record<string, number>
export type UnitPrice = { usd: number; unit: 'image' | 'second' | '1k characters' | 'minute' | 'track' }
export type ModelInput = 'image' | 'audio' | 'video' | 'file'

/** One entry of `system/catalog.media` (§13.6; functions/src/media-catalog.ts MediaEntry). */
export interface MediaEntry {
  /** `aa:<category>:<AA id>` for models AA lists, `or:<model id>` for OpenRouter media models it does not. */
  id: string
  name: string
  maker: string
  slug?: string
  category: string
  /** AA's score for the category; absent when AA does not list it (unranked). */
  score?: MediaScore
  out: Array<'image' | 'video' | 'audio' | 'speech' | 'text'>
  in?: ModelInput[]
  /** The category's default generation wire; absent where the category needs audio input. */
  wire?: Exclude<MediaWire, 'chat'>
  /** The category needs an image or audio prompt, which seats cannot send yet. */
  needs?: 'image' | 'audio'
  /**
   * Where it can be called; empty means "no route yet" (speech-to-text and speech-to-speech have
   * none). `wire` is always written by the backend; read as optional so an older catalog still
   * works. `price` exists for speech and video on OpenRouter routes; free routes carry usd 0.
   */
  routes: Array<{ root: MediaRoot; model: string; how: 'exact-id' | 'slug' | 'maker+name' | 'name'; wire?: MediaWire; price?: UnitPrice }>
}

/** What a catalog row built from a media entry carries beyond ModelEntry. */
interface MediaFields {
  category?: MediaCategory
  /** The MediaEntry this row stands for. */
  mediaId?: string
  /** The root its id is callable on; absent on an entry's stand-in row when it has no route. */
  mediaRoot?: MediaRoot
  mediaScore?: MediaScore
  mediaWire?: MediaWire
  mediaPrice?: UnitPrice
  mediaNeeds?: MediaEntry['needs']
}
const f = (x: ModelEntry | undefined) => x as (ModelEntry & MediaFields) | undefined

export const isCategory = (c: unknown): c is MediaCategory => (MEDIA_CATEGORIES as readonly string[]).includes(c as string)
const CATEGORY_ALIAS: Record<string, MediaCategory> = { 'music-vocals': 'music-with-vocals' }
const canonicalCategory = (c: string): MediaCategory | undefined => (isCategory(c) ? c : CATEGORY_ALIAS[c])

/**
 * Catalog rows for the media entries: one per route, keyed by the provider's own model id
 * (what a seat stores), and one stand-in per entry with no route, keyed by the entry id, so
 * the picker can list it gray. Entries in a category this build does not know are skipped.
 *
 * A route on the chat wire (an image chat model also in `models`) keeps its `models` row
 * (IQ, inputs, tools) with the media fields added: it is listed once, in its category, and
 * stays a seat that can judge. Until routes carry `wire`, "also in models" means chat.
 */
export function mediaRows(media: MediaEntry[] | undefined, models: ModelEntry[] = []): ModelEntry[] {
  const chatRows = new Map(models.map((x) => [x.id, x]))
  return (media ?? []).flatMap((e) => {
    const category = canonicalCategory(e.category)
    if (!category) return []
    const base = {
      vendor: e.maker,
      name: e.name,
      price: 0,
      free: false,
      tools: false,
      out: e.out,
      ...(e.in ? { in: e.in } : {}),
      category,
      mediaId: e.id,
      ...(e.score ? { mediaScore: e.score } : {}),
      ...(e.needs ? { mediaNeeds: e.needs } : {}),
    }
    const routes = e.routes ?? []
    if (!routes.length) return [{ ...base, id: e.id } as ModelEntry]
    return routes.map((r) => {
      // The route's own wire; else chat when the id is also a chat model; else the category's default.
      const wire = r.wire ?? (chatRows.has(r.model) ? 'chat' : e.wire)
      const own = wire === 'chat' ? chatRows.get(r.model) : undefined
      return {
        ...base,
        ...(own ?? {}),
        id: r.model,
        category,
        mediaId: e.id,
        mediaRoot: r.root,
        ...(e.score ? { mediaScore: e.score } : {}),
        ...(e.needs ? { mediaNeeds: e.needs } : {}),
        ...(wire ? { mediaWire: wire } : {}),
        ...(r.price ? { mediaPrice: r.price } : {}),
        // A route on the free root runs on the system key at no cost to the user (§13.6).
        ...(r.root === 'free' ? { free: true } : {}),
      } as ModelEntry
    })
  })
}

/** The catalog with its media entries as rows; an id in both lists is listed once, as the media row (mediaRows). */
export function withMedia(models: ModelEntry[], media: MediaEntry[] | undefined): ModelEntry[] {
  if (!media?.length) return models
  const rows = mediaRows(media, models)
  const ids = new Set(rows.map((x) => x.id))
  return [...models.filter((x) => !ids.has(x.id)), ...rows]
}

/** A media row on the chat wire: it makes media and can still take a grading or synthesis prompt. */
export const chatWire = (x: ModelEntry | undefined) => f(x)?.mediaWire === 'chat'

/** "$0.04/image", "$0.008/second"; undefined where the route has no price (fal). */
export function unitPriceText(x: ModelEntry): string | undefined {
  const p = f(x)?.mediaPrice
  // A zero price is a free route, which the hint already says ("free").
  if (!p || !Number.isFinite(p.usd) || p.usd <= 0) return undefined
  // Two decimals from a cent up; below that, two significant digits without trailing zeros.
  return `$${p.usd >= 0.01 ? p.usd.toFixed(2) : String(Number(p.usd.toPrecision(2)))}/${p.unit}`
}

export const categoryOf = (x: ModelEntry | undefined): MediaCategory | undefined => (isCategory(f(x)?.category) ? f(x)!.category : undefined)
export const isMediaModel = (x: ModelEntry | undefined) => !!categoryOf(x)
export const mediaIdOf = (x: ModelEntry | undefined) => f(x)?.mediaId
export const mediaRootOf = (x: ModelEntry | undefined) => f(x)?.mediaRoot
/** Why a seat cannot use the model yet (it needs an image or audio prompt), when it cannot. */
export const needsText = (x: ModelEntry | undefined) => (f(x)?.mediaNeeds ? NEEDS_TEXT[f(x)!.mediaNeeds!] : undefined)

/** The number a category ranks by: elo, or word error rate for speech-to-text (lower is better). */
function rankValue(x: ModelEntry): { v: number; lower: boolean; name: string } | undefined {
  const s = f(x)?.mediaScore
  if (!s) return undefined
  if (typeof s.elo === 'number') return { v: s.elo, lower: false, name: 'elo' }
  // wer is the frozen name; aa_wer_index (AA's own) is read too, in case it ever arrives.
  const wer = typeof s.wer === 'number' ? s.wer : typeof s.aa_wer_index === 'number' ? s.aa_wer_index : undefined
  if (wer != null) return { v: wer, lower: true, name: 'wer' }
  return undefined
}

/** "elo 1184", "wer 6.2"; undefined when unranked. */
export function scoreText(x: ModelEntry): string | undefined {
  const r = rankValue(x)
  return r ? `${r.name} ${Number.isInteger(r.v) ? r.v : r.v.toFixed(1)}` : undefined
}

/** Best first within a category: AA's rank value, unranked last (OpenRouter models AA does not list), then name. */
export function rankInCategory<T extends ModelEntry>(models: T[]): T[] {
  return [...models].sort((a, b) => {
    const ra = rankValue(a)
    const rb = rankValue(b)
    if (!ra || !rb) return Number(!ra) - Number(!rb) || a.name.localeCompare(b.name)
    return (ra.lower ? ra.v - rb.v : rb.v - ra.v) || a.name.localeCompare(b.name)
  })
}

/** A seat on this root can call the row: any text model; a media row only on its own root. */
export const callableOn = (x: ModelEntry | undefined, rootId: string | undefined) => !isMediaModel(x) || (!!rootId && mediaRootOf(x) === rootId)

/** The roots that take media models. */
export const isMediaRoot = (rootId: string | undefined): rootId is MediaRoot => rootId === 'openrouter@api' || rootId === 'fal@api' || rootId === 'free'

export const ROOT_HOST: Record<MediaRoot, string> = { 'openrouter@api': 'openrouter.com', 'fal@api': 'fal.ai', free: '@free' }

export interface MediaPick {
  category: MediaCategory
  /** The entry's row on this seat's root, else its first route's row, else its stand-in. */
  x: ModelEntry
  /** Callable on this seat's root. */
  here: boolean
  /** Every route of the entry: the chips. */
  routes: { root: MediaRoot; model: string }[]
  /** Why it cannot be picked at all (no route, audio input), when it cannot. */
  why?: string
}

/**
 * The picker's media lines for a seat on `root`: one per entry, by category in
 * MEDIA_CATEGORIES order, best first. An entry with no route, or whose input is audio, is
 * gray with why; one routed only elsewhere is gray here with chips to its other roots.
 */
export function mediaPicks(rows: ModelEntry[], root: string | undefined): MediaPick[] {
  const byEntry = new Map<string, ModelEntry[]>()
  for (const x of rows) {
    const id = mediaIdOf(x)
    if (id && isMediaModel(x)) byEntry.set(id, [...(byEntry.get(id) ?? []), x])
  }
  const picks = [...byEntry.values()].flatMap((xs): MediaPick[] => {
    const category = categoryOf(xs[0])!
    const routed = xs.filter((x) => mediaRootOf(x))
    const mine = routed.find((x) => mediaRootOf(x) === root)
    const why = needsText(xs[0]) ?? (!routed.length ? 'no route yet' : undefined)
    // A free seat lists only what is served free: nothing shows there until a free route exists.
    if (root === 'free' && !mine) return []
    return [{ category, x: mine ?? routed[0] ?? xs[0]!, here: !!mine && !why, routes: routed.map((x) => ({ root: mediaRootOf(x)!, model: x.id })), ...(why ? { why } : {}) }]
  })
  return MEDIA_CATEGORIES.flatMap((c) => {
    const inC = picks.filter((p) => p.category === c)
    const order = rankInCategory(inC.map((p) => p.x))
    return order.map((x) => inC.find((p) => p.x === x)!)
  })
}

/**
 * The model a media seat gets when its model must be re-picked (§13.6): the best-ranked
 * row in the same category callable on the seat's root, never another category or a text
 * model; undefined when there is none.
 */
export function refillInCategory(pool: ModelEntry[], c: MediaCategory, root: string | undefined): ModelEntry | undefined {
  return rankInCategory(pool.filter((x) => categoryOf(x) === c && mediaRootOf(x) === root && x.alive !== false && !needsText(x)))[0]
}

export const AA_ATTRIBUTION = { text: 'Rankings: Artificial Analysis', href: 'https://artificialanalysis.ai' }
