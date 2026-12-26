import {
  ACCESS,
  CONFIDENCE,
  KINDS,
  normalizeText,
  type Access,
  type Confidence,
  type Evidence,
  type Found,
  type Harness,
  type HarnessKind,
  type Registry,
} from './harnesses.js'

/** One object as a research subagent returns it. Anything may be missing or malformed. */
export interface ResearchItem {
  id?: string
  name?: string
  aliases?: string[]
  maker?: string
  kinds?: string[]
  access?: string
  modelAgnostic?: boolean
  license?: string
  requires?: string[]
  free?: { tier?: boolean; note?: string }
  docs?: string
  api?: { endpoint?: string } | null
  evidence?: { url?: string; quote?: string }[]
  confidence?: string
  notes?: string
  /** A catalog model id, for model-api harnesses. */
  model?: string
  /** OpenRouter app rank, when the subagent was given one. */
  orApp?: number
  rank?: { orApp?: number | null }
}

export interface MergeContext {
  /** YYYY-MM-DD. */
  today: string
  /** The seed's top labs, in AA developer order (rank = index + 1). */
  labs: string[]
  /** OpenRouter apps from the seed, best rank first: matched to entries by name or alias. */
  apps?: { name: string; bestRank: number }[]
  /** Every AA vendor id in the catalog, for mapping e.g. nous-research → nousresearch. */
  vendors: Set<string>
  catalogIds: Set<string>
}

export interface MergeResult {
  registry: Registry
  /** Every id this research run found, for `verify --seen`. */
  seen: string[]
  added: string[]
  updated: { id: string; fields: string[] }[]
  warnings: string[]
}

export const QUOTE_MAX_WORDS = 15
const ID_RE = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/

