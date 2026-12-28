/**
 * Catalog sources (run contract §10.1): every free way to call each model, attached to the
 * catalog entry for that model. Pure; catalog.ts supplies the host lists and the matchers.
 *
 *   OpenRouter free ids     → their own entry, source openrouter.com
 *   Kilo / Google / Groq /  → the entry for the same model: its OpenRouter :free id, else its
 *   Cloudflare / Z.ai / OVH   OpenRouter paid id, else a strict name match (sameModel); otherwise
 *   ids                       a new entry keyed by the canonical vendor/name (the host's own id
 *                             stays in sources[].id), scored by a strict Artificial Analysis match
 *
 * Strict means a free Flash, Lite or VL model never lands on (or borrows the score of) the
 * full model it is named after: a seat would show one model's name and score while another
 * answers. When in doubt, a host-only entry is the safe failure.
 */
import { CASCADE, canonicalId, sourceLimits, type HostModel, type Source } from './sources.js'

export interface CatalogEntry {
  id: string
  vendor: string
  name: string
  iq?: number
  aa?: string
  aaName?: string
  aaSlug?: string
  price: number
  free: boolean
  tools: boolean
  context?: number
  sources?: Source[]
  router?: boolean
  out?: string[]
  /** Input modalities other than text (§13.3). */
  in?: Array<'image' | 'audio' | 'video' | 'file'>
  variant?: string
}

export interface HostList {
  host: string
  models: HostModel[]
  /** The host's default when a model does not say. */
  trains: boolean
}

export interface AttachOptions {
  /** An OpenRouter id in the catalog for a canonical vendor/name, by the catalog's name matching. */
  findOR: (canonical: string) => string | undefined
  /** Artificial Analysis score for a canonical vendor/name, by the catalog's name matching. */
  scoreFor: (canonical: string) => { iq: number; aa: string; aaName?: string } | undefined
}


/** Name parts that do not change the weights: instruction tuning, quantization and serving, the free marker. */
const NEUTRAL = new Set(['instruct', 'it', 'fp8', 'fp16', 'bf16', 'int4', 'int8', 'awq', 'gptq', 'free'])
const QUANT = new Set(['fp8', 'fp16', 'bf16', 'int4', 'int8', 'awq', 'gptq'])
const isDate = (seg: string) => /^20\d{6}$/.test(seg) || /^(2[3-9])(0[1-9]|1[0-2])$/.test(seg)

/**
 * A model name as what identifies its weights: the vendor and neutral parts dropped, then
 * letter runs (as a multiset: Artificial Analysis orders words differently, e.g.
 * "llama-3-3-instruct-70b") and digit runs (in order: 3.5-9b is not 3.9-5b).
 */
export function modelKey(id: string): string {
  const name = id.toLowerCase().replace(/:free$/, '').split('/').slice(1).join('/') || id.toLowerCase().replace(/:free$/, '')
  const segs = name
    .replace(/-20\d\d-\d\d-\d\d(?=$|-)/g, '')
    .split(/[-_/:\s]+/)
    .filter(Boolean)
  const kept: string[] = []
  for (const [i, seg] of segs.entries()) {
    if (NEUTRAL.has(seg) || isDate(seg)) continue
    if (seg === 'fast' && i > 0 && QUANT.has(segs[i - 1]!)) continue // Cloudflare's "-fp8-fast"
    kept.push(seg)
  }
  const runs = kept.join('-').match(/[a-z]+|\d+/g) ?? []
  const words = runs.filter((r) => /[a-z]/.test(r)).sort()
  const digits = runs.filter((r) => /\d/.test(r)).map((d) => String(Number(d)))
  return `${words.join(' ')}|${digits.join('.')}`
}

/** The same weights by name: equal after neutral parts are dropped; any variant word, size or version digit differs. */
export const sameModel = (a: string, b: string) => modelKey(a) === modelKey(b)

/**
 * The Artificial Analysis base slug for a host-only model: only one for the same weights,
 * by the name alone, then vendor-name ("minimax" + "m3"), exact spelling first.
 */
export function aaMatch(slugs: Iterable<string>, canonical: string): string | undefined {
  const [vendor, ...rest] = canonical.split('/')
  const name = rest.join('/') || canonical
  const all = [...slugs]
  const flat = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, '')
  for (const want of [name, `${vendor}-${name}`]) {
    const hits = all.filter((b) => sameModel(`x/${want}`, `x/${b}`))
    const hit = hits.find((b) => flat(b) === flat(want)) ?? hits[0]
    if (hit) return hit
  }
  return undefined
}

/**
 * Host ids whose OpenRouter entry names the model without its only size (checked by hand;
 * the strict rule never drops a size on its own). Canonical source id → catalog entry id.
 */
export const SOURCE_ALIASES: Record<string, string> = {
  'meta-llama/llama-4-scout-17b-16e-instruct': 'meta-llama/llama-4-scout',
}
const plainEntry = (e: CatalogEntry) => !e.router && !e.out && !e.variant

/**
 * Mutates `models`: adds sources, aaSlug, and host-only entries. Returns the host-only ids
 * (not OpenRouter ids: never probe them there) and what could not be scored.
 */
