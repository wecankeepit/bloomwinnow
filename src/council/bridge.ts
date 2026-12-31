import type { ModelEntry, Root } from './catalog'
import { NO_MACHINE, driverLine, localUntil, type DriverDown, type SurfaceState } from './bridge-view'
import { suggestModel, type Stop } from '../../functions/src/pick'

export interface BridgeModel {
  label: string
  /** Submenus opened first ("More models"). */
  path?: string[]
  /** The model the site says the label stands for, where it says so. */
  names?: string | null
  /** From onebrowser's table, never a guess; null when there is no row. */
  openrouter?: string | null
  openrouterApprox?: unknown
  /** 'locked': shown by the site, not available on the plan. */
  state?: 'locked' | null
  /** §14.2: on a locked model, the site's own words (a plan name or a cap, at most 80 characters). */
  lockedWhy?: string | null
  /**
   * §14.11b (proposal §12) on a program surface: the model's own effort levels, a subset of the
   * surface's `efforts`; where present, the only ones offered or sent with it (seatEfforts).
   */
  efforts?: unknown
}

/** §14.2: how much one call was measured to carry, counted as input.chars and reply.chars are. */
export interface BridgeLimits {
  inputChars?: number | null
  replyChars?: number | null
}
export type ToolDoes = 'search' | 'image' | 'video' | 'audio' | 'canvas' | 'file' | 'research' | 'browser' | 'connector' | 'other'
export interface BridgeTool {
  label: string
  kind?: string
  long?: boolean
  does?: ToolDoes | string | null
  on?: boolean | null
  takesLong?: boolean
  /** §14.7 an image tool's own `images` (gemini's Create image), read before the mode's (imagesOf). */
  images?: ('temporary' | 'ordinary')[] | null
}
export interface BridgeMode {
  id: string
  label: string
  /** Set when the mode lives at its own address (claude.ai/code). */
  address?: string | null
  models: BridgeModel[]
  /** True when the mode is a harness that outlasts one call (Codex, Task, Code): not offered yet (§14.2a). */
  long?: boolean
  /**
   * §14.7c (contract 1.3.26-draft §5.4) the council steps the mode takes, where fewer than all
   * three (["respond"]). Absent or not a list: respond, grade and synthesize. Read by stepsOf.
   */
  steps?: unknown
  /**
   * §14.7c (contract 1.3.31-draft §5.4, 78bc00c) the council steps on which the mode requires
   * acting: gemini.google.com `task` carries all three. Absent or not a list: none. Read by actingStepsOf.
   */
  actingSteps?: unknown
  /**
   * values: the control's named values, sent exactly as written; [] when its stops have no names
   * (left as found). kind: 'effort' (absent reads so) or 'ladder' (one list mixing model and level,
   * "GPT-6 Luna High"; never pre-filled, §14.7a). models: the model labels the list applies to
   * (absent: every model; a ladder without it, only "Default"). label: the control's name ("Power").
   */
  effort?: { label?: string; kind?: string; values?: string[]; models?: string[] | null; positions?: number | null; notes?: Record<string, string> | null } | null
  tools?: BridgeTool[]
  /**
   * §14.7: false where the mode does not exist once the temporary chat is on (chatgpt.com
   * `work`, the `long` modes): such a seat cannot grade for itself (§14.7c). Absent: temporary.
   */
  temporary?: boolean
  temporaryPicker?: unknown
  makes?: string[] | null
  /**
   * §14.7 (856af31): the kinds of chat a picture this mode makes can be brought back from (by the
   * site's "Copy image"). Absent, empty or not an array: from none.
   */
  images?: ('temporary' | 'ordinary')[] | null
  takes?: unknown
  /** §14.7d: whether the site shows what an acting tool did (false everywhere at first). */
  actionsShown?: boolean | null
  /** §14.2: the site's web search cannot be turned off in this mode (gemini.google.com's Chat); still offered. */
  searchAlwaysOn?: boolean
  /** §14.2: the mode's own limits, which win over the site's. */
  limits?: BridgeLimits | null
  /** §14.2; `unless` (§14.7d, only "acting"): refused for every request that does not carry acting (read by refusingUnless). */
  refusing?: { kind?: string; message?: string; unless?: string | null } | null
}
export interface BridgeCatalog {
  site: string
  kind?: string | null
  /** §14.11b a program surface's own name for itself ("Codex"), preferred over this build's (programName). */
  label?: string | null
  /** The lab whose plan the surface draws on (siteProvider). */
  provider?: string | null
  /** §14.11b a program's permission levels, least to most, as the program names them (permissionsOf). */
  permissions?: unknown
  /** §14.11b how many turns this surface may run at once (parallelOf). */
  parallel?: unknown
  /** §14.11b a program's effort levels, named as it names them; a mode with no `effort` of its own takes them. */
  efforts?: unknown
  /** §14.11 a program's models, for a mode with none of its own, or its one implicit mode (PROGRAM_MODE) when it publishes no `modes`. */
  models?: BridgeMode['models']
  /** §14.11b a program's switchable tools, with `does`; a mode with no `tools` of its own takes them. */
  tools?: BridgeTool[] | null
  levels?: unknown
  readAt?: unknown
  plan?: string | null
  /** §14.2: false when the last reading did not find the controls a turn needs, or the site was signed out. */
  drivable?: boolean
  /** §14.2: the site's limits; a mode's own win. Absent: unmeasured. */
  limits?: BridgeLimits | null
  /** §14.7c the site's temporary chat control, by its label (synthesizeChat); absent or null: none, or cannot tell. */
  temporaryChat?: { label?: string } | null
  modes: BridgeMode[]
}

/** The bridge as the selector sees it. */
export interface BridgeView {
  catalogs: BridgeCatalog[]
  /** paired: this account has a bridge (from the keys screen's state); online: heartbeat under 90 s. */
  paired: boolean
  online: boolean
  lastSeen?: number
  /** Sites that cannot be driven right now (§14.2): their rows stay, gray. */
  notDrivable?: string[]
  /** Sites and programs only offline machines publish (§14.12): their rows stay, gray, and a seat there is not sent. */
  noMachine?: string[]
  taking?: boolean
  budget?: { used: number; limit: number; left: number }
  /** §14.8: the driver is down (the heartbeat's `driver.ok === false`); absent: nothing changes. */
  driver?: DriverDown
  /** §14.11b per program surface, from the heartbeat's `surfaces` (surfacesOf): its own driver and its plan's allowance. */
  surfaces?: Record<string, SurfaceState>
}

const EMPTY: BridgeView = { catalogs: [], paired: false, online: false }
/** The view as given; `view` is it with program surfaces dropped while PROGRAM_SEATS is off (§14.11b). */
let given: BridgeView = EMPTY
let view: BridgeView = EMPTY
let version = 0
const listeners = new Set<() => void>()

/** Replace the bridge view (useBridge → App). Roots built from the old catalogs are dropped. */
export function setBridgeView(next: BridgeView) {
  given = next
  view = shownView(next)
  roots.clear()
  version++
  for (const l of listeners) l()
}


export const PROGRAM_SEATS = true
let programSeatsOn: boolean = PROGRAM_SEATS
/** Whether program seats are shown: PROGRAM_SEATS, unless a test has set it (setProgramSeats). */
export const programSeats = () => programSeatsOn
/** For tests only: render as if PROGRAM_SEATS were `on` (the view is rebuilt from what was given); no argument restores the constant. */
export function setProgramSeats(on: boolean = PROGRAM_SEATS) {
  programSeatsOn = on
  setBridgeView(given)
}

/** This build's names for the programs of the agreed proposal (§2); a catalog's own `label` wins. */
export const PROGRAM_NAME: Record<string, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  hermes: 'Hermes Agent',
  antigravity: 'Antigravity',
}

/** A catalog document for a program: `kind: "program"`, or (no `kind: "site"`) an agreed program's id, or an id with no dot. */
const programDoc = (c: Pick<BridgeCatalog, 'site' | 'kind'>) => c.kind === 'program' || (c.kind !== 'site' && (c.site in PROGRAM_NAME || !c.site.includes('.')))

/**
 * A program surface (§14.11b): its catalog says `kind: "program"`, or its id is one of the agreed
 * programs', or it has no dot (every web site's id is a host name; no program's is). Read from the
 * catalogs as given, so it holds while the switch hides them.
 */
export function isProgramSurface(site: string | undefined): boolean {
  if (!site) return false
  return programDoc(given.catalogs.find((c) => c.site === site) ?? { site })
}
/** While the switch is off, a program surface is not listed anywhere (the keys screen's sites read included). */
export const hiddenSurface = (site: string, kind?: string | null) => !programSeatsOn && programDoc({ site, kind })
/** A `<surface>@bridge` root on a program surface. */
export const isProgramRoot = (id?: string) => isBridgeRoot(id) && isProgramSurface(siteOf(id))
/** A `<site>@bridge` root on a web site (not a program). */
export const isSiteRoot = (id?: string) => isBridgeRoot(id) && !isProgramSurface(siteOf(id))

/** The program's name: its catalog's `label` when it gives one, else this build's, else the id. */
export function programName(site: string): string {
  const label = given.catalogs.find((c) => c.site === site)?.label
  return (typeof label === 'string' && label.trim() ? label.trim().slice(0, 60) : undefined) ?? PROGRAM_NAME[site] ?? site
}

export const YOUR_PLAN = 'your plan'
/** "Codex · your plan": a program surface's name as shown, read as the web rows read ("ChatGPT · Work"). */
export const programTitle = (site: string) => `${programName(site)} · ${YOUR_PLAN}`

const strings = (x: unknown): string[] => (Array.isArray(x) ? [...new Set(x.filter((v): v is string => typeof v === 'string' && v.trim() !== '').map((v) => v.trim()))] : [])

