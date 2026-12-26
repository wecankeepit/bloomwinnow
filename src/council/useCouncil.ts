import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { canonicalRootId, findModel, findRoot, plain, routeModels, type ModelEntry, type SecretKind } from './catalog'
import { callableOn, categoryOf, refillInCategory } from './media'
import { reconcileJudges } from './surrogate'
import { bridgeDefaultModel, bridgeVersion, isBridgeRoot, reconcileBridgeSeat, subscribeBridge, type Thinking } from './bridge'
import { loadCouncil, maxPeerSeq, saveCouncil } from './remember'
import type { HarnessEntry } from './harnesses'
import type { SecretarySnapshot } from './run-types'
import { evaluate, nextColor, pickSecretary, secretaryFallback, servable, suggestModel, vendorOf, ZEBRA, type Peer, type Secrets, type Stop } from './council'

let seq = 1
const pid = () => `p${seq++}`

/** The last council in this browser, read once per page load (dev fixtures and tests start fresh). */
const STOP_ORDER = [1, 0, 2, 3] as const
const GROUNDING_ORDER = ['off', 'auto', 'brave', 'exa'] as const
const remembered = typeof localStorage === 'undefined' ? undefined : loadCouncil(STOP_ORDER, GROUNDING_ORDER)
if (remembered) seq = maxPeerSeq(remembered) + 1

import type { Grounding } from './grounding'
export type { Grounding }

/** Which picker is open: a chip's harness caret or its model caret. */
export interface OpenPicker {
  id: string
  which: 'harness' | 'model' | 'tools'
}

/** The seeded default for every new chip: @free, models cascaded across free sources (§10). */
const DEFAULT_ROOT = findRoot('free')!
const on = (p: Peer, root: typeof DEFAULT_ROOT): Peer => ({ ...p, root: root.id, route: root.routes[0]!.id })

/** Anonymous default: the secretary on @free. Its model is filled once the catalog arrives. */
function initialSecretary(): Peer {
  return on({ id: pid(), role: 'secretary', color: ZEBRA }, DEFAULT_ROOT)
}

function blankPeer(peers: Peer[]): Peer {
  return on({ id: pid(), role: 'council', color: nextColor(peers.map((p) => p.color)) }, DEFAULT_ROOT)
}

/** A chip's route and the pool it is filled from. */
export function poolOf(p: Peer, catalog: ModelEntry[]) {
  const route = findRoot(p.root)?.routes.find((r) => r.id === p.route)
  // A chip with no harness (none are seeded that way now) draws from the paid pool.
  const pool = route ? routeModels(catalog, route) : catalog.filter((x) => !x.free)
  return { route, pool, host: route?.host ?? '*' }
}

/**
 * The secretary as a turn carries it: with its fallback order (secretaryFallback over the
 * same pool and host it is picked from), whether the app or the user picked it.
 */
export function turnSecretary(secretary: Peer, catalog: ModelEntry[], now = Date.now()): SecretarySnapshot {
  const { pool, host } = poolOf(secretary, catalog)
  return { ...secretary, fallback: secretaryFallback(pool, host, secretary.model, { catalog, now }) }
}

/**
 * Fill a peer's model from its servable pool. The secretary is picked for reliability
 * (rankSecretary) and may duplicate a chair; seats keep vendor diversity among the chairs
 * only.
 */
export function fill(p: Peer, all: Peer[], catalog: ModelEntry[], stop: Stop): Peer {
  const { route, pool, host } = poolOf(p, catalog)
  if (isBridgeRoot(p.root)) return route ? { ...p, model: bridgeDefaultModel(p.root, p.route, catalog, stop) } : p
  // §13.6: a media seat is re-picked only within its category (best AA score, routed here), never as a text model.
  const category = categoryOf(findModel(catalog, p.model))
  if (category) return { ...p, model: refillInCategory(servable(p, catalog), category, canonicalRootId(p.root))?.id }
  // A fixed list (an agent API's agents or presets) is unranked: its first entry is the default.
  if (route?.models) return { ...p, model: route.models[0] }
  if (p.role === 'secretary') {
    return { ...p, model: pickSecretary(pool, host)?.id }
  }
  // Diversity compares catalog vendors, never a segment parsed from the id (§10 ids are not vendor/name).
  const used = all.filter((q) => q.id !== p.id && q.role === 'council').map((q) => vendorOf(q.model, catalog) ?? '').filter(Boolean)
  const anywhere = route?.filter === 'free-anywhere'
  // An empty pool (no free model anywhere) leaves the chip unfilled.
  return { ...p, model: suggestModel(pool, stop, used, { needTools: !!route?.needTools, anywhere })?.id }
}

