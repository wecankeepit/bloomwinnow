/**
 * The harness registry (docs/harness-registry.md §1, §2): written weekly by a research job
 * and published to system/harnesses. This module turns it, plus the built-in roots, into
 * the harness picker's rows.
 */
import { PROVIDERS } from '../../functions/src/providers'
import { noMachineLine, planNote, BRIDGE_TIME, GRADES_ORDINARY, SECRETARY_NOT_BRIDGE, isBridgeRoot, SEARCH_ALWAYS_ON, isOrdinary, makesText, modeMakesFiles, bridgeModes, bridgeRootId, bridgeView, catalogOf, limitsOf, limitsText, modeRefusal, isProgramSurface, surfaceModeName, surfaceDownLine, allowanceLine, programTimeText } from './bridge'
import { NOT_DRIVABLE, ago, NOT_TAKING, driverLine } from './bridge-view'
import { RUNNER_KEY_ONLY } from '../../functions/src/runner-wires'
import { approachesFor, type Approach, type ApproachContext } from './approaches'
import { BUILT_CONNECTORS, builtRunnable, HARNESSES, providerRootIds, canonicalRootId, findSecret, normalizeRequirement, requirementLabel, findModel, findRoot, harnessLine, type ModelEntry, type SecretKind } from './catalog'
import type { Peer, Secrets } from './council'

export type HarnessStatus = 'live' | 'needs-connector' | 'app-only' | 'missing' | 'unverified'
export type HarnessKind = 'research' | 'coding' | 'work' | 'browser' | 'assistant'
export type HarnessAccess = 'model-api' | 'agent-api' | 'sdk' | 'app-only'

/** One piece of evidence; ok and checkedAt are null until the first verify. */
export interface HarnessEvidence {
  url: string
  ok: boolean | null
  checkedAt: string | null
  quote?: string
}

/**
 * One registry entry, as §1 writes it (functions/src/harnesses.ts Harness). The writer
 * emits null rather than omitting a field. Research may add fields beyond §1; only
 * license and modelAgnostic are read.
 */
export interface HarnessEntry {
  /** `<maker>/<slug>`, stable across runs. */
  id: string
  name: string
  /** AA vendor id where one exists. */
  maker: string
  kinds: HarnessKind[]
  /** lab: the AA developer walk; app: OpenRouter app rankings; registry: carried over. */
  found: ('lab' | 'app' | 'registry')[]
  rank: { aaDeveloper: number | null; orApp: number | null }
  access: HarnessAccess
  /** A root id when bloomwinnow can run it, else null. */
  connector: string | null
  /** A catalog model id when access is model-api. */
  model: string | null
  /** SecretKind values the user needs; [] means none. Unknown kinds may appear before this build knows them. */
  requires: string[]
  free?: { tier: boolean; note?: string | null } | null
  docs?: string | null
  evidence?: HarnessEvidence[] | null
  api?: { endpoint: string; probe?: { status: number; checkedAt: string } | null } | null
  status: HarnessStatus
  firstSeen?: string | null
  lastVerified?: string | null
  missingSince: string | null
  /** Research extras, shown in the hint when present. */
  license?: string | null
  modelAgnostic?: boolean | null
}

/** The document at system/harnesses. */
export interface HarnessesDoc {
  /** null on an empty registry, before the first run. */
  updatedAt: string | null
  run?: { startedAt: string; finishedAt: string; report: string } | null
  harnesses: HarnessEntry[]
}

/** Plain model chat, not agent harnesses: always listed first, whatever the registry says. */
export const CHAT_ROOTS = ['free', 'openrouter@api']
/** Key-only runner harnesses (§12.4), listed by this build until the registry carries them. */
const KEY_ONLY_ROWS: Record<string, string> = { 'claude-code': 'Claude Code', 'gemini-cli': 'Gemini CLI' }
/** Where a model-api entry runs when it names no connector this build knows. */
const MODEL_API_ROOT = 'openrouter@api'

