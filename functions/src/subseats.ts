import type { ModelEntry } from './catalog-types.js'
import { findEntry } from './catalog-sources.js'
import { STOPS, suggestModel, type Stop } from './pick.js'
import { PROGRAM_KIND, surfaceName, takesOf, type SiteCatalog } from './bridgeseats.js'
import { DEFAULT_INSTEAD_PRIORITY, insteadBlindLine, insteadLine, insteadSeeingLine } from './harnessdefault.js'
import { imagesOff } from './askimages.js'
import type { Peer } from './run-types.js'

export const API_SUB = true
export const API_FALLBACK = true
/**
 * The providers a seat may name (§15.14 `sub`, §15.16 `subs`), as the catalog's `provider` field
 * says them. `nous` (Hermes Agent) and `opencode` (OpenCode Go) are program surfaces only (onebrowser
 * proposals/program-seats.md §10).
 */
export const SUBS = ['anthropic', 'openai', 'google', 'nous', 'opencode'] as const
export type Sub = (typeof SUBS)[number]
/** §15.14 the providers a single `sub` names: web sites only, as before §15.16 (its lines unchanged). */
export const WEB_SUBS: readonly Sub[] = ['anthropic', 'openai', 'google']
export const PROVIDER_FIELD = 'provider'
/** The catalog site document's level table: `{ "1": { mode, modelLabel, effort }, … "5": … }` (contract 1.3.19-draft §5.4), read at each request. */
export const LEVELS_FIELD = 'levels'
/** A catalog mode's marker for the operator's agentic harness at that site (1.3.19-draft §5.4; agreed in shape, not built). */
export const AGENTIC_FIELD = 'agentic'
/** What always works instead, at the end of a refusal. */
const BY_ROOT = 'or name the seat by root, route and model'
/** Where a site publishes no levels table, priorities 2-5 are pick.ts's four stops, in order. */
export const PRIORITY_STOP: Record<2 | 3 | 4 | 5, Stop> = { 2: 0, 3: 1, 4: 2, 5: 3 }

/** What the stored seat records of how it was asked for (only the server sets it). */
export interface Asked {
  sub: Sub
  priority: number
  mode?: string
  site: string
  inferred?: true
  /** What chose the model: the site's levels table, or our ranking (priorities 2 to 5 at a site that publishes no table). */
  by: 'levels' | 'ranking'
}

type Mode = SiteCatalog['modes'][number]

/**
 * The modes a seat may be put on without naming one: not a coding seat (`address`), not a
 * long harness, not refusing.
 */
export function eligibleModes(cat: SiteCatalog): Mode[] {
  return cat.modes.filter((m) => !m.address && m.long !== true && !m.refusing)
}

const noModeWhy = (site: string, modes: Mode[]): string => {
  const r = modes.find((m) => m.refusing)?.refusing
  const words = r ? r.message?.trim() || `the bridge is refusing it${r.kind ? ` (${r.kind})` : ''}` : ''
  return `${site} has no mode a seat can sit on now${words ? `: ${words}` : ''}`
}

/**
 * The site's modes marked `agentic: true` (at most one a site, by the contract). The one place the
 * marker is read: it picks the mode only for a seat that names none and whose level decides none
 * (the ranking path). It never implies or permits `acting` (acting.ts does not read it).
 */
export function agenticModes(cat: SiteCatalog): Mode[] {
  return cat.modes.filter((m) => (m as unknown as Record<string, unknown>)[AGENTIC_FIELD] === true)
}

/**
 * The model the app's ranking picks in a mode at a stop: over its models that are not locked and
 * carry an openrouter id `system/catalog` knows, by pick.ts's suggestModel (which places only
 * models with a score). `withIds`: the mode lists any unlocked model with an openrouter id at all.
 */
export function rankIn(m: Mode, models: ModelEntry[], stop: Stop): { chosen?: string; withIds: boolean } {
  const byId = new Map(models.map((e) => [e.id, e]))
  const ids = m.models.filter((x) => x.state !== 'locked').map((x) => x.openrouter).filter((x): x is string => typeof x === 'string' && !!x)
  const known = ids.map((openrouter) => ({ openrouter, entry: findEntry(byId, openrouter) })).filter((x): x is { openrouter: string; entry: ModelEntry } => !!x.entry)
  const best = suggestModel(
    known.map((x) => x.entry),
    stop,
    [],
  )
  return { ...(best ? { chosen: known.find((x) => x.entry.id === best.id)!.openrouter } : {}), withIds: ids.length > 0 }
}

