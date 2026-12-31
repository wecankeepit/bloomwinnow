/**
 * Daily model catalog: OpenRouter's own Artificial Analysis mapping (IQ per OpenRouter id)
 * joined to Artificial Analysis's free tier (speed, by creator and index value), with
 * name matching only as a fallback, validated with a live call, written to one
 * public-readable doc.
 *
 *   system/catalog { updatedAt, counts, models: ModelEntry[], unmatched, attribution }
 *
 * Every OpenRouter id is listed, tagged by what it is: scored models carry an IQ, free
 * twins borrow the paid twin's IQ (never its speed), untested free models carry usage,
 * and routers, batch variants and non-text models are tagged so the client can show them
 * without ever suggesting them. Attribution: artificialanalysis.ai and openrouter.ai/rankings.
 */
import { Timestamp, getFirestore, type Firestore } from 'firebase-admin/firestore'
import { defineSecret } from 'firebase-functions/params'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { aaMatch, attachSources, markEntryModels, type HostList } from './catalog-sources.js'
import { agentModelsOf, couplingOf } from './coupling.js'
import { aggregateLive, councilModels, mergeLive, type LiveEvent, type ModelLive, type TurnCouncils } from './live.js'
import { fetchAAMedia, fetchFalModels, matchMedia, orPrice, orWireOf, type FalModel, type MediaEntry } from './media-catalog.js'
import { ENTRY_MODELS, FREE_IDS, HOSTS, LAST_SCORES, SOURCE_SECRETS, hostKeys, listModels, newGoogleModels, type HostKeys } from './sources.js'
import { freeAnywhere, freeInOrder } from './pick.js'

const AA_API_KEY = defineSecret('AA_API_KEY')
const OPENROUTER_KEY = defineSecret('OPENROUTER_KEY')

export const MODEL_INPUTS: readonly ModelInput[] = ['image', 'audio', 'video', 'file']
/** Keep the inputs bloomwinnow names; drop text and anything else a list reports. */
export const modelInputs = (xs: readonly string[] | undefined): ModelInput[] => (xs ?? []).filter((x): x is ModelInput => (MODEL_INPUTS as readonly string[]).includes(x))

export type { MediaGen, ModelEntry, ModelInput } from './catalog-types.js'
import type { MediaGen, ModelEntry, ModelInput } from './catalog-types.js'
import { effortsFromOpenRouter } from './thinking.js'

interface AAModel {
  slug: string
  name: string
  release_date?: string
  model_creator?: { name?: string }
  evaluations?: { artificial_analysis_intelligence_index?: number | null }
  pricing?: { price_1m_input_tokens?: number | null; price_1m_output_tokens?: number | null }
  performance?: { median_output_tokens_per_second?: number | null } | null
  performance_v3?: { mean_output_tokens_per_second?: number | null } | null
}

export const withSpeed = (m: AAModel): AAModel => ({
  ...m,
  performance: { median_output_tokens_per_second: m.performance_v3?.mean_output_tokens_per_second ?? m.performance?.median_output_tokens_per_second },
})

/**
 * Artificial Analysis rows with an intelligence index but no output speed, one per base slug,
 * that no timed row of the same base stands for (`timed`) and whose model is not already scored
 * (`scored`), as `unmatched` lines: "<creator>: <slug> (an index, no speed)".
 */
export function untimedRows(aa: AAModel[], timed: ReadonlySet<string>, scored: (base: string) => boolean): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const m of aa) {
    if (m.evaluations?.artificial_analysis_intelligence_index == null || m.performance?.median_output_tokens_per_second) continue
    const b = baseSlug(m.slug)
    if (timed.has(b) || seen.has(b) || scored(b)) continue
    seen.add(b)
    out.push(`${m.model_creator?.name ?? '?'}: ${m.slug} (an index, no speed)`)
  }
  return out
}

interface ORModel {
  id: string
  canonical_slug?: string
  name: string
  created?: number
  context_length?: number
  architecture?: { input_modalities?: string[]; output_modalities?: string[] }
  pricing: { prompt?: string; completion?: string }
  supported_parameters?: string[]
  description?: string
  supported_voices?: string[]
  /** §14.7f which effort levels the model accepts (docs: reasoning-tokens, "Discovering per-model reasoning options"). */
  reasoning?: { supported_efforts?: string[] | null; mandatory?: boolean } | null
  top_provider?: { max_completion_tokens?: number | null } | null
}

/** §14.7f a row's `reasoning` flag and `efforts`, from what OpenRouter lists for it. */
export function reasoningOf(o: Pick<ORModel, 'supported_parameters' | 'reasoning' | 'top_provider'>): { reasoning: boolean; efforts?: string[]; maxOut?: number } {
  const reasoning = (o.supported_parameters ?? []).includes('reasoning')
  const efforts = reasoning ? effortsFromOpenRouter(o.reasoning) : undefined
  const max = o.top_provider?.max_completion_tokens
  return { reasoning, ...(efforts ? { efforts } : {}), ...(typeof max === 'number' && max > 0 ? { maxOut: max } : {}) }
}

