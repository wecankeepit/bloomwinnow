import { DEFAULT_NODE, nodesOf } from './bridgenodes.js'

export const MERGED_READER = true

let forced: boolean | undefined
/** The switch as the readers see it. Tests set it with forceMergedReader (a constant cannot be flipped). */
export const mergedReaderOn = (): boolean => forced ?? MERGED_READER
/** Test hook only: read as if MERGED_READER were `on`; undefined restores the constant. */
export function forceMergedReader(on: boolean | undefined): void {
  forced = on
}

/** A node's heartbeat is fresh under this age (bridgeseats.ts HEARTBEAT_MS, pinned equal by a test). */
export const FRESH_MS = 90_000
/** A node's `limits.programTotal` is read no higher than this (bridgeseats.ts LIMIT_CEILING, pinned equal by a test). */
export const FIGURE_CEILING = 16

/** The two reads the merged reader needs: a document's data, and a collection's documents. A transaction's are `tx.get`s. */
export interface BridgeReader {
  doc(path: string): Promise<Record<string, unknown> | undefined>
  docs(path: string): Promise<Array<{ id: string; data: Record<string, unknown> }>>
}

const base = (uid: string) => `users/${uid}/bridge/v1`
export const OLD_HEARTBEAT = (uid: string) => `${base(uid)}/status/heartbeat`
export const OLD_CATALOGS = (uid: string) => `${base(uid)}/catalog`
const nodeHeartbeat = (uid: string, node: string) => `${base(uid)}/nodes/${node}/status/heartbeat`
export const nodeCatalogs = (uid: string, node: string) => `${base(uid)}/nodes/${node}/catalog`
const identityOf = (uid: string, surface: string) => `${base(uid)}/identities/${surface}`

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const msOf = (v: unknown): number | undefined => (typeof v === 'number' ? v : (v as { toMillis?: () => number } | undefined)?.toMillis?.())
const whole = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 1 ? v : undefined)
/** A published limit `{ value, basis, ... }` as queueLimitsOf reads it: a whole number of at least 1, capped; else undefined. */
const figureOf = (v: unknown): number | undefined => {
  const n = isObj(v) ? whole(v.value) : undefined
  return n === undefined ? undefined : Math.min(n, FIGURE_CEILING)
}

export function allowanceNote(a: unknown): string | undefined {
  const n = isObj(a) && typeof a.note === 'string' ? a.note.replace(/\s+/g, ' ').replace(/;/g, ',').trim() : ''
  return n ? n.slice(0, 240) : undefined
}

/** One node as read: its heartbeat (undefined when it has none) and its catalog documents. */
export interface NodeRead {
  node: string
  hb: Record<string, unknown> | undefined
  catalogs: Array<{ id: string; data: Record<string, unknown> }>
}

/** What the merge says of each node (for the check script, and for the tests). */
export interface NodeState {
  node: string
  /** a heartbeat was read */
  seen: boolean
  fresh: boolean
  /** it publishes a non-empty `seats` list: a web node */
  web: boolean
  /** a fresh web node that can drive now (taking, driver ok, a drivable seat): see ableWeb */
  able: boolean
  surfaces: string[]
}

export interface Merged {
  /** the heartbeat in today's shape, or undefined when no node has one */
  heartbeat: Record<string, unknown> | undefined
  catalogs: Array<{ id: string; data: Record<string, unknown> }>
  nodes: NodeState[]
}

const seatsOf = (hb: Record<string, unknown> | undefined): unknown[] => (Array.isArray(hb?.seats) ? (hb!.seats as unknown[]) : [])
const WEB_FIELDS = ['seats', 'taking', 'driver', 'budget', 'busy'] as const

/**
 * Whether a fresh web node can drive now (multi-node §14): it takes requests (`taking` not false), its driver is not
 * down (`driver.ok` not false) and at least one of its seat lines is drivable. The caller passes only fresh nodes.
 */
const ableWeb = (r: NodeRead): boolean => {
  const hb = r.hb!
  const d = hb.driver
  return hb.taking !== false && !(isObj(d) && d.ok === false) && seatsOf(hb).some((s) => isObj(s) && s.drivable === true)
}

/**
 * The account's one daily budget (multi-node §14: one figure per account, the same turns counted on each machine's
 * runner): of the fresh web nodes' `budget` objects, the one with the higher `used` (the safer reading); the first by
 * preference when `used` ties or is not a number. onebrowser is asked to confirm this reading; keep it in this function.
 */
