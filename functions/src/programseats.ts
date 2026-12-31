import {
  PROGRAM_KIND,
  REQUEST_FILES,
  modelEntryOf,
  modeOf,
  parallelOf,
  programTakesOn,
  siteOfRoot,
  surfaceName,
  webSearchTool,
  type Lane,
  type RequestBody,
  type SiteCatalog,
} from './bridgeseats.js'
import type { OutboxFile } from './bridgefiles.js'
import { defaultRequest, isHarnessDefault } from './harnessdefault.js'
import type { EventStep, Peer } from './run-types.js'

/** §14.11 a catalog document that is a program surface. */
export const isProgram = (catalog: Pick<SiteCatalog, 'kind'> | undefined): boolean => catalog?.kind === PROGRAM_KIND

/**
 * §14.11 the lane a request to this seat queues in: a program surface's own (`{ program: <surface>, parallel }`, its catalog `parallel`, 1 when absent or not
 * a whole number of at least 1), so up to `parallel` of its requests are open at once and PROGRAM_TOTAL across surfaces, never waiting on a web request
 * nor the reverse; a web site's is none (the one web slot). The ONE place that builds it: the page's and API's program seats (run.ts) and the video and
 * audio file ways (videojob.ts, audiojob.ts) all call it.
 */
export const laneOfSeat = (site: string, catalog: (Pick<SiteCatalog, 'kind'> & { parallel?: unknown }) | undefined): Lane | undefined => (isProgram(catalog) ? { program: site, parallel: parallelOf(catalog) } : undefined)

/**
 * §14.11 the route (mode id) of a program surface's one implicit mode, when its catalog document
 * publishes no `modes`: the seat names it as its `route`, and the request names no `mode`.
 */
export const PROGRAM_MODE = 'program' as const

type Mode = SiteCatalog['modes'][number]
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x) : [])
/** The program's own effort names (`efforts`) as an effort list (§14.7f maps the thinking level onto it); none when it lists none. */
const effortsOf = (c: Record<string, unknown>): Mode['effort'] => {
  const values = strings(c.efforts)
  return values.length ? { label: 'effort', kind: 'effort', values } : null
}

/**
 * A catalog document as bloomwinnow reads it. A site's is as published. §14.11 a program surface's:
 * with no `modes` (or an empty list) it is one implicit mode, PROGRAM_MODE, of the document's
 * `models`, `efforts`, `tools`, `takes` and `steps`; a mode of its own takes the document's
 * `models`, `efforts`, `tools` and `takes` where it has none (a program publishes `takes` at the top, §15.19 D). A program never acts, so no mode of it
 * requires acting (`actingSteps` is dropped).
 */
export function asCatalog(data: unknown, site: string): SiteCatalog | undefined {
  const c = readCatalog(data, site)
  return c ? heldCatalog(c, site) : undefined
}

export const HELD_SITES: Map<string, string> = new Map()

/** A catalog with its held mode lines: a held site's every mode refuses, in our words; any other catalog is returned as it is. */
export function heldCatalog(cat: SiteCatalog, site: string = cat.site): SiteCatalog {
  const why = HELD_SITES.get(site)
  if (!why || !Array.isArray(cat.modes)) return cat
  return { ...cat, modes: cat.modes.map((m) => ({ ...m, refusing: { kind: 'held', message: why } })) }
}

const PARALLEL_BASES: readonly string[] = ['measured', 'declared', 'structural']
function withParallelBasis<T extends SiteCatalog>(c: T): T {
  const { parallelBasis, parallelMeasuredAt } = c as { parallelBasis?: unknown; parallelMeasuredAt?: unknown }
  const basisOk = parallelBasis === undefined || (typeof parallelBasis === 'string' && PARALLEL_BASES.includes(parallelBasis))
  const atOk = parallelMeasuredAt === undefined || (typeof parallelMeasuredAt === 'string' && parallelMeasuredAt.length > 0 && Number.isFinite(Date.parse(parallelMeasuredAt)))
  if (basisOk && atOk) return c
  const { parallelBasis: _b, parallelMeasuredAt: _a, ...rest } = c as T & Record<string, unknown>
  return { ...rest, ...(basisOk && parallelBasis !== undefined ? { parallelBasis } : {}), ...(atOk && parallelMeasuredAt !== undefined ? { parallelMeasuredAt } : {}) } as unknown as T
}

