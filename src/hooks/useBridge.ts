import { useCallback, useEffect, useMemo, useState } from 'react'
import { collection, doc, onSnapshot } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { db, functions } from '../firebase'
import { FRONT_PAGE_HOLD, OLD_BRIDGE_PATHS, mergedBridge, nodeDocsOf, nodePaths, nodesToRead, pagesLink, pairError, pairedNodes, sitesRead, type Heartbeat, type NodeDocs, type NodeLine, type PagesLink, type PairedNode, type PairingFlag, type SiteRead } from '../council/bridge-view'
import { hiddenSurface, type BridgeCatalog } from '../council/bridge'
import { BRIDGE_FIXTURE_CATALOGS, PROGRAM_FIXTURE_CATALOGS, withRefusing } from '../fixtures/bridge-catalog'

export interface BridgeControl {
  /** This page's last pair (true) or unpair (false) result; undefined when it made none. */
  pairedHere?: boolean
  /** users/{uid}.bridge: the pairing, readable (§14.1); undefined while the backend has not written it. */
  flag?: PairingFlag
  /** The merged heartbeat of every paired machine (§14.12): the web fields from the one that lists seats, online if any machine is. */
  heartbeat?: Heartbeat
  /** One short line per paired machine: name, online or offline, what it serves. */
  nodeLines?: NodeLine[]
  pages?: PagesLink
  sites: SiteRead[]
  /** The catalog documents as the bridge published them (§14.2): the selector's bridge rows. */
  catalogs: BridgeCatalog[]
  /** Resolves to an error line, or null when paired. */
  pair: (code: string) => Promise<string | null>
  nodes: PairedNode[]
  /** Resolves to whether a bridge was paired. With a node name only that machine is unpaired; with none, every machine. */
  unpair: (node?: string) => Promise<boolean>
}

// Dev only: `?bridge=fixture` fakes a paired, online bridge (no Firebase), to see the block's states.
const BRIDGE_FIXTURE = import.meta.env.DEV && new URLSearchParams(location.search).get('bridge') === 'fixture'
/** Dev only: `&taking=0` makes the fixture bridge not take requests (§14.2). */
const FIXTURE_TAKING = !(import.meta.env.DEV && new URLSearchParams(location.search).get('taking') === '0')
/** Dev only: `&nomachine=chatgpt.com`: only an offline machine publishes that site (§14.12). */
const FIXTURE_NO_MACHINE = import.meta.env.DEV ? (new URLSearchParams(location.search).get('nomachine') ?? '').split(',').filter(Boolean) : []
/** Dev only: `&driver=allowance` or `&driver=signed_out`: the heartbeat says the bridge's driver is down (§14.8). */
const FIXTURE_DRIVER = import.meta.env.DEV ? new URLSearchParams(location.search).get('driver') : null
/** §14.11b the stand-in program surfaces ride along; the view drops them while PROGRAM_SEATS is off. */
const FIXTURE_CATALOGS = [
  ...(import.meta.env.DEV && new URLSearchParams(location.search).get('refusing') === '1' ? withRefusing(BRIDGE_FIXTURE_CATALOGS) : BRIDGE_FIXTURE_CATALOGS),
  ...PROGRAM_FIXTURE_CATALOGS,
]
/** Dev only: `&allowance=codex` says Codex's plan allowance is used up for three hours (§14.11b, while program seats are on). */
const FIXTURE_ALLOWANCE = import.meta.env.DEV ? new URLSearchParams(location.search).get('allowance') : null

