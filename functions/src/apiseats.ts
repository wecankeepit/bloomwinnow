/**
 * The HTTP API's seats (§15.7, slice 2 step c), pure: the council shorthand and stop names a
 * program may send, and what GET /v1/picks answers. api.ts does the reading; fill.ts fills.
 */
import type { ModelEntry } from './catalog-types.js'
import { reliability, STOPS, suggestOrder, type Stop } from './pick.js'
import { poolFor, routesOf, type ProviderRow } from './pool.js'
import { FILL_PAID } from './fill.js'

export const API_FILL = false

/** The app's stop for a new council (useCouncil: `remembered?.stop ?? 1`): balance. */
export const DEFAULT_STOP: Stop = 1
/** A request that leaves the secretary out: none, nothing gated (as before slice 2). 'auto' fills one as the app does. */
export const DEFAULT_SECRETARY: 'none' | 'auto' = 'none'
/** The root an 'auto' secretary is filled on: the app's default root. */
export const SECRETARY_ROOT = 'free'
/** At most this many ids in each order GET /v1/picks lists. */
export const ORDER_MAX = 20

/** `stop` as a program may send it: a name (any case) or 0-3. `named`: the request chose it. */
export function stopOf(raw: unknown): { stop: Stop; named: boolean } | { refuse: string } {
  if (raw === undefined || raw === null) return { stop: DEFAULT_STOP, named: false }
  if (typeof raw === 'number' && [0, 1, 2, 3].includes(raw)) return { stop: raw as Stop, named: true }
  const i = typeof raw === 'string' ? STOPS.findIndex((s) => s.toLowerCase() === raw.trim().toLowerCase()) : -1
  if (i >= 0) return { stop: i as Stop, named: true }
  return { refuse: `stop is one of ${STOPS.join(', ')} (or 0-3)` }
}

/**
 * The council as a program sends it, made into the app's shape (before councilOf gives ids and
 * colours): `{ seats: N, root, route?, ... }` becomes N model-less seats on that root; the
 * secretary left out is DEFAULT_SECRETARY, 'auto' a model-less one on SECRETARY_ROOT, 'none'
 * none. A caller's `picked` is dropped everywhere: only the server marks a seat picked.
 */
export function shapeCouncil(raw: unknown, maxPeers: number): { council: unknown } | { refuse: string } {
  if (!raw || typeof raw !== 'object') return { council: raw }
  const { seats, root, route, picked: _p, ...rest } = raw as Record<string, unknown>
  void _p
  let peers = rest.peers
  if (seats !== undefined) {
    if (peers !== undefined) return { refuse: 'send either seats or peers, not both' }
    if (typeof seats !== 'number' || !Number.isInteger(seats) || seats < 1) return { refuse: 'seats is a whole number of seats, at least 1' }
    if (seats > maxPeers) return { refuse: `at most ${maxPeers} council seats` }
    if (typeof root !== 'string' || !root) return { refuse: 'seats needs the root they sit on' }
    peers = Array.from({ length: seats }, () => ({ root, ...(typeof route === 'string' && route ? { route } : {}) }))
  }
  const strip = (p: unknown) => {
    if (!p || typeof p !== 'object') return p
    const { picked: _x, ...q } = p as Record<string, unknown>
    void _x
    return q
  }
  const s = rest.secretary ?? DEFAULT_SECRETARY
  const secretary = s === 'none' ? {} : s === 'auto' ? { root: SECRETARY_ROOT } : typeof s === 'string' ? undefined : strip(s)
  if (secretary === undefined) return { refuse: 'secretary is "auto", "none" or a seat' }
  return { council: { ...rest, ...(Array.isArray(peers) ? { peers: peers.map(strip) } : peers !== undefined ? { peers } : {}), secretary } }
}

// ---------------------------------------------------------------- GET /v1/picks

export interface ModelsInput {
  /** The account holds an OpenRouter key of its own (openrouter@api is listed). */
  openrouter: boolean
  /** The providers whose key the account holds: their lists, or why the list could not be had. */
  providers: Record<string, ProviderRow[] | { error: string }>
  /** Runner harnesses this build runs (run.ts RUNNER_HARNESSES); listed on their free route. */
  runners: readonly string[]
  /** ?root= */
  root?: string
  /** Overrides FILL_PAID (tests). */
  fillPaid?: boolean
}