function readCatalog(data: unknown, site: string): SiteCatalog | undefined {
  if (!data || typeof data !== 'object') return undefined
  const c = withParallelBasis(data as SiteCatalog & Record<string, unknown>)
  if (!isProgram(c)) return c
  const models = Array.isArray(c.models) ? c.models : []
  const tools = Array.isArray(c.tools) ? (c.tools as Mode['tools']) : []
  const effort = effortsOf(c)
  const own = Array.isArray(c.modes) ? c.modes.filter((m) => m && typeof m === 'object' && typeof m.id === 'string') : []
  const modes: Mode[] = own.length
    ? own.map((m) => ({ ...m, models: Array.isArray(m.models) ? m.models : models, effort: m.effort ?? effort, tools: Array.isArray(m.tools) ? m.tools : tools, ...(m.takes === undefined && c.takes !== undefined && programTakesOn() ? { takes: c.takes } : {}), actingSteps: undefined }))
    : [{ id: PROGRAM_MODE, label: surfaceName(site, c.label), implicit: true, models, effort, tools, ...(c.takes !== undefined ? { takes: c.takes } : {}), ...(c.steps !== undefined ? { steps: c.steps } : {}) }]
  return { ...c, site: typeof c.site === 'string' && c.site ? c.site : site, modes }
}

/**
 * A catalog read as asCatalog reads it, again and harmlessly: a program that publishes no `modes` (antigravity, codex, hermes: `modes: []`, `takes` once
 * at the top) gets its one implicit mode, which carries those `takes`; any other catalog is returned as it is. The seat lists of the video, frames
 * and audio asks read every catalog through this, so a catalog that reaches them in any shape is read the same (§15.20, §15.21).
 */
export const withModes = (cat: SiteCatalog): SiteCatalog => heldCatalog(isProgram(cat) && (!Array.isArray(cat.modes) || !cat.modes.length) ? (asCatalog(cat, cat.site) ?? cat) : cat)

/** §14.11 the line while PROGRAM_SEATS is off. */
export const programOffLine = (id: string, site: string, label?: unknown) =>
  `peer ${id}: ${surfaceName(site, label)} (${site}@bridge) is a program seat on your bridge, and program seats are not switched on yet`

export const NONE_TOOL = 'none'
export const READS_BY_PATH: ReadonlySet<string> = new Set(['claude-code', 'opencode', 'antigravity'])
const toolsOf = (catalog: SiteCatalog | undefined, route: string | undefined) => catalog?.modes.find((m) => m.id === (route ?? ''))?.tools ?? []
const isDefault = (t: object) => (t as { default?: unknown }).default === true
/** §14.11 a program's own default tools (catalog `default: true`): what it runs with when a request names none. */
export const programDefaultTools = (catalog: SiteCatalog | undefined, route: string | undefined): string[] => toolsOf(catalog, route).filter(isDefault).map((t) => t.label)
export const NO_TOOLS_AT_ALL: ReadonlySet<string> = new Set(['claude-code', 'opencode'])

export const noToolsSurface = (catalog: SiteCatalog | undefined, route: string | undefined): boolean => !!catalog && isProgram(catalog) && listsNone(catalog, route)
/** §15.28 A the words a surface is passed over in for such an ask. */
export const noToolsWhy = (catalog: SiteCatalog | undefined, site?: string): string => `${surfaceName(catalog?.site ?? site ?? '', catalog?.label)} cannot run with its tools off, which this ask names`

/** Whether the program's catalog lists the "no tools" word. */
export const listsNone = (catalog: SiteCatalog | undefined, route: string | undefined): boolean => toolsOf(catalog, route).some((t) => t.label === NONE_TOOL)

export const HELD_SURFACES: Set<string> = new Set()