/** §14.11b the program's permission levels, least to most, as written; [] when the catalog lists none. */
export const permissionsOf = (cat: Pick<BridgeCatalog, 'permissions'> | undefined): string[] => strings(cat?.permissions).slice(0, 20)
/** The permission levels a seat's surface lists ([] for any seat not on a program surface, or while its catalog is not shown). */
export const seatPermissions = (rootId: string | undefined): string[] => (isProgramRoot(rootId) ? permissionsOf(catalogOf(siteOf(rootId))) : [])
/** §14.11b how many turns the surface may run at once; undefined when not given. */
export const parallelOf = (cat: Pick<BridgeCatalog, 'parallel'> | undefined): number | undefined =>
  typeof cat?.parallel === 'number' && Number.isFinite(cat.parallel) && cat.parallel >= 1 ? Math.floor(cat.parallel) : undefined

/** The full view's word for a program seat's permissions when none is chosen and none is sent. */
export const PROGRAM_DEFAULT_PERMISSIONS = "the program's default"
/** §14.11 the level the server sends for a seat of our page that names none, where the catalog lists it (functions/src/programseats.ts `OWN_LEVELS`, pinned). */
export const OWN_LEVELS: Readonly<Record<string, string>> = { 'claude-code': 'auto', codex: 'workspace-write' }
/** The first choice of the Permissions select: what the seat's answer runs at when nothing is chosen. */
export const defaultPermissionsLabel = (rootId: string | undefined): string => {
  const site = siteOf(rootId)
  const level = site && Object.hasOwn(OWN_LEVELS, site) ? OWN_LEVELS[site] : undefined
  return level && seatPermissions(rootId).includes(level) ? `default: ${level}` : PROGRAM_DEFAULT_PERMISSIONS
}
/** Said on a program seat in place of BRIDGE_TIME: it runs as its own program, not in the one browser. */
export const programTimeText = (site: string | undefined) => {
  const n = parallelOf(catalogOf(site))
  return `run by ${site ? programName(site) : 'the program'} on your bridge${n ? `, up to ${n} turn${n === 1 ? '' : 's'} at once` : ''}`
}

/** §14.11 the route of a program's one implicit mode when its document publishes no `modes` (the server's PROGRAM_MODE, programseats.ts). */
export const PROGRAM_MODE = 'program'
/** The modes programCatalog built (a page-side mark, never stored or sent): read by isProgramMode. */
const programModes = new WeakSet<object>()
/** §14.11b a mode of a program surface, as the current view holds it. */
export const isProgramMode = (mode: object | undefined | null): boolean => !!mode && programModes.has(mode)

/**
 * A program catalog as the page reads it: a mode with no `tools` of its own takes the surface's,
 * and one with no `effort` takes the surface's `efforts` as a plain effort list. Nothing else
 * changes; each mode is marked as a program's (isProgramMode).
 */
function programCatalog(c: BridgeCatalog): BridgeCatalog {
  const tools = Array.isArray(c.tools) ? c.tools : undefined
  const efforts = strings(c.efforts)
  const models = Array.isArray(c.models) ? c.models : undefined
  const own = Array.isArray(c.modes) ? c.modes.filter((m) => m && typeof m === 'object' && typeof m.id === 'string') : []
  // As the server's asCatalog: no modes of its own is one implicit mode of the document's models.
  const modes = own.length ? own : [{ id: PROGRAM_MODE, label: programName(c.site), models: models ?? [] } as unknown as BridgeMode]
  return {
    ...c,
    modes: modes.map((m) => {
      const read: BridgeMode = {
        ...m,
        ...(!Array.isArray(m.models) && models ? { models } : {}),
        ...(!Array.isArray(m.tools) && tools ? { tools } : {}),
        ...(!m.effort && efforts.length ? { effort: { label: 'Effort', values: efforts } } : {}),
      }
      programModes.add(read)
      return read
    }),
  }
}

/** The view with program surfaces dropped while the switch is off, read as programCatalog while it is on. */
function shownView(v: BridgeView): BridgeView {
  const { surfaces, ...rest } = v
  if (!programSeatsOn) return { ...rest, catalogs: v.catalogs.filter((c) => !programDoc(c)) }
  return { ...rest, catalogs: v.catalogs.map((c) => (programDoc(c) ? programCatalog(c) : c)), ...(surfaces ? { surfaces } : {}) }
}

export type { SurfaceState }

/** "no machine that can use this is on right now", for a site or program only offline machines publish; else undefined. */
export const noMachineLine = (site: string | undefined): string | undefined => (site && view.noMachine?.includes(site) ? NO_MACHINE : undefined)

/** "Codex · your plan is not available on your bridge: not signed in"; undefined while its driver is not down. */
export function surfaceDownLine(site: string | undefined): string | undefined {
  const d = site ? view.surfaces?.[site]?.driver : undefined
  if (!d || !site) return undefined
  return `${programTitle(site)} is not available on your bridge${d.why ? `: ${d.why}` : ''}`
}
/**
 * "Codex · your plan: its allowance is used up (until 18:00)"; undefined while it is not out, or
 * once the reset time it stated has passed.
 */
export function allowanceLine(site: string | undefined, now = Date.now()): string | undefined {
  const a = site ? view.surfaces?.[site]?.allowance : undefined
  if (!a?.out || !site || (a.until != null && a.until <= now)) return undefined
  if (a.note) return `${programTitle(site)}: ${a.note}${a.until != null ? ` (until ${localUntil(a.until, now)})` : ''}`
  return `${programTitle(site)}: its allowance is used up (${a.until != null ? `until ${localUntil(a.until, now)}` : 'for now'})`
}
export function planNote(site: string | undefined): string | undefined {
  const a = site ? view.surfaces?.[site]?.allowance : undefined
  return a && !a.out && a.note && site ? `${programTitle(site)}: ${a.note}` : undefined
}
export const bridgeView = () => view
export const bridgeVersion = () => version
export const subscribeBridge = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** "ChatGPT", "Gemini", "Claude"; the host itself for a site this build does not name. */
const SITE_NAME: Record<string, string> = { 'chatgpt.com': 'ChatGPT', 'gemini.google.com': 'Gemini', 'claude.ai': 'Claude' }
export const siteName = (site: string) => SITE_NAME[site] ?? (isProgramSurface(site) ? programName(site) : site)

/**
 * A mode's name as shown beside its site: the catalog's label, except where it only repeats the
 * site's name (claude.ai's "Claude" mode reads "Claude · Claude"), then its id ("Claude · Chat").
 */
export function modeName(site: string, mode: Pick<BridgeMode, 'id' | 'label'> | undefined, fallback = '?'): string {
  if (!mode) return fallback
  const label = typeof mode.label === 'string' ? mode.label.trim() : ''
  const same = !label || label.toLowerCase() === siteName(site).toLowerCase() || label.toLowerCase() === site.toLowerCase()
  return same ? mode.id.charAt(0).toUpperCase() + mode.id.slice(1) : label
}

export function surfaceModeName(site: string, mode: Pick<BridgeMode, 'id' | 'label'> | undefined, fallback = '?'): string {
  if (isProgramSurface(site)) return (catalogOf(site)?.modes.length ?? 1) <= 1 ? programTitle(site) : `${programName(site)} · ${modeName(site, mode, fallback)} · ${YOUR_PLAN}`
  return `${siteName(site)} · ${modeName(site, mode, fallback)}`
}

export const BRIDGE_ROOT = /^(.+)@bridge$/
export const bridgeRootId = (site: string) => `${site}@bridge`
/** startTurn's refusal (run.ts), said on every bridge row of the secretary's harness picker. */
export const SECRETARY_NOT_BRIDGE = 'a bridge seat cannot be the secretary (it answers one message at a time)'
export const isBridgeRoot = (id?: string) => !!id && BRIDGE_ROOT.test(id)
export const siteOf = (rootId?: string) => (rootId ? BRIDGE_ROOT.exec(rootId)?.[1] : undefined)

export const catalogOf = (site?: string) => view.catalogs.find((c) => c.site === site)
export const modeOf = (rootId?: string, modeId?: string) => catalogOf(siteOf(rootId))?.modes.find((m) => m.id === modeId)

/**
 * A site's provider, as the server's providerOf reads it (functions/src/subseats.ts): the catalog's
 * own `provider` field, else the one vendor prefix every model's OpenRouter id shares. The lab a
 * subscription seat brings to the judging panel. Undefined when neither says.
 */
export function siteProvider(site: string | undefined): string | undefined {
  const cat = catalogOf(site)
  if (!cat) return undefined
  const said = (cat as unknown as Record<string, unknown>).provider
  if (typeof said === 'string' && said) return said.toLowerCase()
  const vendors = new Set(
    cat.modes
      .flatMap((m) => (Array.isArray(m.models) ? m.models : []))
      .map((x) => (typeof x.openrouter === 'string' && x.openrouter.includes('/') ? x.openrouter.split('/')[0]!.toLowerCase() : undefined))
      .filter((x): x is string => !!x),
  )
  return vendors.size === 1 ? [...vendors][0] : undefined
}

/** The seat's model id for a catalog entry (§14.2a). */
export const bridgeModelId = (m: BridgeModel) => m.openrouter || `label:${m.label}`

export function bridgeDefaultModel(rootId: string | undefined, modeId: string | undefined, catalog: ModelEntry[], stop: Stop): string | undefined {
  const mode = modeOf(rootId, modeId)
  if (!mode) return undefined
  const open = (Array.isArray(mode.models) ? mode.models : []).filter((m) => m && typeof m.label === 'string' && m.state !== 'locked')
  const byId = new Map(catalog.map((x) => [x.id, x]))
  const known = open.flatMap((m) => (m.openrouter && byId.has(m.openrouter) ? [byId.get(m.openrouter)!] : []))
  const best = suggestModel(known, stop, [])
  if (best) return best.id
  return open[0] ? bridgeModelId(open[0]) : undefined
}