/** What GET /v1/picks says on a paid route a model-less seat fills from. */
export const PAID_FILL_NOTE = 'a model-less seat is filled here only when the request names a stop (speed, balance, value or IQ); your own key pays'

/** Per stop on a ranked route; one list on @free (its order does not depend on the stop). */
export type Order = { [stop in (typeof STOPS)[number]]: string[] } | { anywhere: string[] }

/**
 * What a program may fill from now, in the order a fill picks for a first seat (suggestOrder's
 * head is suggestModel's pick): free and the runners' free routes always; openrouter@api and
 * provider roots only when the account holds that key. Nothing about a key beyond that.
 */
export function modelsView(catalog: ModelEntry[], o: ModelsInput) {
  const listed: Array<{ root: string; provider?: string }> = [
    { root: 'free' },
    ...o.runners.filter((h) => routesOf(`${h}@bloomwinnow`)?.some((r) => !r.provider)).map((h) => ({ root: `${h}@bloomwinnow` })),
    ...(o.openrouter ? [{ root: 'openrouter@api' }] : []),
    ...Object.keys(o.providers)
      .filter((id) => routesOf(`${id}@api`)?.length)
      .map((id) => ({ root: `${id}@api`, provider: id })),
  ]
  const want = o.root === 'chat@free' || o.root === 'openrouter@free' ? 'free' : o.root
  const seen = new Map<string, ModelEntry>()
  const roots = listed
    .filter((x) => !want || x.root === want)
    .map(({ root, provider }) => {
      const list = provider ? o.providers[provider] : undefined
      const routes = (routesOf(root) ?? [])
        .filter((r) => (provider ? r.provider === provider : !r.provider))
        .map((r) => {
          const p = poolFor(root, r.id, catalog, Array.isArray(list) ? { providerModels: list } : {})
          if ('refuse' in p) return undefined
          const paidFills = p.paid && (o.fillPaid ?? FILL_PAID)
          const base = { route: r.id, host: p.host, needTools: p.needTools, paid: p.paid, fills: !p.paid || paidFills, ...(paidFills ? { needsStop: true, note: PAID_FILL_NOTE } : {}) }
          if (list && !Array.isArray(list)) return { ...base, error: list.error }
          const ids = (stop: Stop) => {
            const xs = suggestOrder(p.pool, stop, { needTools: p.needTools, anywhere: p.anywhere }).slice(0, ORDER_MAX)
            for (const x of xs) seen.set(x.id, x)
            return xs.map((x) => x.id)
          }
          const order: Order = p.anywhere ? { anywhere: ids(1) } : (Object.fromEntries(STOPS.map((name, i) => [name, ids(i as Stop)])) as { [stop in (typeof STOPS)[number]]: string[] })
          return { ...base, order }
        })
        .filter((r) => !!r)
      return { root, routes }
    })
  const models = [...seen.values()].map((x) => ({
    id: x.id,
    vendor: x.vendor,
    name: x.name,
    ...(x.iq != null ? { iq: x.iq } : {}),
    ...(x.speed != null ? { speed: x.speed } : {}),
    price: x.price,
    free: x.free,
    ...(x.alive != null ? { alive: x.alive } : {}),
    reliability: reliability(x),
  }))
  return { stops: [...STOPS], defaultStop: STOPS[DEFAULT_STOP], roots, models }
}

/** The whole wait for providers' model lists in one request: well under Hosting's 60 s. */
export const LISTS_WITHIN_MS = 20_000

/**
 * Providers' lists fetched at once (the worst case is one provider's wait, not their sum), the
 * whole step bounded by `ms`: a list that fails or has not arrived by then is `{ error }`.
 */
export async function listsWithin(ids: string[], lister: (id: string) => Promise<ProviderRow[]>, ms = LISTS_WITHIN_MS): Promise<Record<string, ProviderRow[] | { error: string }>> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<'late'>((r) => (timer = setTimeout(() => r('late'), ms)))
  try {
    const got = await Promise.all(
      ids.map((id) =>
        Promise.race([lister(id).then((rows) => ({ rows }), (e: Error) => ({ error: e?.message ?? String(e) })), late]).then((x) =>
          x === 'late' ? ({ error: 'it did not arrive in time' } as const) : 'rows' in x ? x.rows : { error: x.error },
        ),
      ),
    )
    return Object.fromEntries(ids.map((id, i) => [id, got[i]!]))
  } finally {
    clearTimeout(timer)
  }
}
