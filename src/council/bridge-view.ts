
import { allowanceNote, mergeNodes, type NodeRead } from '../../functions/src/bridgemerge-core'

/** A heartbeat under 90 s old is a bridge online (§14.2). */
export const FRESH_MS = 90_000

export type Stamp = number | string | { toMillis(): number } | null | undefined
export const toMs = (s: Stamp): number | undefined =>
  s == null ? undefined : typeof s === 'number' ? s : typeof s === 'string' ? (Number.isFinite(Date.parse(s)) ? Date.parse(s) : undefined) : s.toMillis()

export interface Heartbeat {
  lastSeen?: Stamp
  version?: string
  build?: string
  /** A seat request is being driven right now. */
  busy?: boolean
  /** Per site: whether its last reading found the controls a turn needs (false: signed out, or the page changed). */
  seats?: { site: string; drivable?: boolean; readAt?: Stamp }[]
  taking?: boolean
  budget?: { used: number; limit: number }
  /** §14.8: the Claude sign-in or allowance that drives the bridge; `ok: false` with why (and until when). */
  driver?: { ok?: boolean; why?: string; until?: string }
  surfaces?: Record<string, unknown>
  /** §28 the machine's published concurrency limits (the server reads them; the page only carries them through the merge). */
  limits?: Record<string, unknown>
  /** Multi-node §14.7: where this machine's own pages are; only in its own node document. Private: read through dashboardOf, never logged. */
  dashboardUrl?: unknown
}

/** §14.11b the heartbeat's per-surface field for a plan's allowance, read through this one name. */
export const ALLOWANCE_FIELD = 'allowance'

/** §14.11b a program surface's state as the page holds it. */
export interface SurfaceState {
  driver?: DriverDown
  allowance?: { out: boolean; until?: number; note?: string }
}

/**
 * §14.11b the heartbeat's `surfaces`, read field by field: a driver only when `ok === false` (as
 * driverDown); an allowance only when `out` is a boolean, its `until` only when it parses.
 * Undefined when no surface says anything.
 */
export function surfacesOf(hb: Pick<Heartbeat, 'surfaces'> | undefined): Record<string, SurfaceState> | undefined {
  const s = hb?.surfaces
  if (!s || typeof s !== 'object' || Array.isArray(s)) return undefined
  const out: Record<string, SurfaceState> = {}
  for (const [id, v] of Object.entries(s)) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue
    const o = v as Record<string, unknown>
    const driver = driverDown({ driver: o.driver as Heartbeat['driver'] })
    const a = o[ALLOWANCE_FIELD] as { out?: unknown; until?: unknown } | undefined
    const until = a && typeof a.until === 'string' ? Date.parse(a.until) : NaN
    const allowance = a && typeof a === 'object' && typeof a.out === 'boolean' ? { out: a.out, ...(Number.isFinite(until) ? { until } : {}), ...(allowanceNote(a) ? { note: allowanceNote(a)! } : {}) } : undefined
    if (driver || allowance) out[id] = { ...(driver ? { driver } : {}), ...(allowance ? { allowance } : {}) }
  }
  return Object.keys(out).length ? out : undefined
}

/** §14.8: the driver is down: why ('signed_out', 'allowance', or another word as given) and until when (ms). */
export interface DriverDown {
  why: string
  until?: number
}
/** Read from the heartbeat: only `ok === false` says down; absent or ok: undefined (nothing changes). */
export function driverDown(hb: Pick<Heartbeat, 'driver'> | undefined): DriverDown | undefined {
  const d = hb?.driver
  if (!d || typeof d !== 'object' || d.ok !== false) return undefined
  const until = typeof d.until === 'string' ? Date.parse(d.until) : NaN
  return { why: typeof d.why === 'string' ? d.why : '', ...(Number.isFinite(until) ? { until } : {}) }
}

/** "18:00", or "Thu 18:00" when not today, in the viewer's local time. */
export function localUntil(ms: number, now = Date.now()): string {
  const d = new Date(ms)
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return d.toDateString() === new Date(now).toDateString() ? time : `${d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })} ${time}`
}

/**
 * §14.8 the sentence for a driver that is down, said in the estimate line, on the seats and on a
 * `driver` error's card: the allowance used up until a local time ("for now" without one), or
 * the sign-in ended. Another word: the plain form.
 */