/** One line of the harness picker. */
export interface HarnessRow {
  /** A HARNESSES id for built-in roots, `reg:<entry id>` for registry entries. */
  id: string
  label: string
  hint?: string
  /** The entry's docs URL, linked on hover: http(s) only, else absent. */
  docs?: string
  /** What picking sets on the seat; also how the seat's current row is found. */
  target?: { rootId: string; routeId: string; model?: string }
  /** Selectable, but the user lacks a key (shown grayed with a key icon). */
  locked: boolean
  /** Grayed and not selectable. */
  disabled: boolean
  /** Secrets still needed, for the "needs" text. */
  missing: string[]
  /** The picker section (HARNESS_GROUPS). */
  group: HarnessGroup
  /** The ways to run this harness (§12.5), each lit or grayed; absent when there is just the row's own. */
  approaches?: Approach[]
  entry?: HarnessEntry
}

/**
 * Picker sections, in order, as a user with no keys meets them: what runs now for free,
 * what runs with a key (which one, and connect or paste), what is not runnable yet, and
 * what exists only as an app. Within each, §2 order (AA lab, then OpenRouter app).
 */
export type HarnessGroup = 'free' | 'key' | 'sub' | 'later' | 'app'
export const HARNESS_GROUPS: Record<HarnessGroup, string> = { free: 'free now', key: 'with your key', sub: 'with your subscription', later: 'not yet supported', app: 'app only' }
const GROUP_ORDER: HarnessGroup[] = ['free', 'key', 'sub', 'later', 'app']

/** What a key row says: the key it needs and how to add it, or that the user's own is used. */
function keyNote(needs: string[], missing: string[]): string {
  if (missing.length) {
    const def = findSecret(normalizeRequirement(missing[0]!))
    const how = def?.connect && def.verify ? 'connect or paste' : def?.connect ? 'connect' : def?.verify ? 'paste' : ''
    return [`needs ${secretLabel(missing[0]!)}`, how].filter(Boolean).join(' · ')
  }
  return needs.length ? `with your ${secretLabel(needs[0]!)}` : ''
}

export const secretLabel = requirementLabel

