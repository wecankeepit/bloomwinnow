import { canonicalRootId, findRoot, findRoute, pickable, routeModels, type ModelEntry, type SecretKind } from './catalog'
import { findProvider } from '../../functions/src/providers'
import { providerModelVendor } from './provider-models'
import { mediaRootOf } from './media'
import { bridgeModelId, driverDownLine, isBridgeRoot, isProgramRoot, modeOf, modeRefusal, needsStop, surfaceModeName } from './bridge'

export type Role = 'secretary' | 'council'

export interface Peer {
  id: string
  role: Role
  color: string
  root?: string
  route?: string
  model?: string
  /**
   * §13.8: the judging surrogate of a council seat whose model does not generate text. It
   * grades in the seat's place and writes its synthesis brief; it never answers and has no chip.
   */
  judge?: { root: string; model: string; route?: string }
  /** §14.7c set only by the server: a `judge` sent on this bridge seat was dropped. */
  judgeDropped?: true
  /**
   * §14.2a: a bridge seat's effort, one of its mode's `effort.values`; set only when the user
   * picks one (absent: the site's control is left as found).
   */
  effort?: string
  /**
   * §14.7: a bridge seat's tools switched on, its mode's catalog labels verbatim (off by
   * default). Only those whose `does` is search, image, video, audio or canvas.
   */
  tools?: string[]
  /**
   * §14.11b a program seat's permission level, one of its surface's catalog `permissions`, sent
   * only when chosen (absent: the program's own default). Never on any other seat.
   */
  permissions?: string
  acting?: true
  /** §15: the server filled this seat's model (an API seat sent without one). */
  picked?: true
  /**
   * §15.14 an API seat asked for by provider and priority, resolved by the server: what was asked
   * (sub, priority, mode when named), the site it resolved to, and `inferred` when that site's
   * provider was read from its models' ids. Read only; the page never sends it.
   */
  asked?: {
    sub: 'anthropic' | 'openai' | 'google' | 'nous' | 'opencode'
    priority: number
    mode?: string
    site: string
    inferred?: true
    by?: 'levels' | 'ranking'
    subs?: string[]
    surface?: 'program' | 'web' | 'either'
    candidates?: Array<{ sub: string; site: string; surface: 'program' | 'web'; route: string; model: string; effort?: string; by?: string; inferred?: true }>
    skipped?: Array<{ sub: string; site: string; surface: 'program' | 'web'; why: string }>
    attempts?: Array<{ site: string; outcome: 'allowance' | 'answered' | 'failed' | 'node_lost' | 'passed'; until?: string; reason?: string }>
  }
  /**
   * §14.10: runTurn set this on the stored council: a research seat (a research tool the catalog
   * marks takesLong) whose answer is a long run. Read only; the page never sends it.
   */
  long?: true
}

/** Secrets the current user holds. In-memory for now; later verified and stored server-side. */
export type Secrets = Partial<Record<SecretKind, true>>

export type PeerStatus = 'incomplete' | 'locked' | 'ready'

export interface Evaluation {
  status: PeerStatus
  /** Secrets still needed to run this peer, in path order. */
  missing: SecretKind[]
  /** Whether the editor must show a route level for this root. */
  routeNeeded: boolean
}

export function evaluate(peer: Peer, secrets: Secrets): Evaluation {
  const root = findRoot(peer.root)
  const routeNeeded = !!root && (root.routes.length > 1 || root.routes[0]!.host !== root.host)
  const route = findRoute(root, peer.route)
  const missing: SecretKind[] = []
  if (root?.requirement && !secrets[root.requirement]) missing.push(root.requirement)
  if (route?.requirement && !secrets[route.requirement]) missing.push(route.requirement)
  // §14.2a, §14.2: a bridge seat on a coding, long or refusing mode (picked before, or remembered) does not answer.
  // §14.8: while the bridge's driver is down, no bridge seat is ready (its chip says why). §14.11b a
  // program seat does not run in the browser, so that driver does not hold it; its own is foreseen by seatRefusal.
  const refused = root?.harness === 'bridge' && (!!modeRefusal(modeOf(root.id, peer.route)) || (!isProgramRoot(root.id) && !!driverDownLine()))
  // §14.7a: a ladder ("Power") is never pre-filled: the seat waits until a stop is chosen.
  const complete = !!root && !!route && !!peer.model && !refused && !needsStop(peer)
  if (!complete) return { status: 'incomplete', missing, routeNeeded }
  return { status: missing.length ? 'locked' : 'ready', missing, routeNeeded }
}