/** /api/v1/images/models and /api/v1/videos/models entries (only what the catalog keeps). */
interface ORGenModel {
  id: string
  supported_parameters?: Record<string, { type?: string; values?: unknown[] }>
  supported_resolutions?: string[]
  supported_aspect_ratios?: string[]
  supported_sizes?: string[]
  supported_durations?: number[]
  generate_audio?: boolean
  pricing_skus?: Record<string, string>
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')


/** Reasoning-effort and thinking suffixes Artificial Analysis appends to one model's variants. */
const SUFFIX = /-(minimal|low|medium|high|xhigh|max|non-reasoning|reasoning|thinking|nonthinking)$/
const baseSlug = (slug: string) => {
  let prev = ''
  while (prev !== slug) {
    prev = slug
    slug = slug.replace(SUFFIX, '')
  }
  return slug
}

/** Hand overrides for names the two sites spell differently: AA base slug → OpenRouter id. */
const OVERRIDES: Record<string, string> = {
  'claude-4-5-haiku': 'anthropic/claude-haiku-4.5',
}

async function fetchAA(key: string): Promise<AAModel[]> {
  const out: AAModel[] = []
  for (let page = 1; page <= 10; page++) {
    const r = await fetch(`https://artificialanalysis.ai/api/v2/language/models/free?page=${page}`, {
      headers: { 'x-api-key': key },
    })
    if (!r.ok) throw new Error(`Artificial Analysis ${r.status}: ${await r.text()}`)
    const body = (await r.json()) as { data: AAModel[]; pagination?: { has_more?: boolean } }
    out.push(...body.data.map(withSpeed))
    if (!body.pagination?.has_more) break
  }
  return out
}

/**
 * Every OpenRouter model a seat can call: `output_modalities=all` lists media-only models
 * (the default lists text output only), minus embeddings, rerankers and decision models.
 */
async function fetchOR(): Promise<ORModel[]> {
  const r = await fetch('https://openrouter.ai/api/v1/models?output_modalities=all')
  if (!r.ok) throw new Error(`OpenRouter models ${r.status}`)
  const seatable = new Set(['text', 'image', 'video', 'speech', 'audio', 'transcription'])
  return ((await r.json()) as { data: ORModel[] }).data.filter((m) => (m.architecture?.output_modalities ?? ['text']).some((o) => seatable.has(o)))
}

/** The dedicated media lists, keyless; a list that fails is left empty (the models stay, with less detail). */
async function fetchORGen(): Promise<Map<string, ORGenModel>> {
  const out = new Map<string, ORGenModel>()
  for (const kind of ['images', 'videos']) {
    try {
      const r = await fetch(`https://openrouter.ai/api/v1/${kind}/models`, { signal: AbortSignal.timeout(40_000) })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      for (const m of ((await r.json()) as { data?: ORGenModel[] }).data ?? []) out.set(m.id, m)
    } catch (e) {
      console.warn(`OpenRouter ${kind}/models: ${(e as Error).message}`)
    }
  }
  return out
}

const strings = (v: unknown[] | undefined) => (v ?? []).filter((x): x is string => typeof x === 'string')

/** §13.6: a media-only model's wire and the options its dedicated list gives. */
export function mediaGen(o: Pick<ORModel, 'architecture' | 'supported_voices'>, g: ORGenModel | undefined): MediaGen | undefined {
  const wire = orWireOf(o.architecture?.output_modalities)
  if (!wire) return undefined
  const gen: MediaGen = { wire }
  const p = g?.supported_parameters ?? {}
  const ar = g?.supported_aspect_ratios ?? strings(p.aspect_ratio?.values)
  if (ar.length) gen.aspectRatios = ar
  const res = g?.supported_resolutions ?? strings(p.resolution?.values)
  if (res.length) gen.resolutions = res
  if (g?.supported_sizes?.length) gen.sizes = g.supported_sizes
  if (g?.supported_durations?.length) gen.durations = g.supported_durations
  const fmt = strings(p.output_format?.values)
  if (fmt.length) gen.formats = fmt
  if (typeof g?.generate_audio === 'boolean') gen.audio = g.generate_audio
  if (o.supported_voices?.length) gen.voices = o.supported_voices.slice(0, 24)
  if (g?.pricing_skus && Object.keys(g.pricing_skus).length) gen.pricing = g.pricing_skus
  return gen
}

/** Latest complete ISO week of the public rankings: permaslug → tokens. */
async function fetchUsage(key: string): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  const end = new Date()
  end.setUTCDate(end.getUTCDate() - 1)
  const start = new Date(end)
  start.setUTCDate(start.getUTCDate() - 20)
  const iso = (d: Date) => d.toISOString().slice(0, 10)
  const r = await fetch(
    `https://openrouter.ai/api/v1/datasets/rankings-daily?period=week&start_date=${iso(start)}&end_date=${iso(end)}`,
    { headers: { Authorization: `Bearer ${key}` } },
  )
  if (!r.ok) {
    console.warn('rankings', r.status, await r.text())
    return out
  }
  const rows = ((await r.json()) as { data: { date: string; model_permaslug: string; total_tokens: string }[] }).data
  const latest = rows.reduce((m, x) => (x.date > m ? x.date : m), '')
  for (const x of rows) if (x.date === latest && x.model_permaslug !== 'other') out.set(x.model_permaslug, Number(x.total_tokens))
  return out
}