/** A site's provider: the catalog's own field, else the one vendor prefix every model's openrouter id shares. */
export function providerOf(cat: SiteCatalog): { sub: Sub; inferred: boolean } | undefined {
  const said = (cat as unknown as Record<string, unknown>)[PROVIDER_FIELD]
  if (typeof said === 'string') return (SUBS as readonly string[]).includes(said) ? { sub: said as Sub, inferred: false } : undefined
  const vendors = new Set(
    cat.modes
      .flatMap((m) => m.models ?? [])
      .map((x) => (typeof x.openrouter === 'string' && x.openrouter.includes('/') ? x.openrouter.split('/')[0]! : undefined))
      .filter((x): x is string => !!x),
  )
  if (vendors.size !== 1) return undefined
  const v = [...vendors][0]!
  return (SUBS as readonly string[]).includes(v) ? { sub: v as Sub, inferred: true } : undefined
}

export interface SubSeat {
  sub?: unknown
  priority?: unknown
  mode?: unknown
  [k: string]: unknown
}

export function levelOf(cat: SiteCatalog, n: number): { mode: string; modelLabel: string; effort?: string } | { absent: true } | { bad: string } {
  const table = (cat as unknown as Record<string, unknown>)[LEVELS_FIELD]
  const entry = table && typeof table === 'object' && !Array.isArray(table) ? (table as Record<string, unknown>)[String(n)] : undefined
  if (entry === undefined || entry === null) return { absent: true }
  const text = (v: unknown) => typeof v === 'string' && !!v.trim()
  const l0 = (entry && typeof entry === 'object' && !Array.isArray(entry) ? entry : {}) as Record<string, unknown>
  const l = cat.kind === PROGRAM_KIND ? programLevel(cat, l0, text) : l0
  if (!text(l.mode) || !text(l.modelLabel) || !(l.effort === undefined || l.effort === null || text(l.effort)))
    return { bad: `${cat.site}'s level ${n} is not in the shape { mode, modelLabel, effort }, so priority ${n} cannot be read from it` }
  return { mode: l.mode as string, modelLabel: l.modelLabel as string, ...(text(l.effort) ? { effort: l.effort as string } : {}) }
}

function programLevel(cat: SiteCatalog, l: Record<string, unknown>, text: (v: unknown) => boolean): Record<string, unknown> {
  const mode = text(l.mode) ? (l.mode as string) : cat.modes.length === 1 ? cat.modes[0]!.id : undefined
  const models = (cat.modes.find((m) => m.id === mode)?.models ?? []) as Array<{ label: string; id?: unknown; openrouter?: unknown }>
  const label = text(l.modelLabel) ? l.modelLabel : text(l.model) ? (models.find((m) => m.id === l.model) ?? models.find((m) => m.openrouter === l.model))?.label : undefined
  return { ...l, ...(mode !== undefined ? { mode } : {}), ...(label !== undefined ? { modelLabel: label } : {}) }
}

export function levelsDecide(cat: SiteCatalog): boolean {
  const table = (cat as unknown as Record<string, unknown>)[LEVELS_FIELD]
  if (!table || typeof table !== 'object' || Array.isArray(table)) return false
  return [1, 2, 3, 4, 5].some((n) => {
    const e = (table as Record<string, unknown>)[String(n)]
    return e !== undefined && e !== null
  })
}

/**
 * The priorities a site's levels table holds now that would resolve for a seat that names no mode
 * or effort of its own, in order: the entry is in shape, its mode is listed and can take a seat
 * (eligibleModes), and its label is a model of that mode that is not locked.
 */
export function levelsHeld(cat: SiteCatalog): number[] {
  const eligible = eligibleModes(cat)
  return [1, 2, 3, 4, 5].filter((n) => {
    const lv = levelOf(cat, n)
    if ('absent' in lv || 'bad' in lv) return false
    const m = cat.modes.find((x) => x.id === lv.mode)
    const entry = m && eligible.includes(m) ? m.models.find((x) => x.label === lv.modelLabel) : undefined
    return !!entry && entry.state !== 'locked'
  })
}

/**
 * §15.18 the mode a seat on the harness's own default sits on, as a person opening the harness would
 * find it: a program's implicit (or only) mode; at a web site the mode it marks `agentic` (Work over
 * Chat) when a seat can sit there, else its only mode a seat can sit on. Never one that depends on
 * the catalog's order.
 */
