/**
 * The last council, remembered per browser (localStorage), so a reload (or reopening a
 * conversation from the address) shows the seats as they were rather than the defaults. Only
 * the council's own configuration is kept: seats (harness, route, model, effort, judge,
 * colour, bridge tools, a program seat's permissions (§14.11b); never a seat's old acting switch, §14.7d), the secretary and whether the app picked it, which subscription seats' models were picked by hand, the stop and grounding. No secrets,
 * no keys. Pure apart from the storage calls, which never throw. A remembered secretary on a bridge
 * root (which startTurn refuses) comes back as the default secretary: @free, picked by the app.
 */
import { isBridgeRoot, isProgramRoot, programSeats, thinkingOf, type Thinking } from './bridge'
import { findRoot } from './catalog'
import type { Peer, Stop } from './council'
import type { Grounding } from './grounding'

export const COUNCIL_KEY = 'bloomwinnow.council.v1'

export interface RememberedCouncil {
  secretary: Peer
  secretaryAuto: boolean
  peers: Peer[]
  stop: Stop
  grounding: Grounding
  handPicked?: Record<string, string>
  /** The turn's thinking level (the prompt row); absent: each harness's own default. */
  thinking?: Thinking
  efforts?: 'own'
}

const str = (x: unknown) => typeof x === 'string' && x.length > 0 && x.length < 400

/** A seat as stored, or undefined when it is not one (only known fields are kept). */
function peerOf(x: unknown, role: Peer['role']): Peer | undefined {
  if (!x || typeof x !== 'object') return undefined
  const p = x as Record<string, unknown>
  if (!str(p.id) || !str(p.color) || p.role !== role) return undefined
  const judge = p.judge as { root?: unknown; model?: unknown; route?: unknown } | undefined
  const tools = Array.isArray(p.tools) ? [...new Set(p.tools.filter(str) as string[])].slice(0, 20) : []
  return {
    id: p.id as string,
    role,
    color: p.color as string,
    ...(str(p.root) ? { root: p.root as string } : {}),
    ...(str(p.route) ? { route: p.route as string } : {}),
    ...(str(p.model) ? { model: p.model as string } : {}),
    ...(str(p.effort) ? { effort: p.effort as string } : {}),
    ...(judge && str(judge.root) && str(judge.model) ? { judge: { root: judge.root as string, model: judge.model as string, ...(str(judge.route) ? { route: judge.route as string } : {}) } } : {}),
    ...(tools.length ? { tools } : {}),
    // §14.11b a program seat's permission level (reconcileBridgeSeat drops one its catalog does not list).
    ...(str(p.permissions) && isProgramRoot(p.root as string | undefined) ? { permissions: p.permissions as string } : {}),
  }
}

/** The hand-picked models kept: only for a stored seat that still names that model. */
function handOf(x: unknown, peers: Peer[]): { handPicked?: Record<string, string> } {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return {}
  const h = x as Record<string, unknown>
  const kept = Object.fromEntries(peers.filter((p) => str(h[p.id]) && h[p.id] === p.model).map((p) => [p.id, p.model as string]))
  return Object.keys(kept).length ? { handPicked: kept } : {}
}

/** Parse what was stored; undefined when absent, from another shape, or empty. */
export function parseCouncil(raw: string | null | undefined, stops: readonly Stop[], groundings: readonly Grounding[]): RememberedCouncil | undefined {
  if (!raw) return undefined
  let x: unknown
  try {
    x = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (!x || typeof x !== 'object') return undefined
  const o = x as Record<string, unknown>
  const secretary = peerOf(o.secretary, 'secretary')
  // §14.11b while program seats are off, a stored program seat is left out (the rest of the council loads).
  const stored = Array.isArray(o.peers) ? o.peers.map((p) => peerOf(p, 'council')).filter((p): p is Peer => !!p && (programSeats() || !isProgramRoot(p.root))) : []
  // Saved before efforts became overrides: the app's own filled-in effort on a bridge seat is dropped.
  const peers = o.efforts === 'own' ? stored : stored.map((p) => (isBridgeRoot(p.root) && p.effort ? (({ effort: _e, ...rest }) => rest)(p) : p))
  if (!secretary || !peers.length) return undefined
  // Ids must stay distinct: a duplicate would make two chips one.
  const ids = new Set([secretary.id, ...peers.map((p) => p.id)])
  if (ids.size !== peers.length + 1) return undefined
  // startTurn refuses a bridge secretary: back to the default (the app fills its model).
  const bridgeSecretary = isBridgeRoot(secretary.root)
  const free = findRoot('free')!
  return {
    secretary: bridgeSecretary ? { id: secretary.id, role: 'secretary', color: secretary.color, root: free.id, route: free.routes[0]!.id } : secretary,
    secretaryAuto: bridgeSecretary || o.secretaryAuto !== false,
    peers: peers.slice(0, 12),
    stop: stops.includes(o.stop as Stop) ? (o.stop as Stop) : stops[0]!,
    grounding: groundings.includes(o.grounding as Grounding) ? (o.grounding as Grounding) : groundings[0]!,
    ...handOf(o.handPicked, peers),
    ...(thinkingOf(o.thinking) ? { thinking: thinkingOf(o.thinking) } : {}),
    efforts: 'own',
  }
}

/** The highest `p<n>` among the ids, so new chips get fresh ones. */
export const maxPeerSeq = (c: Pick<RememberedCouncil, 'secretary' | 'peers'>) =>
  Math.max(0, ...[c.secretary, ...c.peers].map((p) => Number(/^p(\d+)$/.exec(p.id)?.[1] ?? 0)))

export function loadCouncil(stops: readonly Stop[], groundings: readonly Grounding[]): RememberedCouncil | undefined {
  try {
    return parseCouncil(localStorage.getItem(COUNCIL_KEY), stops, groundings)
  } catch {
    return undefined
  }
}

export function saveCouncil(c: RememberedCouncil) {
  try {
    localStorage.setItem(COUNCIL_KEY, JSON.stringify(c))
  } catch {
    // Private windows and full storage: the council is simply not remembered.
  }
}
