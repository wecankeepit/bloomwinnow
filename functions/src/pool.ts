/**
 * The pool a seat is filled from (slice 2 step b), as the page's fill computes it in
 * src/council/useCouncil.ts poolOf: the seat's root and route pick a catalog filter
 * (src/council/catalog.ts ROOTS, runnerRoot, providerRoot, routeModels), and fill hands the
 * pool, its host and the route's needTools to suggestModel or pickSecretary (pick.ts).
 *
 * Four families, read from the page's tables:
 *   free (and chat@free, openrouter@free)   route '*'               'free-anywhere', host '*', needTools
 *   openrouter@api                          route 'openrouter.com'  'all'
 *   <harness>@bloomwinnow (a runner)        route 'openrouter.com'  'free' (OpenRouter's own free pool), needTools
 *                                           its api routes          the provider's own list (as below)
 *   <provider>@api (a direct chat seat)     route <provider host>   the provider's own list on the caller's key
 * A provider's list comes in through `extra.providerModels` (the providerModels callable's
 * rows, users/{uid}/private/models), so this stays pure. Every other root is refused: its
 * model is the caller's to name.
 *
 * A drift test (tests/pool-drift.test.ts) holds this to the page's poolOf over one fixture
 * catalog, route by route. Pure: no Firebase, no Node-only module, no React.
 */
import type { ModelEntry } from './catalog-types.js'
import { googleServed } from './google-served.js'
import { freeSources, modelsFor, type ModelFilter } from './pick.js'
import { PROVIDERS, findProvider, runnerRouteId, type ProviderDef } from './providers.js'
import { RUNNER_KEY_ONLY, RUNNER_WIRES } from './runner-wires.js'

/** One provider model as the providerModels callable returns it (provider-models.ts ProviderModel). */
export interface ProviderRow {
  id: string
  entry?: string
  vendor?: string
  iq?: number
}

export interface Pool {
  pool: ModelEntry[]
  /** The route it was read from (the root's first when none was named): what a filled seat carries. */
  route: string
  /** The host the secretary's capacity is counted on ('*' = every free host). */
  host: string
  /** The route is an agent: suggestModel and the secretary prefer tool-capable models. */
  needTools: boolean
  /** The @free route: suggestModel ranks free-anywhere models by AA index (§10.2). */
  anywhere: boolean
  /** The provider whose own list this route fills from. */
  provider?: string
  /** The caller's own key pays for a model filled here (openrouter@api, a provider route). */
  paid: boolean
}

export const NAME_A_MODEL = 'name a model for this harness'

interface ServerRoute {
  id: string
  host: string
  filter?: ModelFilter
  needTools?: boolean
  /** Models come from this provider's own list on the caller's key. */
  provider?: string
}

/** Root ids older builds saved, read as their current id (the page's ROOT_ALIASES; run.ts reads the same). */
const ALIASES: Record<string, string> = { 'chat@free': 'free', 'openrouter@free': 'free' }
const RUNNER_ID = /^([a-z0-9][a-z0-9-]{0,39})@bloomwinnow$/
/** bloomwinnow-run roots the page lists as their own rows, not runner roots: hermes runs as its own service. */
const NOT_RUNNER = new Set(['hermes@bloomwinnow'])

const providerRoute = (p: ProviderDef): ServerRoute => ({ id: p.host, host: p.host, filter: 'all', provider: p.id })

/** The routes the page gives a root of the four families; undefined for any other root. */
export function routesOf(rootId: string | undefined): ServerRoute[] | undefined {
  const id = rootId ? (ALIASES[rootId] ?? rootId) : undefined
  if (!id) return undefined
  if (id === 'free') return [{ id: '*', host: '*', filter: 'free-anywhere', needTools: true }]
  if (id === 'openrouter@api') return [{ id: 'openrouter.com', host: 'openrouter.com', filter: 'all' }]
  const runner = RUNNER_ID.exec(id)
  if (runner && !NOT_RUNNER.has(id)) {
    const h = runner[1]!
    const only = RUNNER_KEY_ONLY[h]
    const wires = RUNNER_WIRES[h] ?? []
    const fit = only?.providers ? PROVIDERS.filter((p) => only.providers!.includes(p.id)) : PROVIDERS.filter((p) => !p.media && p.wires.some((w) => wires.includes(w)))
    return [...(only ? [] : [{ id: 'openrouter.com', host: 'openrouter.com', filter: 'free' as const, needTools: true }]), ...fit.map((p) => ({ ...providerRoute(p), id: runnerRouteId(p) }))]
  }
  const direct = /^([a-z0-9-]+)@api$/.exec(id)
  const p = direct ? findProvider(direct[1]) : undefined
  if (p && !p.media && p.id !== 'openrouter' && p.wires.includes('chat')) return [providerRoute(p)]
  return undefined
}

/** The provider whose own list a seat on `root` and `route` is filled from (route absent: the root's first); undefined for catalog routes. */
export function providerOfSeat(root: string | undefined, route: string | undefined): string | undefined {
  const routes = routesOf(root)
  return (route === undefined ? routes?.[0] : routes?.find((x) => x.id === route))?.provider
}

/** A provider's rows as catalog-shaped entries, in the callable's order (the page's providerModelEntries). */
export function providerEntries(provider: string, rows: ProviderRow[] | undefined): ModelEntry[] {
  const fallbackVendor = findProvider(provider)?.vendor
  return (rows ?? []).map((m) => ({
    id: m.id,
    vendor: m.vendor ?? fallbackVendor ?? provider,
    name: m.id,
    price: 0,
    free: false,
    tools: true,
    ...(m.iq != null ? { iq: m.iq } : {}),
  }))
}

/**
 * Without Google (§14.7 observed rule): what a server-filled seat may not be in a turn with a
 * Gemini picture seat. A Google model by id; on a free seat, also a model whose every free
 * source is Google-served (it would run on Google there).
 */
export function withoutGoogleModels(pool: ModelEntry[], anywhere: boolean): ModelEntry[] {
  return pool.filter((x) => !googleServed(x.id) && !(anywhere && freeSources(x).length > 0 && freeSources(x).every((s) => googleServed(x.id, s))))
}

/**
 * The pool a seat on `root` and `route` is filled from, as the page fills a new chip. `route`
 * absent: the root's first route, as a new chip gets. `noGoogle`: the turn has a Gemini
 * picture seat (geminiPictureTurn), so Google models are left out.
 */
export function poolFor(
  root: string | undefined,
  route: string | undefined,
  catalog: ModelEntry[],
  extra: { providerModels?: ProviderRow[]; noGoogle?: boolean } = {},
): Pool | { refuse: string } {
  const routes = routesOf(root)
  if (!routes?.length) return { refuse: NAME_A_MODEL }
  const r = route === undefined ? routes[0]! : routes.find((x) => x.id === route)
  if (!r) return { refuse: `${root} has no route ${route}` }
  const anywhere = r.filter === 'free-anywhere'
  const pool = r.provider ? providerEntries(r.provider, extra.providerModels) : modelsFor(catalog, r.filter!)
  const paid = !!r.provider || (ALIASES[root!] ?? root) === 'openrouter@api'
  return { pool: extra.noGoogle ? withoutGoogleModels(pool, anywhere) : pool, route: r.id, host: r.host, needTools: !!r.needTools, anywhere, paid, ...(r.provider ? { provider: r.provider } : {}) }
}