export function defaultModeOf(cat: SiteCatalog): { mode: Mode } | { refuse: string } {
  const eligible = eligibleModes(cat)
  const ids = (ms: Mode[]) => ms.map((x) => x.id).join(', ')
  if (cat.kind !== PROGRAM_KIND) {
    const agentic = agenticModes(cat).filter((m) => eligible.includes(m))
    if (agentic.length > 1) return { refuse: `${cat.site} marks more than one mode as its agentic mode (${ids(agentic)})` }
    if (agentic.length === 1) return { mode: agentic[0]! }
  }
  if (eligible.length === 1) return { mode: eligible[0]! }
  if (!eligible.length) return { refuse: noModeWhy(cat.site, cat.modes) }
  return { refuse: `${cat.site} has more than one mode and marks none as its agentic mode (${ids(eligible)})` }
}

export function chatModeOf(cat: SiteCatalog): { mode: Mode } | { refuse: string } {
  if (cat.kind === PROGRAM_KIND) return defaultModeOf(cat)
  const eligible = eligibleModes(cat)
  const agentic = agenticModes(cat)
  const plain = eligible.filter((m) => !agentic.includes(m) && takesOf(cat, m.id))
  if (plain.length === 1) return { mode: plain[0]! }
  if (plain.length > 1) return { refuse: `${cat.site} has more than one ordinary chat that takes files (${plain.map((m) => m.id).join(', ')}) and marks none as its default` }
  const agenticTaking = eligible.filter((m) => agentic.includes(m) && takesOf(cat, m.id))
  if (agenticTaking.length === 1) return { mode: agenticTaking[0]! }
  if (agenticTaking.length > 1) return { refuse: `${cat.site} has more than one agentic mode that takes files (${agenticTaking.map((m) => m.id).join(', ')}) and no ordinary chat` }
  const why = cat.modes.map((m) => `${m.id}: ${!eligible.includes(m) ? notEligible(m) : agentic.includes(m) ? 'its agentic mode, which a request with files does not use' : 'takes no file'}`)
  return { refuse: `${cat.site} has no ordinary chat that takes files now (${why.join(', ') || 'it lists no mode'})` }
}

const notEligible = (m: Mode): string => (m.long === true ? 'a long-running mode' : m.address ? 'a coding mode' : `the bridge is refusing it${m.refusing?.message?.trim() ? `: ${m.refusing.message.trim()}` : ''}`)

/** Whether a council seat is asked for by provider (it carries `sub`). */
export const isSubSeat = (p: unknown): p is SubSeat => !!p && typeof p === 'object' && 'sub' in (p as object)

export const PRIORITY_LINE = 'priority is a whole number from 1 to 5'
export const priorityOk = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 5

/** The council's own `priority`, checked (undefined when it names none). */
export function councilPriority(v: unknown): { priority?: number } | { refuse: string } {
  if (v === undefined || v === null) return {}
  return priorityOk(v) ? { priority: v } : { refuse: `the council's ${PRIORITY_LINE}` }
}

/**
 * One seat by provider and priority, resolved: the bridge seat to run and what was asked, or a
 * plain refusal. `catalogs`: the caller's published site catalogs; `models`: system/catalog;
 * `fallback`: the council's `priority`, for a seat that names none.
 */
export function resolveSub(seat: SubSeat, catalogs: SiteCatalog[], models: ModelEntry[], fallback?: number): { seat: Record<string, unknown>; asked: Asked } | { refuse: string } {
  // `level` is the council's cadence (§1.6): a seat's own is never carried on (cleanPeer would drop it too).
  const { sub, priority: own, mode: wantMode, root, route, model, level: _level, ...rest } = seat
  if (root !== undefined || route !== undefined || model !== undefined) return { refuse: 'a seat by provider names sub, not root, route or model' }
  if (typeof sub !== 'string' || !(WEB_SUBS as readonly string[]).includes(sub)) return { refuse: `sub is one of ${WEB_SUBS.join(', ')}` }
  if (own !== undefined && own !== null && !priorityOk(own)) return { refuse: PRIORITY_LINE }
  const priority = priorityOk(own) ? own : fallback
  if (priority === undefined) return { refuse: 'a seat by provider needs a priority (1 to 5): on the seat, or on the council for every such seat' }
  if (wantMode !== undefined && (typeof wantMode !== 'string' || !wantMode)) return { refuse: 'mode is a mode id of the site' }
  const sites = catalogs.map((cat) => ({ cat, p: providerOf(cat) })).filter((x) => x.p?.sub === sub)
  if (!sites.length) return { refuse: `your bridge publishes no site for ${sub}` }
  if (sites.length > 1) return { refuse: `your bridge publishes more than one site for ${sub} (${sites.map((x) => x.cat.site).join(', ')}); name the seat by root, route and model` }
  const { cat, p } = sites[0]!
  const base: Omit<Asked, 'by'> = { sub: sub as Sub, priority, ...(typeof wantMode === 'string' ? { mode: wantMode } : {}), site: cat.site, ...(p!.inferred ? { inferred: true as const } : {}) }
  return resolveIn(cat, base, wantMode, rest, models)
}