/** Time, said on the seat (§14 brief): one message in a new temporary chat. */
export const BRIDGE_TIME = 'about 1 to 3 minutes per call, one at a time'
/** §14.5: a mode at its own address (claude.ai's Code) is a coding seat, not run yet. */
export const CODING_NOT_BUILT = 'coding seats are not built yet'
/** §14.2a: a mode marked `long` (a harness that outlasts one call) is not offered until start-and-check is built. */
export const LONG_NOT_BUILT = 'long-running modes are not built yet'
/**
 * §14.7d `refusing.unless`: "acting" when the mode is refused for every request that does not
 * carry `acting: true` (claude.ai's Chat while a connector is on). Read by openWhereActing.
 */
export const refusingUnless = (mode: Pick<BridgeMode, 'refusing'> | undefined): 'acting' | undefined =>
  mode?.refusing && typeof mode.refusing === 'object' && mode.refusing.unless === 'acting' ? 'acting' : undefined

/**
 * §14.7d (the backend's forPageTurn) a mode refused only for requests that do not act, and that acts on every council step: open here, since
 * every request of a page turn to it acts.
 */
export const openWhereActing = (mode: Pick<BridgeMode, 'refusing' | 'actingSteps'> | undefined): boolean =>
  refusingUnless(mode) === 'acting' && ACTING_EVERY_STEP && ACTING_LATER_TURNS && actingStepsOf(mode).length === COUNCIL_STEPS.length

export const REFUSING = 'the bridge is refusing this mode right now'
const refusingText = (r: BridgeMode['refusing']) => {
  if (!r || typeof r !== 'object') return undefined
  const m = typeof r.message === 'string' ? r.message.replace(/\s+/g, ' ').trim().slice(0, 300) : ''
  return m || REFUSING
}
export const modeRefusal = (mode: Pick<BridgeMode, 'address' | 'long' | 'refusing' | 'actingSteps'> | undefined) =>
  mode?.address ? CODING_NOT_BUILT : mode?.long ? LONG_NOT_BUILT : openWhereActing(mode) ? undefined : refusingText(mode?.refusing)
/** §14.2: said on a mode marked searchAlwaysOn (offered; the backend sends acceptSiteSearch). */
export const SEARCH_ALWAYS_ON = "this site's web search cannot be turned off"

const count = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? Math.floor(x) : undefined)
/** A mode's limits: each of the mode's own wins over the site's; undefined when neither is measured. */
export function limitsOf(cat: Pick<BridgeCatalog, 'limits'> | undefined, mode: Pick<BridgeMode, 'limits'> | undefined): { inputChars?: number; replyChars?: number } | undefined {
  const inputChars = count(mode?.limits?.inputChars) ?? count(cat?.limits?.inputChars)
  const replyChars = count(mode?.limits?.replyChars) ?? count(cat?.limits?.replyChars)
  if (inputChars == null && replyChars == null) return undefined
  return { ...(inputChars != null ? { inputChars } : {}), ...(replyChars != null ? { replyChars } : {}) }
}
/** "measured up to 60,000 characters in, 40,000 out"; undefined when unmeasured. */
export function limitsText(l: ReturnType<typeof limitsOf>): string | undefined {
  if (!l) return undefined
  const n = (x: number) => x.toLocaleString('en-US')
  if (l.inputChars != null && l.replyChars != null) return `measured up to ${n(l.inputChars)} characters in, ${n(l.replyChars)} out`
  if (l.inputChars != null) return `measured up to ${n(l.inputChars)} characters in`
  return `measured up to ${n(l.replyChars!)} characters out`
}
/** A locked model's reason, the site's words as written (trimmed to 80 characters). */
export const lockedWhyText = (m: Pick<BridgeModel, 'lockedWhy'>) => (typeof m.lockedWhy === 'string' && m.lockedWhy.trim() ? m.lockedWhy.trim().slice(0, 80) : undefined)

/** A mode's named effort values, exactly as the catalog writes them, whatever the control's kind. */
export const effortValues = (mode: Pick<BridgeMode, 'effort'> | undefined): string[] =>
  Array.isArray(mode?.effort?.values) ? mode!.effort!.values!.filter((v): v is string => typeof v === 'string' && v !== '') : []

/** §14.7a: a ladder ("Power": stops naming a model and an effort) or a plain effort list (absent `kind`). */
export const isLadder = (mode: Pick<BridgeMode, 'effort'> | undefined) => mode?.effort?.kind === 'ladder'

/** The control's own name from the catalog ("Power", "Thinking effort"); "Effort" where it gives none. */
export const effortLabel = (mode: Pick<BridgeMode, 'effort'> | undefined) =>
  (typeof mode?.effort?.label === 'string' && mode.effort.label.trim()) || 'Effort'

/** A ladder seat with no stop chosen is not ready: the chip asks for one ("choose a power stop"). */
export const chooseStopText = (mode: Pick<BridgeMode, 'effort'> | undefined) => `choose a ${effortLabel(mode).toLowerCase()} stop`

/** The label of the mode's model a seat names (its OpenRouter id or `label:<label>`). */
const modelLabelOf = (mode: Partial<Pick<BridgeMode, 'models'>>, model: string | undefined) =>
  model ? (mode.models ?? []).find((m) => bridgeModelId(m) === model)?.label ?? (model.startsWith('label:') ? model.slice(6) : undefined) : undefined

/**
 * §14.7a: the effort values offered with this model of the mode: the list only with the models
 * `effort.models` names; until that field arrives a ladder only with the model labelled "Default";
 * a plain list with every model. [] with any other model (no control, none sent). §14.11b on a
 * program, a model that lists its own `efforts` (proposal §12) gets exactly those, in its order.
 */
export function seatEfforts(mode: (Pick<BridgeMode, 'effort'> & Partial<Pick<BridgeMode, 'models'>>) | undefined, model: string | undefined): string[] {
  const own = programModelEfforts(mode, model)
  if (own) return own
  const values = effortValues(mode)
  if (!values.length || !mode) return []
  const named = Array.isArray(mode.effort?.models) ? mode.effort!.models!.filter((x) => typeof x === 'string') : undefined
  if (!named && !isLadder(mode)) return values
  const label = modelLabelOf(mode, model)
  return label !== undefined && (named ?? ['Default']).includes(label) ? values : []
}

/** §14.11b a program model's own effort list (a subset of the surface's), when the catalog gives it one; else undefined. */
function programModelEfforts(mode: Partial<Pick<BridgeMode, 'models'>> | undefined, model: string | undefined): string[] | undefined {
  if (!model || !isProgramMode(mode)) return undefined
  const m = (mode!.models ?? []).find((x) => x && bridgeModelId(x) === model)
  return m && Array.isArray(m.efforts) ? strings(m.efforts) : undefined
}

/**
 * §14.7a: the effort a seat carries when the user has not picked one: the middle named value
 * (index floor(n / 2): Medium of Instant, Medium, High). Undefined where the mode names none,
 * for a ladder (never pre-filled), and, given a model, where the list does not apply to it.
 */
export const defaultEffort = (mode: (Pick<BridgeMode, 'effort'> & Partial<Pick<BridgeMode, 'models'>>) | undefined, model?: string): string | undefined => {
  if (isLadder(mode)) return undefined
  const v = model === undefined ? effortValues(mode) : seatEfforts(mode, model)
  return v.length ? v[Math.floor(v.length / 2)] : undefined
}

/** §14.7a: a seat whose mode and model offer a ladder and no stop of it is chosen: not ready to send. */
export function needsStop(p: { root?: string; route?: string; model?: string; effort?: string }): boolean {
  if (!isBridgeRoot(p.root)) return false
  const mode = modeOf(p.root, p.route)
  if (!isLadder(mode)) return false
  const values = seatEfforts(mode, p.model)
  return values.length > 0 && !(p.effort && values.includes(p.effort))
}

const roots = new Map<string, Root>()

/** A `<site>@bridge` root from the current catalog: one route per mode, text only. */
export function bridgeRoot(id: string): Root | undefined {
  const site = siteOf(id)
  const cat = catalogOf(site)
  if (!site || !cat) return undefined
  let root = roots.get(id)
  if (!root) {
    root = {
      id,
      harness: 'bridge',
      host: site,
      artifacts: false,
      routes: cat.modes.map((m) => ({
        id: m.id,
        host: site,
        filter: 'all' as const,
        mode: m.id,
        bridge: true as const,
        models: m.models.map(bridgeModelId),
      })),
      note: isProgramSurface(site)
        ? `your ${cat.plan ? `${cat.plan} ` : ''}${siteName(site)} plan, ${programTimeText(site)}`
        : `your ${cat.plan ? `${cat.plan} ` : ''}${siteName(site)} subscription, through your bridge: ${BRIDGE_TIME}`,
    }
    roots.set(id, root)
  }
  return root
}

/** What a bridge row carries beyond ModelEntry. */
export interface BridgeFields {
  bridgeLabel: string
  bridgeNames?: string
  bridgeLocked?: boolean
  /** The site's words for why it is locked. */
  bridgeLockedWhy?: string
  /** Why the ranking cannot place this model, in one sentence (absent: it can). */
  bridgeUnranked?: string
  bridgeRankedAs?: string
}

/** The mark on a model the ranking cannot place. */
export const NOT_RANKED = 'not ranked'
/**
 * Why the ranking cannot place a bridge model, in one sentence, or undefined when it can: as
 * bridgeDefaultModel ranks, a model is placed only by an OpenRouter id our catalog holds with a score.
 */
