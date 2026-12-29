import type { ModelEntry } from './catalog-types.js'
import { EFFORT_AS_FOUND } from './thinking.js'
import { SUBS, PRIORITY_LINE, chatModeOf, defaultModeOf, insteadLevel, priorityOk, providerOf, resolveIn, type Asked, type Sub } from './subseats.js'
import { DEFAULT_INSTEAD_PRIORITY, DEFAULT_SURFACES, HARNESS_DEFAULT } from './harnessdefault.js'
import { ALLOWANCE_KIND, ELSEWHERE_KIND, NODE_LOST, NOT_SERVED_KIND, actingStepsOf, apiActingProblem, callNamed, chatFor, effortFor, gradeProblem, laterTurnProblem, modeOf, resolveSeat, seatToolsProblem, surfaceName, toolsFor, type SiteCatalog } from './bridgeseats.js'
import { takesAllFiles, type FileFacts } from './askimages.js'
import { isProgram, noToolsSurface, programDefaultTools, programModelOf, programSeatProblem, programToolsFor } from './programseats.js'
import { vendorOf } from './frontdoor.js'
import { CODE_KIND, CODE_MODE, CODE_SITE } from './codeseat.js'
import { BACKUP_SITES, backupPick } from './backuppick.js'
import type { CouncilSnapshot, Peer, SubAttempt, SubCandidate } from './run-types.js'

export const DEFAULT_SUBS: readonly Sub[] = ['openai', 'nous', 'opencode', 'google', 'anthropic']
/** What a `subs` seat may ask for: program surfaces, web sites, or either (a provider's program first). */
export const SURFACES = ['program', 'web', 'either'] as const
export type Surface = (typeof SURFACES)[number]
/** A seat's fields that name one surface's own things: refused on a `subs` seat, which spans surfaces. */
const ONE_SURFACE = ['mode', 'effort', 'tools', 'permissions', 'acting'] as const

/** What the stored seat records of a `subs` seat (only the server sets it). */
export type SubsAsked = Omit<Asked, 'priority' | 'by'> & {
  /** Absent when the seat was asked for at its harness's own default (`harnessDefault`). */
  priority?: number
  by: Asked['by'] | 'default' | 'named'
  /** §15.18 asked for at the harness's own default (`priority: 'default'`). */
  harnessDefault?: true
  subs: Sub[]
  surface: Surface
  candidates: SubCandidate[]
  skipped?: Array<{ sub: string; site: string; surface: 'program' | 'web'; why: string }>
  attempts?: SubAttempt[]
}

/** Whether a council seat asks for a fallback across subscriptions (it carries `subs`). */
export const isSubsSeat = (p: unknown): p is Record<string, unknown> => !!p && typeof p === 'object' && 'subs' in (p as object)

/** A line as one clause: no seat id in front (the refusal names the seat), and only up to its first "; " (the advice after it is a single sub's). */
const clause = (why: string) => why.replace(/^peer [^:]+: /, '').split('; ')[0]!

/**
 * §15.16 why a candidate would be refused at startTurn, by startTurn's own checks in its order (the
 * heartbeat's are bridgeProblem's, which the caller makes): the program switch and a program's
 * permissions, links and tools; the effort; the catalog entry; a web seat's tools; a seat that
 * cannot grade on a council that grades; a mode that acts on a later turn; a mode that would have to
 * act through the API. Undefined: none would refuse it.
 */
export function seatProblem(seat: Peer, cat: SiteCatalog | undefined, o: { programs: boolean; thinking?: CouncilSnapshot['thinking']; alone: boolean; later: boolean }): string | undefined {
  const program = programSeatProblem(seat, cat, { on: o.programs, alone: o.alone })
  if (program) return program
  const ef = effortFor(seat, cat, { ...(o.thinking ? { thinking: o.thinking } : {}), asFound: EFFORT_AS_FOUND })
  if (!ef.ok) return ef.why
  const r = resolveSeat(seat, cat)
  if (!r.ok) return r.why
  const tools = isProgram(cat) ? undefined : seatToolsProblem(seat, cat)
  if (tools) return tools
  const grade = o.alone ? undefined : gradeProblem(seat, cat, { named: callNamed(seat, cat, ef.effort) })
  if (grade) return grade
  const later = o.later ? laterTurnProblem(seat, cat) : undefined
  if (later) return later
  return apiActingProblem(seat, cat, { alone: o.alone, respondActs: false })
}