export function driverLine(d: DriverDown | undefined, now = Date.now()): string | undefined {
  if (!d) return undefined
  if (d.why === 'allowance') return `the bridge cannot run: the Claude allowance that drives it is used up ${d.until != null ? `until ${localUntil(d.until, now)}` : 'for now'}`
  if (d.why === 'signed_out') return 'the bridge cannot run: its Claude sign-in has ended'
  return 'the bridge cannot run: the Claude sign-in or allowance that drives it is gone'
}

/** A bridge that is not taking requests (§14.2): its rows stay, gray. */
export const NOT_TAKING = 'the bridge is not taking requests right now'
export const takingRequests = (hb: Pick<Heartbeat, 'taking'> | undefined) => hb?.taking !== false
/** A usable budget: two finite numbers, limit above 0. */
export function budgetOf(hb: Pick<Heartbeat, 'budget'> | undefined): { used: number; limit: number; left: number } | undefined {
  const b = hb?.budget
  if (!b || !Number.isFinite(b.used) || !Number.isFinite(b.limit) || b.limit <= 0) return undefined
  return { used: b.used, limit: b.limit, left: Math.max(0, b.limit - b.used) }
}
/** "seat turns today: 15 of 30". */
export const budgetText = (b: { used: number; limit: number }) => `seat turns today: ${b.used} of ${b.limit}`

export type BridgeState =
  | { state: 'unpaired' }
  | { state: 'online'; version?: string; lastSeen: number; pairedAt?: number }
  | { state: 'offline'; version?: string; lastSeen?: number; pairedAt?: number }
  /** A stale heartbeat after a reload: offline if still paired, or unpaired; not readable here. */
  | { state: 'unknown'; version?: string; lastSeen: number }

/** users/{uid}.bridge: present (an object, or null when unpaired) or absent (not written yet). */
export type PairingFlag = { pairedAt?: Stamp; nodes?: Record<string, { pairedAt?: Stamp }> } | null | undefined

/** One paired machine, for the keys screen (§14.12). */
export interface PairedNode {
  node: string
  pairedAt?: number
}

export function pairedNodes(flag: PairingFlag): PairedNode[] {
  if (!flag) return []
  const named = flag.nodes && typeof flag.nodes === 'object' ? Object.entries(flag.nodes) : []
  if (!named.length) return [{ node: 'mini', ...(toMs(flag.pairedAt) != null ? { pairedAt: toMs(flag.pairedAt)! } : {}) }]
  return named
    .map(([node, v]) => ({ node, ...(toMs(v?.pairedAt) != null ? { pairedAt: toMs(v?.pairedAt)! } : {}) }))
    .sort((a, b) => (a.node === 'mini' ? -1 : b.node === 'mini' ? 1 : a.node.localeCompare(b.node)))
}
export const nodePaths = (uid: string, node: string) => ({ heartbeat: `users/${uid}/bridge/v1/nodes/${node}/status/heartbeat`, catalog: `users/${uid}/bridge/v1/nodes/${node}/catalog` })
export const OLD_BRIDGE_PATHS = (uid: string) => ({ heartbeat: `users/${uid}/bridge/v1/status/heartbeat`, catalog: `users/${uid}/bridge/v1/catalog` })

/** What one machine published: its heartbeat (absent: none read yet) and its catalog documents. */
export interface NodeDocs {
  hb?: Heartbeat | undefined
  catalogs: { id: string; data: Record<string, unknown> }[]
}

/** One short line per paired machine (§14.12): its name, whether it is online, and what it serves. */
export interface NodeLine {
  node: string
  online: boolean
  /** its last heartbeat, when it has sent one */
  lastSeen?: number
  /** "web and programs" when it lists seats, else its program surfaces, else "nothing published yet" */
  serves: string
}

export function nodesToRead(flag: PairingFlag): string[] {
  const named = pairedNodes(flag).map((n) => n.node)
  return named.length ? named : ['mini']
}

export function nodeDocsOf(raw: Readonly<Record<string, NodeDocs>>, names: readonly string[]): Record<string, NodeDocs> {
  const docs: Record<string, NodeDocs> = {}
  for (const n of names) docs[n] = n === 'mini' && !raw.mini?.hb ? (raw.old ?? { catalogs: [] }) : (raw[n] ?? { catalogs: [] })
  return docs
}

