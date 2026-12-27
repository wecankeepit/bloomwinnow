/**
 * Filling model-less seats as the app fills a new chip (slice 2 step c, §15): the non-React
 * core of the page's fillCouncil and fill (src/council/useCouncil.ts). The secretary first, by
 * reliability (pickSecretary) with its fallback order (secretaryFallback, as turnSecretary
 * sends it); then the seats in order, each by suggestModel over its pool (pool.ts) with vendor
 * diversity among the seats: the vendors of the seats already filled or named before it, and
 * of the named seats after it. A seat that names its model is never changed.
 *
 * Pure: the catalog, the provider lists and the clock come in as arguments. A drift test
 * (tests/fill-drift.test.ts) holds it to the page's fillCouncil over one fixture.
 */
import type { ModelEntry } from './catalog-types.js'
import { pickSecretary, secretaryFallback, suggestModel, type Stop } from './pick.js'
import { poolFor, type ProviderRow } from './pool.js'

export const FILL_PAID = true
export const NO_PAID_PICK = 'name a model for this harness: the API does not pick a paid model yet'
export const PAID_NEEDS_STOP = 'name a model for this harness, or name a stop (speed, balance, value or IQ): the API picks a model your own key pays for only by a stop you named'

/** The page's vendorOf and vendorFromId (src/council/council.ts), which diversity compares. */
export function vendorFromId(id?: string): string | undefined {
  if (!id) return undefined
  const bare = id.replace(/^[a-z0-9-]+(\.[a-z0-9-]+)+:/i, '').replace(/^@cf\//, '')
  return bare.includes('/') ? bare.split('/')[0] : undefined
}
export function vendorOf(id: string | undefined, catalog: ModelEntry[]): string | undefined {
  if (!id) return undefined
  return catalog.find((x) => x.id === id)?.vendor ?? vendorFromId(id)
}

export interface FillSeat {
  id: string
  role: 'council' | 'secretary'
  root?: string
  route?: string
  model?: string
  fallback?: string[]
}

export interface FillOptions {
  stop: Stop
  /** The request named its stop (a paid pick needs one). */
  stopNamed?: boolean
  /** Each provider's list (provider id → the providerModels rows). */
  providerModels?: Record<string, ProviderRow[]>
  /** §14.7: the turn has a Gemini picture seat; filled seats are never Google models. */
  noGoogle?: boolean
  now?: number
  /** Overrides FILL_PAID (tests). */
  fillPaid?: boolean
}

export type Filled<S extends FillSeat> =
  | { secretary: S; peers: S[]; picked: string[] }
  | { refuse: string; seat: string }

/** Fill the model-less seats (and a model-less secretary that names a root). */
export function fillSeats<S extends FillSeat>(secretary: S, peers: S[], catalog: ModelEntry[], o: FillOptions): Filled<S> {
  const now = o.now ?? Date.now()
  const picked: string[] = []
  const paidOn = o.fillPaid ?? FILL_PAID
  const poolOf = (s: S) => {
    const p = poolFor(s.root, s.route, catalog, { noGoogle: o.noGoogle })
    if ('refuse' in p) return p
    const provider = p.provider
    if (p.paid && !paidOn) return { refuse: NO_PAID_PICK }
    if (p.paid && !o.stopNamed) return { refuse: PAID_NEEDS_STOP }
    if (!provider) return p
    const rows = o.providerModels?.[provider]
    if (!rows?.length) return { refuse: `no model list from ${provider} to pick from` }
    return poolFor(s.root, s.route, catalog, { noGoogle: o.noGoogle, providerModels: rows })
  }

  let sec = secretary
  if (!sec.model && sec.root) {
    const p = poolOf(sec)
    if ('refuse' in p) return { refuse: p.refuse, seat: sec.id }
    const model = pickSecretary(p.pool, p.host, now)?.id
    if (model) {
      sec = { ...sec, route: p.route, model, fallback: secretaryFallback(p.pool, p.host, model, { catalog, now }) }
      picked.push(sec.id)
    }
  }

  const named = (s: S) => !!s.model
  const done: S[] = []
  for (const s of peers) {
    if (named(s)) {
      done.push(s)
      continue
    }
    const p = poolOf(s)
    if ('refuse' in p) return { refuse: p.refuse, seat: s.id }
    // As fillCouncil: the seats done so far and the named seats still to come count; this one does not.
    const rest = peers.slice(done.length + 1).filter(named)
    const used = [...done, ...rest].filter((q) => q.role === 'council').map((q) => vendorOf(q.model, catalog) ?? '').filter(Boolean)
    const model = suggestModel(p.pool, o.stop, used, { needTools: p.needTools, anywhere: p.anywhere })?.id
    if (!model) return { refuse: 'no model is available to fill this seat now', seat: s.id }
    done.push({ ...s, route: p.route, model })
    picked.push(s.id)
  }
  return { secretary: sec, peers: done, picked }
}