/**
 * §15.16 one `subs` seat resolved: the seat on its first candidate and what was asked (with every
 * candidate), or one plain line. `catalogs`: every catalog the caller's bridge publishes, read
 * through asCatalog; `models`: system/catalog; `fallback`: the council's `priority`; `programs`:
 * PROGRAM_SEATS (program surfaces count only while it is on); `skip`: why a resolved candidate
 * cannot run now (seatProblem and the heartbeat), or undefined.
 */
export async function resolveSubs(
  seat: Record<string, unknown>,
  catalogs: SiteCatalog[],
  models: ModelEntry[],
  fallback: number | undefined,
  o: { programs: boolean; skip: (seat: Peer, cat: SiteCatalog) => Promise<string | undefined> | string | undefined;  defaultOrder?: readonly Sub[]; defaults?: ReadonlySet<string>; vendors?: boolean;  backup?: boolean; /** §15.20 the request carries files (an ask's images): a site's own default is then its ordinary chat that takes them, never its agentic mode. */ files?: boolean },
): Promise<{ seat: Record<string, unknown>; asked: SubsAsked } | { refuse: string }> {
  // `level` is the council's cadence (§1.6): a seat's own is never carried on.
  const { subs, surface: wantSurface, priority: own, sub, root, route, model, level: _level, ...rest } = seat
  if (sub !== undefined) return { refuse: 'a seat names sub (one subscription) or subs (several, in order), not both' }
  if (root !== undefined || route !== undefined || model !== undefined) return { refuse: 'a seat over your subscriptions names subs, not root, route or model' }
  const named = ONE_SURFACE.filter((k) => rest[k] !== undefined && rest[k] !== null && !(Array.isArray(rest[k]) && !(rest[k] as unknown[]).length))
  if (named.length) return { refuse: `a seat over several subscriptions names no ${named.join(', ')} (each is one surface's own); name one sub, or the seat by root, route and model` }
  const known = (x: unknown): x is Sub => typeof x === 'string' && (SUBS as readonly string[]).includes(x)
  const order: Sub[] | undefined = subs === 'default' ? [...(o.defaultOrder ?? DEFAULT_SUBS)] : Array.isArray(subs) && subs.length && subs.every(known) && new Set(subs).size === subs.length ? (subs as Sub[]) : undefined
  if (!order) return { refuse: `subs is 'default' or a list of your subscriptions in the order to try them, each one of ${SUBS.join(', ')}, none twice` }
  const surface: Surface | undefined = wantSurface === undefined || wantSurface === null ? 'either' : (SURFACES as readonly unknown[]).includes(wantSurface) ? (wantSurface as Surface) : undefined
  if (!surface) return { refuse: `surface is one of ${SURFACES.join(', ')}` }
  const harness = own === HARNESS_DEFAULT
  if (!harness && own !== undefined && own !== null && !priorityOk(own)) return { refuse: `${PRIORITY_LINE}, or "default" for each harness's own default` }
  const priority = harness ? undefined : priorityOk(own) ? own : fallback
  if (!harness && priority === undefined) return { refuse: 'a seat over your subscriptions needs a priority (1 to 5, or "default"): on the seat, or on the council for every such seat' }
  const defaults = o.defaults ?? DEFAULT_SURFACES
  const at = harness ? 'its harness default' : `priority ${priority}`

  const candidates: SubCandidate[] = []
  const skipped: NonNullable<SubsAsked['skipped']> = []
  let programsOff = false
  for (const p of order) {
    // A provider's surfaces in a fixed order: its program surfaces first (when asked for and switched on), then its web sites; each kind by id.
    const mine = catalogs
      .map((cat) => ({ cat, by: providerOf(cat) }))
      .filter((x) => x.by?.sub === p)
      .sort((a, b) => a.cat.site.localeCompare(b.cat.site))
    const programs = mine.filter((x) => isProgram(x.cat))
    if (programs.length && surface !== 'web' && !o.programs) programsOff = true
    const list = [...(surface !== 'web' && o.programs ? programs : []), ...(surface !== 'program' ? mine.filter((x) => !isProgram(x.cat)) : [])]
    for (const { cat, by } of list) {
      const kind = isProgram(cat) ? ('program' as const) : ('web' as const)
      const pass = (why: string) => {
        const name = `${surfaceName(cat.site, cat.label)}: `
        const w = clause(why) || why.trim() || 'it cannot take this seat now'
        skipped.push({ sub: p, site: cat.site, surface: kind, why: kind === 'program' && w.startsWith(name) ? w.slice(name.length) : w })
      }
      const base = { sub: p, site: cat.site, ...(by!.inferred ? { inferred: true as const } : {}) }
      let r: { seat: Record<string, unknown>; by: SubCandidate['by'] } | { refuse: string }
      let instead: string | undefined
      let insteadAt: number | undefined
      let pickedMaker: string | undefined
      if (harness && defaults.has(cat.site)) {
        // §15.18 the harness's own default: the mode a person opening it would find, no model and no effort.
        const m = o.files ? chatModeOf(cat) : defaultModeOf(cat)
        r = 'refuse' in m ? m : { seat: { ...rest, root: `${cat.site}@bridge`, route: m.mode.id, model: HARNESS_DEFAULT }, by: 'default' }
      } else {
        // §15.14's deciders at this priority: a surface whose table has no entry for it is passed over, never used at a lower level.
        // The one rule for a surface with no default of its own (subseats.ts insteadLevel): level 3, or for an ask with images the nearest level whose model sees them.
        if (harness && o.backup && BACKUP_SITES.has(cat.site)) {
          const x = backupPick(cat)
          const m = 'refuse' in x ? x : defaultModeOf(cat)
          if ('refuse' in x) r = x
          else if ('refuse' in m) r = m
          else {
            instead = x.line
            pickedMaker = x.provider
            r = { seat: { ...rest, root: `${cat.site}@bridge`, route: m.mode.id, model: x.model, ...(x.effort ? { effort: x.effort } : {}) }, by: 'ranking' }
          }
        } else if (harness) {
          const x = insteadLevel(cat, base, rest, models, { sees: !!o.files })
          if ('refuse' in x) r = x
          else {
            instead = x.line
            insteadAt = x.level
            r = { seat: x.seat, by: x.asked.by }
          }
        } else {
          const x = resolveIn(cat, { ...base, priority: priority ?? DEFAULT_INSTEAD_PRIORITY }, undefined, rest, models)
          r = 'refuse' in x ? x : { seat: x.seat, by: x.asked.by }
        }
      }
      if ('refuse' in r) {
        pass(r.refuse)
        continue
      }
      const seatAt = r.seat as unknown as Peer
      const why = await o.skip({ ...seatAt, id: typeof rest.id === 'string' && rest.id ? rest.id : 'seat', role: 'council', color: '' } as Peer, cat)
      if (why) {
        pass(why)
        continue
      }
      // §15.19 (front door) the vendor of the candidate's model, for distinct vendors in one panel.
      const vendor = o.vendors ? { vendor: pickedMaker ?? vendorOf(cat, p, harness && defaults.has(cat.site) ? undefined : (insteadAt ?? priority ?? DEFAULT_INSTEAD_PRIORITY)) } : {}
      candidates.push({ sub: p, site: cat.site, surface: kind, route: seatAt.route!, model: seatAt.model!, ...(seatAt.effort ? { effort: seatAt.effort } : {}), by: r.by, ...(by!.inferred ? { inferred: true as const } : {}), ...(instead ? { instead } : {}), ...vendor })
    }
  }
  if (!candidates.length) {
    const why = skipped.map((x) => `${x.site} (${x.sub}, ${x.surface}): ${x.why}`)
    const none = `your bridge publishes no ${surface === 'either' ? '' : `${surface} `}surface for ${order.join(', ')}`
    const off = programsOff ? ' (program surfaces are not counted while program seats are switched off)' : ''
    return { refuse: `none of your subscriptions can take this seat at ${at} now: ${why.length ? why.join('; ') : none}${off}` }
  }
  const first = candidates[0]!
  const asked: SubsAsked = {
    sub: first.sub,
    ...(harness ? { harnessDefault: true as const } : { priority }),
    site: first.site,
    ...(first.inferred ? { inferred: true as const } : {}),
    by: first.by,
    subs: order,
    surface,
    candidates,
    ...(skipped.length ? { skipped } : {}),
  }
  return { seat: { ...rest, root: `${first.site}@bridge`, route: first.route, model: first.model, ...(first.effort ? { effort: first.effort } : {}) }, asked }
}