/**
 * Best guess at a vendor from an id alone, for when no catalog entry is at hand: drops a
 * legacy `host:` prefix (e.g. "kilo.ai:") and Cloudflare's "@cf/", then takes the first
 * segment of vendor/name. A bare id with no vendor segment gives undefined.
 */
/**
 * A bridge model id written `label:<label>` (the site's label, no OpenRouter row) displays as
 * the label: a raw "label:" is never shown. Ids are stored and sent unchanged.
 */
export function shownModel(id: string): string
export function shownModel(id: string | undefined): string | undefined
export function shownModel(id: string | undefined) {
  return id?.replace(/^label:/, '')
}
/**
 * The model as the chip's model control names it: a bridge seat's label as its site writes it
 * ("GPT-6.2"), else the id without its vendor segment (the harness label names the vendor).
 */
export function chipModelLabel(peer: Pick<Peer, 'root' | 'route' | 'model'>): string | undefined {
  if (!peer.model) return undefined
  if (isBridgeRoot(peer.root)) return (modeOf(peer.root, peer.route)?.models ?? []).find((m) => bridgeModelId(m) === peer.model)?.label ?? shownModel(peer.model)
  return shownModel(peer.model).split('/').pop()
}
/** The same inside a path or a line ("chatgpt.com/bridge@chat/label:GPT-6" → ".../GPT-6"). */
export const shownText = (s: string) => s.replace(/(^|[\s/(=,;"'`])label:(?=\S)/g, '$1')

export function vendorFromId(id?: string): string | undefined {
  if (!id) return undefined
  const bare = id.replace(/^[a-z0-9-]+(\.[a-z0-9-]+)+:/i, '').replace(/^@cf\//, '')
  return bare.includes('/') ? bare.split('/')[0] : undefined
}

/**
 * A model's vendor: the catalog entry's `vendor` when the entry is known (ids are not
 * reliably vendor/name, e.g. host-only @free entries), else a guess from the id.
 */
export function vendorOf(id?: string, catalog?: ModelEntry[]): string | undefined {
  if (!id) return undefined
  return catalog?.find((x) => x.id === id)?.vendor ?? vendorFromId(id)
}

/**
 * Collapsed chip text: harness \ vendor, with "?" for an unset segment; never a host prefix.
 * The bare `@free` root has no harness, so its chips read vendor@free (e.g. google@free).
 */
export function collapsedLabel(peer: Peer, catalog?: ModelEntry[]): string {
  const root = findRoot(peer.root)
  // A provider route's model ids are the provider's own (gpt-6-astra): its list names the vendor.
  const route = findRoute(root, peer.route)
  const vendor = (route?.provider ? (providerModelVendor(route.provider, peer.model) ?? findProvider(route.provider)?.vendor ?? route.provider) : undefined) ?? vendorOf(peer.model, catalog) ?? '?'
  if (root && !root.harness) return `${vendor}@${root.mode ?? '?'}`
  // §14.6: a bridge seat's chip names the site and mode; §14.11b a one-mode program its name alone.
  if (root?.harness === 'bridge') return surfaceModeName(root.host, modeOf(root.id, peer.route), peer.route ?? '?')
  return `${root?.harness ?? '?'}\\${vendor}`
}

/**
 * A peer saved by an older build, read under the current root id (chat@free, openrouter@free
 * → free). An aliased peer takes the new root's first route, since its old route (e.g.
 * openrouter.com) is not one of the new root's. Its model id is kept: OpenRouter :free ids
 * are catalog entry ids.
 */
export const normalizePeer = <P extends { root?: string; route?: string }>(p: P): P => {
  const root = canonicalRootId(p.root)
  if (root === p.root) return p
  const route = findRoot(root)?.routes[0]?.id
  return { ...p, root, ...(route ? { route } : {}) }
}

/** Expanded canonical path: host/harness[@mode]/[model-host/][vendor/]model. */
export function expandedPath(peer: Peer): string {
  const root = findRoot(peer.root)
  const route = findRoute(root, peer.route)
  const parts: string[] = []
  const mode = route?.mode ?? root?.mode
  parts.push(root ? `${root.host}/${root.harness}${mode ? `@${mode}` : ''}` : '?/?')
  if (route && root && route.host !== root.host) parts.push(route.host)
  // The full model id, as the backend's peerPath records it (no vendor segment dropped on its own host).
  parts.push(shownModel(peer.model) ?? '?')
  // §14.2a: a bridge seat's chosen effort follows the model.
  return parts.join('/') + (peer.effort ? ` (${peer.effort})` : '')
}

/** Models a given root+route can serve (the whole catalog before a harness is chosen). */
export function servable(peer: Peer, catalog: ModelEntry[]): ModelEntry[] {
  const root = findRoot(peer.root)
  const route = findRoute(root, peer.route)
  const pool = route ? routeModels(catalog, route) : catalog
  // §13.6: media served free on the system key (a `free` route) runs on a free seat too.
  if (root?.id !== 'free') return pool
  const free = catalog.filter((x) => mediaRootOf(x) === 'free')
  return free.length ? [...pool, ...free.filter((x) => !pool.includes(x))] : pool
}

/**
 * What a seat's model picker lists: the servable models minus agent and router models.
 * A fixed-list route (an agent API's own agents) is listed whole. servable() itself keeps
 * them, so a seat pinned to an agent model by its harness row stays valid.
 */
export function pickerPool(peer: Peer, catalog: ModelEntry[]): ModelEntry[] {
  const route = findRoute(findRoot(peer.root), peer.route)
  const pool = servable(peer, catalog)
  return route?.models ? pool : pool.filter(pickable)
}

/** "always searches" models: grayed in the picker while the prompt's web grounding is off. */
export function searchBlocked(x: ModelEntry, grounding: string | undefined): string | undefined {
  return x.coupling === 'search' && (!grounding || grounding === 'off') ? 'always searches the web; turn web grounding on by the prompt to use it' : undefined
}

/**
 * Model ranking and suggestion (the stop slider, the @free order, the secretary's order and
 * fallback, vendor-diverse suggestions) live in functions/src/pick.ts, shared with the server
 * so an API seat is filled exactly as a new chip is (slice 2). Re-exported here unchanged.
 */
export {
  STOPS,
  type Stop,
  type Reliability,
  failsByErrors,
  refusesOnly,
  reliability,
  rankTested,
  rankUntested,
  rankFreeAnywhere,
  LIVE_MIN_CALLS,
  LIVE_BAD_RATE,
  STREAK_MIN,
  STREAK_MS,
  lastRateLimitedAt,
  overloadedLately,
  errorsLately,
  unreliableForSecretary,
  liveFlag,
  SECRETARY_MIN_RPD,
  SECRETARY_MIN_IQ,
  type Capacity,
  capacity,
  capacityText,
  rankSecretary,
  SECRETARY_FALLBACK_MAX,
  developerOrder,
  entryModels,
  secretaryFallback,
  pickSecretary,
  type SuggestOpts,
  suggestModel,
} from '../../functions/src/pick'

/** Chip palette. The first three are the logo colors. */
export const PALETTE = [
  '#ffe119', '#3cb44b', '#fabed4', '#42d4f4', '#f58231', '#bfef45',
  '#4363d8', '#f032e6', '#aaffc3', '#ffd8b1', '#911eb4', '#469990',
]

export const ZEBRA = 'repeating-linear-gradient(135deg, #ffe119 0 10px, #3cb44b 10px 20px, #fabed4 20px 30px)'

export function nextColor(used: string[]): string {
  return PALETTE.find((c) => !used.includes(c)) ?? PALETTE[used.length % PALETTE.length]!
}

const INK = '#0b0f1a'

/** The contrast of two colors, 1 to 21 (WCAG 2). */
export function contrast(a: string, b: string): number {
  const light = (hex: string) => {
    const n = parseInt(hex.slice(1), 16)
    const [r, g, bl] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number]
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl
  }
  const [x, y] = [light(a), light(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

/** Black or white text for a background color, whichever reads better. */
export function inkFor(hex: string): string {
  return contrast(hex, INK) >= contrast(hex, '#ffffff') ? INK : '#ffffff'
}