export function programSeatProblem(seat: Pick<Peer, 'id' | 'root' | 'route' | 'tools' | 'links' | 'permissions'>, catalog: SiteCatalog | undefined, o: { on: boolean; alone?: boolean }): string | undefined {
  const site = siteOfRoot(seat.root)
  if (!site) return undefined
  if (!isProgram(catalog)) return seat.permissions !== undefined ? `peer ${seat.id}: a permission level is named only on a program seat (${site} is a web site)` : undefined
  if (!o.on) return programOffLine(seat.id, site, catalog?.label)
  const name = surfaceName(site, catalog?.label)
  if (HELD_SURFACES.has(site)) return `peer ${seat.id}: ${name} is held by your bridge until its next fix is in; pick another program or site for now`
  const levels = strings(catalog?.permissions)
  if (seat.permissions !== undefined && !levels.includes(seat.permissions))
    return `peer ${seat.id}: ${name}'s permission levels are ${levels.length ? levels.join(', ') : 'not published'}; "${seat.permissions}" is not one of them`
  if (seat.links) return `peer ${seat.id}: links come only from a web site seat (a web chat's answer); ${name} is a program`
  const mode = modeOf(catalog, seat.route ?? '')
  for (const label of seat.tools ?? []) if (!mode?.tools?.some((t) => t.label === label)) return `peer ${seat.id}: ${name}: "${label}" is not one of this program's tools`
  const tools = mode?.tools ?? []
  const none = listsNone(catalog, seat.route)
  if (!o.alone && !none) return `peer ${seat.id}: ${name} cannot grade or write a synthesis yet: your bridge does not yet offer a turn with no tools there (it will list "${NONE_TOOL}"); seat it alone, or wait`
  if (seat.tools && !seat.tools.length && !none) return `peer ${seat.id}: ${name} cannot yet run with every tool off (your bridge does not yet list "${NONE_TOOL}"); switch one on`
  const named = (seat.tools ?? []).filter((l) => l !== NONE_TOOL)
  if (catalog?.namedTools !== 'exact' && named.length && tools.some(isDefault) && !named.some((l) => l.startsWith('mcp:') || tools.some((t) => t.label === l && isDefault(t))))
    return `peer ${seat.id}: ${name} adds ${named.join(', ')} to its default tools (${tools.filter(isDefault).map((t) => t.label).join(', ')}) unless one of those, or an MCP server, is named too; switch one of them on, or keep its defaults`
  return undefined
}

/**
 * §14.11 a program seat's tools on one call: on respond the seat's own (and the program's web search
 * when the turn's grounding is on); on grade and synthesize none (`tools: []`), whatever the seat
 * carries. Nothing named means the program's own default (proposal §4).
 */
export function programToolsFor(step: EventStep, seat: Pick<Peer, 'route' | 'tools'>, catalog: SiteCatalog | undefined, grounding: boolean, o: { reads?: string; /** §15.28 A the ask names no tools at all: `none` on every step, whatever the seat names or grounding adds. */ none?: true } = {}): string[] {
  if (o.none) return [NONE_TOOL]
  const tools = toolsOf(catalog, seat.route)
  if (o.reads && READS_BY_PATH.has(o.reads)) {
    const base = step === 'respond' ? programToolsFor(step, seat, catalog, grounding) : []
    const defaults = tools.filter(isDefault).map((t) => t.label)
    if (step === 'respond' && !seat.tools && !base.length) return []
    const own = base.filter((l) => l !== NONE_TOOL)
    return own.length ? own : defaults
  }
  if (step !== 'respond') return [NONE_TOOL]
  const base = seat.tools ?? tools.filter((t) => (t as { default?: unknown }).default === true).map((t) => t.label)
  // A program's `does` is a phrase ("searches the live web"), not a site's kind: its search is the tool labelled "web search" (opencode: "web").
  const search = grounding ? (webSearchTool(catalog, seat.route ?? '') ?? tools.find((t) => /^web( search)?$/i.test(t.label))?.label) : undefined
  if (!seat.tools && (!search || base.includes(search))) return []
  const list = [...new Set([...base.filter((l) => l !== NONE_TOOL), ...(search ? [search] : [])])]
  return list.length ? list : [NONE_TOOL]
}