/**
 * §15.30 the Gemini app by code put before a seat's other candidates. The seat itself stays on the first of those, which is what the start checks;
 * each leg then begins on the first candidate, as it does for every such seat.
 */
export const withCode = (asked: SubsAsked, byCode: { maxChars: number; why: string }): SubsAsked => ({
  ...asked,
  candidates: [{ sub: 'google', site: CODE_SITE, surface: 'web', route: CODE_MODE, model: HARNESS_DEFAULT, by: 'default', vendor: 'google', byCode }, ...asked.candidates],
})

/**
 * §17 "The window for a site": the candidates of one seat dealt to a council of up to `seats`. Each seat starts on a plan of its own whose model's
 * vendor no other seat has, in the saved order; the plans left over are every seat's to fall back to. As many seats as there are such plans.
 */
export function dealPlans(candidates: readonly SubCandidate[], seats: number): SubCandidate[][] {
  const subs = [...new Set(candidates.map((c) => c.sub))]
  const of = (sub: Sub) => candidates.filter((c) => c.sub === sub)
  const vendors = new Set<string>()
  const firsts: Sub[] = []
  for (const sub of subs) {
    const v = of(sub)[0]!.vendor
    if (firsts.length >= seats || (typeof v === 'string' && vendors.has(v))) continue
    if (typeof v === 'string') vendors.add(v)
    firsts.push(sub)
  }
  const spare = subs.filter((s) => !firsts.includes(s)).flatMap(of)
  return firsts.map((s) => [...of(s), ...spare])
}