export function fillCouncil(
  secretary: Peer,
  peers: Peer[],
  catalog: ModelEntry[],
  stop: Stop,
  { keep = false, keepSecretary = false, hand = {} }: { keep?: boolean; keepSecretary?: boolean; hand?: Record<string, string> } = {},
): { secretary: Peer; peers: Peer[] } {
  // Kept only while the seat's own route can still serve the model: a model the route's pool
  // dropped (or never had, like beam-free on a runner seat before 866455f) is re-filled.
  // Fixed-list routes' agents (Perplexity efforts, Manus profiles) are in their pool too.
  const listed = (p: Peer) =>
    !!p.model && ((isBridgeRoot(p.root) && !findRoot(p.root)) || servable(p, catalog).some((x) => x.id === p.model && callableOn(x, p.root)))
  const kept = (p: Peer) => (keep || !!categoryOf(findModel(catalog, p.model)) || (isBridgeRoot(p.root) && !!p.model && hand[p.id] === p.model)) && listed(p)
  const sec = keepSecretary && listed(secretary) ? secretary : fill(secretary, [secretary], catalog, stop)
  const done: Peer[] = []
  for (const p of peers) {
    if (kept(p)) {
      done.push(p)
      continue
    }
    // Seats still to fill do not count yet; seats already kept or filled do.
    const rest = peers.slice(done.length + 1).filter(kept)
    done.push(fill(p, [...done, p, ...rest], catalog, stop))
  }
  return { secretary: sec, peers: done }
}

export interface CouncilDeps {
  /** The live model catalog. */
  catalog: ModelEntry[]
  /** Bumps when a provider's model list arrives: seats on provider routes are filled then. */
  providerVersion?: number
  /** The harness registry, for the harness picker. */
  harnesses?: HarnessEntry[]
  /** Secrets the signed-in user holds, live from the server. */
  secrets: Secrets
  /** Verifies and stores a secret server-side. Resolves to an error message, or null on success. */
  addSecret: (kind: SecretKind, value: string) => Promise<string | null>
}

const NO_HARNESSES: HarnessEntry[] = []