export function programModelOf(catalog: SiteCatalog | undefined, mode: string, seatModel: string | undefined): { model?: string } {
  const entry = modelEntryOf(modeOf(catalog, mode)?.models, seatModel)
  return typeof entry?.id === 'string' && entry.id ? { model: entry.id } : {}
}

export const asksConnectors = (step: EventStep, seat: Pick<Peer, 'tools'>, catalog: SiteCatalog | undefined, page: boolean): boolean =>
  page && step === 'respond' && !seat.tools && Array.isArray(catalog?.connectors) && catalog.connectors.some((c) => typeof c === 'string' && c.length > 0)

export const OWN_LEVELS: Readonly<Record<string, string>> = { 'claude-code': 'auto', codex: 'workspace-write' }

/** That level, where the program's catalog lists it; undefined: none is sent, the program's own. */
export const ownLevelOf = (site: string, catalog: Pick<SiteCatalog, 'permissions'> | undefined): string | undefined => {
  const level = Object.hasOwn(OWN_LEVELS, site) ? OWN_LEVELS[site] : undefined
  return level !== undefined && catalog?.permissions?.includes(level) ? level : undefined
}

/**
 * §14.11 a program seat's request body: as a web seat's that has no acting (respond with its tools,
 * grade and synthesize with none; the effort resolved by §14.7f over the program's efforts; files
 * as §14.9), plus `permissions` on every step when the seat names one, else on its own answer alone as ownLevelOf says. The model as
 * programModelOf decides it. Never `modelLabel`, `chat`, `acting`, `answerQuestions`,
 * `grantProceed`, `long`, `links` or `acceptSiteSearch`. The implicit mode is not named (`mode` absent).
 */
export function programBody(o: {
  site: string
  catalog: SiteCatalog | undefined
  mode: string
  step: EventStep
  seat: Pick<Peer, 'route' | 'tools' | 'permissions' | 'model'>
  effort?: string
  input: RequestBody['input']
  files?: OutboxFile[]
  grounding: boolean
  /** §15.19 D an ask's images ride on this request: its tools are never `none` where the program must read them. */
  images?: boolean
  /** §15.28 A the ask names `tools: "none"`: `none` on every step. */
  none?: true
  /** §14.11 "Connectors": a council seat's own call on a turn from our page. */
  page?: boolean
  /** §14.11 "The level when none is named": a seat's own answer, wherever the question came from (run.ts, and the video and audio asks that send a file to a program). */
  own?: boolean
}): RequestBody {
  const implicit = (modeOf(o.catalog, o.mode) as { implicit?: unknown } | undefined)?.implicit === true
  const tools = programToolsFor(o.step, o.seat, o.catalog, o.grounding, { ...(o.images && o.files?.length ? { reads: o.site } : {}), ...(o.none ? { none: true as const } : {}) })
  const none = tools.length === 1 && tools[0] === NONE_TOOL
  const level = o.seat.permissions ?? (o.own && o.step === 'respond' ? ownLevelOf(o.site, o.catalog) : undefined)
  const body: RequestBody = {
    site: o.site,
    ...(implicit ? {} : { mode: o.mode }),
    tools,
    ...programModelOf(o.catalog, o.mode, o.seat.model),
    ...(o.effort ? { effort: o.effort } : {}),
    input: o.input,
    step: o.step,
    deadline_ms: null,
    ...(o.files?.length ? { [REQUEST_FILES]: o.files } : {}),
    ...(level !== undefined && !none ? { permissions: level } : {}),
    ...(!none && asksConnectors(o.step, o.seat, o.catalog, o.page === true) ? { connectors: true as const } : {}),
  }
  // §15.18 a seat on the program's own default: the request as defaultRequest says (no model, effort or level).
  return isHarnessDefault(o.seat.model) ? defaultRequest(body) : body
}

export { surfaceOf, surfaceProblem } from './bridgeseats.js'