// ---------------------------------------------------------------- during the turn (run.ts)

/** §15.16 whether a seat falls back across subscriptions (its `asked` carries candidates). */
export const fallsBack = (seat: Pick<Peer, 'asked'>): boolean => (seat.asked?.candidates?.length ?? 0) > 0

/** §15.16 the candidate after the one at `site`, with its index, or undefined (the last, or a site not among them). */
export function nextCandidate(seat: Pick<Peer, 'asked'>, site: string): { at: number; next: SubCandidate } | undefined {
  const all = seat.asked?.candidates ?? []
  const i = all.findIndex((c) => c.site === site)
  return i >= 0 && i + 1 < all.length ? { at: i + 1, next: all[i + 1]! } : undefined
}

/**
 * §15.16 put the seat on a candidate (in memory): its root, route, model and effort, and `asked`'s
 * sub, site and by; nothing else of the seat changes. A leg puts every such seat back on its first
 * candidate before replaying its respond, so the calls' keys and the chain of attempts are the same
 * in every leg.
 */
export function sitOn(seat: Peer, c: SubCandidate): void {
  seat.root = `${c.site}@bridge`
  seat.route = c.route
  seat.model = c.model
  if (c.effort) seat.effort = c.effort
  else delete seat.effort
  delete seat.long
  if (seat.asked) {
    seat.asked.sub = c.sub
    seat.asked.site = c.site
    seat.asked.by = c.by
    if (c.inferred) seat.asked.inferred = true
    else delete seat.asked.inferred
  }
}