/** A docs link the picker may render: http(s) only, so research data never yields a javascript: href. */
export const safeHref = (u: unknown): string | undefined => (typeof u === 'string' && /^https?:\/\//i.test(u) ? u : undefined)

/** lab = 0, app = 1, neither = 2 (§2 order). */
const group = (e: HarnessEntry) => (e.rank?.aaDeveloper != null ? 0 : e.rank?.orApp != null ? 1 : 2)
const rankIn = (e: HarnessEntry) => (group(e) === 0 ? e.rank.aaDeveloper! : group(e) === 1 ? e.rank.orApp! : Infinity)

/** Enough of an entry to draw a row; anything less is skipped rather than breaking the picker. */
const usable = (e: unknown): e is HarnessEntry =>
  typeof e === 'object' && e !== null && typeof (e as HarnessEntry).id === 'string' && typeof (e as HarnessEntry).name === 'string' && typeof (e as HarnessEntry).status === 'string'

/**
 * §2 order: lab harnesses by AA developer rank, then app harnesses by OpenRouter usage
 * rank, then any ranked by neither; within each group `live` first. `unverified` is dropped.
 */
export function orderHarnesses(entries: HarnessEntry[]): HarnessEntry[] {
  const seen = new Set<string>()
  return entries
    .filter(usable)
    .filter((e) => e.status !== 'unverified' && !seen.has(e.id) && !!seen.add(e.id))
    .sort(
      (a, b) =>
        group(a) - group(b) ||
        Number(runnable(b)) - Number(runnable(a)) ||
        rankIn(a) - rankIn(b) ||
        a.name.localeCompare(b.name),
    )
}

/** The entry's connector, or the one this build has for it while the registry has not wired it (BUILT_CONNECTORS). */
const connectorOf = (e: HarnessEntry) => e.connector ?? BUILT_CONNECTORS[e.id]?.root ?? null
/** Runnable here: live, or still needs-connector in the registry but built in this build. */
const runnable = builtRunnable
const EEA_NOTE = 'not served in the EEA, UK or Switzerland'

/** The root and route an entry runs on in this build, or undefined when it has none. */
function targetOf(e: HarnessEntry): HarnessRow['target'] {
  if (e.access === 'model-api' && e.model) {
    const root = findRoot(e.connector ?? undefined) ?? findRoot(MODEL_API_ROOT)!
    return { rootId: root.id, routeId: root.routes[0]!.id, model: e.model }
  }
  const built = connectorOf(e) === e.connector ? undefined : BUILT_CONNECTORS[e.id]
  const root = findRoot(connectorOf(e) ?? undefined)
  return root ? { rootId: root.id, routeId: root.routes[0]!.id, ...(built?.model ? { model: built.model } : {}) } : undefined
}

function entryRow(e: HarnessEntry, secrets: Secrets, catalog: ModelEntry[], eea: boolean): HarnessRow {
  const target = targetOf(e)
  const root = target && findRoot(target.rootId)
  const route = root?.routes.find((r) => r.id === target!.routeId)
  // A runnable connector decides whose key pays: a runner or Hermes root runs on
  // bloomwinnow's free key even when the registry lists the key a self-hoster would need.
  // Otherwise the registry's requires, normalized to kinds (z-ai reads zai).
  const needs = root
    ? [...new Set([...(root.requirement ? [root.requirement] : []), ...(route?.requirement ? [route.requirement] : [])])]
    : [...new Set((e.requires ?? []).map(normalizeRequirement))]
  const missing = needs.filter((k) => !secrets[k as SecretKind])
  let reason: string
  let disabled = true
  let group: HarnessGroup = e.status === 'app-only' ? 'app' : 'later'
  if (runnable(e) && target && eea && root?.noEea) {
    reason = EEA_NOTE
    group = needs.length ? 'key' : 'free'
  } else if (runnable(e) && target) {
    // A catalog that has loaded but lacks the model would leave the seat unservable.
    if (target.model && catalog.length && !findModel(catalog, target.model)) reason = 'model not listed'
    else {
      disabled = false
      group = needs.length ? 'key' : 'free'
      reason = needs.length ? keyNote(needs, missing) : `via ${harnessLine(root!, route!)}`
    }
  } else if (e.status === 'missing') reason = `not found since ${e.missingSince ?? 'last run'}`
  else if (e.status === 'app-only') reason = 'app only'
  else reason = 'not yet supported' // needs-connector, or live on a connector this build does not know
  const free = e.free?.tier ? 'free' : ''
  const license = typeof e.license === 'string' ? e.license : ''
  return {
    id: `reg:${e.id}`,
    label: e.name,
    hint: [(e.kinds ?? []).join(', '), e.maker, license, e.modelAgnostic ? 'any model' : '', free, reason].filter(Boolean).join(' · '),
    docs: safeHref(e.docs),
    target,
    locked: !disabled && missing.length > 0,
    disabled,
    missing,
    group,
    entry: e,
  }
}

/**
 * The picker's rows, in HARNESS_GROUPS sections: built-in roots no shown entry replaces
 * (the chat roots always; hermes and agent roots until the registry carries them) and the
 * registry in §2 order. A shown entry whose connector is a built-in root replaces that root's row,
 * so nothing appears twice; a hidden (unverified) entry does not.
 */
export function harnessRows(
  entries: HarnessEntry[],
  secrets: Secrets,
  catalog: ModelEntry[] = [],
  { eea = false, subscriptions = {} }: { eea?: boolean; subscriptions?: Partial<Record<string, true>> } = {},
): HarnessRow[] {
  const shown = orderHarnesses(entries)
  const replaced = new Set(shown.map((e) => canonicalRootId(connectorOf(e) ?? '')))
  // One row per harness (§12.5): a shown entry's harness also absorbs its other built-in roots
  // (antigravity@google.com joins the Antigravity row as its api approach).
  const harnessOfRoot = (id: string) => findRoot(id)?.harness
  const shownHarnesses = new Set(shown.map((e) => harnessOfRoot(connectorOf(e) ?? '')).filter((h): h is string => !!h))
  const ctx: ApproachContext = { providers: PROVIDERS, held: new Set(Object.keys(secrets).filter((k) => secrets[k as SecretKind])), subscriptions, eea }
  // Built-in roots of one harness share a row too: the free root leads, the rest are its approaches.
  const lead = new Map<string, string>()
  for (const h of HARNESSES) {
    const name = harnessOfRoot(h.rootId)
    if (!name || CHAT_ROOTS.includes(h.rootId)) continue
    const cur = lead.get(name)
    if (!cur || (findRoot(h.rootId)?.mode === 'free' && findRoot(cur)?.mode !== 'free')) lead.set(name, h.rootId)
  }
  const leads = (id: string) => CHAT_ROOTS.includes(id) || !harnessOfRoot(id) || lead.get(harnessOfRoot(id)!) === id
  const builtIn = HARNESSES.filter((h) => CHAT_ROOTS.includes(h.rootId) || (!replaced.has(h.rootId) && !shownHarnesses.has(harnessOfRoot(h.rootId) ?? '') && leads(h.rootId)))
    .sort((a, b) => Number(!CHAT_ROOTS.includes(a.rootId)) - Number(!CHAT_ROOTS.includes(b.rootId)))
    .map<HarnessRow>((h) => {
      const missing = h.requirements.filter((k) => !secrets[k])
      const away = eea && !!findRoot(h.rootId)?.noEea
      const hint = [away ? EEA_NOTE : keyNote(h.requirements, missing), h.note].filter(Boolean).join(' · ')
      const group: HarnessGroup = h.requirements.length ? 'key' : 'free'
      return { id: h.id, label: h.label, hint, target: { rootId: h.rootId, routeId: h.routeId }, locked: !away && missing.length > 0, disabled: away, missing, group }
    })
  // Within a section: the chat root first, then the registry in §2 order, then built-in
  // roots the registry does not carry.
  const tier = (r: HarnessRow) => (r.target && CHAT_ROOTS.includes(r.target.rootId) && !r.entry ? 0 : r.entry ? 1 : 2)
  // Direct chat seats (§12.3) are not advertised: listed only for providers whose key the user holds.
  const direct = providerRootIds()
    .map((id) => findRoot(id)!)
    .filter((r) => r.requirement && secrets[r.requirement])
    .map<HarnessRow>((r) => ({
      id: r.id,
      label: harnessLine(r, r.routes[0]!),
      hint: [keyNote([r.requirement!], []), r.note].filter(Boolean).join(' · '),
      target: { rootId: r.id, routeId: r.routes[0]!.id },
      locked: false,
      disabled: false,
      missing: [],
      group: 'key',
    }))
  const keyOnly = Object.entries(KEY_ONLY_ROWS)
    .filter(([h]) => !shownHarnesses.has(h))
    .map<HarnessRow>(([h, label]) => {
      const root = findRoot(`${h}@bloomwinnow`)!
      const route = root.routes[0]!
      const needs = route.requirement ? [route.requirement] : []
      const missing = needs.filter((k) => !secrets[k])
      return {
        id: root.id,
        label,
        hint: ['coding', keyNote(needs, missing), root.note].filter(Boolean).join(' · '),
        target: { rootId: root.id, routeId: route.id },
        locked: missing.length > 0,
        disabled: false,
        missing,
        group: 'key',
      }
    })
  const rows = [...builtIn, ...direct, ...keyOnly, ...bridgeRows(), ...shown.map((e) => entryRow(e, secrets, catalog, eea))].map((r) => withApproaches(r, ctx))
  return rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => GROUP_ORDER.indexOf(a.r.group) - GROUP_ORDER.indexOf(b.r.group) || tier(a.r) - tier(b.r) || a.i - b.i)
    .map((x) => x.r)
}