export function unrankedWhy(m: Pick<BridgeModel, 'openrouter'>, known: ModelEntry | undefined): string | undefined {
  if (!m.openrouter) return "the site's catalog names no OpenRouter model for it, so the ranking cannot place it"
  if (!known) return `our catalog does not hold ${m.openrouter}, so the ranking cannot place it`
  if (known.iq == null) return `${m.openrouter} has no Artificial Analysis score yet, so the ranking cannot place it`
  return undefined
}

/**
 * A mode's models as picker rows, in the catalog's order: our catalog's row for an OpenRouter
 * id (for its IQ, shown, never used to reorder), else a stub, with the site's label kept.
 */
export function bridgeModelEntries(rootId: string | undefined, modeId: string | undefined, catalog: ModelEntry[]): (ModelEntry & BridgeFields)[] {
  const mode = modeOf(rootId, modeId)
  if (!mode) return []
  return mode.models.map((m) => {
    const id = bridgeModelId(m)
    const known = m.openrouter ? catalog.find((x) => x.id === m.openrouter) : undefined
    const base: ModelEntry = known ?? { id, vendor: m.openrouter?.split('/')[0] ?? siteName(siteOf(rootId)!).toLowerCase(), name: m.label, price: 0, free: false, tools: false }
    return {
      ...base,
      id,
      bridgeLabel: m.label,
      ...(m.names ? { bridgeNames: m.names } : {}),
      ...(m.state === 'locked' ? { bridgeLocked: true, ...(lockedWhyText(m) ? { bridgeLockedWhy: lockedWhyText(m) } : {}) } : {}),
      ...(unrankedWhy(m, known) ? { bridgeUnranked: unrankedWhy(m, known) } : known && m.openrouterApprox ? { bridgeRankedAs: known.name } : {}),
    }
  })
}

/** The rows the harness picker offers (§14.2a): one per site and mode, from the catalogs. */
export function bridgeModes(): { site: string; mode: BridgeMode; plan?: string | null }[] {
  return view.catalogs.flatMap((c) => c.modes.map((mode) => ({ site: c.site, mode, plan: c.plan })))
}

/** "about 6 minutes": bridge calls run one at a time, about 2 minutes each (answer and grade per seat, one more if it writes). */
export function bridgeEstimate(seats: number): { calls: number; minutes: number } | undefined {
  if (!seats) return undefined
  const calls = seats * 2
  return { calls, minutes: calls * 2 }
}

// ---- §14.7: tools on a seat, and modes with no temporary chat ----

/** The tools a seat may switch on: search, and the ones that make something. */
export const OFFERED_DOES: readonly string[] = ['search', 'image', 'video', 'audio', 'canvas', 'file']
/** §14.7: the tools that make something; a seat with one on brings files back (its root's `artifacts`). */
export const MAKING_DOES: readonly string[] = ['image', 'video', 'audio', 'canvas', 'file']
export const LONG_TOOL = 'long-running tools are not built yet'
/** §14.7d acting tools are never switched here: a seat's answer runs with them as a new chat at the site starts. */
export const ACTING_TOOL = 'not switched here: the answer runs with it as a new chat at the site starts'
/** §14.7 (dd553fc): a tool whose `does` is `other`, or that has none yet, is not offered (runTurn refuses it too). */
export const UNCLASSIFIED_TOOL = 'this tool is not classified yet'

const MCP_TOOL = /^mcp:(.+)$/
/** A tool's label as shown: "MCP server github" for `mcp:github`; any other label as written. What is sent is always the label. */
export const toolShown = (label: string) => {
  const m = MCP_TOOL.exec(label)
  return m ? `MCP server ${m[1]!.trim()}` : label
}
export function programToolHint(t: Pick<ToolChoice, 'label' | 'does'>): string {
  if (MCP_TOOL.test(t.label)) return "an MCP server set up on your bridge; the program holds it on this seat's answer, at the permissions chosen"
  if (t.does === 'search') return "searches while this seat answers, whatever the turn's web search"
  return "the program may use it on this seat's answer, at the permissions chosen"
}

export interface ToolChoice {
  label: string
  does?: string
  /** Why it cannot be switched on; absent when it can. */
  why?: string
}

/**
 * A mode's tools as switches (§14.7), in the catalog's order, labels verbatim. Offered: `does`
 * search, image, video, audio or canvas, and (§14.10) a research tool the catalog marks
 * `takesLong`. Gray, with why: acting tools (browser, connector); any other research tool and
 * anything `long`; `other` or no `does` yet (not classified). §14.11b a program's mode offers
 * every tool it lists, whatever its `does` (proposal §11 point 5, §12).
 */
export function toolChoices(mode: Pick<BridgeMode, 'tools'> | undefined): ToolChoice[] {
  const seen = new Set<string>()
  const out: ToolChoice[] = []
  // §14.11b on a program every tool its catalog lists may be switched on, `mcp:` servers included, whatever its `does`.
  const program = isProgramMode(mode)
  for (const t of Array.isArray(mode?.tools) ? mode!.tools! : []) {
    if (!t || typeof t.label !== 'string' || !t.label || seen.has(t.label)) continue
    if (program && t.label === 'none') continue
    seen.add(t.label)
    const does = typeof t.does === 'string' && t.does ? t.does : undefined
    const why = program
      ? undefined
      : does === 'browser' || does === 'connector'
        ? ACTING_TOOL
        : longTaken(t)
          ? undefined
          : does === 'research' || t.long
            ? LONG_TOOL
            : does && OFFERED_DOES.includes(does)
              ? undefined
              : UNCLASSIFIED_TOOL
    out.push({ label: t.label, ...(does ? { does } : {}), ...(why ? { why } : {}) })
  }
  return out
}

/** The labels a seat may keep on: those its mode offers now. */
export const offeredTools = (mode: Pick<BridgeMode, 'tools'> | undefined) => toolChoices(mode).filter((t) => !t.why).map((t) => t.label)

// ---- §14.10: a research seat (a long run, started and checked) ----

export const longTaken = (t: Pick<BridgeTool, 'does' | 'takesLong'> | null | undefined): boolean => t?.does === 'research' && t?.takesLong === true

/** §14.10: a mode's research tools that take a long run, labels verbatim. */
export const researchTools = (mode: Pick<BridgeMode, 'tools'> | undefined): string[] =>
  // §14.11 a program seat has no research run.
  isProgramMode(mode)
    ? []
    : toolChoices(mode)
    .filter((c) => !c.why && (mode?.tools ?? []).some((t) => t?.label === c.label && longTaken(t)))
    .map((c) => c.label)

/** §14.10: a bridge seat with a research tool on: it starts a long run on its answer. */
export function isResearchSeat(p: { root?: string; route?: string; tools?: string[] }): boolean {
  if (!isBridgeRoot(p.root) || !p.tools?.length) return false
  const r = researchTools(modeOf(p.root, p.route))
  return p.tools.some((t) => r.includes(t))
}

/**
 * §14.10: a seat's tools after one switch is flipped. A research seat takes no other tool:
 * switching the research tool on leaves it alone, and switching any other on drops research.
 * Catalog order is kept.
 */
export function toolsInEffect(mode: Pick<BridgeMode, 'tools'> | undefined, current: string[] | undefined): string[] {
  if (current) return current
  if (!isProgramMode(mode)) return []
  return (mode?.tools ?? []).filter((t) => (t as { default?: unknown }).default === true).map((t) => t.label)
}

export function toolsToggled(mode: Pick<BridgeMode, 'tools'> | undefined, current: string[] | undefined, label: string): string[] {
  const choices = toolChoices(mode)
  const on = new Set(toolsInEffect(mode, current))
  if (on.has(label)) {
    on.delete(label)
    return choices.filter((c) => on.has(c.label)).map((c) => c.label)
  }
  const research = researchTools(mode)
  if (research.includes(label)) return [label]
  return choices.filter((c) => c.label === label || (on.has(c.label) && !research.includes(c.label))).map((c) => c.label)
}

/** Said under the research tool's switch and on the council's estimate (§14.10). */
export const RESEARCH_TOOL_HINT = 'a research run: it takes no other tool and never acts for you; attachments reach it as lines'
export const RESEARCH_ESTIMATE = 'a research seat usually takes 15 to 25 minutes; the turn may run up to 150 minutes'
/** §14.10: a long seat's respond carries no files (its attachments go as lines). */
export const RESEARCH_NO_FILES = 'a research seat takes attachments as lines, not files'

/**
 * §14.7: a bridge seat whose chosen tools include one that makes something (image, video,
 * audio, canvas, file): the site's files come back with its answer, so it is not "text only".
 * False while the site's catalog is not loaded.
 */
export function seatMakesFiles(p: { root?: string; route?: string; tools?: string[] }): boolean {
  if (!isBridgeRoot(p.root)) return false
  // §14.7 `makes`: the mode makes files on asking, every switch off.
  if (modeMakes(modeOf(p.root, p.route)).length) return true
  if (!p.tools?.length) return false
  const making = toolChoices(modeOf(p.root, p.route)).filter((t) => !t.why && t.does && MAKING_DOES.includes(t.does))
  return making.some((t) => p.tools!.includes(t.label))
}
/** §14.7: what a mode's models make on asking ("image"), as the catalog writes it; making kinds only. */
export const modeMakes = (mode: Pick<BridgeMode, 'makes'> | undefined): string[] =>
  Array.isArray(mode?.makes) ? [...new Set(mode!.makes!.filter((k): k is string => typeof k === 'string' && MAKING_DOES.includes(k)))] : []
/** "can make: image" for a mode that carries `makes`. */
export const makesText = (mode: Pick<BridgeMode, 'makes'> | undefined) => (modeMakes(mode).length ? `can make: ${modeMakes(mode).join(', ')}` : undefined)