/** §15.16 record one attempt on `asked` (one per candidate, the last outcome kept); true when the record changed. */
export function noteAttempt(seat: Pick<Peer, 'asked'>, a: SubAttempt): boolean {
  if (!seat.asked) return false
  const list = (seat.asked.attempts ??= [])
  const i = list.findIndex((x) => x.site === a.site)
  const clean: SubAttempt = { site: a.site, outcome: a.outcome, ...(a.until ? { until: a.until } : {}), ...(a.reason ? { reason: a.reason } : {}) }
  if (i >= 0 && JSON.stringify(list[i]) === JSON.stringify(clean)) return false
  if (i >= 0) list[i] = clean
  else list.push(clean)
  return true
}

/**
 * §15.16 a bridge answer that says the plan behind its surface is used up (`unavailable`, kind
 * `allowance`, §14.11): the surface and the reset time when one was kept, else undefined. Read
 * from the event's `bridge` record (a later leg's replay) or from the answer just closed.
 */
export function allowanceOf(b: { site?: unknown; code?: unknown; kind?: unknown; until?: unknown } | undefined): { site: string; until?: string } | undefined {
  if (!b || b.code !== 'unavailable' || b.kind !== ALLOWANCE_KIND || typeof b.site !== 'string' || !b.site) return undefined
  return { site: b.site, ...(typeof b.until === 'string' && b.until ? { until: b.until } : {}) }
}

/**
 * Multi-node phase 0 (multi-node.md §10.5): a bridge answer `error` with `code: "node_lost"`: the node that took the request stopped
 * renewing its lease. A seat error like `unavailable`: the seat moves to its next candidate, and the request is not sent again.
 */
export function nodeLostOf(b: { site?: unknown; code?: unknown } | undefined): { site: string } | undefined {
  if (!b || b.code !== NODE_LOST || typeof b.site !== 'string' || !b.site) return undefined
  return { site: b.site }
}

/**
 * Multi-node §14: our own close of an untaken request whose surface no fresh machine serves (`expired`, `detail.kind` `not_served`, dispatch).
 * Nothing ran and nothing was sent, so the seat moves to its next candidate; `unserved` tells the walk to note it as `passed`, not `node_lost`.
 */
export function notServedOf(b: { site?: unknown; code?: unknown; kind?: unknown } | undefined): { site: string; unserved: true } | undefined {
  if (!b || b.code !== 'expired' || b.kind !== NOT_SERVED_KIND || typeof b.site !== 'string' || !b.site) return undefined
  return { site: b.site, unserved: true }
}

export function elsewhereOf(b: { site?: unknown; code?: unknown; kind?: unknown } | undefined): { site: string; elsewhere: true } | undefined {
  if (!b || b.code !== 'unavailable' || b.kind !== ELSEWHERE_KIND || typeof b.site !== 'string' || !b.site) return undefined
  return { site: b.site, elsewhere: true }
}

/** §15.16 how a candidate that did not run is recorded on `asked.attempts`: `node_lost`, or `passed` with the reason (our own close, `elsewhere`, or §15.30 `code`). */
export function lostAttempt(l: { unserved?: true; elsewhere?: true; byCode?: true }): Pick<SubAttempt, 'outcome' | 'reason'> {
  return l.byCode ? { outcome: 'passed', reason: CODE_KIND } : l.unserved ? { outcome: 'passed', reason: NOT_SERVED_KIND } : l.elsewhere ? { outcome: 'passed', reason: ELSEWHERE_KIND } : { outcome: 'node_lost' }
}

/** §15.16 the line added to the event that ran out, saying where the seat went. */
export const movedLine = (c: SubCandidate) => {
  const name = surfaceName(c.site)
  return `; the seat moved on to ${name === c.site ? `${c.site}@bridge` : `${name} (${c.site}@bridge)`}`
}

/** §15.16 the subscription an answer came from, for the run view: by the event's site among the seat's candidates. */
export function answeredBy(seat: Pick<Peer, 'asked'> | undefined, site: string | undefined): { sub: string; site: string; surface: 'program' | 'web'; fellBack: boolean } | undefined {
  const all = seat?.asked?.candidates ?? []
  const i = site ? all.findIndex((c) => c.site === site) : -1
  return i >= 0 ? { sub: all[i]!.sub, site: all[i]!.site, surface: all[i]!.surface, fellBack: i > 0 } : undefined
}