function budgetOf(web: ReadonlyArray<NodeRead>): unknown {
  let best: Record<string, unknown> | undefined
  for (const r of web) {
    const b = r.hb!.budget
    if (!isObj(b)) continue
    const used = (x: Record<string, unknown>): number => (typeof x.used === 'number' ? x.used : -Infinity)
    if (!best || used(b) > used(best)) best = b
  }
  // No budget object anywhere: the first web node's own value as it stands (one node: byte for byte).
  return best ?? web.map((r) => r.hb!.budget).find((b) => b !== undefined)
}

/**
 * Merge the nodes' documents (see the file's comment). `identities`: surface to the `parallel` of its
 * identities/{surface} document, where there is one.
 */
export function mergeNodes(reads: ReadonlyArray<NodeRead>, now: number, identities: ReadonlyMap<string, unknown> = new Map()): Merged {
  const fresh = (r: NodeRead): boolean => {
    const seen = msOf(r.hb?.lastSeen)
    return !!seen && now - seen <= FRESH_MS
  }
  const seenMs = (r: NodeRead): number => msOf(r.hb?.lastSeen) ?? 0
  const byPreference = (a: NodeRead, b: NodeRead): number => (a.node === DEFAULT_NODE ? -1 : b.node === DEFAULT_NODE ? 1 : seenMs(b) - seenMs(a))
  const live = reads.filter(fresh).sort(byPreference)
  const web = live.filter((r) => seatsOf(r.hb).length > 0)
  const able = web.filter(ableWeb)
  const nodes: NodeState[] = reads.map((r) => ({ node: r.node, seen: !!r.hb, fresh: fresh(r), web: seatsOf(r.hb).length > 0, able: able.includes(r), surfaces: r.catalogs.map((c) => c.id).sort() }))

  // The web seats' lines, one per site, and the node each came from. With an able node, its lines first, and a line of a
  // node that is not able never makes a site look drivable (it is listed `drivable: false`); with none able, as before:
  // every fresh web node's lines, a drivable one winning.
  const chosen = new Map<string, { line: unknown; node: string }>()
  for (const r of able.length ? [...able, ...web.filter((x) => !able.includes(x))] : web) {
    const isAble = able.includes(r)
    for (const s of seatsOf(r.hb)) {
      const site = isObj(s) ? s.site : undefined
      if (typeof site !== 'string') continue
      const line = isAble || !able.length || !isObj(s) || s.drivable !== true ? s : { ...s, drivable: false }
      const old = chosen.get(site)
      if (!old || (isObj(old.line) && old.line.drivable !== true && isObj(line) && line.drivable === true)) chosen.set(site, { line, node: r.node })
    }
  }
  const programIds = new Set<string>()
  for (const r of live) for (const c of r.catalogs) if (c.data.kind === 'program') programIds.add(c.id)

  // The catalogs: from the fresh nodes; with none fresh, from every node that has one (nothing is hidden: the heartbeat says it is stale).
  const source = live.length ? live : [...reads].filter((r) => r.hb || r.catalogs.length).sort((a, b) => byPreference(a, b) || 0)
  const ids = new Set<string>()
  for (const r of source) for (const c of r.catalogs) ids.add(c.id)
  const catalogs: Merged['catalogs'] = []
  for (const id of [...ids].sort()) {
    const mine = source.map((r) => ({ node: r.node, c: r.catalogs.find((c) => c.id === id) })).filter((x): x is { node: string; c: { id: string; data: Record<string, unknown> } } => !!x.c)
    // A web site: the catalog of the node whose line was chosen, with that node's own figure (one node at a time holds a site).
    const owner = !programIds.has(id) ? chosen.get(id)?.node : undefined
    const own = owner ? mine.find((x) => x.node === owner) : undefined
    const first = (own ?? mine[0]!).c
    const figure = own ? whole(identities.get(id)) ?? whole(own.c.data.parallel) : whole(identities.get(id)) ?? (mine.reduce((sum, x) => sum + (whole(x.c.data.parallel) ?? 0), 0) || undefined)
    const { parallel: _drop, ...rest } = first.data
    // program-seats §29: a client relies on `namedTools: "exact"` only where every machine that may take the turn says it.
    if (rest.namedTools !== undefined && mine.some((x) => x.c.data.namedTools !== rest.namedTools)) delete rest.namedTools
    // program-seats §38: a machine without a connector runs the turn without it, so a request may ask wherever one has it.
    const connectors = [...new Set(mine.flatMap((x) => (Array.isArray(x.c.data.connectors) ? (x.c.data.connectors as unknown[]) : [])))]
    if (connectors.length) rest.connectors = connectors
    const line = owner ? chosen.get(id)!.line : undefined
    if (typeof rest.drivable === 'boolean' && isObj(line) && typeof line.drivable === 'boolean') rest.drivable = line.drivable
    catalogs.push({ id, data: figure === undefined ? { ...rest } : { ...rest, parallel: figure } })
  }

  // The heartbeat. None read, none returned (a reader reads an absent heartbeat as the bridge never seen).
  const have = reads.filter((r) => r.hb)
  if (!have.length) return { heartbeat: undefined, catalogs, nodes }
  const primary = live[0] ?? [...have].sort((a, b) => seenMs(b) - seenMs(a))[0]!
  const heartbeat: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(primary.hb!)) if (!(WEB_FIELDS as readonly string[]).includes(k) && k !== 'surfaces' && k !== 'limits') heartbeat[k] = v
  heartbeat.lastSeen = primary.hb!.lastSeen

  // The web node's own fields. With a web node that is fresh: its figures; with web nodes that are all stale: the web is down.
  const everWeb = have.filter((r) => seatsOf(r.hb).length > 0)
  // `taking`, `driver` and `busy` are the first able node's, else (none able) the first web node's.
  const wn = able[0] ?? web[0]
  if (wn) {
    for (const f of WEB_FIELDS) {
      const v = f === 'budget' ? budgetOf(web) : wn.hb![f]
      if (f !== 'seats' && v !== undefined) heartbeat[f] = v
    }
    heartbeat.seats = [...chosen.values()].map((x) => x.line)
  } else if (everWeb.length && live.length) {
    heartbeat.seats = []
    heartbeat.taking = false
  } else if (everWeb.length) {
    heartbeat.seats = []
  }

  // Program surfaces' blocks: one per surface, from a fresh node that publishes it.
  const surfaces: Record<string, unknown> = {}
  const problem = (b: unknown): boolean => {
    if (!isObj(b)) return true
    const d = b.driver
    const a = b.allowance
    return (isObj(d) && d.ok === false) || (isObj(a) && a.out === true)
  }
  for (const r of live) {
    const own = r.hb!.surfaces
    if (!isObj(own)) continue
    for (const [id, b] of Object.entries(own)) if (isObj(b) && (!(id in surfaces) || (problem(surfaces[id]) && !problem(b)))) surfaces[id] = b
  }
  if (Object.keys(surfaces).length) heartbeat.surfaces = surfaces

  // Limits: webTotal from the web nodes (the sum over able nodes when there are several), downloadTotal from an able node, else any
  // fresh node that gives one, programTotal summed over every fresh node.
  const limits: Record<string, unknown> = {}
  const limitOf = (r: NodeRead | undefined, k: string): unknown => (isObj(r?.hb?.limits) ? (r!.hb!.limits as Record<string, unknown>)[k] : undefined)
  if (able.length > 1) {
    let webSum = 0
    let webGiven = false
    for (const r of able) {
      const n = figureOf(limitOf(r, 'webTotal'))
      if (n !== undefined) {
        webSum += n
        webGiven = true
      }
    }
    if (webGiven) limits.webTotal = { value: Math.min(webSum, FIGURE_CEILING), basis: 'merged' }
  } else if (limitOf(wn, 'webTotal') !== undefined) limits.webTotal = limitOf(wn, 'webTotal')
  for (const r of [...able, ...web.filter((x) => !able.includes(x)), ...live.filter((x) => !web.includes(x))]) {
    const v = limitOf(r, 'downloadTotal')
    if (v !== undefined) {
      limits.downloadTotal = v
      break
    }
  }
  let total = 0
  let given = false
  for (const r of live) {
    const l = r.hb!.limits
    const n = isObj(l) ? figureOf(l.programTotal) : undefined
    if (n !== undefined) {
      total += n
      given = true
    }
  }
  if (given) limits.programTotal = { value: total, basis: 'merged' }
  if (Object.keys(limits).length) heartbeat.limits = limits
  return { heartbeat, catalogs, nodes }
}