/** A mode that offers at least one making tool (its row says files can come back). */
export const modeMakesFiles = (mode: Pick<BridgeMode, 'tools'> | undefined) => toolChoices(mode).some((t) => !t.why && !!t.does && MAKING_DOES.includes(t.does))

/** "tools: Web search, Canvas", or "tools off". */
export const toolsText = (tools: string[] | undefined) => (tools?.length ? `tools: ${tools.map(toolShown).join(', ')}` : 'tools off')

/** §14.7c: the seat's mode has no temporary chat (`temporary: false`): it grades in an ordinary one. */
export const isOrdinary = (mode: Pick<BridgeMode, 'temporary'> | undefined) => mode?.temporary === false

/** §14.7: the chats a picture this mode makes can be brought back from; [] when the catalog says none. */
export const modeImages = (mode: Pick<BridgeMode, 'images'> | undefined): ('temporary' | 'ordinary')[] =>
  Array.isArray(mode?.images) ? (['temporary', 'ordinary'] as const).filter((k) => mode!.images!.includes(k)) : []
/**
 * §14.7 where a seat's pictures come back from: the `images` of the image tool it names when that
 * tool carries its own (gemini's Create image), else the mode's. As the backend's imagesOf.
 */
export function imagesOf(p: { root?: string; route?: string; tools?: string[] }): ('temporary' | 'ordinary')[] {
  const mode = modeOf(p.root, p.route)
  const own = (mode?.tools ?? []).find((t) => t.does === 'image' && !!p.tools?.includes(t.label) && Array.isArray(t.images))?.images
  return modeImages({ images: own ?? mode?.images })
}

/**
 * §14.7: a picture seat is a bridge seat with a tool switched on whose `does` is `image` (a mode's
 * `makes` alone does not make one).
 */
export function isPictureSeat(p: { root?: string; route?: string; tools?: string[] }): boolean {
  if (!isBridgeRoot(p.root) || !p.tools?.length) return false
  const on = new Set(p.tools)
  return (modeOf(p.root, p.route)?.tools ?? []).some((t) => t.does === 'image' && on.has(t.label))
}

export function pictureChat(p: { root?: string; route?: string; tools?: string[] }): 'temporary' | 'ordinary' | 'none' | undefined {
  if (!isPictureSeat(p)) return undefined
  const images = imagesOf(p)
  return images.includes('ordinary') ? 'ordinary' : images.includes('temporary') ? 'temporary' : 'none'
}

export const respondChat = (p: { root?: string; route?: string; tools?: string[] }): 'temporary' | 'ordinary' => (pictureChat(p) === 'temporary' ? 'temporary' : 'ordinary')


/**
 * §14.7d the three parts of the page rule held by the backend's constants of the same names
 * (functions/src/bridgeseats.ts); tests/by-step.test.ts pins each to the
 * server's value. ACTING_EVERY_MODE: while false, only a mode whose catalog lists an acting tool
 * that starts on. ACTING_LATER_TURNS: while false, only a conversation's first turn.
 * ACTING_WITH_FILES: while false, not with a prompt attachment.
 */
export const ACTING_EVERY_MODE = true
export const ACTING_LATER_TURNS = true
export const ACTING_WITH_FILES = true
export const ACTING_EVERY_STEP = true

/** §14.7: the `does` words of tools that act for the user (never a switch in Peer.tools). */
export const ACTING_DOES: readonly string[] = ['browser', 'connector']

/** §14.7d: a mode's acting tools, in the catalog's order, labels verbatim, with whether each is on as a chat starts. */
export function actingTools(mode: Pick<BridgeMode, 'tools'> | undefined): { label: string; on: boolean }[] {
  const seen = new Set<string>()
  return (Array.isArray(mode?.tools) ? mode!.tools! : []).flatMap((t) => {
    if (!t || typeof t.label !== 'string' || !t.label || seen.has(t.label) || typeof t.does !== 'string' || !ACTING_DOES.includes(t.does)) return []
    seen.add(t.label)
    return [{ label: t.label, on: t.on === true }]
  })
}
/** §14.7d the acting tools a mode's catalog lists as on when a chat starts (the backend's actingToolsOn). */
export const actingToolsOn = (mode: Pick<BridgeMode, 'tools'> | undefined): string[] => actingTools(mode).filter((t) => t.on).map((t) => t.label)

/** This turn, as the answer line reads it: whether it is the conversation's first, and whether the prompt has an attachment. */
export interface TurnShape {
  first: boolean
  attached: boolean
}

/** The plain sentences for each part of the rule that keeps a seat's answer from acting. */
export const NO_ACTING_TOOL_ON = 'no tool that acts for you starts on in this mode'
export const NOT_FIRST_PROMPT = "this is not the conversation's first prompt, and later prompts cannot act yet"
export const HAS_ATTACHMENT = 'the prompt has an attachment, and a prompt with one cannot act yet'
export const RESEARCH_NO_ACTING = 'a research seat never acts for you'
export const ACTING_HOW =
  "a seat's answer runs as a new chat at the site starts, tools that act for you included; grading and writing the synthesis never act, nor does a second try that carries the secretary's reply. Text you paste into the prompt reaches a seat that can act, and with the site's search on, a page's text can enter the same chat"

/**
 * §14.7d what a bridge council seat's answer runs with on this turn, as the backend's actingFor
 * decides it for a page turn: `acts` and the line the seat shows (the acting tools on when a
 * chat starts, or each reason it will not act). Undefined for any other seat. A re-call never
 * acts; that is known only once it happens (said in ACTING_HOW and in the event's trace).
 */
export function answerActing(p: { root?: string; route?: string; role?: string; tools?: string[] }, turn: TurnShape): { acts: boolean; on: string[]; text: string } | undefined {
  // §14.11b a program seat has no acting line: what it may do is its permissions, in its full view.
  if (!isBridgeRoot(p.root) || p.role !== 'council' || isProgramRoot(p.root)) return undefined
  const on = actingToolsOn(modeOf(p.root, p.route))
  if (isResearchSeat(p)) return { acts: false, on, text: `its answer will not act: ${RESEARCH_NO_ACTING}` }
  const why = [
    !ACTING_EVERY_MODE && !on.length ? NO_ACTING_TOOL_ON : '',
    !ACTING_LATER_TURNS && !turn.first ? NOT_FIRST_PROMPT : '',
    !ACTING_WITH_FILES && turn.attached ? HAS_ATTACHMENT : '',
  ].filter(Boolean)
  if (why.length) return { acts: false, on, text: `its answer will not act: ${why.join('; ')}` }
  return { acts: true, on, text: on.length ? `its answer may act for you, as a new chat there starts, with ${on.join(', ')} on` : 'its answer runs as a new chat there starts; no tool that acts for you starts on in this mode' }
}

/**
 * §14.7d the composer's line, before sending: how many seats may act for you on this answer, or
 * why none will; undefined when no seat's mode could act (no acting tool on, while
 * ACTING_EVERY_MODE is false) or the council has no bridge seat.
 */
export function actingComposerLine(seats: { root?: string; route?: string; role?: string; tools?: string[] }[], turn: TurnShape): string | undefined {
  const could = seats.filter((p) => {
    const a = answerActing(p, { first: true, attached: false })
    return a?.acts === true && a.on.length > 0
  }).length
  if (!could) return undefined
  const why = [!ACTING_LATER_TURNS && !turn.first ? NOT_FIRST_PROMPT : '', !ACTING_WITH_FILES && turn.attached ? HAS_ATTACHMENT : ''].filter(Boolean)
  if (why.length) return `no seat will act for you on this turn: ${why.join('; ')}`
  return `${could} seat${could === 1 ? '' : 's'} may act for you on this answer`
}


/**
 * The backend's constant of the same name (functions/src), pinned by tests/thinking.test.ts.
 * While false, "thinking default" on a subscription seat runs at the middle of its mode's effort
 * values (§14.7a); while true, at whatever the site has (left as found).
 */
export const EFFORT_AS_FOUND = true

/** bloomwinnow's thinking scale: one to five, the same for every seat; absent is each harness's own default. */
export type Thinking = 1 | 2 | 3 | 4 | 5
export const THINKING_LEVELS: readonly Thinking[] = [1, 2, 3, 4, 5]
export const thinkingOf = (x: unknown): Thinking | undefined => (THINKING_LEVELS as readonly unknown[]).includes(x) ? (x as Thinking) : undefined
export const thinkingText = (t: Thinking | undefined) => (t ? `thinking ${t}` : 'thinking default')
/** The prompt control's title: one plain sentence. */
export const THINKING_HOW = "how hard every seat thinks on the next turn, on bloomwinnow's one-to-five scale; default leaves each harness at its own"

/** Level n of a mode's effort values, as the server maps it: values[round((n - 1) × (len - 1) / 4)]. */
export const effortAtLevel = (values: string[], n: Thinking): string | undefined =>
  values.length ? values[Math.round(((n - 1) * (values.length - 1)) / 4)] : undefined

/**
 * What the turn's thinking level becomes for a subscription seat, as the server decides it: the
 * seat's own effort wins; else level n maps onto the model's effort values (effortAtLevel); a
 * ladder is not set by it; a model with no such control is not changed; "default" is the middle
 * value while EFFORT_AS_FOUND is false, the site's own while it is true. Undefined for any other
 * seat. `effort`: what is sent, when anything is.
 */