function useBridgeFixture(): BridgeControl {
  const [pairedHere, setPairedHere] = useState<boolean>()
  const [fixtureNodes, setFixtureNodes] = useState<PairedNode[]>(() => [{ node: 'mini', pairedAt: Date.now() - 3 * 86_400_000 }])
  const [heartbeat, setHeartbeat] = useState<Heartbeat | undefined>(() => ({
    lastSeen: Date.now() - 20_000,
    version: '0.4.1',
    build: 'f026d01',
    busy: true,
    taking: FIXTURE_TAKING && !FIXTURE_DRIVER,
    ...(FIXTURE_DRIVER ? { driver: { ok: false, why: FIXTURE_DRIVER, ...(FIXTURE_DRIVER === 'allowance' ? { until: new Date(Date.now() + 3 * 3_600_000).toISOString() } : {}) } } : {}),
    budget: { used: 28, limit: 30 },
    seats: [
      { site: 'chatgpt.com', drivable: true, readAt: Date.now() - 6 * 60_000 },
      { site: 'gemini.google.com', drivable: false, readAt: Date.now() - 40 * 60_000 },
      { site: 'claude.ai', drivable: true, readAt: Date.now() - 2 * 3_600_000 },
    ],
    ...(FIXTURE_ALLOWANCE ? { surfaces: { [FIXTURE_ALLOWANCE]: { driver: { ok: true }, allowance: { out: true, until: new Date(Date.now() + 3 * 3_600_000).toISOString() } } } } : {}),
  }))
  const sites = useMemo(() => sitesRead(FIXTURE_CATALOGS.map((c) => ({ id: c.site, data: { site: c.site } })), heartbeat, FIXTURE_NO_MACHINE).filter((s) => !hiddenSurface(s.site, FIXTURE_CATALOGS.find((c) => c.site === s.site)?.kind)), [heartbeat])
  return useMemo(() => ({
    pairedHere,
    heartbeat,
    sites,
    nodes: fixtureNodes,
    nodeLines: fixtureNodes.map((n) => (n.node === 'mini' ? { node: n.node, online: true, lastSeen: Date.now() - 20_000, serves: 'web and programs' } : { node: n.node, online: true, lastSeen: Date.now() - 10_000, serves: 'codex' })),
    pages: { node: 'mini', url: 'https://onebrowser.example/' },
    catalogs: FIXTURE_CATALOGS,
    // Codes: EXPIRED…, USED…, anything else pairs.
    pair: async (code) => {
      const c = code.toUpperCase().replace(/[^A-Z0-9]/g, '')
      if (c.length !== 8) return pairError('functions/invalid-argument', 'that is not a pairing code (8 letters and digits, as the bridge shows it)')
      if (c.startsWith('EXPIRED')) return pairError('functions/deadline-exceeded', '')
      if (c.startsWith('USED')) return pairError('functions/not-found', '')
      if (fixtureNodes.length >= 4) return pairError('functions/failed-precondition', '')
      setFixtureNodes((n) => (n.some((x) => x.node === 'mini') ? [...n, { node: n.some((x) => x.node === 'linuxbox') ? `box-${n.length + 1}` : 'linuxbox', pairedAt: Date.now() }] : [{ node: 'mini', pairedAt: Date.now() }, ...n]))
      setPairedHere(true)
      setHeartbeat((h) => ({ ...h, lastSeen: Date.now() - 5 * 60_000, busy: false }))
      return null
    },
    unpair: async (node) => {
      const rest = node === undefined ? [] : fixtureNodes.filter((x) => x.node !== node)
      setFixtureNodes(rest)
      setPairedHere(rest.length > 0)
      return true
    },
  }), [pairedHere, heartbeat, sites, fixtureNodes])
}

export function useBridge(uid: string | undefined, anonymous: boolean): BridgeControl | undefined {
  const fixture = BRIDGE_FIXTURE ? useBridgeFixture() : undefined // eslint-disable-line react-hooks/rules-of-hooks
  const live = useBridgeLive(BRIDGE_FIXTURE ? undefined : uid, anonymous)
  return fixture ?? live
}