interface Scored {
  perma: string
  iq: number
  name: string
}

/** OpenRouter's Artificial Analysis pass-through: intelligence index keyed by permaslug. */
async function fetchBenchmarks(key: string): Promise<Scored[]> {
  const r = await fetch('https://openrouter.ai/api/v1/benchmarks?source=artificial-analysis', {
    headers: { Authorization: `Bearer ${key}` },
  })
  if (!r.ok) {
    console.warn('benchmarks', r.status, await r.text())
    return []
  }
  const rows = ((await r.json()) as { data: { model_permaslug: string; display_name: string; intelligence_index: number | null }[] }).data
  return rows.filter((x) => x.intelligence_index != null).map((x) => ({ perma: x.model_permaslug, iq: x.intelligence_index!, name: x.display_name }))
}

type Probe = { status: 'ok'; tps: number } | { status: 'dead' } | { status: 'limited' }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Cloud Scheduler stops waiting for the job after 180 s and marks it failed (firebase-functions has no option for
 *  that wait), so checking the models ends this long after the job's start. What is left needs a few seconds. */
export const CHECK_MODELS_UNTIL_MS = 145_000
/** The longest one test question may take. */
const PROBE_MS = 40_000

/**
 * One short completion. Alive means the model produced completion tokens (reasoning
 * models may spend them all before answering, which still counts). Upstream rate limits,
 * server errors and no answer in time are "limited" rather than dead. `ms`: at most this long.
 */
async function probe(key: string, id: string, ms: number): Promise<Probe> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), ms)
  const t0 = Date.now()
  try {
    const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      signal: ctl.signal,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: id,
        max_tokens: 64,
        messages: [{ role: 'user', content: 'Count from one to twenty as words, separated by commas.' }],
      }),
    })
    const body = (await r.json().catch((e) => {
      if (ctl.signal.aborted && ms < PROBE_MS) throw e // cut off early by the job's own limit: says nothing about the model
      return {}
    })) as {
      error?: { code?: number }
      choices?: { message?: { content?: string } }[]
      usage?: { completion_tokens?: number }
    }
    const code = r.status !== 200 ? r.status : body.error?.code ?? 200
    if (code === 429 || code >= 500) return { status: 'limited' }
    if (code !== 200) return { status: 'dead' }
    const tokens = body.usage?.completion_tokens ?? 0
    const text = body.choices?.[0]?.message?.content ?? ''
    if (!tokens && !text.trim()) return { status: 'dead' }
    const secs = (Date.now() - t0) / 1000
    return { status: 'ok', tps: tokens > 0 && secs > 0 ? Math.round((tokens / secs) * 10) / 10 : 0 }
  } catch {
    return { status: 'limited' }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Checks the models, two at a time, until `until`, and writes each verdict on its entry. The longest unchecked go
 * first, and every model gets one try before a "limited" one gets its second and third. A model still limited, or
 * not reached in time, keeps its last verdict.
 */
export async function checkModels(
  todo: ModelEntry[],
  until: number,
  once: (id: string, ms: number) => Promise<Probe>,
  clock: { now: () => number; sleep: (ms: number) => Promise<unknown> } = { now: Date.now, sleep },
): Promise<{ checked: number; limited: number; notReached: number }> {
  const at = new Date(clock.now()).toISOString()
  let left = [...todo].sort((a, b) => (a.validatedAt ?? '').localeCompare(b.validatedAt ?? ''))
  const tried = new Set<string>()
  let checked = 0
  for (const wait of [0, 3000, 8000]) {
    if (!left.length || clock.now() + wait >= until) break
    if (wait) await clock.sleep(wait)
    const again: ModelEntry[] = []
    await mapLimit(left, 2, async (m) => {
      const ms = Math.min(PROBE_MS, until - clock.now())
      if (ms <= 0) return void again.push(m)
      tried.add(m.id)
      const p = await once(m.id, ms)
      if (p.status === 'limited') return void again.push(m)
      checked++
      m.alive = p.status === 'ok'
      m.validatedAt = at
      if (p.status === 'ok' && p.tps) m.measuredSpeed = p.tps
      else delete m.measuredSpeed
    })
    left = again
  }
  const notReached = left.filter((m) => !tried.has(m.id)).length
  return { checked, limited: left.length - notReached, notReached }
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let i = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const k = i++
        out[k] = await fn(items[k]!)
      }
    }),
  )
  return out
}