export function seatThinking(p: { root?: string; route?: string; model?: string; effort?: string }, thinking: Thinking | undefined, asFound = EFFORT_AS_FOUND): { effort?: string; own: boolean; text: string } | undefined {
  if (!isBridgeRoot(p.root)) return undefined
  const mode = modeOf(p.root, p.route)
  const values = seatEfforts(mode, p.model)
  const name = effortLabel(mode)
  if (p.effort && values.includes(p.effort)) return { effort: p.effort, own: true, text: `its own ${name.toLowerCase()}, ${p.effort}, overrides the turn's ${thinkingText(thinking)}` }
  if (isLadder(mode) && values.length) return { own: false, text: `${name} here is a ladder (each stop names a model and an effort), which the turn's thinking level does not set: choose a stop for this seat` }
  if (!values.length) return { own: false, text: `this model has no ${name.toLowerCase()} control at the site, so the turn's thinking level leaves it as it is` }
  if (thinking) return { effort: effortAtLevel(values, thinking), own: false, text: `${thinkingText(thinking)} → ${effortAtLevel(values, thinking)}` }
  if (asFound) return { own: false, text: `thinking default → the site's own ${name.toLowerCase()}, left as found` }
  const mid = defaultEffort(mode, p.model)
  return { effort: mid, own: false, text: `thinking default → ${mid} (the middle of ${name})` }
}

/** What a seat's event recorded (`thinking: { asked?, sent?, why? }`): "thinking 4 → High", or the reason nothing was sent. */
export function thinkingRecorded(e: { thinking?: unknown }): string | undefined {
  const t = e.thinking
  if (!t || typeof t !== 'object' || Array.isArray(t)) return undefined
  const o = t as Record<string, unknown>
  const asked = thinkingOf(o.asked)
  const sent = typeof o.sent === 'string' && o.sent ? o.sent.slice(0, 80) : undefined
  const why = typeof o.why === 'string' && o.why ? o.why.slice(0, 300) : undefined
  return `${thinkingText(asked)}${sent ? ` → ${sent}` : why ? `: ${why}` : ''}`
}


export const ANSWER_QUESTIONS = false
export const GRANT_PROCEED = false

export const QUESTIONS_HOW = "a question the site asks back is answered for you from this turn's prompt alone, by a model with no tools; what it said is shown on the answer"
export const PROCEED_HOW = 'only a step that reads or browses is ever allowed to proceed for you; anything else stops the turn for you to finish at the site'

/** §14.7e the seat's title-note sentences for whichever switch is on; none while both are off. */
export const ownerAnswersHow = (on: { questions: boolean; proceed: boolean } = { questions: ANSWER_QUESTIONS, proceed: GRANT_PROCEED }): string[] => [
  ...(on.questions ? [QUESTIONS_HOW] : []),
  ...(on.proceed ? [PROCEED_HOW] : []),
]

// ---- §14.9 / §14.9a: files into a bridge seat ----

/** §14.9a: the kinds a `takes` may list (§13's kinds); any other word is ignored. */
export const TAKES_KINDS = ['image', 'pdf', 'text', 'audio', 'video', 'binary'] as const
export type TakesKind = (typeof TAKES_KINDS)[number]

/** §14.9: a mode's `takes`, read field by field (as the backend's takesOf). */
export interface Takes {
  kinds: TakesKind[]
  /** As published; absent: §13's (TRANSFER). */
  count?: number
  bytes?: number
  chats: ('temporary' | 'ordinary')[]
  mimes?: string[]
  /** §14.9a: why a cap is what it is (a first build's choice, expected to rise), at most 300 characters. */
  note?: string
}

/**
 * §14.9a: a mode's `takes`; absent or malformed is none (the mode takes no file); unknown kinds
 * and chats ignored; count and bytes optional. An empty `mimes` list takes nothing (bridgeTakes).
 */
export function takesOf(mode: Pick<BridgeMode, 'takes'> | undefined): Takes | undefined {
  const t = mode?.takes as Record<string, unknown> | undefined
  if (!t || typeof t !== 'object' || Array.isArray(t)) return undefined
  const kinds = Array.isArray(t.kinds) ? TAKES_KINDS.filter((k) => (t.kinds as unknown[]).includes(k)) : []
  const chats = Array.isArray(t.chats) ? (['temporary', 'ordinary'] as const).filter((c) => (t.chats as unknown[]).includes(c)) : []
  if (!kinds.length || !chats.length) return undefined
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0)
  const count = num(t.count)
  const bytes = num(t.bytes)
  const mimes = Array.isArray(t.mimes) ? [...new Set((t.mimes as unknown[]).filter((m): m is string => typeof m === 'string').map((m) => m.toLowerCase()).filter((m) => /^[a-z]+\/[a-z0-9.+-]+$/.test(m)))] : undefined
  const note = typeof t.note === 'string' && t.note.trim() ? t.note.trim().slice(0, 300) : undefined
  return { kinds: [...kinds], ...(count ? { count } : {}), ...(bytes ? { bytes } : {}), chats: [...chats], ...(mimes ? { mimes } : {}), ...(note ? { note } : {}) }
}

/** §13.1 limits for a signed-in account (the backend's TRANSFER): 20 files, 50 MB each, 200 MB a call. */
export const TRANSFER = { count: 20, bytes: 50 * 1024 * 1024, perEvent: 200 * 1024 * 1024 } as const

/** What a bridge seat is sent on a step: the kinds, how many, how large, which types. */
export interface BridgeTake {
  kinds: TakesKind[]
  count: number
  bytes: number
  mimes?: string[]
}

/** §14.7c tools that make a file (the backend's MAKES): a synthesis keeps the writing seat's. */
const MAKES: readonly string[] = ['image', 'video', 'audio', 'canvas']

/** §14.7c a temporary chat's picker as the backend's temporaryPickerOf reads it: undefined (absent), null (null or malformed), or the lists. */
export interface TemporaryPicker {
  models: BridgeModel[]
  effort: { label?: string; values: string[]; kind?: 'effort' | 'ladder'; models?: string[] } | null
}
export function temporaryPickerOf(mode: Pick<BridgeMode, 'temporaryPicker'> | undefined): TemporaryPicker | null | undefined {
  const v = mode?.temporaryPicker
  if (v === undefined) return undefined
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  if (!Array.isArray(o.models) || !o.models.every((m) => !!m && typeof m === 'object' && !Array.isArray(m) && typeof (m as { label?: unknown }).label === 'string' && !!(m as { label: string }).label)) return null
  let effort: TemporaryPicker['effort'] = null
  if (o.effort !== undefined && o.effort !== null) {
    const e = o.effort as Record<string, unknown>
    if (typeof e !== 'object' || Array.isArray(e) || !Array.isArray(e.values) || !e.values.every((x) => typeof x === 'string')) return null
    if (e.kind !== undefined && e.kind !== 'effort' && e.kind !== 'ladder') return null
    if (e.models !== undefined && e.models !== null && (!Array.isArray(e.models) || !e.models.every((x) => typeof x === 'string'))) return null
    if (e.label !== undefined && typeof e.label !== 'string') return null
    effort = { ...(typeof e.label === 'string' ? { label: e.label } : {}), values: e.values as string[], ...(e.kind ? { kind: e.kind as 'effort' | 'ladder' } : {}), ...(Array.isArray(e.models) ? { models: e.models as string[] } : {}) }
  }
  return { models: o.models as BridgeModel[], effort }
}

/**
 * §14.7c whether a mode's temporary chat offers what a call names, as the backend's temporaryOffers decides it (the same cases, pinned by
 * tests): absent picker yes; `null` only a call naming neither a model nor an effort; an object the model (not locked) and, for that model, the effort.
 * `model` is the seat's (`label:<label>` or an OpenRouter id).
 */
export function temporaryOffers(picker: TemporaryPicker | null | undefined, call: { model?: string; effort?: string } | undefined): boolean {
  if (picker === undefined) return true
  const model = call?.model || undefined
  const effort = call?.effort || undefined
  if (!model && !effort) return true
  if (picker === null) return false
  const entry = model ? (model.startsWith('label:') ? picker.models.find((m) => m.label === model.slice(6)) : picker.models.find((m) => m.openrouter === model)) : undefined
  if (model && (!entry || entry.state === 'locked')) return false
  if (!effort) return true
  const e = picker.effort
  if (!e || !e.values.length) return false
  const ladder = e.kind === 'ladder'
  if (entry) {
    if (!(e.models ? e.models.includes(entry.label) : ladder ? entry.label === 'Default' : true)) return false
  } else if (ladder || e.models) return false
  const own = Array.isArray(entry?.efforts) ? (entry!.efforts as unknown[]).filter((x): x is string => typeof x === 'string' && !!x) : []
  const onList = ladder ? e.values : own.length ? (e.values.filter((v) => own.includes(v)).length ? e.values.filter((v) => own.includes(v)) : own) : e.values
  return onList.includes(effort)
}

/**
 * §14.7c what a seat's grade or synthesize names, as the backend's callNamed with the effort effortFor would send: the seat's model and
 * its effort (its own, else the turn's `thinking` level mapped as seatThinking does; with no level only its own, since the page cannot know the pinned value).
 */
export function namedCall(p: { root?: string; route?: string; model?: string; effort?: string }, thinking?: Thinking): { model?: string; effort?: string } | undefined {
  const effort = seatThinking(p, thinking)?.effort
  return p.model || effort ? { ...(p.model ? { model: p.model } : {}), ...(effort ? { effort } : {}) } : undefined
}

export const GRADE_MODEL_IN_ORDINARY = true

export function synthesizeChat(p: { root?: string; route?: string; tools?: string[] }): 'temporary' | 'ordinary' {
  const mode = modeOf(p.root, p.route)
  const site = catalogOf(siteOf(p.root))?.temporaryChat
  if (!mode || !site || typeof site.label !== 'string' || !site.label || mode.temporary !== true) return 'ordinary'
  for (const label of p.tools ?? []) {
    const does = mode.tools?.find((t) => t.label === label)?.does
    if (typeof does !== 'string' || !MAKES.includes(does)) continue
    if (does !== 'image' || !imagesOf(p).includes('temporary')) return 'ordinary'
  }
  return 'temporary'
}