/**
 * One site or surface's seat at a priority, by the two deciders (its levels table, else our
 * ranking), or the plain refusal: §15.14's rules for one catalog, shared by a single `sub` and by
 * each candidate of §15.16's `subs` (subfallback.ts). `base` is what was asked, with the site.
 */
export function resolveIn(cat: SiteCatalog, base: Omit<Asked, 'by'>, wantMode: unknown, rest: Record<string, unknown>, models: ModelEntry[]): { seat: Record<string, unknown>; asked: Asked } | { refuse: string } {
  const site = cat.site
  const priority = base.priority
  const eligible = eligibleModes(cat)
  // A site that publishes a levels table: the table alone decides (e4274b9), and a priority with no
  // entry is refused at every priority. Only a site with no table at all falls to our ranking for
  // priorities 2 to 5. A bad entry is refused, never ranked around.
  const lv = levelOf(cat, priority)
  if ('absent' in lv && levelsDecide(cat)) {
    // What the table holds now, in order: only the levels that would resolve, so a program can pick one without a second call.
    const held = levelsHeld(cat)
    const instead = held.length ? `${site}'s level table has ${held.join(', ')}; ask for one of those, ${BY_ROOT}` : `none of ${site}'s levels resolves now; name the seat by root, route and model`
    return { refuse: `priority ${priority} is level ${priority} of ${site}'s level table, which does not hold level ${priority} now; ${instead}` }
  }
  if ('absent' in lv && priority === 1) return { refuse: `priority 1 is level 1 of ${site}'s level table, which your bridge does not publish yet; ask for priority 2 to 5, ${BY_ROOT}` }
  if ('bad' in lv) return { refuse: `${lv.bad}; ask for another priority, ${BY_ROOT}` }
  if (!('absent' in lv)) {
    // A level names its own mode, model and effort: never "more than one mode; name one", and never `agentic`.
    const at = `priority ${priority} at ${site} is level ${priority} of its level table`
    const other = `ask for another priority, ${BY_ROOT}`
    const lm = cat.modes.find((x) => x.id === lv.mode)
    if (!lm) return { refuse: `${at}, whose mode "${lv.mode}" the site's catalog does not list; ${other}` }
    if (wantMode !== undefined && wantMode !== lv.mode) return { refuse: `${at}, in mode ${lv.mode}, not ${wantMode}; leave mode out, ${BY_ROOT}` }
    if (!eligible.includes(lm)) return { refuse: `${at}, in mode ${lv.mode}, which cannot take a seat by provider (a coding, long-running or refusing mode${lm.refusing?.message?.trim() ? `: ${lm.refusing.message.trim()}` : ''}); ${other}` }
    // The identity resolveSeat takes for a bridge seat's model by label: `label:<the catalog's label>`.
    const entry = lm.models.find((x) => x.label === lv.modelLabel)
    if (!entry) return { refuse: `${at}, "${lv.modelLabel}" in ${lv.mode}, which ${site} ${lv.mode} does not list; ${other}` }
    if (entry.state === 'locked') return { refuse: `${at}, "${lv.modelLabel}" in ${lv.mode}, which is locked on this plan; ${other}` }
    const ownEffort = rest.effort
    if (lv.effort && ownEffort !== undefined && ownEffort !== null && ownEffort !== lv.effort)
      return { refuse: `${at}, which sets effort "${lv.effort}", not "${String(ownEffort)}"; leave effort out, ${BY_ROOT}` }
    return { seat: { ...rest, root: `${site}@bridge`, route: lv.mode, model: `label:${lv.modelLabel}`, ...(lv.effort ? { effort: lv.effort } : {}) }, asked: { ...base, by: 'levels' } }
  }
  const asked: Asked = { ...base, by: 'ranking' }
  let m: Mode | undefined
  if (wantMode !== undefined) {
    m = cat.modes.find((x) => x.id === wantMode)
    if (!m) return { refuse: `${site} has no mode "${wantMode}" (its modes: ${cat.modes.map((x) => x.id).join(', ')})` }
    if (!eligible.includes(m)) return { refuse: `${site} ${m.id} cannot take a seat by provider (a coding, long-running or refusing mode)` }
  } else {
    // No mode named and no level: the site's agentic mode, when it marks one, is the mode.
    const agentic = agenticModes(cat)
    if (agentic.length > 1) return { refuse: `${site} marks more than one mode as its agentic mode (${agentic.map((x) => x.id).join(', ')}); name one as mode, ${BY_ROOT}` }
    if (agentic.length === 1) {
      const a = agentic[0]!
      if (!eligible.includes(a)) {
        const why = a.long === true ? 'a long-running mode' : a.address ? 'a coding mode' : 'a mode the bridge is refusing'
        const others = eligible.map((x) => x.id)
        return { refuse: `${site} ${a.id} is the site's agentic mode, which cannot take a seat by provider now (${why}); ${others.length ? `name another mode as mode: ${others.join(', ')}, ${BY_ROOT}` : 'name the seat by root, route and model'}` }
      }
      m = a
    } else if (eligible.length === 1) m = eligible[0]
    else if (!eligible.length) return { refuse: noModeWhy(site, cat.modes) }
    else return { refuse: `${site} has more than one mode; name one as mode: ${eligible.map((x) => x.id).join(', ')}` }
  }
  const stop = PRIORITY_STOP[priority as 2 | 3 | 4 | 5]
  const pick = rankIn(m!, models, stop)
  if (!pick.chosen) {
    // Say what is true and where to go: the site's other eligible modes the ranking can place a model in.
    const others = eligible.filter((x) => x !== m && rankIn(x, models, stop).chosen).map((x) => x.id)
    const where = others.length
      ? `mode${others.length > 1 ? 's' : ''} ${others.join(', ')} ${others.length > 1 ? 'do' : 'does'}; name mode: ${others[0]}, or name a model`
      : `no mode of ${site} does; name a model`
    const what = pick.withIds ? `no model with a score to rank by for priority ${priority} (${STOPS[stop]})` : 'no model with an openrouter id'
    return { refuse: `${site} ${m!.id} lists ${what}; ${where}` }
  }
  return { seat: { ...rest, root: `${site}@bridge`, route: m!.id, model: pick.chosen }, asked }
}