export function mergedBridge(docs: Readonly<Record<string, NodeDocs>>, now: number): { heartbeat: Heartbeat | undefined; catalogs: { id: string; data: Record<string, unknown> }[]; noMachine: string[]; lines: NodeLine[] } {
  const names = Object.keys(docs).sort((a, b) => (a === 'mini' ? -1 : b === 'mini' ? 1 : a.localeCompare(b)))
  const reads: NodeRead[] = names.map((node) => ({ node, hb: docs[node]!.hb as Record<string, unknown> | undefined, catalogs: docs[node]!.catalogs }))
  const m = mergeNodes(reads, now)
  const lines = m.nodes.map((n): NodeLine => {
    const r = reads.find((x) => x.node === n.node)!
    const seen = toMs(r.hb?.lastSeen as Stamp)
    const surfaces = r.catalogs.map((c) => c.id).sort()
    return { node: n.node, online: n.fresh, ...(seen != null ? { lastSeen: seen } : {}), serves: n.web ? 'web and programs' : surfaces.length ? surfaces.join(', ') : 'nothing published yet' }
  })
  const idle = new Map<string, { id: string; data: Record<string, unknown> }>()
  for (const r of reads) for (const c of r.catalogs) if (!idle.has(c.id) && !m.catalogs.some((x) => x.id === c.id)) idle.set(c.id, c)
  return { heartbeat: m.heartbeat as Heartbeat | undefined, catalogs: [...m.catalogs, ...idle.values()], noMachine: [...idle.keys()], lines }
}

export const CONFIRM_MS = 10 * 60_000
/** Said when a pairing goes through, and until the machine first checks in. */
export const WAITING = 'waiting for it to check in; if that computer asks, say yes there within ten minutes'
export const NEVER_CHECKED_IN = 'it has not checked in since it was paired: if nobody said yes on it, unpair it and pair it again with a new code'

/**
 * "online · web and programs", "offline, last seen 5 min ago · codex", "offline, not seen yet · codex". With `pairedAt`, a machine with no heartbeat
 * since that pairing says so instead: an older heartbeat under the same name is an earlier pairing's.
 */
export function nodeLineText(l: NodeLine, now: number, pairedAt?: number): string {
  if (pairedAt != null && (l.lastSeen == null || l.lastSeen < pairedAt)) return now - pairedAt < CONFIRM_MS ? WAITING : NEVER_CHECKED_IN
  const state = l.online ? 'online' : l.lastSeen != null ? `offline, last seen ${ago(l.lastSeen, now)}` : 'offline, not seen yet'
  return `${state} · ${l.serves}`
}

/** Multi-node §14.7 the hold of the machine that serves onebrowser's front page (owner-readable). */
export const FRONT_PAGE_HOLD = (uid: string) => `users/${uid}/bridge/v1/holds/job-front-page`

/** A machine's own pages (onebrowser's), to link to. */
export interface PagesLink {
  node: string
  url: string
}

/**
 * Multi-node §14.7 the address as agreed, or undefined for anything else: an absolute http(s) address of at most 200 characters, not this
 * computer itself, with no user name, password, query or fragment. It can therefore never be a script link.
 */
export function dashboardOf(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.length > 200 || !/^https?:\/\//i.test(v) || /[\s?#\\]/.test(v)) return undefined
  let u: URL
  try {
    u = new URL(v)
  } catch {
    return undefined
  }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password || u.search || u.hash) return undefined
  const host = u.hostname.toLowerCase().replace(/\.$/, '')
  if (!host || host === 'localhost' || host.endsWith('.localhost') || /^127\./.test(host) || host === '0.0.0.0' || host === '[::1]' || host === '[::]') return undefined
  return u.href
}

export function pagesLink(docs: Readonly<Record<string, NodeDocs>>, holder: unknown, now: number): PagesLink | undefined {
  const rank = (n: string) => (n === holder ? 0 : n === 'mini' ? 1 : 2)
  for (const node of Object.keys(docs).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))) {
    const seen = toMs(docs[node]!.hb?.lastSeen as Stamp)
    const url = dashboardOf(docs[node]!.hb?.dashboardUrl)
    if (url && seen != null && now - seen < FRESH_MS) return { node, url }
  }
  return undefined
}

/** The most machines one account can pair (functions/src/bridgenodes.ts MAX_NODES). */
export const MAX_PAIRED_NODES = 4

/**
 * What the block shows. `pairedHere`: the outcome of this page's last pair or unpair call
 * (undefined when it made none). `flag`: users/{uid}.bridge, the truth when present.
 */