/**
 * The chat a bridge seat's step runs in, before its files: respond in the making chat
 * (respondChat), synthesize as synthesizeChat, grade temporary. A grade or a temporary synthesize
 * that carries a file its temporary chat does not take runs in an ordinary one (bridgeTakes). The
 * one place §14.9's `takes.chats` is checked against.
 */
export const stepChat = (p: { root?: string; route?: string; tools?: string[]; model?: string; effort?: string }, step: 'respond' | 'grade' | 'synthesize', thinking?: Thinking, gradeModelInOrdinary: boolean = GRADE_MODEL_IN_ORDINARY): 'temporary' | 'ordinary' => {
  const chat = step === 'grade' ? gradeChat(p) : step === 'synthesize' ? synthesizeChat(p) : respondChat(p)
  if (chat === 'ordinary' || step === 'respond') return chat
  const mode = modeOf(p.root, p.route)
  if (mode?.temporaryPicker === undefined || temporaryOffers(temporaryPickerOf(mode), namedCall(p, thinking))) return chat
  return step === 'grade' && !gradeModelInOrdinary ? chat : 'ordinary'
}

export const gradeChat = (p: { root?: string; route?: string }): 'temporary' | 'ordinary' => (isOrdinary(modeOf(p.root, p.route)) ? 'ordinary' : 'temporary')

/** §14.7c a grade, or a synthesize whose chat is temporary, moves to an ordinary chat for a file its temporary chat does not take (the backend's ordinaryGrade). */
const filesMoveChat = (t: Takes, p: { root?: string; route?: string; tools?: string[]; model?: string; effort?: string }, step: 'respond' | 'grade' | 'synthesize', thinking?: Thinking) =>
  (step === 'grade' || step === 'synthesize') && stepChat(p, step, thinking) === 'temporary' && !t.chats.includes('temporary') && t.chats.includes('ordinary')

/**
 * §14.9/§14.9a, the one helper: what a bridge seat is sent on a step, or undefined (it reads text
 * only): its mode's `takes` lists the step's chat; the kinds it lists; at most `takes.count` files
 * of at most `takes.bytes` each, as published, never past §13's limits; `takes.mimes` when listed
 * (an empty list takes nothing). As the backend's bridgeTakes.
 */
export function bridgeTakes(p: { root?: string; route?: string; tools?: string[]; model?: string; effort?: string; asJudge?: true }, step: 'respond' | 'grade' | 'synthesize' = 'respond', thinking?: Thinking): BridgeTake | undefined {
  // §14.9: a seat's judge (a same-site temporary mode grading for it) carries no file (the backend's bridgeTakesOf).
  if (!isBridgeRoot(p.root) || p.asJudge) return undefined
  // §14.10: a long run's start carries no files; the prompt's attachments reach it as lines.
  if (step === 'respond' && isResearchSeat(p)) return undefined
  const t = takesOf(modeOf(p.root, p.route))
  const ordinaryGrade = !!t && filesMoveChat(t, p, step, thinking)
  if (!t || (!t.chats.includes(stepChat(p, step, thinking)) && !ordinaryGrade)) return undefined
  if (t.mimes && !t.mimes.length) return undefined
  return { kinds: t.kinds, count: Math.min(TRANSFER.count, t.count ?? TRANSFER.count), bytes: Math.min(TRANSFER.bytes, t.bytes ?? TRANSFER.bytes), ...(t.mimes ? { mimes: t.mimes } : {}) }
}

/** The seat that grades for another (its judge or surrogate), marked so a bridge judge is sent no file (§14.9). */
export const graderSeat = <P extends { root?: string; route?: string; model?: string; judge?: JudgeRef }>(p: P) =>
  p.judge ? { root: p.judge.root, model: p.judge.model, ...(p.judge.route ? { route: p.judge.route } : {}), asJudge: true as const } : p

/** §14.9a the mode's `takes.note`, for the seat's details. */
export const takesNote = (p: { root?: string; route?: string }) => (isBridgeRoot(p.root) ? takesOf(modeOf(p.root, p.route))?.note : undefined)

const MIME_NAME: Record<string, string> = { 'image/png': 'PNG', 'image/jpeg': 'JPEG', 'image/webp': 'WebP', 'image/gif': 'GIF', 'application/pdf': 'PDF', 'text/plain': 'plain text', 'text/csv': 'CSV' }
const mimeName = (m: string) => MIME_NAME[m] ?? m

/** Reasons a file is not sent, said on the chip (§14.9a), by kind, type, size and count. */
export const kindWhy = (t: Pick<BridgeTake, 'kinds'>, kind: string) => `this site takes ${t.kinds.filter((k) => k !== 'text').join(', ') || 'text'}, not ${kind}`
export const mimeWhy = (t: Pick<BridgeTake, 'mimes'>) => {
  const ms = t.mimes ?? []
  return ms.every((m) => m.startsWith('image/')) ? `this site takes ${ms.map(mimeName).join(' or ')} images only` : `this site takes ${ms.map(mimeName).join(' or ')} only`
}
export const sizeWhy = (t: Pick<BridgeTake, 'bytes'>) => `over the ${fmtSize(t.bytes)} this site takes`
export const countWhy = (t: Pick<BridgeTake, 'count'>) => `this site takes ${t.count === 1 ? 'one file' : `${t.count} files`} a message`
/** "50 MB", "1.5 MB", "700 KB". */
const fmtSize = (n: number) => (n >= 1024 * 1024 ? `${+(n / 1024 / 1024).toFixed(n % (1024 * 1024) ? 1 : 0)} MB` : `${Math.round(n / 1024)} KB`)

/** Why a mode with `takes` sends no file on a step: its upload does not take that step's chat. */
export function takesNotThisChat(p: { root?: string; route?: string; tools?: string[]; model?: string; effort?: string }, step: 'respond' | 'grade' | 'synthesize' = 'respond', thinking?: Thinking): string | undefined {
  if (!isBridgeRoot(p.root)) return undefined
  if (step === 'respond' && isResearchSeat(p)) return RESEARCH_NO_FILES
  const t = takesOf(modeOf(p.root, p.route))
  if (t && filesMoveChat(t, p, step, thinking)) return undefined
  return t && !t.chats.includes(stepChat(p, step, thinking)) ? `the site takes no file in ${stepChat(p, step, thinking) === 'ordinary' ? 'an ordinary' : 'a temporary'} chat` : undefined
}

/** A picture seat on a mode whose `images` lists neither chat: one line on the seat. */
export const NO_PICTURES = 'pictures cannot be brought back from this mode'

export const CLAUDE_ALLOWANCE = 'a Claude seat draws on the same Claude allowance that drives the bridge, so each of its calls costs that allowance twice'

/** The council has a bridge seat on claude.ai (the line above shows); nothing is blocked or changed. */
export const claudeBridgeSeat = (seats: readonly { root?: string }[]) => seats.some((p) => isBridgeRoot(p.root) && siteOf(p.root) === 'claude.ai')

/** §14.7 "A Gemini picture seat and our own calls to Google": said under the estimate; nothing is blocked or changed. */
export const GOOGLE_BESIDE_GEMINI_PICTURE =
  'a Google model beside a Gemini picture seat has made the site refuse to draw on the first try; the picture is asked for once more'

/**
 * §14.7: the council has a picture seat on gemini.google.com and a free seat or secretary (any seat
 * not on the bridge) whose chosen model is a Google one (`google/…`). Observed, no mechanism known.
 */
export function googleBesideGeminiPicture(seats: readonly { root?: string; route?: string; model?: string; tools?: string[] }[]): boolean {
  return (
    seats.some((p) => siteOf(p.root) === 'gemini.google.com' && isPictureSeat(p)) &&
    seats.some((p) => !isBridgeRoot(p.root) && !!p.model?.startsWith('google/'))
  )
}

/**
 * §14.7c: every bridge seat answers in an ordinary chat; it grades in a temporary one, and writes
 * the synthesis in one where the site offers it (synthesizeChat). Said once, under the council's
 * estimate, whenever the council has a bridge seat (no per-seat tag).
 */
export const ORDINARY_CHATS =
  "subscription seats answer in ordinary chats: your memory and personal context at each site can shape their answers, which the other seats' providers then read; those chats stay in your history there. Each seat grades the answers itself, in a temporary chat where its mode has one, and writes the synthesis in one too where the site's tools let it"
export function temporaryPickerLine(seats: { role?: string; root?: string; route?: string; model?: string; effort?: string; tools?: string[] }[], o: { thinking?: Thinking; gradeModelInOrdinary?: boolean } = {}): string | undefined {
  const grade = o.gradeModelInOrdinary ?? GRADE_MODEL_IN_ORDINARY
  const hits = seats.filter((p) => p.role === 'council' && isBridgeRoot(p.root) && isSiteRoot(p.root) && modeOf(p.root, p.route)?.temporaryPicker !== undefined)
  const names: string[] = []
  for (const p of hits) {
    const steps = (['grade', 'synthesize'] as const).filter((st) => (st === 'grade' ? grade && gradeChat(p) === 'temporary' : synthesizeChat(p) === 'temporary') && stepChat(p, st, o.thinking, grade) === 'ordinary')
    if (steps.length) names.push(`${surfaceModeName(siteOf(p.root)!, modeOf(p.root, p.route), p.route)} ${steps.join(' and ')}`)
  }
  return names.length ? `${names.join('; ')}: the temporary chat there does not offer the seat's model and effort, so that step runs in an ordinary chat with the same model and effort (it stays in your history there)` : undefined
}