function bridgeRows(): HarnessRow[] {
  const v = bridgeView()
  const modes = v.paired ? bridgeModes() : []
  if (!modes.length)
    return [
      {
        id: 'bridge:advert',
        label: 'your ChatGPT, Gemini or Claude subscription',
        hint: `as seats, through the bridge on your Mac: sign in with Google and pair it under keys · ${BRIDGE_TIME}`,
        locked: false,
        disabled: true,
        missing: [],
        group: 'sub',
      },
    ]
  const away = v.online ? undefined : `bridge offline${v.lastSeen != null ? `, last seen ${ago(v.lastSeen, Date.now())}` : ''}`
  return modes.map(({ site, mode, plan }) => (isProgramSurface(site) ? programRow(site, mode, plan, away) : siteRow(site, mode, plan, away)))
}

function programRow(site: string, mode: ReturnType<typeof bridgeModes>[number]['mode'], plan: string | null | undefined, away: string | undefined): HarnessRow {
  const v = bridgeView()
  const refused = modeRefusal(mode)
  const none = noMachineLine(site)
  const notTaking = surfaceDownLine(site)
  const stuck = v.notDrivable?.includes(site) ? NOT_DRIVABLE : undefined
  return {
    id: `bridge:${site}|${mode.id}`,
    label: surfaceModeName(site, mode),
    hint: [
      refused ?? away ?? none ?? notTaking ?? stuck,
      allowanceLine(site) ?? planNote(site) ?? '',
      `your ${plan ? `${plan} ` : ''}plan, ${programTimeText(site)}`,
      makesText(mode) ?? (modeMakesFiles(mode) ? 'text, and files when a tool that makes them is on' : 'text only'),
      limitsText(limitsOf(catalogOf(site), mode)) ?? '',
    ].filter(Boolean).join(' · '),
    target: { rootId: bridgeRootId(site), routeId: mode.id },
    locked: false,
    disabled: !!(refused || away || none || notTaking || stuck),
    missing: [],
    group: 'sub' as const,
  }
}