/** Free model lists of the non-OpenRouter hosts; a host that fails or has no key contributes nothing. */
async function fetchHostLists(keys: HostKeys, previous: readonly ModelEntry[]): Promise<HostList[]> {
  const hosts = ['kilo.ai', 'aistudio.google.com', 'z.ai', 'groq.com', 'cloudflare.com', 'ovhcloud.com'] as const
  const got = await Promise.allSettled(hosts.map((h) => listModels(h, keys)))
  const google = got[hosts.indexOf('aistudio.google.com')]!
  if (keys.google && google.status === 'fulfilled') {
    const listed = new Set(FREE_IDS['aistudio.google.com'].map((m) => m.id))
    const was = previous.flatMap((m) => m.sources ?? []).filter((s) => s.host === 'aistudio.google.com' && s.free && !listed.has(s.id))
    const more = await newGoogleModels(keys.google, new Map(was.map((s) => [s.id, s.rpd]))).catch((e) => {
      console.warn(`google free tier: ${(e as Error).message}`)
      return []
    })
    google.value = [...google.value, ...more]
  }
  return hosts.map((host, i) => {
    const g = got[i]!
    if (g.status === 'rejected') console.warn(`source ${host}: list failed: ${(g.reason as Error)?.message ?? g.reason}`)
    return { host, models: g.status === 'fulfilled' ? g.value : [], trains: HOSTS[host].trains }
  })
}

/** A free model that Artificial Analysis no longer scores keeps its last score, with the day it is from: a model isn't worse for having left the current index. */
export function keepScores(models: Iterable<ModelEntry>, previous: ReadonlyMap<string, ModelEntry>, today = new Date().toISOString().slice(0, 10)): void {
  for (const m of models) {
    if (m.iq != null || !freeAnywhere(m)) continue
    const p = previous.get(m.id)
    const last = p?.iq != null ? { iq: p.iq, asOf: p.iqAsOf ?? today } : LAST_SCORES[m.id.replace(/:free$/, '')]
    if (last) Object.assign(m, { iq: last.iq, iqAsOf: last.asOf })
  }
}

/** The list with its free models in the order of what they are worth to a visitor (pick.ts `worth`), in the places that free models had. Every site that asks for a free answer follows this order. */
export function freeByWorth(models: readonly ModelEntry[]): ModelEntry[] {
  const free = freeInOrder(models.filter(freeAnywhere))
  return models.map((m) => (freeAnywhere(m) ? free.shift()! : m))
}

/** Which of the rows with one and the same score belongs to a model: the only one, else the only one of its
 *  maker, else the one with its name (of several efforts, the row that names none first). */
export function rowAmong(rows: AAModel[], sameMaker: (m: AAModel) => boolean, isModel: (base: string) => boolean): AAModel | undefined {
  if (rows.length === 1) return rows[0]
  const fit = rows.filter(sameMaker)
  if (fit.length === 1) return fit[0]
  const named = fit.filter((m) => isModel(baseSlug(m.slug)))
  return named.find((m) => m.slug === baseSlug(m.slug)) ?? named[0]
}

/**
 * `agents`: model ids the harness registry lists as model-api harnesses (agentModelsOf on
 * system/harnesses); they are coupled 'agent'.
 */