export const PLACEMENT = true
export const PLACEMENT_SURFACES: ReadonlySet<'program' | 'web'> = new Set(['program', 'web'])

/** §12.3 one candidate as the request carries it. */
export interface PlacedCandidate {
  site: string
  sub: string
  /** The catalog model's `id` on a program surface (a web site: its label), or `default` (the harness's own). */
  model: string
  effort?: string
}

function webBodyKey(at: Peer, cat: SiteCatalog, o: { grounding: boolean }): string {
  const r = resolveSeat(at, cat)
  const mode = r.ok ? r.mode : (at.route ?? '')
  return JSON.stringify({
    mode,
    chat: chatFor('respond', cat, mode, at) ?? null,
    tools: toolsFor('respond', { route: mode, tools: at.tools }, cat, o.grounding),
    searchAlwaysOn: modeOf(cat, mode)?.searchAlwaysOn === true,
    actingSteps: actingStepsOf(cat, mode),
  })
}

export function placementCandidates(seat: Peer, catalogs: ReadonlyMap<string, SiteCatalog>, o: { thinking?: CouncilSnapshot['thinking']; surfaces?: ReadonlySet<'program' | 'web'>; grounding?: boolean; files?: FileFacts[]; /** §15.28 A the ask names `tools: "none"`: placed only when every candidate is a program that truly runs with no tools, and the body's tools are `none`. */ none?: true; report?: { programDefaults?: boolean } } = {}): PlacedCandidate[] | undefined {
  // §15.30 the Gemini app by code goes as a request of its own, never in a placed list.
  const all = (seat.asked?.candidates ?? []).filter((c) => !c.byCode)
  const on = o.surfaces ?? PLACEMENT_SURFACES
  if (!all.length || all.some((c) => !on.has(c.surface))) return undefined
  if (new Set(all.map((c) => c.surface)).size > 1) return undefined
  let key: string | undefined
  let programTools: string | undefined
  let programDefaults = true
  const out: PlacedCandidate[] = []
  for (const c of all) {
    const cat = catalogs.get(c.site)
    if (!cat) return undefined
    if (o.none && !noToolsSurface(cat, c.route)) return undefined
    const at: Peer = { ...seat, root: `${c.site}@bridge`, route: c.route, model: c.model, ...(c.effort ? { effort: c.effort } : {}) }
    if (!c.effort) delete at.effort
    if (o.files?.length && !takesAllFiles(cat, at, o.files)) return undefined
    if (isProgram(cat)) {
      const tools = programToolsFor('respond', at, cat, o.grounding === true, { ...(o.files?.length ? { reads: c.site } : {}), ...(o.none ? { none: true as const } : {}) })
      const own = programDefaultTools(cat, c.route)
      const k = JSON.stringify([...tools].sort())
      // A seat that names no tools sends `[]`, the program's own whole set (programToolsFor), whether or not the program publishes `default: true` tools (antigravity: none).
      const bare = tools.length === 0
      if (k !== JSON.stringify([...own].sort()) && !bare) programDefaults = false
      if (programTools !== undefined && k !== programTools) programTools = 'differs'
      else programTools ??= k
    }
    if (!isProgram(cat)) {
      const k = webBodyKey(at, cat, { grounding: o.grounding === true })
      if (key !== undefined && k !== key) return undefined
      key = k
    }
    if (c.model === HARNESS_DEFAULT) {
      out.push({ site: c.site, sub: c.sub, model: HARNESS_DEFAULT })
      continue
    }
    const r = resolveSeat(at, cat)
    const ef = effortFor(at, cat, { ...(o.thinking ? { thinking: o.thinking } : {}), asFound: EFFORT_AS_FOUND })
    const model = isProgram(cat) ? programModelOf(cat, c.route, c.model).model : r.ok ? r.label : undefined
    if (!model) return undefined
    out.push({ site: c.site, sub: c.sub, model, ...(ef.ok && ef.effort ? { effort: ef.effort } : {}) })
  }
  if (programTools !== undefined) {
    if (!programDefaults && programTools === 'differs') return undefined
    if (o.report) o.report.programDefaults = programDefaults
  }
  return out
}