/** §14.12 whether a surface is published only by machines that are off, while another is on (the page's `noMachine`, bridge-view.ts). */
export const onlyOffline = (nodes: ReadonlyArray<Pick<NodeState, 'fresh' | 'surfaces'>>, surface: string): boolean =>
  nodes.some((n) => n.fresh) && !nodes.some((n) => n.fresh && n.surfaces.includes(surface)) && nodes.some((n) => !n.fresh && n.surfaces.includes(surface))

export async function pairedNodeNames(r: BridgeReader, uid: string): Promise<string[]> {
  const names = Object.keys(nodesOf(await r.doc(`users/${uid}/private/bridge`)))
  return names.length ? names : [DEFAULT_NODE]
}

/** Read every paired node's documents and merge them (MERGED_READER on). `only`: the surfaces whose identities/ document is read. */
export async function readMerged(r: BridgeReader, uid: string, now: number, only?: ReadonlyArray<string>): Promise<Merged> {
  const names = await pairedNodeNames(r, uid)
  const reads = await Promise.all(names.map(async (node): Promise<NodeRead> => {
    const hb = await r.doc(nodeHeartbeat(uid, node))
    if (hb) return { node, hb, catalogs: await r.docs(nodeCatalogs(uid, node)) }
    if (node === DEFAULT_NODE) {
      const old = await r.doc(OLD_HEARTBEAT(uid))
      return { node, hb: old, catalogs: await r.docs(OLD_CATALOGS(uid)) }
    }
    return { node, hb: undefined, catalogs: [] }
  }))
  const surfaces = new Set<string>()
  for (const n of reads) for (const c of n.catalogs) if (!only || only.includes(c.id)) surfaces.add(c.id)
  const identities = new Map<string, unknown>()
  await Promise.all([...surfaces].map(async (s) => {
    const d = await r.doc(identityOf(uid, s))
    if (d) identities.set(s, d.parallel)
  }))
  return mergeNodes(reads, now, identities)
}