export async function buildCatalog(aaKey: string, orKey: string | undefined, previous: ModelEntry[], keys: HostKeys = {}, agents: ReadonlySet<string> = new Set()) {
  const started = Date.now()
  const [aa, or, bench, hostLists, orGen, aaMedia, fal] = await Promise.all([
    fetchAA(aaKey),
    fetchOR(),
    orKey ? fetchBenchmarks(orKey) : Promise.resolve([] as Scored[]),
    fetchHostLists(keys, previous),
    fetchORGen(),
    // §13.6: 11 of AA's 100 requests a day; fal's public list is paced (about a minute).
    fetchAAMedia(aaKey),
    fetchFalModels().catch((e) => {
      console.warn(`fal models: ${(e as Error).message}; media entries get OpenRouter routes only`)
      return [] as FalModel[]
    }),
  ])

  // OpenRouter text models, excluding batch/other variants (":free" kept) and the routers.
  const text = or.filter((m) => {
    const variant = m.id.split(':')[1]
    if (variant && variant !== 'free') return false
    if (m.id.startsWith('openrouter/') || m.id.startsWith('~')) return false
    const a = m.architecture
    const out = a?.output_modalities ?? ['text']
    return (a?.input_modalities ?? ['text']).includes('text') && out.length === 1 && out[0] === 'text'
  })
  const byId = new Map(text.map((m) => [m.id, m]))
  // Paid ids indexed three ways: by name part, by whole vendor/name, and by canonical (dated) slug.
  const byName = new Map<string, ORModel[]>()
  const byFull = new Map<string, ORModel>()
  const byCanonical = new Map<string, string>()
  for (const m of text) {
    if (m.id.includes(':')) continue
    const key = norm(m.id.split('/')[1] ?? m.id)
    byName.set(key, [...(byName.get(key) ?? []), m])
    byFull.set(norm(m.id), m)
    byCanonical.set(m.canonical_slug ?? m.id, m.id)
    byCanonical.set(m.id, m.id)
  }
  // Free-only ids (no paid twin listed) join the name index so they can borrow a score.
  for (const m of text) {
    if (!m.id.endsWith(':free') || byId.has(m.id.replace(/:free$/, ''))) continue
    const bare = m.id.replace(/:free$/, '')
    const key = norm(bare.split('/')[1] ?? bare)
    if (!byName.has(key)) byName.set(key, [m])
    if (!byFull.has(norm(bare))) byFull.set(norm(bare), m)
  }
  /** A permaslug such as vendor/name-20260921[:free] → the current id, when it is a catalog candidate. */
  const resolve = (perma: string): string | undefined => {
    const [slug, variant] = perma.split(':')
    const base = byCanonical.get(slug!)
    if (!base) return undefined
    const id = variant ? `${base}:${variant}` : base
    return byId.has(id) ? id : undefined
  }
  const isFree = (m: ORModel) => Number(m.pricing.prompt ?? 1) === 0 && Number(m.pricing.completion ?? 1) === 0
  const priceOf = (m: ORModel) => Math.round(((Number(m.pricing.prompt ?? 0) * 3 + Number(m.pricing.completion ?? 0)) / 4) * 1e6 * 1000) / 1000
  const vendorOf = (id: string) => id.split('/')[0]!

  // Artificial Analysis rows with an index and a speed, one per base slug for the name
  // fallback: the default-effort entry when present, else the smartest variant.
  const tested = aa.filter(
    (m) => m.evaluations?.artificial_analysis_intelligence_index != null && m.performance?.median_output_tokens_per_second,
  )
  const byBase = new Map<string, AAModel>()
  for (const m of tested) {
    const b = baseSlug(m.slug)
    const cur = byBase.get(b)
    if (!cur || m.slug === b || (cur.slug !== b && m.evaluations!.artificial_analysis_intelligence_index! > cur.evaluations!.artificial_analysis_intelligence_index!))
      byBase.set(b, m)
  }
  const creatorFits = (m: AAModel, vendor: string) => {
    const c = norm(m.model_creator?.name ?? '')
    const v = norm(vendor)
    return !!c && !!v && (c.startsWith(v.slice(0, 4)) || v.startsWith(c.slice(0, 4)))
  }

  const matchOR = (base: string): ORModel | undefined => {
    const o = OVERRIDES[base]
    if (o) return byId.get(o)
    const key = norm(base)
    const exact = byName.get(key)?.[0] ?? byFull.get(key)
    if (exact) return exact
    // Otherwise the closest prefix relation, by name then by full id, provided the two
    // agree on their version digits (the shorter's digits must open the longer's, and a
    // versioned name never matches an unversioned alias). Ties go to the shortest.
    const digits = (x: string) => x.replace(/[^0-9]/g, '')
    const agree = (a: string, b: string) => {
      const [short, long] = a.length <= b.length ? [a, b] : [b, a]
      const ds = digits(short), dl = digits(long)
      return dl.startsWith(ds) && (ds.length > 0 || dl.length === 0)
    }
    for (const index of [byName, byFull]) {
      const loose = [...index.keys()]
        .filter((k) => (k.startsWith(key) || key.startsWith(k)) && agree(k, key))
        .sort((a, b) => a.length - b.length)
      if (loose.length) {
        const hit = index.get(loose[0]!)
        return Array.isArray(hit) ? hit[0] : hit
      }
    }
    return undefined
  }

  const aaByIq = (iq: number, id: string): AAModel | undefined => {
    const cands = tested.filter((m) => Math.abs(m.evaluations!.artificial_analysis_intelligence_index! - iq) < 0.051)
    return rowAmong(cands, (m) => creatorFits(m, vendorOf(id)), (base) => matchOR(base)?.id === id)
  }

  const prev = new Map(previous.map((m) => [m.id, m]))
  /** §13.3: input modalities other than text, as OpenRouter lists them. */
  const inOf = (o: ORModel): { in?: ModelInput[] } => {
    const x = modelInputs(o.architecture?.input_modalities)
    return x.length ? { in: x } : {}
  }
  const models = new Map<string, ModelEntry>()
  const usedAA = new Set<string>()
  const carry = (id: string) => {
    const p = prev.get(id)
    return p?.validatedAt ? { alive: p.alive, validatedAt: p.validatedAt, measuredSpeed: p.measuredSpeed } : {}
  }
  const entry = (o: ORModel, iq: number, row: AAModel | undefined): ModelEntry => ({
    id: o.id,
    vendor: vendorOf(o.id),
    name: o.id.split('/')[1]!,
    iq,
    ...(row?.performance?.median_output_tokens_per_second ? { speed: row.performance.median_output_tokens_per_second } : {}),
    price: priceOf(o),
    free: isFree(o),
    tools: (o.supported_parameters ?? []).includes('tools'),
    ...reasoningOf(o),
    context: o.context_length,
    released: row?.release_date ?? (o.created ? new Date(o.created * 1000).toISOString().slice(0, 10) : undefined),
    ...(row ? { aa: row.slug, aaName: row.name } : {}),
    ...inOf(o),
    ...carry(o.id),
  })

  // Pass 1: OpenRouter's mapping. The index comes from OpenRouter; speed joins back by index value.
  let orScored = 0
  for (const b of bench) {
    const id = resolve(b.perma)
    if (!id || models.has(id)) continue
    const o = byId.get(id)!
    const row = aaByIq(b.iq, id)
    if (row) usedAA.add(baseSlug(row.slug))
    models.set(id, entry(o, b.iq, row))
    orScored++
  }

  // Pass 2: name matching for Artificial Analysis rows OpenRouter did not map.
  const unmatched: string[] = []
  for (const [base, m] of byBase) {
    if (usedAA.has(base)) continue
    const o = matchOR(base)
    if (!o) {
      unmatched.push(`${m.model_creator?.name ?? '?'}: ${m.slug}`)
      continue
    }
    if (models.has(o.id)) continue
    models.set(o.id, entry(o, m.evaluations!.artificial_analysis_intelligence_index!, m))
  }
  for (const line of untimedRows(aa, new Set(byBase.keys()), (base) => { const o = matchOR(base); return !!o && models.has(o.id) })) unmatched.push(line)

  // Pass 3: every zero-priced text model, borrowing IQ from a tested paid twin.
  for (const o of text) {
    if (!isFree(o) || models.has(o.id)) continue
    const twin = models.get(o.id.replace(/:free$/, ''))
    models.set(o.id, {
      id: o.id,
      vendor: vendorOf(o.id),
      name: o.id.split('/')[1]!,
      ...(twin?.iq != null ? { iq: twin.iq, ...(twin.aa ? { aa: twin.aa, ...(twin.aaName ? { aaName: twin.aaName } : {}) } : {}) } : {}),
      price: 0,
      free: true,
      tools: (o.supported_parameters ?? []).includes('tools'),
      ...reasoningOf(o),
      context: o.context_length,
      released: o.created ? new Date(o.created * 1000).toISOString().slice(0, 10) : undefined,
      ...inOf(o),
      ...carry(o.id),
    })
  }

  // Pass 4: every remaining OpenRouter id, tagged so the client can show it unranked.
  for (const o of or) {
    if (models.has(o.id)) continue
    const variant = o.id.split(':')[1]
    const a = o.architecture
    const out = a?.output_modalities ?? ['text']
    const router = o.id.startsWith('openrouter/') || o.id.startsWith('~')
    const gen = mediaGen(o, orGen.get(o.id))
    models.set(o.id, {
      id: o.id,
      vendor: vendorOf(o.id),
      name: o.id.split('/').slice(1).join('/') || o.id,
      price: priceOf(o),
      // Media models price per image, second or character, often outside the token prices
      // /models shows (videos list zero tokens and real pricing_skus): only a ":free" id is free.
      free: isFree(o) && (!gen || o.id.endsWith(':free')),
      ...(gen ? { gen } : {}),
      tools: (o.supported_parameters ?? []).includes('tools'),
      ...reasoningOf(o),
      context: o.context_length,
      released: o.created ? new Date(o.created * 1000).toISOString().slice(0, 10) : undefined,
      ...(out.length === 1 && out[0] === 'text' ? {} : { out }),
      ...inOf(o),
      ...(variant && variant !== 'free' ? { variant } : {}),
      ...(router ? { router: true } : {}),
      ...carry(o.id),
    })
  }

  // Pass 5 (§10.1): every free source per model, and entries for models only other hosts serve.
  // A host-only model's score: only an Artificial Analysis row for the same weights (aaMatch),
  // so a Flash or Lite model never borrows the full model's index.
  const scoreFor = (canonical: string) => {
    const hit = aaMatch(byBase.keys(), canonical)
    const row = hit ? byBase.get(hit) : undefined
    return row ? { iq: row.evaluations!.artificial_analysis_intelligence_index!, aa: row.slug, aaName: row.name } : undefined
  }
  const findOR = (canonical: string) => {
    const o = matchOR(canonical.split('/').slice(1).join('/') || canonical)
    return o && models.has(o.id) ? o.id : undefined
  }
  const attached = attachSources(models, hostLists, { findOR, scoreFor })
  for (const u of attached.unmatched) unmatched.push(`source ${u}`)
  keepScores(models.values(), prev)
  for (const id of markEntryModels(models, ENTRY_MODELS)) unmatched.push(`entry: ${id}`)
  if (attached.unmatched.length) console.log('sources without an Artificial Analysis score:', attached.unmatched.join('; '))
  const sourceCounts: Record<string, number> = {}
  for (const m of models.values()) for (const s of m.sources ?? []) sourceCounts[s.host] = (sourceCounts[s.host] ?? 0) + 1

  // Coupling (coupling.ts): agent loops from the registry, routers and search families by rule.
  const descriptions = new Map(or.map((o) => [o.id, o.description]))
  const couplingCounts: Record<string, number> = {}
  for (const m of models.values()) {
    const c = couplingOf(m.id, descriptions.get(m.id), agents)
    if (!c) continue
    m.coupling = c
    couplingCounts[c] = (couplingCounts[c] ?? 0) + 1
  }

  let usageAsOf: string | undefined
  if (orKey) {
    const usage = await fetchUsage(orKey)
    if (usage.size) usageAsOf = new Date().toISOString()
    for (const [perma, tokens] of usage) {
      const id = resolve(perma)
      const e = id ? models.get(id) : undefined
      if (e) e.usage = tokens
    }

    // Validate: free models every day, paid models once.
    // Host-only entries are not OpenRouter ids: not probed there.
    const plain = (m: ModelEntry) => !m.out && !m.variant && !m.router && !attached.hostOnly.has(m.id)
    const todo = [...models.values()].filter((m) => plain(m) && (m.free ? true : m.iq != null && !m.validatedAt))
    const seen = await checkModels(todo, started + CHECK_MODELS_UNTIL_MS, (id, ms) => probe(orKey, id, ms))
    console.log(`probed ${todo.length}: ${seen.checked} checked, ${seen.limited} rate-limited, ${seen.notReached} not reached in time`)
  }

  const list = [...models.values()].sort((a, b) => (b.iq ?? -1) - (a.iq ?? -1) || (b.usage ?? 0) - (a.usage ?? 0))
  // §13.6: AA's media lists, each entry routed to the OpenRouter and fal ids that serve it.
  const media: MediaEntry[] = matchMedia(
    aaMedia,
    or.map((o) => {
      const out = o.architecture?.output_modalities ?? ['text']
      const price = orPrice(out, o.pricing, orGen.get(o.id)?.pricing_skus)
      return { id: o.id, name: o.name, out, in: o.architecture?.input_modalities ?? [], ...(price ? { price } : {}), ...(o.id.endsWith(':free') && isFree(o) ? { free: true } : {}) }
    }),
    fal,
  )
  return {
    updatedAt: new Date().toISOString(),
    counts: {
      aa: aa.length,
      aaTested: byBase.size,
      openrouter: or.length,
      orScored,
      models: list.length,
      scored: list.filter((m) => m.iq != null).length,
      free: list.filter((m) => m.free).length,
      unmatched: unmatched.length,
      hostOnly: attached.added,
      sources: sourceCounts,
      coupling: couplingCounts,
      media: media.length,
      mediaRouted: media.filter((m) => m.routes.length).length,
      mediaOnOpenRouter: media.filter((m) => m.routes.some((r) => r.root === 'openrouter@api')).length,
      mediaOnFal: media.filter((m) => m.routes.some((r) => r.root === 'fal@api')).length,
      falEndpoints: fal.length,
    },
    models: list,
    media,
    unmatched,
    attribution: {
      aa: 'https://artificialanalysis.ai/',
      aaMedia: 'Media rankings: Artificial Analysis (artificialanalysis.ai)',
      openrouter: 'Source: Artificial Analysis (artificialanalysis.ai) via OpenRouter (openrouter.ai/rankings)',
      usageAsOf: usageAsOf ?? null,
    },
  }
}