export function attachSources<E extends CatalogEntry>(
  models: Map<string, E>,
  lists: HostList[],
  o: AttachOptions,
): { unmatched: string[]; added: number; hostOnly: Set<string> } {
  const add = (e: CatalogEntry, s: Source) => {
    e.sources ??= []
    if (!e.sources.some((x) => x.host === s.host && x.id === s.id)) e.sources.push(s)
  }

  for (const e of models.values()) {
    if (e.aa) e.aaSlug = e.aa
    if (e.free && plainEntry(e)) {
      const s: Source = { host: 'openrouter.com', id: e.id, free: true, tools: e.tools, ...sourceLimits('openrouter.com') }
      if (e.context) s.context = e.context
      add(e, s)
    }
  }

  const unmatched: string[] = []
  const hostOnly = new Map<string, E>() // modelKey(canonical) → entry
  /** A catalog entry for the same weights: OpenRouter's closest name if strictly the same, else any strict match, the same vendor first. */
  const byName = (bare: string): string | undefined => {
    const or = o.findOR(bare)
    if (or && sameModel(bare, or)) return or
    const vendor = bare.split('/')[0]
    const hits = [...models.values()].filter((e) => plainEntry(e) && !hostOnlyIds.has(e.id) && sameModel(bare, e.id))
    return (hits.find((e) => e.id.split('/')[0] === vendor) ?? hits[0])?.id
  }
  const hostOnlyIds = new Set<string>()
  let added = 0
  const order = (h: string) => {
    const i = CASCADE.indexOf(h as (typeof CASCADE)[number])
    return i === -1 ? CASCADE.length : i
  }
  for (const list of [...lists].sort((a, b) => order(a.host) - order(b.host))) {
    for (const m of list.models) {
      const canon = canonicalId(list.host, m.id)
      const bare = canon.replace(/:free$/, '')
      // The :free twin first (it already carries the OpenRouter source), then the same id, then
      // a hand alias, then a strict name match; the :free twin of a matched paid id wins too.
      const twin = (x: string | undefined) => (x && models.has(`${x.replace(/:free$/, '')}:free`) ? `${x.replace(/:free$/, '')}:free` : x)
      const id = models.has(`${bare}:free`)
        ? `${bare}:free`
        : models.has(canon)
          ? canon
          : models.has(bare)
            ? bare
            : twin(SOURCE_ALIASES[bare] && models.has(SOURCE_ALIASES[bare]) ? SOURCE_ALIASES[bare] : byName(bare))
      let target: CatalogEntry | undefined = id ? models.get(id) : undefined
      if (!target) {
        const key = modelKey(bare)
        target = hostOnly.get(key)
        if (!target) {
          const [vendor, ...rest] = bare.split('/')
          const name = rest.join('/') || bare
          const score = o.scoreFor(bare)
          const e = {
            id: bare,
            vendor: vendor ?? list.host,
            name,
            ...(score ? { iq: score.iq, aa: score.aa, aaSlug: score.aa, ...(score.aaName ? { aaName: score.aaName } : {}) } : {}),
            price: 0,
            free: true,
            tools: m.tools,
            ...(m.context ? { context: m.context } : {}),
            ...(m.in?.length ? { in: m.in } : {}),
          } as unknown as E
          models.set(e.id, e)
          hostOnly.set(key, e)
          hostOnlyIds.add(e.id)
          target = e
          added++
          if (!score) unmatched.push(`${list.host}: ${m.id}`)
        }
      }
      // A host that lists inputs the entry lacks (a host-only twin of an OpenRouter id) adds them.
      if (m.in?.length) {
        const have = new Set(target.in ?? [])
        const more = m.in.filter((x) => !have.has(x))
        if (more.length) target.in = [...have, ...more]
      }
      const s: Source = { host: list.host, id: m.id, free: true, tools: m.tools, ...sourceLimits(list.host, m) }
      if (m.context) s.context = m.context
      if (m.trains ?? list.trains) s.trains = true
      add(target, s)
    }
  }
  return { unmatched, added, hostOnly: hostOnlyIds }
}

/**
 * A seat's model by entry id. Accepts today's ids (OpenRouter id or canonical vendor/name)
 * and the earlier "host:hostId" form, and falls back to any entry with a source of that id.
 */
export function findEntry<E extends CatalogEntry>(catalog: Map<string, E>, id: string): E | undefined {
  const direct = catalog.get(id)
  if (direct) return direct
  const legacy = /^([a-z0-9-]+(?:\.[a-z0-9-]+)+):(.+)$/.exec(id)
  if (legacy) {
    const byCanon = catalog.get(canonicalId(legacy[1]!, legacy[2]!).replace(/:free$/, ''))
    if (byCanon) return byCanon
  }
  const hostId = legacy ? legacy[2]! : id
  for (const e of catalog.values()) if (e.sources?.some((s) => s.id === hostId && (!legacy || s.host === legacy[1]))) return e
  // An OpenRouter ":free" id OpenRouter no longer lists (saved openrouter@free seats): the same
  // weights as its paid twin, whose other free sources the cascade can still try.
  if (!legacy && id.endsWith(':free')) return catalog.get(id.slice(0, -':free'.length))
  return undefined
}

/** Loose match used by both directions: exact key, else the shortest prefix relation whose version digits agree. */
export function closestKey(keys: Iterable<string>, key: string): string | undefined {
  const digits = (x: string) => x.replace(/[^0-9]/g, '')
  const agree = (a: string, b: string) => {
    const [short, long] = a.length <= b.length ? [a, b] : [b, a]
    const ds = digits(short)
    const dl = digits(long)
    return dl.startsWith(ds) && (ds.length > 0 || dl.length === 0)
  }
  const all = [...keys]
  if (all.includes(key)) return key
  return all.filter((k) => (k.startsWith(key) || key.startsWith(k)) && agree(k, key)).sort((a, b) => a.length - b.length)[0]
}

/** Sets `entry: true` on each id's catalog entry (findEntry resolution); returns the ids that match nothing. */
export function markEntryModels<E extends CatalogEntry & { entry?: boolean }>(catalog: Map<string, E>, ids: readonly string[]): string[] {
  const missing: string[] = []
  for (const id of ids) {
    const e = findEntry(catalog, id)
    if (e) e.entry = true
    else missing.push(id)
  }
  return missing
}