/** The heartbeat the queue and the checks read: the old path's, or (MERGED_READER) the merged one. */
export async function readHeartbeat(r: BridgeReader, uid: string, now: number = Date.now()): Promise<Record<string, unknown> | undefined> {
  if (!mergedReaderOn()) return r.doc(OLD_HEARTBEAT(uid))
  return (await readMerged(r, uid, now)).heartbeat
}
/** Every catalog document: the old collection, or (MERGED_READER) the merged one, each with its `parallel` summed. */
export async function readCatalogs(r: BridgeReader, uid: string, now: number = Date.now()): Promise<Array<{ id: string; data: Record<string, unknown> }>> {
  if (!mergedReaderOn()) return r.docs(OLD_CATALOGS(uid))
  return (await readMerged(r, uid, now)).catalogs
}
/** One surface's catalog document, or undefined. */
export async function readCatalog(r: BridgeReader, uid: string, surface: string, now: number = Date.now()): Promise<Record<string, unknown> | undefined> {
  if (!mergedReaderOn()) return r.doc(`${OLD_CATALOGS(uid)}/${surface}`)
  return (await readMerged(r, uid, now, [surface])).catalogs.find((c) => c.id === surface)?.data
}
/** The heartbeat and the catalogs of one surface read together (one pass over the nodes when merged), as the queue's transactions need. */
export async function readHeartbeatAndCatalogs(r: BridgeReader, uid: string, surfaces: ReadonlyArray<string>, now: number = Date.now()): Promise<{ heartbeat: Record<string, unknown> | undefined; catalogs: Map<string, Record<string, unknown> | undefined> }> {
  if (!mergedReaderOn()) {
    const heartbeat = await r.doc(OLD_HEARTBEAT(uid))
    const catalogs = new Map<string, Record<string, unknown> | undefined>()
    for (const s of surfaces) catalogs.set(s, await r.doc(`${OLD_CATALOGS(uid)}/${s}`))
    return { heartbeat, catalogs }
  }
  const m = await readMerged(r, uid, now, surfaces)
  return { heartbeat: m.heartbeat, catalogs: new Map(surfaces.map((s) => [s, m.catalogs.find((c) => c.id === s)?.data] as const)) }
}