const LIVE_DAYS = 7
const LIVE_MAX_EVENTS = 2_000

/**
 * The last week of run events (newest 2,000), reduced to what aggregateLive needs. Selects
 * only small fields: an event's request and response can be hundreds of KB.
 * Needs the COLLECTION_GROUP field override on events.sentAt (firestore.indexes.json).
 */
export async function liveEvidence(db: Firestore): Promise<Map<string, ModelLive>> {
  const since = Timestamp.fromMillis(Date.now() - LIVE_DAYS * 86_400_000)
  const snap = await db
    .collectionGroup('events')
    .where('sentAt', '>=', since)
    .orderBy('sentAt', 'desc')
    .limit(LIVE_MAX_EVENTS)
    .select('step', 'status', 'to.model', 'to.host', 'error', 'sentAt', 'receivedAt', 'parsed.gate')
    .get()

  const events: LiveEvent[] = []
  const turnPaths = new Set<string>()
  for (const d of snap.docs) {
    const turn = d.ref.parent.parent
    if (!turn) continue
    const sentAt = d.get('sentAt') as Timestamp | undefined
    const e: LiveEvent = {
      id: d.id,
      turnPath: turn.path,
      step: String(d.get('step') ?? ''),
      status: String(d.get('status') ?? ''),
      sentAtMs: sentAt?.toMillis?.() ?? 0,
    }
    const receivedAt = (d.get('receivedAt') as Timestamp | undefined)?.toMillis?.()
    if (receivedAt) e.receivedAtMs = receivedAt
    const model = d.get('to.model')
    if (typeof model === 'string') e.model = model
    const host = d.get('to.host')
    if (typeof host === 'string') e.host = host
    const error = d.get('error')
    if (typeof error === 'string') e.error = error
    const gate = d.get('parsed.gate') as LiveEvent['gate'] | undefined
    if (gate && typeof gate === 'object') e.gate = gate
    events.push(e)
    if (e.step === 'gate' && e.gate?.kind === 'refusal') turnPaths.add(turn.path)
  }

  // Councils only for turns with a refusal to map (each turn fetched once).
  const councils: TurnCouncils = new Map()
  const paths = [...turnPaths]
  for (let i = 0; i < paths.length; i += 100) {
    const refs = paths.slice(i, i + 100).map((p) => db.doc(p))
    const docs = await db.getAll(...refs, { fieldMask: ['council'] })
    for (const t of docs) if (t.exists) councils.set(t.ref.path, councilModels(t.get('council')))
  }
  console.log(`live evidence: ${events.length} events, ${councils.size} turns with refusals`)
  return aggregateLive(events, councils)
}