export function bridgeState(pairedHere: boolean | undefined, hb: Heartbeat | undefined, now: number, flag?: PairingFlag): BridgeState {
  const lastSeen = toMs(hb?.lastSeen)
  const version = hb?.version
  const v = version ? { version } : {}
  // This page's own call is the newest word; then the flag; then what the heartbeat can prove.
  const paired = pairedHere ?? (flag === undefined ? undefined : flag !== null)
  if (paired === false) return { state: 'unpaired' }
  const since = flag ? toMs(flag.pairedAt) : undefined
  if (since != null) Object.assign(v, { pairedAt: since })
  if (paired === true && !(lastSeen != null && now - lastSeen < FRESH_MS)) return { state: 'offline', ...(lastSeen != null ? { lastSeen } : {}), ...v }
  // Only a paired bridge can write the heartbeat, so a fresh one proves the pairing.
  if (lastSeen != null && now - lastSeen < FRESH_MS) return { state: 'online', lastSeen, ...v }
  if (lastSeen != null) return { state: 'unknown', lastSeen, ...v }
  return { state: 'unpaired' }
}

/** "12 s ago", "4 min ago", "3 h ago", "2 days ago". */
export function ago(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000))
  if (s < 60) return `${s} s ago`
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 48) return `${h} h ago`
  return `${Math.round(h / 24)} days ago`
}

/** A plain line for each way pairBridge fails (functions/src/bridge.ts). */
export function pairError(code: string | undefined, message: string | undefined): string {
  switch ((code ?? '').replace(/^functions\//, '')) {
    case 'not-found':
      return 'no such code, or it was already used: ask the bridge for a new one'
    case 'deadline-exceeded':
      return 'that code has expired (codes last ten minutes): ask the bridge for a new one'
    case 'permission-denied':
    case 'unauthenticated':
      return 'sign in with Google to pair a bridge'
    case 'failed-precondition':
      return message || `${MAX_PAIRED_NODES} bridges are paired already, the most there can be: unpair one first`
    case 'invalid-argument':
      return message || 'that is not a pairing code (8 letters and digits, as the bridge shows it)'
    default:
      return message || 'the pairing did not go through; try again'
  }
}

/**
 * Whether a site can be driven (§14.2): the heartbeat's `seats` entry first, the catalog
 * document's `drivable` as fallback; absent on both (older documents) means drivable.
 */
export function drivable(site: string, hb: Heartbeat | undefined, catalogDrivable?: boolean): boolean {
  const seat = hb?.seats?.find((s) => s.site === site)
  return seat?.drivable ?? catalogDrivable ?? true
}

export interface SiteRead {
  site: string
  readAt?: number
  drivable: boolean
  /** only machines that are offline publish it (mergedBridge) */
  noMachine?: true
}

/**
 * The sites a bridge has read (§14.2): from the heartbeat's `seats` and the catalog
 * documents, each with when it was read (the heartbeat's reading first) and whether it can be
 * driven; newest first.
 */
export function sitesRead(docs: { id: string; data: { readAt?: Stamp; site?: string; drivable?: boolean } }[], hb?: Heartbeat, noMachine: readonly string[] = []): SiteRead[] {
  const cats = new Map(docs.map((d) => [d.data.site ?? d.id, d.data]))
  const names = [...new Set([...cats.keys(), ...(hb?.seats ?? []).map((s) => s.site)])]
  return names
    .map((site) => {
      const seat = hb?.seats?.find((s) => s.site === site)
      const readAt = toMs(seat?.readAt) ?? toMs(cats.get(site)?.readAt)
      const none = noMachine.includes(site)
      return { site, ...(readAt != null ? { readAt } : {}), drivable: !none && drivable(site, hb, cats.get(site)?.drivable), ...(none ? { noMachine: true as const } : {}) }
    })
    .sort((a, b) => (b.readAt ?? 0) - (a.readAt ?? 0) || a.site.localeCompare(b.site))
}

/** Said on a site's gray rows when it cannot be driven (§14.2). */
export const NOT_DRIVABLE = 'this site cannot be driven right now (signed out, or its page changed)'
/** Said when only machines that are offline publish it (mergedBridge `noMachine`). */
export const NO_MACHINE = 'no machine that can use this is on right now'

/** Shown with the warning before a pairing. */
export const PAIR_EMAIL = 'That computer is told this account’s e-mail address, so that it can show whose account it is.'
export const PAIR_WARNING =
  "Whoever asked for this code will receive this account's seat requests: the prompts, and the other seats' answers, sent to subscription seats."