export function useCouncil({ catalog, harnesses = NO_HARNESSES, secrets, addSecret, providerVersion = 0 }: CouncilDeps) {
  // The last council in this browser, else the defaults (three @free seats).
  const [stop, setStop] = useState<Stop>(remembered?.stop ?? 1)
  const [grounding, setGrounding] = useState<Grounding>(remembered?.grounding ?? 'off')
  const [thinking, setThinking] = useState<Thinking | undefined>(remembered?.thinking)
  const [secretary, setSecretary] = useState<Peer>(() => remembered?.secretary ?? initialSecretary())
  // The secretary was filled by the app, not picked by the user: re-picked by the current rule
  // whenever the catalog changes. Kept out of Peer so the turn's council snapshot is unchanged.
  const [secretaryAuto, setSecretaryAuto] = useState(remembered?.secretaryAuto ?? true)
  const [peers, setPeers] = useState<Peer[]>(() => {
    if (remembered) return remembered.peers
    const out: Peer[] = []
    for (let i = 0; i < 3; i++) out.push(blankPeer(out))
    return out
  })
  const [handPicked, setHandPicked] = useState<Record<string, string>>(() => remembered?.handPicked ?? {})
  useEffect(() => {
    // Only entries a seat still carries are remembered.
    const hand = Object.fromEntries(peers.filter((p) => p.model && handPicked[p.id] === p.model).map((p) => [p.id, p.model!]))
    saveCouncil({ secretary, secretaryAuto, peers, stop, grounding, ...(Object.keys(hand).length ? { handPicked: hand } : {}), ...(thinking ? { thinking } : {}), efforts: 'own' })
  }, [secretary, secretaryAuto, peers, stop, grounding, handPicked, thinking])
  // Bridge catalogs arrive after the page loads: a remembered bridge seat is evaluated again then.
  const bridgeV = useSyncExternalStore(subscribeBridge, bridgeVersion)
  const [open, setOpen] = useState<OpenPicker | null>(null)

  // Fill any chip without a model whenever the catalog arrives or changes: secretary first. A
  // bridge catalog arriving or changing runs it too, so a remembered bridge seat whose model the
  // mode no longer lists is cleared (and shows incomplete until re-picked).
  useEffect(() => {
    if (!catalog.length) return
    const next = fillCouncil(secretary, peers, catalog, stop, { keep: true, keepSecretary: !secretaryAuto, hand: handPicked })
    if (next.secretary !== secretary) setSecretary(next.secretary)
    if (next.peers.some((p, i) => p !== peers[i])) setPeers(next.peers)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog, providerVersion, bridgeV])

  const addPeer = useCallback(() => {
    setPeers((ps) => {
      const p = fill(blankPeer(ps), ps, catalog, stop)
      setOpen({ id: p.id, which: 'harness' })
      return [...ps, p]
    })
  }, [catalog, stop])

  const removePeer = useCallback((id: string) => {
    setPeers((ps) => ps.filter((p) => p.id !== id))
    setOpen((o) => (o?.id === id ? null : o))
  }, [])

  /**
   * Set the harness (root + route). The model is kept when the new route can still serve
   * it and re-suggested within the same vendor otherwise, so the two choices stay loosely coupled.
   * `model` sets the model outright (a registry entry that is one model on a route).
   */
  const setHarness = useCallback(
    (id: string, rootId: string, routeId: string, model?: string) => {
      const apply = (p: Peer, all: Peer[]): Peer => {
        if (p.id !== id) return p
        const next: Peer = { ...p, root: rootId, route: routeId }
        // A bridge effort belongs to its site and mode (§14.2a).
        if (next.effort && (p.root !== rootId || p.route !== routeId)) delete next.effort
        // So do its tools (§14.7): switched on again per mode.
        if (next.tools && (p.root !== rootId || p.route !== routeId)) delete next.tools
        // §14.11b a program seat's permissions belong to its surface.
        if (next.permissions !== undefined && p.root !== rootId) delete next.permissions
        if (model) return { ...next, model }
        if (isBridgeRoot(rootId)) return !!next.model && handPicked[id] === next.model && servable(next, catalog).some((x) => x.id === next.model) ? next : { ...next, model: bridgeDefaultModel(rootId, routeId, catalog, stop) }
        const pool = servable(next, catalog)
        // An agent route keeps the model only when it has tools; otherwise it is re-suggested.
        const newRoute = findRoot(rootId)?.routes.find((r) => r.id === routeId)
        const routeTools = !!newRoute?.needTools
        const anywhere = newRoute?.filter === 'free-anywhere'
        // A media model stays only where the new root can call it (§13.6).
        const current = pool.find((x) => x.id === next.model && callableOn(x, rootId))
        const hasTools = (x: ModelEntry) => x.tools || (anywhere && (x.sources ?? []).some((s) => s.free && s.tools))
        if (current && (!routeTools || hasTools(current))) return next
        if (p.role === 'secretary') return fill(next, all, catalog, stop)
        const vendor = vendorOf(next.model, catalog)
        const same = vendor ? pool.filter((x) => x.vendor === vendor && plain(x)) : []
        if (same.length) {
          const m = suggestModel(same, stop, [], { needTools: routeTools, anywhere })
          if (m) return { ...next, model: m.id }
        }
        return fill(next, all, catalog, stop)
      }
      // startTurn refuses a bridge seat as secretary (its picker lists them gray).
      if (id === secretary.id && isBridgeRoot(rootId)) return
      if (id === secretary.id) {
        setSecretaryAuto(false)
        setSecretary((s) => apply(s, [s]))
      } else setPeers((ps) => ps.map((p) => apply(p, ps)))
    },
    [catalog, stop, secretary.id, handPicked],
  )

  const setModel = useCallback(
    (id: string, model: string | undefined) => {
      const apply = (p: Peer): Peer => (p.id === id ? { ...p, model } : p)
      // Picked by hand: a subscription seat's stays through a slider change (fillCouncil's `hand`).
      setHandPicked((h) => (model ? { ...h, [id]: model } : Object.fromEntries(Object.entries(h).filter(([k]) => k !== id))))
      if (id === secretary.id) {
        setSecretaryAuto(false)
        setSecretary(apply)
      } else setPeers((ps) => ps.map(apply))
    },
    [secretary.id],
  )

  useEffect(() => {
    setPeers((ps) => {
      const judged = reconcileJudges(ps, catalog, secrets, stop)
      const next = judged.map((p) => reconcileBridgeSeat(p))
      return next.some((p, i) => p !== ps[i]) ? next : ps
    })
    setSecretary((s) => reconcileBridgeSeat(s))
  }, [peers, secretary, catalog, secrets, bridgeV, stop])

  const setEffort = useCallback(
    (id: string, effort: string | undefined) => {
      const apply = (p: Peer): Peer => {
        if (p.id !== id) return p
        if (effort) return { ...p, effort }
        const { effort: _drop, ...rest } = p
        return rest
      }
      setPeers((ps) => ps.map(apply))
      setSecretary(apply)
    },
    [],
  )

  /** §14.7: a bridge seat's tools switched on (labels verbatim); [] turns them all off. */
  const setTools = useCallback(
    (id: string, tools: string[]) => {
      const apply = (p: Peer): Peer => {
        if (p.id !== id) return p
        if (!tools.length) {
          const { tools: _drop, ...rest } = p
          return rest
        }
        return { ...p, tools }
      }
      if (id === secretary.id) setSecretary(apply)
      else setPeers((ps) => ps.map(apply))
    },
    [secretary.id],
  )


  /** §14.11b a program seat's permission level (one its catalog lists); undefined: the program's default, nothing sent. */
  const setPermissions = useCallback(
    (id: string, permissions: string | undefined) => {
      const apply = (p: Peer): Peer => {
        if (p.id !== id) return p
        if (permissions) return { ...p, permissions }
        const { permissions: _drop, ...rest } = p
        return rest
      }
      setPeers((ps) => ps.map(apply))
    },
    [],
  )

  /** Moving the slider re-suggests every chip's model from its own pool (a subscription seat's hand-picked model stays). */
  const changeStop = useCallback(
    (next: Stop) => {
      setStop(next)
      if (!catalog.length) return
      const refilled = fillCouncil(secretary, peers, catalog, next, { keepSecretary: !secretaryAuto, hand: handPicked })
      setSecretary(refilled.secretary)
      setPeers(refilled.peers)
    },
    [catalog, secretary, peers, secretaryAuto, handPicked],
  )

  /** The secretary to send with a turn, its fallback order computed now. */
  const secretaryForTurn = useCallback(() => turnSecretary(secretary, catalog), [secretary, catalog])

  const evaluations = useMemo(() => {
    const map: Record<string, ReturnType<typeof evaluate>> = {}
    for (const p of [secretary, ...peers]) map[p.id] = evaluate(p, secrets)
    return map
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [secretary, peers, secrets, bridgeV])

  return {
    catalog, harnesses,
    stop, setStop: changeStop,
    secrets, addSecret,
    grounding, setGrounding,
    thinking, setThinking,
    secretary, secretaryForTurn, peers, evaluations,
    open, setOpen,
    addPeer, removePeer, setHarness, setModel, setEffort, setTools, setPermissions,
  }
}

export type Council = ReturnType<typeof useCouncil>