/**
 * Agent-coupled model ids from the harness registry (system/harnesses, model-api entries).
 * If the registry cannot be read, the previous catalog's agent models are kept, so a bad
 * read never turns an agent into an ordinary or search model for a night.
 */
export async function registryAgents(db: Firestore, previous: ModelEntry[]): Promise<Set<string>> {
  try {
    const harnesses = (await db.doc('system/harnesses').get()).data()?.harnesses as Array<{ access?: string; model?: string | null }> | undefined
    if (harnesses?.length) return agentModelsOf(harnesses)
    console.warn('system/harnesses is empty; agent coupling carried from the previous catalog')
  } catch (e) {
    console.error('system/harnesses unreadable; agent coupling carried from the previous catalog:', (e as Error).message)
  }
  return new Set(previous.filter((m) => m.coupling === 'agent').map((m) => m.id))
}

/** Daily at 03:00 UTC, after Artificial Analysis publishes its own refresh. */
export const refreshCatalog = onSchedule(
  { schedule: '0 3 * * *', timeZone: 'UTC', secrets: [AA_API_KEY, OPENROUTER_KEY, ...SOURCE_SECRETS], timeoutSeconds: 540, memory: '512MiB' },
  async () => {
    const db = getFirestore()
    const ref = db.doc('system/catalog')
    const previous = ((await ref.get()).data()?.models as ModelEntry[] | undefined) ?? []
    const orKey = OPENROUTER_KEY.value()
    const or = orKey && orKey !== 'unset' ? orKey : undefined
    const doc = await buildCatalog(AA_API_KEY.value(), or, previous, hostKeys(or ?? ''), await registryAgents(db, previous))
    // Live run evidence is extra: a failed query (e.g. the index not deployed yet) must not
    // cost the night's catalog.
    try {
      const live = await liveEvidence(db)
      let n = 0
      for (const m of doc.models) {
        const s = mergeLive([m.id, ...(m.sources ?? []).map((x) => x.id)], live)
        if (s) {
          m.live = s
          n++
        }
      }
      ;(doc.counts as unknown as Record<string, number>).live = n
    } catch (e) {
      console.error('live evidence failed; catalog written without it:', (e as Error).message)
    }
    doc.models = freeByWorth(doc.models)
    await ref.set(doc)
    console.log('catalog', JSON.stringify(doc.counts), 'unmatched', doc.unmatched.join('; '))
  },
)