function useBridgeLive(uid: string | undefined, anonymous: boolean): BridgeControl | undefined {
  const [pairedHere, setPairedHere] = useState<boolean>()
  const [raw, setRaw] = useState<Record<string, NodeDocs>>({})
  const [flag, setFlag] = useState<PairingFlag>(undefined)
  const [frontPage, setFrontPage] = useState<unknown>(undefined)
  // A machine that stops writing sends no snapshot, so the merge is redone every 10 s.
  const [now, setNow] = useState(() => Date.now())
  const on = !!uid && !anonymous
  const names = useMemo(() => nodesToRead(flag), [flag])
  const namesKey = names.join(',')
  const merged = useMemo(() => {
    return mergedBridge(nodeDocsOf(raw, namesKey.split(',')), now)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [raw, namesKey, now])
  const heartbeat = merged.heartbeat
  const catalogs = useMemo(
    () => merged.catalogs.map((c) => ({ ...(c.data as unknown as BridgeCatalog), site: (c.data.site as string | undefined) ?? c.id, modes: (c.data.modes as BridgeCatalog['modes'] | undefined) ?? [] })),
    [merged],
  )
  const nodeLines = merged.lines
  // The same object while nothing changed, so that the 10 s clock alone does not redraw the page.
  const link = useMemo(() => pagesLink(nodeDocsOf(raw, namesKey.split(',')), frontPage, now), [raw, namesKey, frontPage, now])
  const pages = useMemo<PagesLink | undefined>(() => (link ? { node: link.node, url: link.url } : undefined), [link?.node, link?.url]) // eslint-disable-line react-hooks/exhaustive-deps
  // §14.11b while program seats are off, no program surface is listed among the sites read.
  const sites = useMemo(() => sitesRead(catalogs.map((c) => ({ id: c.site, data: c as { readAt?: never; site?: string; drivable?: boolean } })), heartbeat, merged.noMachine).filter((s) => !hiddenSurface(s.site, catalogs.find((c) => c.site === s.site)?.kind)), [catalogs, heartbeat, merged])

  useEffect(() => {
    setPairedHere(undefined)
    setFlag(undefined)
    if (!on) return
    // The profile document carries `bridge` beside `held` (absent until the backend writes it).
    return onSnapshot(
      doc(db, 'users', uid!),
      (s) => {
        const d = s.data()
        const present = !!d && 'bridge' in d
        setFlag(present ? ((d!.bridge as PairingFlag) ?? null) : undefined)
        // Once the profile carries the flag it is the truth, newer than this page's own last call
        // (another device may have unpaired since).
        if (present) setPairedHere(undefined)
      },
      () => setFlag(undefined),
    )
  }, [uid, on])

  useEffect(() => {
    setRaw({})
    setFrontPage(undefined)
    if (!on) return
    const id = setInterval(() => setNow(Date.now()), 10_000)
    const stops: Array<() => void> = [() => clearInterval(id)]
    const watch = (key: string, p: { heartbeat: string; catalog: string }) => {
      stops.push(
        onSnapshot(
          doc(db, p.heartbeat),
          (s) => setRaw((r) => ({ ...r, [key]: { catalogs: r[key]?.catalogs ?? [], hb: s.exists() ? (s.data() as Heartbeat) : undefined } })),
          () => setRaw((r) => ({ ...r, [key]: { catalogs: r[key]?.catalogs ?? [], hb: undefined } })),
        ),
        onSnapshot(
          collection(db, p.catalog),
          (s) => setRaw((r) => ({ ...r, [key]: { hb: r[key]?.hb, catalogs: s.docs.map((d) => ({ id: d.id, data: d.data() })) } })),
          () => setRaw((r) => ({ ...r, [key]: { hb: r[key]?.hb, catalogs: [] } })),
        ),
      )
    }
    for (const n of namesKey.split(',')) watch(n, nodePaths(uid!, n))
    if (namesKey.split(',').includes('mini')) watch('old', OLD_BRIDGE_PATHS(uid!))
    stops.push(onSnapshot(doc(db, FRONT_PAGE_HOLD(uid!)), (s) => setFrontPage(s.data()?.holder), () => setFrontPage(undefined)))
    return () => stops.forEach((f) => f())
  }, [uid, on, namesKey])

  const pair = useCallback(async (code: string) => {
    try {
      await httpsCallable<{ code: string }, { bridgeUid: string }>(functions, 'pairBridge')({ code })
      setPairedHere(true)
      return null
    } catch (e) {
      const err = e as { code?: string; message?: string }
      return pairError(err.code, err.message)
    }
  }, [])

  const unpair = useCallback(async (node?: string) => {
    const r = await httpsCallable<{ node?: string } | undefined, { unpaired: boolean }>(functions, 'unpairBridge')(node === undefined ? undefined : { node })
    // All machines unpaired: say so at once. One of several: the profile's flag (below) says what is left.
    setPairedHere(node === undefined ? false : undefined)
    return r.data.unpaired
  }, [])

  const nodes = useMemo(() => pairedNodes(flag), [flag])
  return useMemo(() => (on ? { pairedHere, flag, heartbeat, nodeLines, pages, sites, catalogs, nodes, pair, unpair } : undefined), [on, pairedHere, flag, heartbeat, nodeLines, pages, sites, catalogs, nodes, pair, unpair])
}