const ENTITIES: Record<string, string> = { '&amp;': '&', '&quot;': '"', '&#39;': "'", '&apos;': "'", '&lt;': '<', '&gt;': '>', '&nbsp;': ' ' }
const decode = (s: string) => s.replace(/&(amp|quot|#39|apos|lt|gt|nbsp);/g, (m) => ENTITIES[m]!)

/** Entities decoded, cut to 15 words. */
export const cleanQuote = (q: unknown) =>
  typeof q === 'string' ? decode(q).trim().split(/\s+/).filter(Boolean).slice(0, QUOTE_MAX_WORDS).join(' ') : ''

const isUrl = (v: unknown): v is string => {
  if (typeof v !== 'string' || /\s/.test(v)) return false
  try {
    const u = new URL(v)
    return u.protocol === 'https:' || u.protocol === 'http:'
  } catch {
    return false
  }
}

/**
 * An endpoint usable for a keyless probe: a plain https URL, no placeholders ({id},
 * <model>, YOUR_KEY, ...), not localhost. Anything else is kept as text for notes.
 */
export function cleanEndpoint(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const s = v.trim()
  if (!/^https:\/\/\S+$/.test(s) || /[{}<>[\]$`*]|\.\.\.|…|%7B|YOUR[_-]|:id\b|\bxxx\b/i.test(s)) return null
  try {
    const u = new URL(s)
    if (/^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\])$/i.test(u.hostname) || u.hostname.endsWith('.localhost')) return null
    return s
  } catch {
    return null
  }
}

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')

/** The AA vendor id for a maker prefix, when the catalog spells it differently (nous-research → nousresearch). */
export function vendorFor(prefix: string, vendors: Set<string>): string {
  if (vendors.has(prefix)) return prefix
  const want = squash(prefix)
  for (const v of vendors) if (squash(v) === want) return v
  return prefix
}

/** Lowercased, the maker prefix mapped to its AA vendor id; null when it can't be made maker/slug. */
export function cleanId(raw: unknown, vendors: Set<string>): string | null {
  if (typeof raw !== 'string') return null
  const id = raw.trim().toLowerCase().replace(/\s+/g, '-')
  const i = id.indexOf('/')
  if (i <= 0) return null
  const out = `${vendorFor(id.slice(0, i), vendors)}/${id.slice(i + 1)}`
  return ID_RE.test(out) ? out : null
}

/** The OpenRouter app rank for an item: given outright, from the seed by name or alias, or from "orApp 19" in its notes. */
function orAppOf(item: ResearchItem, names: string[], apps: MergeContext['apps']): number | null {
  const given = item.orApp ?? item.rank?.orApp
  if (Number.isInteger(given) && given! > 0) return given!
  const want = new Set(names.map(normalizeText).filter(Boolean))
  const hit = apps?.find((a) => want.has(normalizeText(a.name)))
  if (hit) return hit.bestRank
  const m = /\borApp\s*#?\s*(\d+)/i.exec(item.notes ?? '')
  return m ? Number(m[1]) : null
}

const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()) : [])
const uniq = <T>(xs: T[]) => [...new Set(xs)]
/** Deep equality that ignores key order. */
const canon = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])])) : v
const same = (a: unknown, b: unknown) => JSON.stringify(canon(a)) === JSON.stringify(canon(b))

/** Combines items that share an id: first wins per field; aliases and evidence (by URL and quote) are unioned, the best orApp kept. */
function combine(a: ResearchItem, b: ResearchItem): ResearchItem {
  const ranks = [a.orApp ?? a.rank?.orApp, b.orApp ?? b.rank?.orApp].filter((x): x is number => Number.isInteger(x))
  const evidence = [...(a.evidence ?? []), ...(b.evidence ?? [])]
  return {
    ...b,
    ...a,
    aliases: uniq([...strings(a.aliases), ...strings(b.aliases)]),
    evidence: evidence.filter((e, i) => evidence.findIndex((x) => x.url === e.url && x.quote === e.quote) === i),
    ...(ranks.length ? { orApp: Math.min(...ranks) } : {}),
  }
}

/** Research-owned fields compared when reporting what changed. */
const RESEARCH_FIELDS = ['name', 'aliases', 'kinds', 'access', 'requires', 'free', 'docs', 'api', 'evidence', 'license', 'modelAgnostic', 'confidence', 'notes', 'found', 'rank'] as const

export function mergeResearch(reg: Registry, items: unknown[], ctx: MergeContext): MergeResult {
  const warnings: string[] = []
  const byId = new Map<string, ResearchItem>()
  items.forEach((raw, i) => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return warnings.push(`item ${i}: not an object, skipped`)
    const item = raw as ResearchItem
    const id = cleanId(item.id, ctx.vendors)
    if (!id) return warnings.push(`item ${i}: id ${JSON.stringify(item.id)} is not maker/slug, skipped`)
    if (typeof item.name !== 'string' || !item.name.trim()) return warnings.push(`${id}: no name, skipped`)
    const prev = byId.get(id)
    if (prev) warnings.push(`${id}: reported twice; combined`)
    byId.set(id, prev ? combine(prev, item) : item)
  })

  const existing = new Map(reg.harnesses.map((h) => [h.id, h]))
  const added: string[] = []
  const updated: MergeResult['updated'] = []
  const out = reg.harnesses.map((h) => h)

  for (const [id, item] of byId) {
    const old = existing.get(id)
    const maker = id.split('/')[0]!
    const name = decode(item.name!.trim())
    const aliases = uniq(strings(item.aliases).map(decode)).filter((a) => normalizeText(a) !== normalizeText(name))
    const notes: string[] = typeof item.notes === 'string' && item.notes.trim() ? [item.notes.trim()] : []

    const kinds = strings(item.kinds).filter((k) => {
      const ok = KINDS.includes(k as HarnessKind)
      if (!ok) warnings.push(`${id}: unknown kind "${k}" dropped`)
      return ok
    }) as HarnessKind[]

    // api: a probe-able endpoint, else null with the text kept in notes.
    const rawEndpoint = item.api?.endpoint
    const endpoint = cleanEndpoint(rawEndpoint)
    if (!endpoint && typeof rawEndpoint === 'string' && rawEndpoint.trim()) notes.push(`Endpoint: ${rawEndpoint.trim()}`)
    const api = endpoint ? { endpoint, probe: old?.api?.endpoint === endpoint ? old.api.probe : null } : null

    // evidence: valid URLs only; a URL already checked keeps its result until verify runs.
    const evidence: Evidence[] = []
    for (const ev of item.evidence ?? []) {
      if (!isUrl(ev?.url)) {
        warnings.push(`${id}: evidence URL ${JSON.stringify(ev?.url)} dropped`)
        continue
      }
      const quote = cleanQuote(ev.quote)
      if (evidence.some((e) => e.url === ev.url && e.quote === quote)) continue
      const was = old?.evidence.find((e) => e.url === ev.url)
      evidence.push({
        url: ev.url,
        ok: was?.ok ?? null,
        checkedAt: was?.checkedAt ?? null,
        quote,
        ...(was?.error ? { error: was.error } : {}),
      })
    }

    // access, and the catalog model a model-api entry needs.
    let access = (ACCESS.includes(item.access as Access) ? item.access : undefined) as Access | undefined
    if (!access) {
      warnings.push(`${id}: access ${JSON.stringify(item.access)} unknown; ${old ? `kept ${old.access}` : 'set to app-only'}`)
      access = old?.access ?? 'app-only'
    }
    let model = old?.model ?? (typeof item.model === 'string' ? item.model : null)
    if (model && !ctx.catalogIds.has(model)) {
      if (access === 'model-api') warnings.push(`${id}: model ${model} is not in the catalog`)
      if (!old?.model) model = null
    }
    if (access === 'model-api' && !(model && ctx.catalogIds.has(model))) {
      warnings.push(`${id}: model-api without a catalog model; access set to agent-api`)
      access = 'agent-api'
    }

    // found and rank: the lab walk and the app rankings, fresh each run.
    const lab = ctx.labs.indexOf(maker)
    const orApp = orAppOf(item, [name, ...aliases], ctx.apps) ?? old?.rank.orApp ?? null
    const found: Found[] = []
    if (lab >= 0) found.push('lab')
    if (orApp != null) found.push('app')
    if (!found.length) found.push('registry')

    const research = {
      name,
      ...(aliases.length ? { aliases } : {}),
      maker,
      kinds,
      found,
      rank: { aaDeveloper: lab >= 0 ? lab + 1 : null, orApp },
      access,
      requires: uniq(strings(item.requires).map((r) => r.toLowerCase())),
      free: { tier: item.free?.tier === true, note: typeof item.free?.note === 'string' ? decode(item.free.note) : '' },
      docs: isUrl(item.docs) ? item.docs : null,
      evidence,
      api,
      ...(typeof item.license === 'string' && item.license.trim() ? { license: item.license.trim() } : {}),
      ...(typeof item.modelAgnostic === 'boolean' ? { modelAgnostic: item.modelAgnostic } : {}),
      ...(CONFIDENCE.includes(item.confidence as Confidence) ? { confidence: item.confidence as Confidence } : {}),
      ...(notes.length ? { notes: notes.join(' ') } : {}),
    }
    if (typeof item.docs === 'string' && item.docs && !research.docs) warnings.push(`${id}: docs ${JSON.stringify(item.docs)} is not a URL; set to null`)
    if (typeof item.maker === 'string' && item.maker !== maker) warnings.push(`${id}: maker "${item.maker}" set to the id's prefix "${maker}"`)

    if (old) {
      // Research-owned fields replaced; status, connector, firstSeen, lastVerified, missingSince kept.
      const { aliases: _a, license: _l, modelAgnostic: _m, confidence: _c, notes: _n, ...kept } = old
      const next: Harness = { ...kept, ...research, model }
      const fields = [...RESEARCH_FIELDS, 'model' as const].filter((f) => !same(old[f], next[f]))
      if (fields.length) updated.push({ id, fields })
      out[out.indexOf(old)] = next
    } else {
      out.push({
        id,
        ...research,
        connector: null,
        model,
        status: 'unverified',
        firstSeen: ctx.today,
        lastVerified: null,
        missingSince: null,
      } as Harness)
      added.push(id)
    }
  }

  return {
    registry: { ...reg, harnesses: out },
    seen: [...byId.keys()],
    added,
    updated,
    warnings,
  }
}

/**
 * A research subagent's answer: a JSON array, optionally fenced, optionally followed by
 * a "NOTES:" section (the brief asks for both).
 */
export function parseResearch(text: string): unknown[] {
  let t = text.trim().replace(/^```(?:json)?\s*/i, '')
  const notes = t.search(/\n\s*NOTES:/i)
  if (notes >= 0) t = t.slice(0, notes)
  t = t.trim().replace(/```\s*$/, '').trim()
  const v = JSON.parse(t) as unknown
  if (!Array.isArray(v)) throw new Error('research output is not a JSON array')
  return v
}