/** A web site's row (§14.2a): one per site and mode. */
function siteRow(site: string, mode: ReturnType<typeof bridgeModes>[number]['mode'], plan: string | null | undefined, away: string | undefined): HarnessRow {
  const v = bridgeView()
  const coding = modeRefusal(mode)
  // Precedence: address, long, refusing, then bridge offline, no machine for this site, not taking requests, site not drivable.
  const none = noMachineLine(site)
  // §14.8: a driver that is down says why, in the not-taking line's place.
  const notTaking = driverLine(v.driver) ?? (v.taking === false ? NOT_TAKING : undefined)
  const stuck = v.notDrivable?.includes(site) ? NOT_DRIVABLE : undefined
  return {
    id: `bridge:${site}|${mode.id}`,
    label: surfaceModeName(site, mode),
    hint: [
      coding ?? away ?? none ?? notTaking ?? stuck,
      // §14.2: offered all the same; the backend sends acceptSiteSearch for it.
      mode.searchAlwaysOn ? SEARCH_ALWAYS_ON : '',
      isOrdinary(mode) ? GRADES_ORDINARY : '',
      `your ${plan ? `${plan} ` : ''}subscription through your bridge`,
      // §14.7: a mode with a making tool brings its files back when the seat switches one on.
      makesText(mode) ?? (modeMakesFiles(mode) ? 'text, and files when a tool that makes them is on' : 'text only'),
      BRIDGE_TIME,
      limitsText(limitsOf(catalogOf(site), mode)) ?? '',
    ].filter(Boolean).join(' · '),
    target: { rootId: bridgeRootId(site), routeId: mode.id },
    locked: false,
    disabled: !!(coding || away || none || notTaking || stuck),
    missing: [],
    group: 'sub' as const,
  }
}

/** A row's approaches, when it has more than its own one way to run (§12.5). */
function withApproaches(r: HarnessRow, ctx: ApproachContext): HarnessRow {
  const harness = r.target ? findRoot(r.target.rootId)?.harness : undefined
  // A grayed row keeps its approaches: an EEA user's free Antigravity row is off, its own-key chip is not.
  if (!harness || CHAT_ROOTS.includes(r.target!.rootId)) return r
  const a = approachesFor(harness, ctx)
  // A key-only runner (Claude Code, Gemini CLI) shows its one api chip, grayed with the key it needs.
  return a.length > 1 || a.some((x) => x.mode === 'bridge') || (RUNNER_KEY_ONLY[harness] && a.length) ? { ...r, approaches: a } : r
}

/**
 * The row a seat is on: a model-api row when root and model both match, else the row for
 * its root and route.
 */
export function currentRow(rows: HarnessRow[], peer: Pick<Peer, 'root' | 'route' | 'model'>): HarnessRow | undefined {
  const root = canonicalRootId(peer.root)
  return (
    rows.find((r) => r.target?.model && r.target.rootId === root && r.target.model === peer.model) ??
    rows.find((r) => r.target && !r.target.model && r.target.rootId === root && r.target.routeId === peer.route) ??
    // A seat on one of a row's approaches (a runner on the user's key, the vendor's api root).
    rows.find((r) => r.approaches?.some((a) => a.target?.rootId === root && a.target?.routeId === peer.route))
  )
}

/**
 * The secretary's rows: every bridge row (and the bridge advert) gray, with startTurn's reason
 * first, as other rows that cannot be picked say why; the rest unchanged.
 */
export const secretaryRows = (rows: HarnessRow[]): HarnessRow[] =>
  rows.map((r) => (r.id.startsWith('bridge:') || isBridgeRoot(r.target?.rootId) ? { ...r, disabled: true, locked: false, hint: [SECRETARY_NOT_BRIDGE, r.hint].filter(Boolean).join(' · ') } : r))