export const GRADE_IN_ORDINARY = true

/** The harness row's word on a mode with no temporary chat (`temporary: false`), as GRADE_IN_ORDINARY stands. */
export const GRADES_ORDINARY = GRADE_IN_ORDINARY
  ? 'this mode has no temporary chat, so it grades in an ordinary chat too'
  : 'this mode has no temporary chat to grade in, so it sits alone for now'

/**
 * While GRADE_IN_ORDINARY is false: why the server will refuse a council of two or more that holds
 * a seat on a mode with no temporary chat (its gradeProblem), in plain words, or undefined. `seats`:
 * the council seats that will be sent.
 */
export function ordinaryGradeRefusal(seats: { role?: string; root?: string; route?: string }[], gradeInOrdinary = GRADE_IN_ORDINARY): string | undefined {
  const council = seats.filter((p) => p.role === 'council')
  if (gradeInOrdinary || council.length < 2) return undefined
  const s = council.find((p) => isBridgeRoot(p.root) && isOrdinary(modeOf(p.root, p.route)))
  if (!s) return undefined
  const site = siteOf(s.root)!
  return ordinaryRefusalText(surfaceModeName(site, modeOf(s.root, s.route), s.route))
}
const ordinaryRefusalText = (name: string) =>
  `${name} cannot sit with other seats for now: it has no temporary chat, and your bridge does not yet take a grade in an ordinary chat there (a seat grades itself, never through a stand-in); use it alone, or pick another mode`

/** §14.7c the council steps, in order (the backend's COUNCIL_STEPS). */
const COUNCIL_STEPS = ['respond', 'grade', 'synthesize'] as const
/** §14.7c the council steps a mode takes, from its catalog `steps` (the backend's stepsOf): all three when absent. */
export function stepsOf(mode: Pick<BridgeMode, 'steps'> | undefined): string[] {
  const v = mode?.steps
  return Array.isArray(v) ? COUNCIL_STEPS.filter((x) => v.includes(x)) : [...COUNCIL_STEPS]
}
/** §14.7c the council steps on which a mode requires acting, from its catalog `actingSteps` (the backend's actingStepsOf): none when absent. */
export function actingStepsOf(mode: Pick<BridgeMode, 'actingSteps'> | undefined): string[] {
  const v = mode?.actingSteps
  return Array.isArray(v) ? COUNCIL_STEPS.filter((x) => v.includes(x)) : []
}
const actsOnText = (acts: string[]) => (acts.length === COUNCIL_STEPS.length ? 'every step' : acts.join(', '))

/**
 * The refusals the server gives before a turn starts for a bridge seat that cannot take part,
 * foreseen here in plain words so nothing is sent (the first one, or undefined). `seats`: the
 * council seats that will be sent; `turn.first`: no conversation is open.
 * - In a council of two or more, a seat grades itself (never through a stand-in), so the
 *   server's gradeProblem refuses a seat that cannot grade: a long harness, a mode whose `steps`
 *   lacks grade, one whose `actingSteps` lists grade while ACTING_EVERY_STEP is off, and one with
 *   no temporary chat while GRADE_IN_ORDINARY is off (ordinaryGradeRefusal's words). A lone seat
 *   is never refused for grading.
 * - On a later turn of a conversation, alone or not, a seat whose mode acts on every step
 *   (non-empty `actingSteps`) while ACTING_LATER_TURNS is off: it cannot run without acting.
 */
export function seatRefusal(
  seats: { role?: string; root?: string; route?: string; model?: string; effort?: string }[],
  turn: Pick<TurnShape, 'first'>,
  o: { gradeInOrdinary?: boolean; everyStep?: boolean; laterTurns?: boolean; now?: number; thinking?: Thinking; gradeModelInOrdinary?: boolean } = {},
): string | undefined {
  const council = seats.filter((p) => p.role === 'council')
  const grades = council.length > 1
  for (const p of council) {
    if (!isBridgeRoot(p.root)) continue
    const site = siteOf(p.root)!
    const none = noMachineLine(site)
    if (none) return `${siteName(site)}: ${none}`
    if (isProgramRoot(p.root)) {
      const out = surfaceDownLine(site) ?? allowanceLine(site, o.now)
      if (out) return out
    }
    const mode = modeOf(p.root, p.route)
    const name = surfaceModeName(site, mode, p.route)
    const acts = actingStepsOf(mode)
    if (grades) {
      const alone = '(a seat grades itself, never through a stand-in); use it alone, or pick another mode'
      if (mode?.long === true) return `${name} cannot sit with other seats: it runs long and cannot grade ${alone}`
      const steps = stepsOf(mode)
      if (!steps.includes('grade'))
        return `${name} cannot sit with other seats: it takes only ${steps.length === 1 && steps[0] === 'respond' ? 'an answer' : steps.join(', ') || 'no council step'} and cannot grade ${alone}`
      if (acts.includes('grade') && !(o.everyStep ?? ACTING_EVERY_STEP))
        return `${name} cannot sit with other seats for now: it acts on ${actsOnText(acts)}, and your bridge does not yet send a grade with acting there ${alone}`
      if (!(o.gradeInOrdinary ?? GRADE_IN_ORDINARY) && isOrdinary(mode)) return ordinaryRefusalText(name)
      if (!(o.gradeModelInOrdinary ?? GRADE_MODEL_IN_ORDINARY) && !isOrdinary(mode) && !(acts.includes('grade') && (o.everyStep ?? ACTING_EVERY_STEP)) && mode?.temporaryPicker !== undefined && !temporaryOffers(temporaryPickerOf(mode), namedCall(p, o.thinking)))
        return `${name} cannot sit with other seats for now: its temporary chat does not offer this seat's model and effort, and your bridge does not yet take a grade in an ordinary chat that names them (a seat grades itself, never with another model); use it alone, or pick another model or mode`
    }
    if (!turn.first && acts.length && !(o.laterTurns ?? ACTING_LATER_TURNS))
      return `${name} acts on ${actsOnText(acts)}, and later turns of a conversation cannot act yet; start a new conversation, or pick another mode`
  }
  return undefined
}

export interface BridgeJudgeCandidate {
  root: string
  /** The temporary mode's id (Peer.judge.route, §14.7). */
  route: string
  /** As on a seat: the OpenRouter id or `label:<label>`. */
  model: string
  modeLabel: string
  label: string
}

export function bridgeJudgeCandidates(rootId: string | undefined): BridgeJudgeCandidate[] {
  const cat = catalogOf(siteOf(rootId))
  if (!rootId || !cat) return []
  const modes = cat.modes.filter((m) => !isOrdinary(m) && !modeRefusal(m))
  modes.sort((a, b) => Number(b.id === 'chat') - Number(a.id === 'chat'))
  const seen = new Set<string>()
  const out: BridgeJudgeCandidate[] = []
  for (const m of modes)
    for (const x of m.models) {
      const model = bridgeModelId(x)
      if (x.state === 'locked' || seen.has(`${m.id}|${model}`)) continue
      seen.add(`${m.id}|${model}`)
      out.push({ root: rootId, route: m.id, model, modeLabel: modeName(cat.site, m), label: x.label })
    }
  return out
}

type JudgeRef = { root: string; model: string; route?: string }
const sameJudge = (c: BridgeJudgeCandidate, j: JudgeRef) => c.root === j.root && c.route === j.route && c.model === j.model

/** "Chat · GPT-5.6 Sol" for a bridge judge; undefined when it is not one of the candidates. */
export function bridgeJudgeLabel(j: JudgeRef | undefined): string | undefined {
  if (!j) return undefined
  const c = bridgeJudgeCandidates(j.root).find((x) => sameJudge(x, j))
  return c ? `${c.modeLabel} · ${c.label}` : undefined
}

export function reconcileBridgeSeat<P extends { root?: string; route?: string; model?: string; role: string; tools?: string[]; judge?: JudgeRef; effort?: string; permissions?: string }>(p: P): P {
  if (!isBridgeRoot(p.root)) {
    if (!p.tools && p.permissions === undefined) return p
    const { tools: _t, permissions: _p, ...rest } = p
    return rest as P
  }
  // §14.11b `permissions` only on a program seat, and only a level its catalog lists (absent: defaultPermissionsLabel).
  if (p.permissions !== undefined && (!isProgramRoot(p.root) || (!!catalogOf(siteOf(p.root)) && !seatPermissions(p.root).includes(p.permissions)))) {
    const { permissions: _p, ...rest } = p
    return reconcileBridgeSeat(rest as P)
  }
  if (!catalogOf(siteOf(p.root))) return p
  const mode = modeOf(p.root, p.route)
  let next = p
  // The seat's own effort is an override and is never filled; one its mode does not name for this model is dropped.
  if (p.effort && mode && !seatEfforts(mode, p.model).includes(p.effort)) {
    const { effort: _e, ...rest } = next
    next = rest as P
  }
  if (p.tools) {
    const ok = offeredTools(mode)
    let kept = p.tools.filter((t) => ok.includes(t))
    // §14.10: a research tool only on a council seat, and alone: the research tool stays, the rest go.
    const research = researchTools(mode)
    if (kept.some((t) => research.includes(t))) kept = p.role === 'council' ? [kept.find((t) => research.includes(t))!] : kept.filter((t) => !research.includes(t))
    if (kept.length !== p.tools.length) {
      if (kept.length) next = { ...next, tools: kept }
      else {
        const { tools: _t, ...rest } = next
        next = rest as P
      }
    }
  }
  if (!next.judge) return next
  const { judge: _j, ...rest } = next
  return rest as P
}

/** §14.8: the sentence while the bridge's driver is down (the estimate line, the seats, the rows); else undefined. */
export const driverDownLine = () => driverLine(view.driver)