/**
 * §15.18/§15.19/§15.20 THE ONE PLACE that says what a surface outside DEFAULT_SURFACES (one with no default model of its own to run on) is
 * asked at when the caller asked it "at its default": level DEFAULT_INSTEAD_PRIORITY of its levels table, by `resolveIn`, said as
 * `insteadLine`. When the ask carries images or a video (`sees`) and that level's model says `images: false` (its `models[]` entry or its
 * level row, as askimages.ts imagesOff reads it; absent means it can see), the surface takes the nearest level whose model does not, ties going
 * up (4, then 2, 5, 1), and the line says so (insteadSeeingLine); a level that cannot be asked at all (absent, bad, locked) is passed by. When
 * no level can see, the words say so (insteadBlindLine) and the surface is passed over. A text-only ask (`sees` false) is as before. A level 3
 * that cannot be asked at all is refused as `resolveIn` refuses it, with no other level tried. Pure; used by the front door's resolution
 * (subfallback.ts) and by a video ask's seat list (videoweb.ts namedModelOf).
 */
export function insteadLevel(cat: SiteCatalog, base: Omit<Asked, 'by' | 'priority'>, rest: Record<string, unknown>, models: ModelEntry[], o: { sees: boolean }): { seat: Record<string, unknown>; asked: Asked; level: number; line: string } | { refuse: string } {
  const name = surfaceName(cat.site, cat.label)
  const at = (n: number) => resolveIn(cat, { ...base, priority: n }, undefined, rest, models)
  const blind = (x: { seat: Record<string, unknown> }) => o.sees && !!imagesOff(cat, x.seat as unknown as Pick<Peer, 'root' | 'route' | 'model' | 'effort'>)
  const first = at(DEFAULT_INSTEAD_PRIORITY)
  if ('refuse' in first) return first
  if (!blind(first)) return { ...first, level: DEFAULT_INSTEAD_PRIORITY, line: insteadLine(name) }
  const order = [1, 2, 3, 4, 5].filter((n) => n !== DEFAULT_INSTEAD_PRIORITY).sort((a, b) => Math.abs(a - DEFAULT_INSTEAD_PRIORITY) - Math.abs(b - DEFAULT_INSTEAD_PRIORITY) || b - a)
  for (const n of order) {
    const r = at(n)
    if ('refuse' in r || blind(r)) continue
    return { ...r, level: n, line: insteadSeeingLine(name, n) }
  }
  return { refuse: insteadBlindLine(name) }
}
