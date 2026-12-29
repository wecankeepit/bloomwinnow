import { AS_FOUND_WHY, EFFORT_AS_FOUND, NOT_PINNED_WHY, NO_CONTROL_WHY, PINNED_WHY, thinkingValue, type Thinking, type ThinkingRecord } from './thinking.js'
import { createHash } from 'node:crypto'
import { FieldValue, Timestamp, type DocumentReference, type Firestore } from 'firebase-admin/firestore'
import type { ArtifactKind, ChatMessage, EventStep, Peer, TraceItem } from './run-types.js'
import { SEND_KINDS, TRANSFER, type BridgeTake, type OutboxFile } from './bridgefiles.js'
import { googleServed } from './google-served.js'
import { DEFAULT_NODE, NODE_NAME } from './bridgenodes.js'
import { dbReader, mergedReaderOn, onlyOffline, readHeartbeat, readHeartbeatAndCatalogs, readMerged, txReader } from './bridgemerge.js'
import { allowanceNote } from './bridgemerge-core.js'
import { DEFAULT_SURFACES, isHarnessDefault } from './harnessdefault.js'
import { ASK_IMAGES, VIDEO_SUB } from './frontdoor.js'
import { keptOf, type KeptItem } from './keptreport.js'
import { CODE_AWAY_LINE, CODE_BUSY_LINE, CODE_KIND, CODE_UNTAKEN_LINE, CODE_UNTAKEN_MS, codePassedLine, isByCode, type BY_CODE } from './codeseat.js'

/**
 * §14.2a `<surface>@bridge`: a site's own name (`chatgpt.com`, `gemini.google.com`) or, since
 * §14.11, a program surface's id, which has no dot and may have hyphens (`codex`, `claude-code`).
 */
export const BRIDGE_ROOT = /^([a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*)@bridge$/
export const siteOfRoot = (root: string | undefined): string | undefined => BRIDGE_ROOT.exec(root ?? '')?.[1]
export const REQUEST_TTL_MS = 12 * 60_000
export const CHECK_TTL_MS = 10 * 60_000
export const OWNER_ANSWERS_TTL_MS = 15 * 60_000
export const PROGRAM_TTL_MS = 30 * 60_000
/** The heartbeat must be this fresh for a seat to be offered (§14.2). */
export const HEARTBEAT_MS = 90_000
export const TERMINAL = new Set(['done', 'error', 'expired', 'cancelled', 'running'])
export const RUNNING = 'running'
/** §14.10 the start's body field (`long: true`) and a check's body (`{ check: { run } }`). */
export const LONG = 'long'
export const CHECK = 'check'

export const TAKES_LONG = 'takesLong'
export const longTaken = (t: { does?: string; [TAKES_LONG]?: unknown } | undefined): boolean => t?.does === 'research' && t?.[TAKES_LONG] === true

/** §14.10 a seat's research tool on its mode (one it names whose `does` is `research`), and whether it is taken. */
export function longToolOf(seat: Pick<Peer, 'route' | 'tools'>, catalog: SiteCatalog | undefined): { label: string; taken: boolean } | undefined {
  const mode = modeOf(catalog, seat.route ?? '')
  for (const label of seat.tools ?? []) {
    const t = mode?.tools?.find((x) => x.label === label)
    if (t?.does === 'research') return { label, taken: longTaken(t) }
  }
  return undefined
}

/** §14.10 the line for a long start refused `rate_limited`, kind `busy`: one run a site at a time; never waited out. */
export function longBusyLine(site: string, retryAfterS?: number): string {
  const mins = retryAfterS ? Math.max(1, Math.round(retryAfterS / 60)) : undefined
  return `bridge: a research run is already going at ${site}; this seat did not start one${mins ? ` (that run's next check is in about ${mins} minute${mins === 1 ? '' : 's'})` : ''}`
}

/** §14.10 a check answered `done` with `response.status: 'ended'`: the run's address was cleared, nothing to read. */
export const LONG_ENDED_LINE = 'bridge: the research report is no longer kept at the site (its run finished over a day ago); nothing could be read'
export const NOT_TAKEN_MS = 90_000
export const NOT_TAKING_LINE = 'the bridge is not taking requests'
/**
 * §14.8 the server's mark that an owner's request closed for not being taken (server-only, kept
 * apart from bridgeOwners, which empties when the queue does): while it stands and the bridge is
 * still away nothing opens; a fresh heartbeat clears it.
 */
const awayMark = (db: Firestore, uid: string) => db.doc(`bridgeAway/${uid}`)

/** A Firestore time (Timestamp or epoch ms) as epoch ms. */
const msOf = (v: unknown): number | undefined => (typeof v === 'number' ? v : (v as Timestamp | undefined)?.toMillis?.())

export const DRIVER = 'driver' as const
export const DRIVER_KIND = 'driver' as const
/** The sentence for a driver that cannot run, or undefined when it can (or says nothing). */
export function driverLine(d: unknown): string | undefined {
  if (!d || typeof d !== 'object' || (d as { ok?: unknown }).ok !== false) return undefined
  const { why, until } = d as { why?: unknown; until?: unknown }
  if (why === 'signed_out') return 'the bridge cannot run: its Claude sign-in has ended'
  const t = typeof until === 'string' ? Date.parse(until) : NaN
  const when = Number.isFinite(t) ? `until ${new Date(t).toISOString().slice(11, 16)} UTC` : 'for now'
  if (why === 'allowance') return `the bridge cannot run: the Claude allowance that drives it is used up ${when}`
  return 'the bridge cannot run: the Claude sign-in or allowance that drives it is not available'
}
/** §14.8 the line an early close says: why the driver cannot run, else the bridge is not taking requests. */
export const awayLine = (hb: Record<string, unknown> | undefined): string => driverLine(hb?.[DRIVER]) ?? NOT_TAKING_LINE

export function bridgeAway(hb: { lastSeen?: unknown; taking?: unknown } | undefined, now = Date.now()): boolean {
  return bridgeStale(hb, now) || hb?.taking === false
}

export function bridgeStale(hb: { lastSeen?: unknown } | undefined, now = Date.now()): boolean {
  const seen = msOf(hb?.lastSeen)
  return !seen || now - seen > HEARTBEAT_MS
}

/** §14.8 an `open` request not taken (no startedAt) 90 s after it opened, while the bridge is away. */
export function notTaken(req: { status?: unknown; startedAt?: unknown; openedAt?: unknown }, away: boolean, now = Date.now()): boolean {
  const opened = msOf(req.openedAt)
  return away && req.status === 'open' && !req.startedAt && !!opened && now - opened >= NOT_TAKEN_MS
}

export { seatTurnsNeeded, type SeatShape } from './seat-turns.js'
export const ACTIVE = new Set(['open', 'working'])

export const PROGRAM_SEATS = true
export const PROGRAM_TOTAL = 3
/** §14.11 a surface's own limit when its catalog gives no `parallel` (or not a whole number of at least 1). */
export const PROGRAM_PARALLEL_DEFAULT = 1
/** §14.11 the catalog document's `kind` for a program surface (a site carries `"site"` or nothing). */
export const PROGRAM_KIND = 'program' as const
export const LANE = 'lane' as const
export type Lane = { program: string; parallel: number }
/**
 * §14.11 (proposal §6) `error.detail.kind` when a plan's allowance is used up: the seat fails with
 * allowanceLine, is never sent again (§14.7b), and the kind stays on the event for a later fallback.
 */
export const ALLOWANCE_KIND = 'allowance' as const
export const NODE_LOST = 'node_lost' as const
export const NOT_SERVED_KIND = 'not_served' as const
export const NOT_IN_CATALOG_KIND = 'not_in_catalog' as const
export const ELSEWHERE_KIND = 'elsewhere' as const
/** §14.11 `error.detail.until` beside kind `allowance`: when the plan resets (an ISO time), when the program says. */
export const ALLOWANCE_UNTIL = 'until' as const
export const SURFACES_FIELD = 'surfaces' as const
export const SURFACE_DRIVER = 'driver' as const
export const SURFACE_ALLOWANCE = 'allowance' as const

/** §14.11 the names a program surface is shown by in our lines; any other surface by its catalog `label`, else its id. */
export const SURFACE_NAMES: Readonly<Record<string, string>> = { 'claude-code': 'Claude Code', codex: 'Codex', opencode: 'OpenCode', hermes: 'Hermes', antigravity: 'Antigravity' }
export const surfaceName = (id: string, label?: unknown): string => SURFACE_NAMES[id] ?? (typeof label === 'string' && label.trim() ? label.trim().slice(0, 60) : id)

const utcOf = (v: unknown): string | undefined => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN
  return Number.isFinite(t) ? `${new Date(t).toISOString().slice(0, 16).replace('T', ' ')} UTC` : undefined
}
/** §14.11 the one line for a plan whose allowance is used up: at the start (the heartbeat) and from an answer alike. */
export function allowanceLine(surface: string, until?: unknown, label?: unknown, note?: string): string {
  const when = utcOf(until)
  return `${surfaceName(surface, label)}: ${note ?? "the plan's allowance is used up"}${when ? ` (until ${when})` : ''}`
}
export function surfaceDownLine(surface: string, why?: unknown, label?: unknown): string {
  const w = typeof why === 'string' && why.trim() ? why.trim().slice(0, 200) : undefined
  return `${surfaceName(surface, label)} is not available on your bridge${w ? `: ${w}` : ''}`
}

export function surfaceProblem(hb: Record<string, unknown> | undefined, site: string, label?: unknown, now?: number): string | undefined {
  const s = surfaceOf(hb, site)
  if (!s) return undefined
  const d = s[SURFACE_DRIVER] as { ok?: unknown; why?: unknown } | undefined
  if (d && typeof d === 'object' && d.ok === false) return surfaceDownLine(site, d.why, label)
  const a = s[SURFACE_ALLOWANCE] as { out?: unknown; until?: unknown } | undefined
  const reset = now !== undefined && typeof a?.until === 'string' && Date.parse(a.until) <= now
  if (a && typeof a === 'object' && a.out === true && !reset) return allowanceLine(site, a.until, label, allowanceNote(a))
  return undefined
}

/** §14.11 the heartbeat's block for one surface, or undefined. */
export function surfaceOf(hb: Record<string, unknown> | undefined, site: string): Record<string, unknown> | undefined {
  const all = hb?.[SURFACES_FIELD]
  const s = all && typeof all === 'object' ? (all as Record<string, unknown>)[site] : undefined
  return s && typeof s === 'object' && !Array.isArray(s) ? (s as Record<string, unknown>) : undefined
}

export const requestsOf = (db: Firestore, uid: string) => db.collection(`users/${uid}/bridge/v1/requests`)
/** A request's place in the queue: its lane, and its site when it is a web request (the body's `site`; a check or a download carries none). */
const slotOf = (d: { get(path: string): unknown }): Slot => {
  const site = d.get('body.site')
  return { lane: laneOf(d.get(LANE)), ...(typeof site === 'string' ? { site } : {}) }
}

export interface SiteCatalog {
  site: string
  kind?: string
  /** §14.11 a program's own permission levels, least to most, as the program names them; a request names one of them. */
  permissions?: string[]
  /** §14.11 `"exact"` (program-seats §29): a named tool list is exactly what the turn has. Absent: only default:false tools named are added to the defaults. Merged, it stays only while every machine that serves the program says it. */
  namedTools?: string
  /** §14.11 how many turns this program surface may run at once (absent: 1). A web site publishes 1. */
  parallel?: number
  /** §28 how `parallel` was found: `"measured"`, `"declared"` or `"structural"` (parsed by asCatalog; read-only, used nowhere else yet). */
  parallelBasis?: 'measured' | 'declared' | 'structural'
  /** §28 an ISO time, present only where the basis is measured (parsed by asCatalog; read-only, used nowhere else yet). */
  parallelMeasuredAt?: string
  /**
   * §14.11 a program surface's catalog-wide fields (proposal §3): its models, its own effort names
   * (`efforts`) and its tools. A program document without `modes` is read as one mode of these
   * (programseats.ts asCatalog); a mode of its own without them inherits them.
   */
  models?: Array<CatalogModel>
  efforts?: string[]
  tools?: Array<{ label: string; kind?: string; does?: string }>
  label?: string
  readAt?: unknown
  drivable?: boolean
  temporaryChat?: { label: string } | null
  limits?: SeatLimits | null
  levels?: Record<string, { mode?: string; modelLabel?: string; model?: string; effort?: string | null; /** §15.19 D `false`: this level's model cannot see images (§14.3). */ images?: unknown } | null> | null
  modes: Array<{
    id: string
    label?: string
    /** §14.11 the one mode a program surface's document is read as when it publishes none (programseats.ts asCatalog); never named in a request. */
    implicit?: boolean
    /** Set on coding modes (a repository or environment address); those seats are not built yet. */
    address?: string | null
    /** A long-running harness (§14.2a); refused until the start-and-check protocol exists. */
    long?: boolean
    refusing?: { kind?: string; message?: string } | null
    /** §14.2: this mode's web search cannot be turned off; every request carries acceptSiteSearch. */
    searchAlwaysOn?: boolean
    /** The mode's own limits, which win over the site's. */
    limits?: SeatLimits | null
    /** `lockedWhy`: the site's own words for a locked entry (shown only). */
    models: Array<CatalogModel>
    /**
     * §14.7a `kind`: 'effort' (absent reads as effort) or 'ladder' (each stop names a model and an
     * effort, chosen with one model only); `models`: the model labels the list applies to (absent:
     * every model of an effort list, only "Default" for a ladder).
     */
    effort?: { label?: string; values: string[]; kind?: 'effort' | 'ladder'; models?: string[] } | null
    tools?: Array<{ label: string; kind?: string; long?: boolean; /** §14.10 a `long` request may name this research tool (start and check). */ takesLong?: boolean; does?: ToolDoes;  images?: unknown; /** §14.7d an acting tool: on as a new chat starts (read by actingToolsOn). */ [TOOL_ON]?: unknown }>
    /** §5.4 (1.3.19-draft) the operator's agentic harness at this site; at most one mode a site. Read only by subseats.ts (AGENTIC_FIELD); never allows acting. */
    agentic?: boolean
    steps?: unknown
    actingSteps?: unknown
    /** §14.7: false where the mode does not exist once the temporary chat is on (it runs in an ordinary chat). */
    temporary?: boolean
    temporaryPicker?: unknown
    /** §14.7 (26c0662): kinds (from the `does` list) its models produce when asked, with no tool named; nothing is sent for it. */
    makes?: string[]
    /**
     * §14.7 (856af31) the kinds of chat a picture this mode makes can be brought back from (the
     * site's own "Copy image"). Absent, empty or not a list: none; unknown words are ignored.
     */
    images?: string[]
    [TAKES]?: unknown
    /** §14.7d whether the page shows what an acting tool did (read by actionsShownOf; absent: false). */
    [ACTIONS_SHOWN]?: unknown
  }>
}

/**
 * A model as a catalog lists it. `lockedWhy`: the site's own words for a locked entry (shown only).
 * §14.11 (proposal §12) a program surface's model also carries its own `id` (what a request names,
 * programModelOf) and may list its own `efforts`, a subset of the surface's (effortValuesFor).
 */
export interface CatalogModel {
  label: string
  names?: string | null
  openrouter?: string | null
  state?: string | null
  lockedWhy?: string | null
  id?: string | null
  efforts?: string[] | null
  images?: unknown
  /** program-seats §26 (6d46687): the model's maker, and on hermes its price `{ inputPerM, outputPerM, currency, readAt }`; read only by backuppick.ts. */
  provider?: unknown
  price?: unknown
}

/**
 * §14.11 (proposal §12) the catalog entry a seat's model names on a mode: `label:<label>` by its
 * label; else by its `openrouter` id; else by a program model's own `id` (claude-code's aliases,
 * `opus` and the rest, are ids of their own). Undefined when none matches.
 */
export function modelEntryOf(models: ReadonlyArray<CatalogModel> | undefined, want: string | undefined): CatalogModel | undefined {
  const w = want ?? ''
  if (!w || !models) return undefined
  if (w.startsWith('label:')) return models.find((x) => x.label === w.slice(6))
  return models.find((x) => x.openrouter === w) ?? models.find((x) => typeof x.id === 'string' && x.id === w)
}

/**
 * §14.11 (proposal §12: "each model may list its own subset. A request asking for an effort its
 * model lacks is `invalid`") the effort values a model can take on a mode's effort list: the
 * model's own `efforts` when it lists any, in the list's order (least to most); a name the list
 * does not carry is kept only when none of the model's names is on it. Else the list as is (every
 * web site, and a program model that lists none).
 */
export function effortValuesFor(values: readonly string[], entry: Pick<CatalogModel, 'efforts'> | undefined): string[] {
  const own = Array.isArray(entry?.efforts) ? entry!.efforts!.filter((x): x is string => typeof x === 'string' && !!x) : []
  if (!own.length) return [...values]
  const onList = values.filter((v) => own.includes(v))
  return onList.length ? onList : own
}

/** §14.7c a mode's temporary-chat picker, read (temporaryPickerOf). */
export interface TemporaryPicker {
  models: CatalogModel[]
  effort: { label?: string; values: string[]; kind?: 'effort' | 'ladder'; models?: string[] } | null
  readAt?: unknown
}

export function temporaryPickerOf(catalog: SiteCatalog | undefined, mode: string): TemporaryPicker | null | undefined {
  const v = modeOf(catalog, mode)?.temporaryPicker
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
  return { models: o.models as CatalogModel[], effort, ...(o.readAt !== undefined ? { readAt: o.readAt } : {}) }
}

/** What one call names: the model as the seat names it (resolveSeat's `want`) and the effort effortFor sends; neither when it names none. */
export interface NamedCall {
  model?: string
  effort?: string
}

/**
 * §14.7c whether a mode's temporary chat offers what a call names (the contract's §3 refusal, decided by `temporaryPicker`, never by its
 * sentence). Absent picker: yes. `null`: only a call that names neither a model nor an effort. An object: the model named must be one of
 * its `models` and not locked (modelEntryOf's matching), and the effort named must be a value of its `effort` for that model, by the same
 * rules as the mode's own (effortFor: a ladder stop only with the models the ladder applies to, `models` of a list, a model's own `efforts`).
 * A call that names neither is offered in every case.
 */
export function temporaryOffers(picker: TemporaryPicker | null | undefined, call: NamedCall | undefined): boolean {
  if (picker === undefined) return true
  const model = call?.model || undefined
  const effort = call?.effort || undefined
  if (!model && !effort) return true
  if (picker === null) return false
  const entry = model ? modelEntryOf(picker.models, model) : undefined
  if (model && (!entry || entry.state === 'locked')) return false
  if (!effort) return true
  const e = picker.effort
  if (!e || !e.values.length) return false
  const ladder = e.kind === 'ladder'
  if (entry) {
    const applies = e.models ? e.models.includes(entry.label) : ladder ? entry.label === 'Default' : true
    if (!applies) return false
  } else if (ladder || e.models) return false
  const values = ladder ? e.values : effortValuesFor(e.values, entry)
  return values.includes(effort)
}

/** §14.7c what a seat's call names: its model (none on the harness's own default) and the effort effortFor sends; undefined when neither. */
export function callNamed(seat: Pick<Peer, 'model'>, _catalog: SiteCatalog | undefined, effort?: string): NamedCall | undefined {
  const model = seat.model && !isHarnessDefault(seat.model) ? seat.model : undefined
  return model || effort ? { ...(model ? { model } : {}), ...(effort ? { effort } : {}) } : undefined
}

/** §14.7c temporaryOffers for a mode of a catalog. */
export const temporaryOffersCall = (catalog: SiteCatalog | undefined, mode: string, call: NamedCall | undefined): boolean => temporaryOffers(temporaryPickerOf(catalog, mode), call)

export const TAKES = 'takes' as const
export const REQUEST_FILES = 'files' as const
/** §14.9 (confirmed in c7330d3) the types a mode's upload takes when it takes fewer than a kind's. */
export const TAKES_MIMES = 'mimes' as const
/** §14.9a a note beside `takes` (a first build's cap, expected to rise), passed to the chip. */
export const TAKES_NOTE = 'note' as const

export const ACTING = 'acting' as const
export const BY_ACTING = 'acting' as const
export const DETAIL_SENT = 'sent' as const
export const RESPONSE_ACTIONS = 'actions' as const
export const ACTIONS_CUT = 'actionsCut' as const
export const ACTIONS_SHOWN = 'actionsShown' as const
export const TOOL_ON = 'on' as const
/** What the event keeps of `response.actions`: at most this many, each capped to this many characters. */
export const ACTIONS_MAX = { items: 50, chars: 300 } as const

export const ANSWER_QUESTIONS = false
export const GRANT_PROCEED = false
/** §14.7e the agreed names, each written once here: the request's two fields, the answer's two lists, and `needs_input`'s `detail.address`. */
export const ANSWER_QUESTIONS_FIELD = 'answerQuestions' as const
export const GRANT_PROCEED_FIELD = 'grantProceed' as const
export const ANSWERED = 'answered' as const
export const GRANTED = 'granted' as const
export const DETAIL_ADDRESS = 'address' as const
/** §14.7e the error kind on which `detail.address` is kept, and on no other. */
export const NEEDS_INPUT = 'needs_input' as const

/**
 * §14.7e which of the two fields a bridge request carries. Only a turn started from our page
 * (never `turn.api`), whatever the constants say for an API turn. `answerQuestions` on every
 * step (respond, grade, synthesize; a judge's call, a later turn and a re-call too) but a research
 * run's start (a check is its own body and never comes here); `grantProceed` only beside
 * `acting: true`. Each only while its switch is on.
 */
export function ownerAnswersFor(o: { api: boolean; research: boolean; acting: boolean; answerOn?: boolean; grantOn?: boolean }): { [ANSWER_QUESTIONS_FIELD]?: true; [GRANT_PROCEED_FIELD]?: true } {
  if (o.api) return {}
  const answer = (o.answerOn ?? ANSWER_QUESTIONS) && !o.research
  const grant = (o.grantOn ?? GRANT_PROCEED) && o.acting && !o.research
  return { ...(answer ? { [ANSWER_QUESTIONS_FIELD]: true as const } : {}), ...(grant ? { [GRANT_PROCEED_FIELD]: true as const } : {}) }
}

export const requestTtlOf = (body: unknown, lane?: Lane, videoSub: boolean = VIDEO_SUB): number => {
  if (lane?.program === DOWNLOAD_LANE.program) return DOWNLOAD_TTL_MS
  const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  const media = Array.isArray(b[REQUEST_FILES]) && (b[REQUEST_FILES] as Array<{ kind?: unknown }>).some((f) => f?.kind === 'video' || f?.kind === 'audio')
  if (lane && !media) return PROGRAM_TTL_MS
  if (b[CHECK] !== undefined) return CHECK_TTL_MS
  // §15.20 (VIDEO_SUB, off) a video file too: a 400 MB file waits 60 s in the box and the answer takes minutes.
  const images = Array.isArray(b[REQUEST_FILES]) && (b[REQUEST_FILES] as Array<{ kind?: unknown }>).some((f) => f?.kind === 'image' || f?.kind === 'audio' || (videoSub && f?.kind === 'video'))
  return b[ANSWER_QUESTIONS_FIELD] === true || b[GRANT_PROCEED_FIELD] === true || images ? OWNER_ANSWERS_TTL_MS : REQUEST_TTL_MS
}

/** §14.7d an acting tool: one whose `does` is browser or connector. */
export const ACTS: ReadonlySet<string> = new Set(['browser', 'connector'])
/** §14.7d the acting tools a mode's catalog lists as on when a chat starts (the switch's chip names them). */
export function actingToolsOn(catalog: SiteCatalog | undefined, mode: string): string[] {
  return (modeOf(catalog, mode)?.tools ?? []).filter((t) => ACTS.has(t.does ?? '') && t[TOOL_ON] === true).map((t) => t.label)
}
/** §14.7d whether the page shows what an acting tool did (absent or anything but true: false). */
export const actionsShownOf = (catalog: SiteCatalog | undefined, mode: string): boolean => modeOf(catalog, mode)?.[ACTIONS_SHOWN] === true

export const ACTING_LATER_TURNS = false
export const ACTING_WITH_FILES = true
export const ACTING_EVERY_MODE = true
export const ACTING_EVERY_STEP = true

export function actingFor(o: { page?: boolean; switchOn: boolean; step: EventStep; firstTurn: boolean; history: number; recall: boolean; attachments: number; long?: boolean; actsHere?: boolean; laterTurns?: boolean; withFiles?: boolean; everyMode?: boolean; requiredOn?: boolean; everyStep?: boolean }): { acting: boolean; why?: string } {
  // Acting is about a seat's answer only: grade and synthesize run without it and say nothing;
  // a research start never acts (§14.10). One exception (ACTING_EVERY_STEP): a page turn's council
  // seat whose mode requires acting on this very step (`requiredOn`, actingStepsOf) acts on a grade
  // or a synthesize too.
  const page = o.page === true
  const every = page && o.requiredOn === true && (o.step === 'grade' || o.step === 'synthesize') && (o.everyStep ?? ACTING_EVERY_STEP)
  if ((!page && !o.switchOn) || (o.step !== 'respond' && !every) || o.long) return { acting: false }
  if (page && !every && !(o.everyMode ?? ACTING_EVERY_MODE) && o.actsHere !== true) return { acting: false }
  if ((!o.firstTurn || o.history > 0) && !(page && (o.laterTurns ?? ACTING_LATER_TURNS))) return { acting: false, why: 'not a first turn' }
  // No files go on such a grade or synthesize (bridgeTakes), so the attachments rule is not asked of it.
  if (!every && o.attachments > 0 && !(page && (o.withFiles ?? ACTING_WITH_FILES))) return { acting: false, why: 'the prompt has an attachment' }
  if (o.recall) return { acting: false, why: "a re-call carries the secretary's reply" }
  return { acting: true }
}
/** The trace line for a request that went without `acting` while the seat's switch was on. */
export const actingLine = (why: string) => `bloomwinnow: not sent with acting: ${why}`

/** §14.9 a mode's `takes`, read field by field: absent or malformed is none; unknown kinds and chats ignored. */
export interface Takes {
  kinds: string[]
  count?: number
  bytes?: number
  chats: Array<'temporary' | 'ordinary'>
  /** §14.9 `takes.mimes` when the mode lists them (absent: any of the kind). */
  mimes?: string[]
  /** §14.9a why a published count or size is what it is (a first build's cap), for the chip. */
  note?: string
  /** §14.9 `takes.bytesByKind`: a size that differs by kind (gemini's chat: video and audio 419430400); a kind it does not name has `bytes`. Read only by §15.20's video ask. */
  bytesByKind?: Record<string, number>
  /** §14.9 `takes.videoSeconds`: the most video, in seconds, a request may carry (gemini's chat: 3600). Read only by §15.20's video ask. */
  videoSeconds?: number
  hearsVideo?: boolean
  hearsKinds?: string[]
}
export const programTakes: { on?: boolean } = {}
export const programTakesOn = (): boolean => programTakes.on ?? ASK_IMAGES
export function takesOf(catalog: SiteCatalog | undefined, mode: string): Takes | undefined {
  const t = modeOf(catalog, mode)?.[TAKES] as Record<string, unknown> | undefined
  if (!t || typeof t !== 'object' || Array.isArray(t)) return undefined
  const kinds = Array.isArray(t.kinds) ? t.kinds.filter((k): k is string => typeof k === 'string') : []
  const chats = Array.isArray(t.chats) ? (['temporary', 'ordinary'] as const).filter((c) => (t.chats as unknown[]).includes(c)) : catalog?.kind === PROGRAM_KIND && programTakesOn() ? [...(['temporary', 'ordinary'] as const)] : []
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0)
  const count = num(t.count)
  const bytes = num(t.bytes)
  if (!kinds.length || !chats.length) return undefined
  const mimes = Array.isArray(t[TAKES_MIMES]) ? (t[TAKES_MIMES] as unknown[]).filter((m): m is string => typeof m === 'string' && /^[a-z]+\/[a-z0-9.+-]+$/.test(m)) : undefined
  const note = typeof t[TAKES_NOTE] === 'string' && (t[TAKES_NOTE] as string).trim() ? (t[TAKES_NOTE] as string).slice(0, 300) : undefined
  // §15.20 the video ask reads these two; no other path does (bridgeTakes keeps `bytes` as the cap of every kind).
  const byKindRaw = t.bytesByKind && typeof t.bytesByKind === 'object' && !Array.isArray(t.bytesByKind) ? (t.bytesByKind as Record<string, unknown>) : undefined
  const byKind = byKindRaw ? Object.fromEntries(Object.entries(byKindRaw).flatMap(([k, v]) => (num(v) ? [[k, num(v)]] : []))) : undefined
  const videoSeconds = num(t.videoSeconds)
  const hearsVideo = hearsOf(t)
  const hearsKinds = Array.isArray(t.hears) ? t.hears.filter((k): k is string => typeof k === 'string').map((k) => k.toLowerCase()) : undefined
  return { kinds, ...(count ? { count } : {}), ...(bytes ? { bytes } : {}), chats, ...(mimes ? { mimes } : {}), ...(note ? { note } : {}), ...(byKind && Object.keys(byKind).length ? { bytesByKind: byKind } : {}), ...(videoSeconds ? { videoSeconds } : {}), ...(hearsVideo !== undefined ? { hearsVideo } : {}), ...(hearsKinds ? { hearsKinds } : {}) }
}

/**
 * §15.20 the catalog's flag for "this seat hears the sound of a video", read tolerantly (the name is not agreed yet): `hears` as a list
 * (true when it names `video`, false when it is a list that does not), a string (`video`) or a boolean; else `hearsVideo`, `videoAudio` or
 * `hearsAudio` as a boolean. undefined when none is there.
 */
export function hearsOf(t: Record<string, unknown>): boolean | undefined {
  const h = t.hears
  if (Array.isArray(h)) return h.some((x) => typeof x === 'string' && x.toLowerCase() === 'video')
  if (typeof h === 'string') return h.toLowerCase() === 'video'
  if (typeof h === 'boolean') return h
  for (const k of ['hearsVideo', 'videoAudio', 'hearsAudio']) if (typeof t[k] === 'boolean') return t[k] as boolean
  return undefined
}

/**
 * §14.9/§14.9a what a bridge seat may be sent on this call, or undefined (it reads text only, as
 * before). Respond, grade and synthesize; the step's chat (as chatFor decides it: grade temporary)
 * must be one the mode's upload takes, or, on a grade or a synthesize whose chat is temporary,
 * the upload takes files in an ordinary chat only (`ordinaryGrade`: that call then runs in an
 * ordinary chat when it carries a file); the kinds of `takes.kinds` that are §13's kinds, of the
 * types in `takes.mimes` when listed, at most `takes.count` files of at most `takes.bytes` each as
 * published, and never past §13's limits (absent count or bytes: §13's).
 */
export function bridgeTakes(catalog: SiteCatalog | undefined, mode: string, step: EventStep, seat: Pick<Peer, 'root' | 'tools'>, o: ChatOpts = {}): BridgeTake | undefined {
  if (step !== 'respond' && step !== 'grade' && step !== 'synthesize') return undefined
  // §14.7c (78bc00c) a step the mode requires acting on goes with no files (ACTING_EVERY_STEP on): text only.
  if (actsOnStep(catalog, mode, step, o.everyStep)) return undefined
  const t = takesOf(catalog, mode)
  const kinds = [...new Set(t?.kinds ?? [])].filter((k): k is ArtifactKind => SEND_KINDS.has(k as ArtifactKind))
  if (!t || !kinds.length) return undefined
  const chat = chatFor(step, catalog, mode, seat, o) ?? 'temporary'
  const ordinaryGrade = (step === 'grade' || step === 'synthesize') && chat === 'temporary' && !t.chats.includes('temporary') && t.chats.includes('ordinary')
  if (!t.chats.includes(chat) && !ordinaryGrade) return undefined
  if (t.mimes && !t.mimes.length) return undefined
  return { kinds, count: Math.min(TRANSFER.count, t.count ?? TRANSFER.count), bytes: Math.min(TRANSFER.perArtifact, t.bytes ?? TRANSFER.perArtifact), ...(t.mimes ? { mimes: t.mimes } : {}), ...(ordinaryGrade ? { ordinaryGrade: true as const } : {}) }
}

export type ToolDoes = 'search' | 'image' | 'video' | 'audio' | 'canvas' | 'research' | 'browser' | 'connector' | 'other'
/** Tools that make something: on respond, and on synthesize when that seat writes; never on grade. */
export const MAKES: ReadonlySet<string> = new Set(['image', 'video', 'audio', 'canvas'])

export interface SeatLimits {
  inputChars?: number | null
  replyChars?: number | null
}

/**
 * §14.7a the effort a bridge seat names when it carries none: the mode's middle value (index
 * floor(n / 2)); undefined for a mode with no `effort` in the catalog (it sends none).
 */
export function defaultEffort(catalog: SiteCatalog | undefined, mode: string): string | undefined {
  const e = modeOf(catalog, mode)?.effort
  // A ladder is never pre-filled: its stops each name a model (§14.7a).
  if (!e || e.kind === 'ladder') return undefined
  const values = e.values ?? []
  return values.length ? values[Math.floor(values.length / 2)] : undefined
}

/** §15.18 why a harness-default seat's call names no effort (Event.thinking). */
export const HARNESS_DEFAULT_WHY = 'the harness’s own default: no model and no effort are sent'

export function effortFor(
  seat: Pick<Peer, 'root' | 'route' | 'model' | 'effort'>,
  catalog: SiteCatalog | undefined,
  o: { thinking?: Thinking; asFound?: boolean; pinned?: { value?: string } } = {},
): { ok: true; effort?: string; record?: ThinkingRecord } | { ok: false; why: string } {
  const asked = o.thinking ? { asked: o.thinking } : {}
  // §15.18 a seat on the harness's own default: no effort on any step, whatever was asked (defaultRequest leaves it out).
  if (isHarnessDefault(seat.model)) return { ok: true, record: { ...asked, why: HARNESS_DEFAULT_WHY } }
  const none = o.thinking ? { record: { ...asked, why: NO_CONTROL_WHY } } : {}
  const mode = modeOf(catalog, seat.route ?? '')
  const e = mode?.effort
  if (!e || !(e.values ?? []).length) return { ok: true, ...none }
  const ladder = e.kind === 'ladder'
  const want = seat.model ?? ''
  const entry = modelEntryOf(mode?.models, want)
  const label = entry?.label ?? (want.startsWith('label:') ? want.slice(6) : want)
  // §14.11 (proposal §12) a program model's own efforts, a subset of the surface's: the level maps onto them.
  const values = ladder ? e.values : effortValuesFor(e.values, entry)
  if (!values.length) return { ok: true, ...none }
  const applies = e.models ? e.models.includes(label) : ladder ? label === 'Default' : true
  const site = siteOfRoot(seat.root) ?? seat.root ?? ''
  const where = `${site} ${mode?.label ?? seat.route}'s ${e.label ?? (ladder ? 'ladder' : 'effort')}${ladder ? ' ladder' : ''}`
  const chosenWith = (e.models ?? ['Default']).join(' or ')
  if (!applies) {
    if (ladder && seat.effort) return { ok: false, why: `${seat.effort} is a stop of ${where}, chosen with ${chosenWith}, not with ${label}` }
    return { ok: true, ...none }
  }
  // §14.7f answer B (2cb5ff3): nothing chosen and the control left as found: pinned after the answer.
  if (!seat.effort && !o.thinking && (o.asFound ?? EFFORT_AS_FOUND)) {
    if (!o.pinned) return { ok: true, record: { why: AS_FOUND_WHY } }
    const v = o.pinned.value
    return v && values.includes(v) ? { ok: true, effort: v, record: { sent: v, why: PINNED_WHY } } : { ok: true, record: { why: NOT_PINNED_WHY } }
  }
  if (ladder) return seat.effort ? { ok: true, effort: seat.effort, record: { ...asked, sent: seat.effort } } : { ok: false, why: `${site} ${mode?.label ?? seat.route} needs a stop of its ${e.label ?? ''} ladder chosen (with ${chosenWith})`.replace('its  ladder', 'its ladder') }
  // The middle value (defaultEffort's rule) over the model's own values.
  const effort = seat.effort ?? (o.thinking ? thinkingValue(o.thinking, values) : (o.asFound ?? EFFORT_AS_FOUND) ? undefined : values[Math.floor(values.length / 2)])
  return effort ? { ok: true, effort, record: { ...asked, sent: effort } } : { ok: true, record: { why: AS_FOUND_WHY } }
}

/** What a seat whose web search is always on is also told: the answer comes from the attached file, not the web. */
export const FILE_ALONE = 'Answer only from the attached file. Do not search the web or use any other source.'

export const siteSearchOf = (catalog: SiteCatalog | undefined, mode: string): { acceptSiteSearch?: true } => (catalog?.modes?.find((m) => m.id === mode)?.searchAlwaysOn === true ? { acceptSiteSearch: true as const } : {})

export function refusingLine(catalog: SiteCatalog | undefined, mode: string): string | undefined {
  const r = catalog?.modes?.find((m) => m.id === mode)?.refusing
  if (!r) return undefined
  return r.message?.trim() || `the bridge is refusing the ${mode} mode${r.kind ? ` (${r.kind})` : ''}`
}

/** The catalog's mode by id. */
export const modeOf = (catalog: SiteCatalog | undefined, mode: string) => catalog?.modes.find((m) => m.id === mode)

/** The limits for a mode: its own win over the site's (each field on its own; absent: unmeasured). */
export function limitsOf(catalog: SiteCatalog | undefined, mode: string): SeatLimits {
  const own = modeOf(catalog, mode)?.limits ?? {}
  const site = catalog?.limits ?? {}
  return { inputChars: own.inputChars ?? site.inputChars ?? null, replyChars: own.replyChars ?? site.replyChars ?? null }
}

export const inputChars = (input: Array<{ role?: string; content: string }>): number => input.reduce((n, m) => n + m.content.length, 0)

/**
 * Why this call's input is too long for the seat (§14.2 limits), or undefined. Checked per call,
 * before any request is written: grade and synthesize inputs are known only then.
 */
export const REQUEST_INPUT_MAX_BYTES = 500_000

export function inputTooLong(catalog: SiteCatalog | undefined, site: string, mode: string, input: Array<{ role?: string; content: string }>): string | undefined {
  const bytes = input.reduce((n, m) => n + Buffer.byteLength(m.content ?? '', 'utf8'), 0)
  if (bytes > REQUEST_INPUT_MAX_BYTES) return `${site}: this input is ${bytes} bytes; a request to your bridge takes at most ${REQUEST_INPUT_MAX_BYTES} (its answer shares the same document)`
  const max = limitsOf(catalog, mode).inputChars
  if (typeof max !== 'number' || !(max > 0)) return undefined
  const chars = inputChars(input)
  return chars > max ? `${site} ${mode}: this input is ${chars} characters; the bridge has read back at most ${max} whole` : undefined
}

/** §15.18 how a harness-default seat's model is named in our lines. */
export const HARNESS_DEFAULT_LABEL = "the harness's own default"

/** The catalog entry a seat names, or why it cannot be asked for. */
export function resolveSeat(seat: Pick<Peer, 'root' | 'route' | 'model' | 'effort'>, catalog: SiteCatalog | undefined): { ok: true; mode: string; model?: string; modelLabel?: string; label: string; effort?: string; harnessDefault?: true } | { ok: false; why: string } {
  const site = siteOfRoot(seat.root)
  if (!site) return { ok: false, why: `${seat.root} is not a bridge root` }
  if (!catalog) return { ok: false, why: `the bridge has published no catalog for ${site}` }
  if (catalog.drivable === false) return { ok: false, why: `the bridge cannot drive ${site} right now (signed out, or the site changed)` }
  const mode = catalog.modes.find((m) => m.id === seat.route)
  if (!mode) return { ok: false, why: `${site} has no mode "${seat.route}" in the bridge's catalog` }
  if (mode.address) return { ok: false, why: `${site} ${mode.id}: coding seats are not built yet` }
  if (mode.long === true) return { ok: false, why: `${site} ${mode.id}: long-running modes are not built yet` }
  if (mode.refusing) return { ok: false, why: mode.refusing.message?.trim() || `${site} ${mode.id}: the bridge is refusing this mode${mode.refusing.kind ? ` (${mode.refusing.kind})` : ''}` }
  const want = seat.model ?? ''
  const byLabel = want.startsWith('label:') ? want.slice(6) : undefined
  const program = catalog.kind === PROGRAM_KIND
  const name = program ? surfaceName(site, catalog.label) : `${site} ${mode.id}`
  if (isHarnessDefault(want)) {
    if (!DEFAULT_SURFACES.has(site)) return { ok: false, why: `${name} does not yet take its own default (your bridge takes one on ${[...DEFAULT_SURFACES].join(', ')}); name a model, or ask for a priority` }
    if (seat.effort) return { ok: false, why: `${name}: a seat on the harness's own default names no effort ("${seat.effort}")` }
    return { ok: true, mode: mode.id, label: HARNESS_DEFAULT_LABEL, harnessDefault: true }
  }
  // §14.11 (proposal §12) by label, by openrouter id, or by a program model's own id.
  const entry = modelEntryOf(mode.models, want)
  if (!entry) return { ok: false, why: `${name} does not list ${byLabel !== undefined ? `"${byLabel}"` : want}` }
  if (entry.state === 'locked') return { ok: false, why: `${name}: "${entry.label}" is locked on this plan` }
  // §14.11 a program request names its model by the catalog's id alone (programModelOf): a model listed without one cannot be asked for.
  if (program && !(typeof entry.id === 'string' && entry.id)) return { ok: false, why: `${name} lists "${entry.label}" without an id, so it cannot be asked for` }
  if (seat.effort) {
    const all = mode.effort?.values ?? []
    const own = mode.effort?.kind === 'ladder' ? all : effortValuesFor(all, entry)
    if (own.length < all.length && all.includes(seat.effort) && !own.includes(seat.effort)) return { ok: false, why: `${name}: "${entry.label}" takes the efforts ${own.join(', ')}; "${seat.effort}" is not one of them` }
    if (!own.includes(seat.effort)) return { ok: false, why: `${name}: effort "${seat.effort}" is not one of ${own.join(', ') || 'its values (none are named)'}` }
  }
  return { ok: true, mode: mode.id, label: entry.label, ...(byLabel !== undefined ? { modelLabel: byLabel } : { model: want }), ...(seat.effort ? { effort: seat.effort } : {}) }
}

export interface HeartbeatSeat {
  site: string
  drivable: boolean
  readAt?: unknown
}

/** `bridgeProblem` for an account that never paired a onebrowser. */
export const NOT_PAIRED = 'no bridge is paired with your account (pair it on the keys screen)'

export async function bridgeProblem(
  db: Firestore,
  uid: string,
  anonymous: boolean,
  now = Date.now(),
  sites: string[] = [],
  /** §14.8 the seat turns the council needs at its grading level, and at the other level. */
  need?: { turns: number; level: 1 | 2; other: number },
  /** §14.11 the sites that are program surfaces (checked by the heartbeat's `surfaces`), with their catalog labels. */
  programs: ReadonlyMap<string, unknown> = new Map(),
): Promise<string | undefined> {
  if (anonymous) return 'bridge seats need you signed in with Google and a paired bridge'
  const pairing = await db.doc(`users/${uid}/private/bridge`).get()
  if (!pairing.exists) return NOT_PAIRED
  const hb = await readHeartbeat(dbReader(db), uid, now)
  const seen = hb?.lastSeen
  const seenMs = typeof seen === 'number' ? seen : (seen as Timestamp | undefined)?.toMillis?.()
  if (!seenMs || now - seenMs > HEARTBEAT_MS) return `your bridge has not been seen for ${seenMs ? `${Math.round((now - seenMs) / 1000)} s` : 'ever'}; is the machine that runs your subscriptions on?`
  // §14.8 (87c286b): the driver that runs every web seat turn is signed out or out of allowance.
  // §14.11 the top-level driver is the Chrome driver's: a council of program seats only is not refused for it.
  const driver = driverLine(hb?.[DRIVER])
  if (driver && sites.some((s) => !programs.has(s))) return driver
  const web = sites.some((s) => !programs.has(s))
  // §14.12 a site whose only machine is off while another is on: that, not a sign-in, is what is wrong (as the page says it). Read only to word a refusal.
  const machineOff = async (site: string): Promise<string | undefined> =>
    mergedReaderOn() && onlyOffline((await readMerged(dbReader(db), uid, now, [])).nodes, site) ? `${site}: no machine that can use this is on right now` : undefined
  if (web && hb?.taking === false) {
    for (const s of sites) if (!programs.has(s)) { const off = await machineOff(s); if (off) return off }
    return 'your bridge is not taking requests right now'
  }
  const budget = hb?.budget as { used?: unknown; limit?: unknown } | undefined
  if (web && need?.turns && budget && typeof budget.used === 'number' && typeof budget.limit === 'number') {
    const left = Math.max(0, budget.limit - budget.used)
    const otherLevel = need.level === 1 ? 2 : 1
    const at = need.other === need.turns ? ' (the same at either grading level)' : ` at grading level ${need.level} (${need.other} at level ${otherLevel})`
    if (need.turns > left) return `your bridge has ${left} seat turn${left === 1 ? '' : 's'} left today; this council needs ${need.turns}${at}`
  }
  const seats = (hb?.seats as HeartbeatSeat[] | undefined) ?? []
  for (const site of sites) {
    // §14.11 a program surface: its own block in the heartbeat's `surfaces` (program missing or signed
    // out; plan allowance used up); without one, the per-site line as for a web site.
    if (programs.has(site)) {
      const why = surfaceProblem(hb, site, programs.get(site), now)
      if (why) return why
      if (surfaceOf(hb, site)) continue
    }
    const line = seats.find((x) => x?.site === site)
    if (line?.drivable === true) continue
    const off = await machineOff(site)
    if (off) return off
    if (!line) return `your bridge does not serve ${site}`
    return `your bridge cannot drive ${site} right now (signed out, or the site changed)`
  }
  return undefined
}

/** The site's web search tool in this mode (named only when the turn's grounding is on). */
export function webSearchTool(catalog: SiteCatalog | undefined, mode: string): string | undefined {
  const tools = catalog?.modes.find((m) => m.id === mode)?.tools ?? []
  return (tools.find((t) => t.does === 'search' && !t.long) ?? tools.find((t) => t.does === undefined && t.kind !== 'harness' && /web search|^search$/i.test(t.label)))?.label
}

/**
 * §14.7 why a seat's `tools` cannot be switched on, or undefined: each label must be one of its
 * mode's tools; research and anything long wait for start-and-check; tools that act for the
 * owner (browser, connector) are not offered (respond's input holds text other models wrote).
 */
export function seatToolsProblem(seat: Pick<Peer, 'root' | 'route' | 'tools' | 'acting'>, catalog: SiteCatalog | undefined): string | undefined {
  if (!seat.tools?.length) return undefined
  const site = siteOfRoot(seat.root) ?? seat.root
  const mode = modeOf(catalog, seat.route ?? '')
  for (const label of seat.tools) {
    const t = mode?.tools?.find((x) => x.label === label)
    const at = `${site} ${seat.route}: "${label}"`
    if (!t) return `${at} is not one of this mode's tools`
    if (t.does === 'research') {
      if (!longTaken(t)) return `${at} runs long: this site does not take a research run (start-and-check)`
      if (seat.tools.length > 1) return `${at} is a research run: a research seat takes no other tool`
      if (seat.acting === true) return `${at} is a research run: a research seat never acts for you`
      continue
    }
    if (t.long === true) return `${at} runs long: long tools other than research wait for start-and-check`
    if (t.does === 'browser' || t.does === 'connector') return `${at} acts for you (${t.does}): not offered, since a seat reads text other models wrote`
    if (t.does === undefined) return `${at}: the bridge does not say what this tool does`
    if (t.does !== 'search' && !MAKES.has(t.does)) return `${at} does something the council cannot account for (${t.does})`
  }
  return undefined
}

/**
 * §14.7 the labels a call carries: the seat's making tools on respond and on synthesize (when that
 * seat writes), its search switch on respond, and the site's web search on any step when the
 * turn's grounding is on. Never a making tool on grade or the gate.
 */
export function toolsFor(step: EventStep, seat: Pick<Peer, 'route' | 'tools'>, catalog: SiteCatalog | undefined, grounding: boolean): string[] {
  const mode = modeOf(catalog, seat.route ?? '')
  const out: string[] = []
  for (const label of seat.tools ?? []) {
    const does = mode?.tools?.find((x) => x.label === label)?.does
    if (!does) continue
    if (MAKES.has(does) && (step === 'respond' || step === 'synthesize')) out.push(label)
    if (does === 'search' && step === 'respond') out.push(label)
  }
  const search = grounding ? webSearchTool(catalog, seat.route ?? '') : undefined
  if (search) out.push(search)
  return [...new Set(out)]
}

/** §14.7: a mode whose catalog `temporary` is false runs only in an ordinary chat. */
export const ordinaryMode = (catalog: SiteCatalog | undefined, mode: string) => modeOf(catalog, mode)?.temporary === false

export function imagesOf(catalog: SiteCatalog | undefined, mode: string, named?: readonly string[]): Array<'temporary' | 'ordinary'> {
  const m = modeOf(catalog, mode)
  const own = (m?.tools ?? []).find((t) => t.does === 'image' && named?.includes(t.label) && Array.isArray(t.images))?.images
  const v: unknown = own ?? m?.images
  if (!Array.isArray(v)) return []
  return (['temporary', 'ordinary'] as const).filter((k) => v.includes(k))
}

/**
 * §14.7 a picture seat: a bridge seat that names, among its tools, one whose `does` is `image`.
 * A mode's `makes` alone does not make one.
 */
export function pictureSeat(seat: Pick<Peer, 'root' | 'route' | 'tools'>, catalog: SiteCatalog | undefined): boolean {
  if (!siteOfRoot(seat.root) || !seat.tools?.length) return false
  const tools = modeOf(catalog, seat.route ?? '')?.tools ?? []
  return seat.tools.some((label) => tools.find((t) => t.label === label)?.does === 'image')
}

export const onceOnly = (turn: { api?: { key?: string } } | undefined): boolean => turn?.api?.key === ''

export function sentAgain(r: { retry?: unknown; acting?: unknown; sent?: unknown; kind?: unknown; code?: unknown; driver?: unknown } | undefined, o: { program?: boolean } = {}): boolean {
  // §15.30 a request for the code alone: before Send the ask goes on to another plan, after it nobody sends it again.
  if (r?.driver === 'code') return false
  // §14.11 a program surface's request (programRetry): its own rule, whatever `retry` says.
  if (o.program) return programRetry(r)
  // Multi-node phase 0: a lost node is never sent again silently (the turn may have run), whatever `retry` says.
  if (r?.code === NODE_LOST) return false
  return r?.retry === true && (r.acting !== true || r.sent === false) && r.kind !== DRIVER_KIND && r.kind !== 'needs_input' && r.kind !== ALLOWANCE_KIND && r.kind !== NOT_IN_CATALOG_KIND
}

export const CRASH_KIND = 'crash' as const
export function programRetry(r: { retry?: unknown; kind?: unknown; code?: unknown } | undefined): boolean {
  if (!r) return false
  if (r.code === 'invalid' || r.code === 'auth_required' || r.code === NODE_LOST || r.kind === ALLOWANCE_KIND || r.kind === NOT_IN_CATALOG_KIND) return false
  if (r.code === 'unavailable' && (r.kind === CRASH_KIND || r.kind === BUSY_KIND)) return true
  return r.retry === true && r.kind !== DRIVER_KIND && r.kind !== 'needs_input'
}

export const RETRY_AFTER = 'retryAfter' as const
export const BUSY_KIND = 'busy' as const
export const RETRY_WAIT = { busy: 120_000, max: 600_000 } as const
export function retryWaitMs(r: { kind?: unknown; retryAfter?: unknown } | undefined): number | undefined {
  const s = typeof r?.retryAfter === 'number' && Number.isFinite(r.retryAfter) && r.retryAfter > 0 ? r.retryAfter : undefined
  if (s !== undefined) return Math.min(Math.round(s * 1000), RETRY_WAIT.max)
  return r?.kind === BUSY_KIND ? RETRY_WAIT.busy : undefined
}

export const GEMINI_SITE = 'gemini.google.com'
export const GOOGLE_SKIP_WHY = 'a Google model beside a Gemini picture seat makes the site refuse to draw'

// googleServed (pure, shared with pool.ts) lives in google-served.ts.
export { googleServed }

/** A cascade's source filter with the rule applied: `on`, every Google-served source is left out. */
export function withoutGoogle<S extends { host: string; id: string }>(on: boolean, fits?: (s: S) => boolean): ((s: S) => boolean) | undefined {
  return on ? (s: S) => !googleServed('', s) && (fits ? fits(s) : true) : fits
}

/** Whether the turn has a picture seat on gemini.google.com (the rule above applies to the whole turn). */
export function geminiPictureTurn(peers: Peer[], catalogOf: (site: string) => SiteCatalog | undefined): boolean {
  return peers.some((p) => siteOfRoot(p.root) === GEMINI_SITE && pictureSeat(p, catalogOf(GEMINI_SITE)))
}

export function chatFor(step: EventStep, catalog: SiteCatalog | undefined, mode: string, seat?: Pick<Peer, 'root' | 'tools'>, o: ChatOpts = {}): 'temporary' | 'ordinary' | undefined {
  const chat = chatBase(step, catalog, mode, seat, o)
  if (chat === 'ordinary' || !o.named || (step !== 'grade' && step !== 'synthesize')) return chat
  if (temporaryOffersCall(catalog, mode, o.named)) return chat
  if (step === 'grade' && !(o.gradeModelInOrdinary ?? GRADE_MODEL_IN_ORDINARY)) return chat
  return 'ordinary'
}

/** §14.7c what chatFor and bridgeTakes read besides the catalog: tests' `everyStep`, the call's `named` model and effort, a test's `gradeModelInOrdinary`. */
export interface ChatOpts {
  everyStep?: boolean
  named?: NamedCall
  gradeModelInOrdinary?: boolean
}

function chatBase(step: EventStep, catalog: SiteCatalog | undefined, mode: string, seat?: Pick<Peer, 'root' | 'tools'>, o: { everyStep?: boolean } = {}): 'temporary' | 'ordinary' | undefined {
  // §14.7c (78bc00c, ACTING_EVERY_STEP on) a step the mode requires acting on runs in an ordinary chat
  // (gemini's task: its temporary chat is not proven with acting), whatever the mode's `temporary`.
  if ((step === 'grade' || step === 'synthesize') && actsOnStep(catalog, mode, step, o.everyStep)) return 'ordinary'
  if (step === 'synthesize') return synthesizeChat(catalog, mode, seat, o)
  if (step === 'grade') return ordinaryMode(catalog, mode) ? 'ordinary' : undefined
  if (step !== 'respond') return undefined
  if (seat && pictureSeat({ ...seat, route: mode }, catalog)) {
    const kinds = imagesOf(catalog, mode, seat.tools)
    if (kinds.includes('temporary') && !kinds.includes('ordinary')) return 'temporary'
  }
  return 'ordinary'
}

export function synthesizeChat(catalog: SiteCatalog | undefined, mode: string, seat?: Pick<Peer, 'root' | 'tools'>, o: { everyStep?: boolean } = {}): 'ordinary' | undefined {
  if (actsOnStep(catalog, mode, 'synthesize', o.everyStep)) return 'ordinary'
  const m = modeOf(catalog, mode)
  const site = catalog?.temporaryChat
  if (!m || !site || typeof site.label !== 'string' || !site.label || m.temporary !== true) return 'ordinary'
  for (const label of toolsFor('synthesize', { route: mode, tools: seat?.tools }, catalog, false)) {
    const does = m.tools?.find((t) => t.label === label)?.does
    if (!does || !MAKES.has(does)) continue
    if (does !== 'image' || !imagesOf(catalog, mode, seat?.tools).includes('temporary')) return 'ordinary'
  }
  return undefined
}

export const JUDGE_NOT_USED_LINE =
  'bloomwinnow: the judge named for this seat was not used: a seat grades its peers itself, on its own mode and model, never through a stand-in'

/** The three council steps a bridge mode may take (§5.4 `steps`). */
export const COUNCIL_STEPS = ['respond', 'grade', 'synthesize'] as const

export function stepsOf(catalog: SiteCatalog | undefined, mode: string): string[] {
  const v = modeOf(catalog, mode)?.steps
  return Array.isArray(v) ? COUNCIL_STEPS.filter((s) => v.includes(s)) : [...COUNCIL_STEPS]
}
/**
 * §14.7c the council steps on which a mode requires acting, from its catalog `actingSteps` (contract
 * 1.3.31-draft §5.4): the list as published, its known words only; none when the field is absent or
 * not a list.
 */
export function actingStepsOf(catalog: SiteCatalog | undefined, mode: string): string[] {
  const v = modeOf(catalog, mode)?.actingSteps
  return Array.isArray(v) ? COUNCIL_STEPS.filter((s) => v.includes(s)) : []
}
/** §14.7c whether ACTING_EVERY_STEP (or a test's `everyStep`) is on and the mode requires acting on this step. */
export const actsOnStep = (catalog: SiteCatalog | undefined, mode: string, step: string, everyStep?: boolean): boolean =>
  (everyStep ?? ACTING_EVERY_STEP) && actingStepsOf(catalog, mode).includes(step)
/** Whether the mode takes this council step (a step that is not a council step, such as the gate, is never at a site). */
export const takesStep = (catalog: SiteCatalog | undefined, mode: string, step: string): boolean => stepsOf(catalog, mode).includes(step)
/** §14.7c the refusal of a call whose step the mode's `steps` does not list: said before anything is sent. */
export const stepRefusal = (site: string, label: string, steps: readonly string[], step: string) =>
  `${site} ${label} takes only ${steps.length ? steps.join(', ') : 'no council step'} (its catalog's steps), not ${step}: not sent`

export const GRADE_IN_ORDINARY = true

export const GRADE_MODEL_IN_ORDINARY = true

/**
 * §14.7c why a bridge seat cannot be a council seat because its mode cannot take a grade, or
 * undefined: a long harness (the catalog's `long`), a mode whose `steps` lacks `grade` (stepsOf),
 * or a mode with no temporary chat while GRADE_IN_ORDINARY is off. A seat grades itself
 * (no stand-in), so a seat that cannot grade cannot sit on a council that grades.
 */
export function gradeProblem(seat: Pick<Peer, 'id' | 'root' | 'route'>, catalog: SiteCatalog | undefined, o: { gradeInOrdinary?: boolean; everyStep?: boolean; named?: NamedCall; gradeModelInOrdinary?: boolean } = {}): string | undefined {
  const site = siteOfRoot(seat.root)
  if (!site) return undefined
  const m = modeOf(catalog, seat.route ?? '')
  const label = m?.label ?? seat.route ?? ''
  if (m?.long === true) return `peer ${seat.id}: ${site} ${label} is a long-running harness and cannot grade its peers, so it cannot be a council seat (a seat grades itself, never through a stand-in)`
  const steps = stepsOf(catalog, seat.route ?? '')
  if (!steps.includes('grade'))
    return steps.length === 1 && steps[0] === 'respond'
      ? `peer ${seat.id}: ${site} ${label} takes only an acting answer and cannot grade its peers, so it cannot be a council seat (a seat grades itself, never through a stand-in)`
      : `peer ${seat.id}: ${site} ${label} takes only ${steps.join(', ') || 'no council step'} and cannot grade its peers, so it cannot be a council seat (a seat grades itself, never through a stand-in)`
  const acts = actingStepsOf(catalog, seat.route ?? '')
  if (acts.includes('grade') && !(o.everyStep ?? ACTING_EVERY_STEP))
    return `peer ${seat.id}: ${site} ${label} acts on ${acts.length === COUNCIL_STEPS.length ? 'every step' : acts.join(', ')}, and your bridge does not yet send a grade with acting there, so it cannot sit with other seats for now (a seat grades itself, never through a stand-in); use it alone, or pick another mode of ${site}`
  if (!(o.gradeInOrdinary ?? GRADE_IN_ORDINARY) && ordinaryMode(catalog, seat.route ?? ''))
    return `peer ${seat.id}: ${site} ${label} has no temporary chat, and your bridge does not yet take a grade in an ordinary chat there, so it cannot sit with other seats for now (a seat grades itself, never through a stand-in); use it alone, or pick another mode of ${site}`
  if (o.named && !(o.gradeModelInOrdinary ?? GRADE_MODEL_IN_ORDINARY) && !ordinaryMode(catalog, seat.route ?? '') && !actsOnStep(catalog, seat.route ?? '', 'grade', o.everyStep) && !temporaryOffersCall(catalog, seat.route ?? '', o.named))
    return `peer ${seat.id}: ${site} ${label}'s temporary chat does not offer this seat's model and effort, and your bridge does not yet take a grade in an ordinary chat that names them, so it cannot sit with other seats for now (a seat grades itself, never with another model); use it alone, or pick another model or mode of ${site}`
  return undefined
}

export const laterTurnRefusal = (id: string, site: string, label: string, steps: readonly string[]) =>
  `peer ${id}: ${site} ${label} acts on ${steps.length === COUNCIL_STEPS.length ? 'every step' : steps.join(', ')}, and your bridge does not yet act on a later turn of a conversation, so it cannot take part here; start a new conversation, or pick another mode of ${site}`
export const apiActingRefusal = (id: string, site: string, label: string, steps: readonly string[]) =>
  `peer ${id}: ${site} ${label} acts on ${steps.length === COUNCIL_STEPS.length ? 'every step' : steps.join(', ')}, and a turn through the API does not act there, so it cannot take part; use it from the page, or pick another mode of ${site}`
/** §14.7c apiActingRefusal for this seat on an API turn, or undefined. `respondActs`: API_ACTING is on and the seat asked for acting. */
export function apiActingProblem(seat: Pick<Peer, 'id' | 'root' | 'route'>, catalog: SiteCatalog | undefined, o: { alone: boolean; respondActs: boolean }): string | undefined {
  const site = siteOfRoot(seat.root)
  if (!site) return undefined
  const acts = actingStepsOf(catalog, seat.route ?? '')
  if (!acts.length) return undefined
  const runs = o.alone ? ['respond'] : [...COUNCIL_STEPS]
  const blocked = runs.some((s) => acts.includes(s) && !(s === 'respond' && o.respondActs))
  return blocked ? apiActingRefusal(seat.id, site, modeOf(catalog, seat.route ?? '')?.label ?? seat.route ?? '', acts) : undefined
}
/** §14.7c laterTurnRefusal for this seat when its mode's `actingSteps` is not empty, or undefined (asked only on a later turn). */
export function laterTurnProblem(seat: Pick<Peer, 'id' | 'root' | 'route'>, catalog: SiteCatalog | undefined): string | undefined {
  const site = siteOfRoot(seat.root)
  if (!site) return undefined
  const acts = actingStepsOf(catalog, seat.route ?? '')
  if (!acts.length) return undefined
  return laterTurnRefusal(seat.id, site, modeOf(catalog, seat.route ?? '')?.label ?? seat.route ?? '', acts)
}

/** Text as a web chat takes it: a seat's wire is text already; any part that is not text is a manifest line, never JSON. */
function seatContent(c: unknown): string {
  if (typeof c === 'string') return c
  if (Array.isArray(c)) return c.map((p: { type?: string; text?: string }) => (p?.type === 'text' ? (p.text ?? '') : '[an attachment: not shown on this wire]')).join('')
  return String(c ?? '')
}

export function seatInput(messages: Array<{ role: ChatMessage['role']; content: unknown }>, { recall = false }: { recall?: boolean } = {}): Array<{ role: 'system' | 'user'; content: string }> {
  const ms = messages.map((m) => ({ role: m.role, content: seatContent(m.content) }))
  if (ms.every((m) => m.role === 'system' || m.role === 'user')) return ms as Array<{ role: 'system' | 'user'; content: string }>
  const system = ms.filter((m) => m.role === 'system').map((m) => ({ role: 'system' as const, content: m.content }))
  const rest = ms.filter((m) => m.role !== 'system')
  const n = rest.length
  const asked = recall && n >= 3 && rest[n - 1]!.role === 'user' && rest[n - 2]!.role === 'assistant' && rest[n - 3]!.role === 'user'
  let last = rest.length - 1
  while (last >= 0 && rest[last]!.role !== 'user') last--
  const earlier = asked ? rest.slice(0, n - 3) : last >= 0 ? rest.slice(0, last) : rest
  let prompts = 0
  let answers = 0
  const blocks = earlier.map((m) => `[${m.role === 'user' ? `Earlier prompt ${++prompts}` : m.role === 'assistant' ? `Earlier answer ${++answers}` : `Earlier ${m.role} message`}]\n${m.content.trim()}`)
  const now = asked
    ? [
        `[The prompt to answer]\n${rest[n - 3]!.content.trim()}`,
        `[Your question]\n${rest[n - 2]!.content.trim()}`,
        `[The reply to your question]\n${rest[n - 1]!.content.trim()}`,
        'Now answer the prompt to answer above, taking the reply into account.',
      ]
    : last >= 0
      ? [`[The prompt to answer now]\n${rest[last]!.content.trim()}`, ...rest.slice(last + 1).map((m) => `[${m.role}]\n${m.content.trim()}`)]
      : []
  const head = blocks.length ? ['The conversation so far, in order:', ...blocks] : []
  return [...system, { role: 'user', content: [...head, ...now].join('\n\n') }]
}

/** A request id that is the same in every leg for the same call. */
export const requestIdOf = (tid: string, callKey: string) => `brq_${tid}_${createHash('sha256').update(callKey).digest('hex').slice(0, 16)}`

export interface DownloadBody {
  url: string
  uploadUrl: string
  maxHeight: number
  maxDurationSec: number
}
export const DOWNLOAD_LANE: Lane = { program: 'download', parallel: 1 }
export const DOWNLOAD_TTL_MS = 120 * 60_000

export interface RequestBody {
  /** §15.28 B the run was asked with keep: false: the computer removes what the turn leaves there when it ends, and says what it could not (`response.kept`, `error.kept`). Programs only; absent otherwise. */
  keep?: false
  site: string
  /** The catalog mode id; §14.11 absent on a program surface that publishes no modes (its one implicit mode). */
  mode?: string
  tools: string[]
  model?: string
  modelLabel?: string
  effort?: string
  input: Array<{ role: string; content: string }>
  step: EventStep
  deadline_ms: number | null
  /** §14.3: on every step, and only, for a mode the catalog marks searchAlwaysOn. */
  acceptSiteSearch?: true
  /**
   * §14.7c as chatFor decides it: `ordinary` on respond (a gemini picture seat's apart); on
   * synthesize as synthesizeChat, then a file its temporary chat does not take; on grade only for
   * such a file (gradeChat); absent means temporary.
   */
  chat?: 'temporary' | 'ordinary'
  /** §14.9 the files the seat is sent (the last `user` item's), each in the outbox; absent: none. */
  [REQUEST_FILES]?: OutboxFile[]
  [ACTING]?: true
  /** §14.10 a long run's start: respond only, the research tool alone, an ordinary chat, no files, never acting. */
  [LONG]?: true
  /** §14.3 the seat asked for the answer's links: its respond request only (never a recall, a judge's call, a grade or a synthesis). */
  [LINKS]?: true
  [ANSWER_QUESTIONS_FIELD]?: true
  [GRANT_PROCEED_FIELD]?: true
  /** §14.11 a program seat's permission level, one of the surface's `permissions`, on every step; absent: the program's default. */
  permissions?: string
  /** §15.30 only onebrowser's code may work it, never Claude's driver (codeseat.ts); with one named `site`, never with `candidates`. */
  driver?: typeof BY_CODE
  group?: string
  candidates?: Array<{ site: string; sub: string; model: string; effort?: string }>
}

/**
 * §14.12 (multi-node §10.7) the node an answer that says `running` names beside `run`: kept (`kept`, what an earlier answer of the run named)
 * when this one names none, and ignored when it is not a node name. The check that resumes the run names it (§4.4).
 */
export const runNodeOf = (rec: { node?: unknown } | undefined, kept?: string): string | undefined => (typeof rec?.node === 'string' && NODE_NAME.test(rec.node) ? rec.node : kept)

/** §14.10 a check on a long run (its own request id; `deadline_ms` as a turn's). */
export interface CheckBody {
  [CHECK]: { run: string }
  deadline_ms: number | null
}

/**
 * §14.11 the request's queue as written on it (LANE), read field by field; undefined for a web
 * site's request (and for anything malformed, which is then queued as a web request is).
 */
export function laneOf(v: unknown): Lane | undefined {
  if (!v || typeof v !== 'object') return undefined
  const { program, parallel } = v as { program?: unknown; parallel?: unknown }
  if (typeof program !== 'string' || !program) return undefined
  return { program, parallel: Number.isInteger(parallel) && (parallel as number) >= 1 ? (parallel as number) : PROGRAM_PARALLEL_DEFAULT }
}

/** §14.11 a program surface's own limit from its catalog: `parallel` when a whole number of at least 1, else 1. */
export const parallelOf = (catalog: { parallel?: unknown } | undefined): number =>
  Number.isInteger(catalog?.parallel) && (catalog!.parallel as number) >= 1 ? (catalog!.parallel as number) : PROGRAM_PARALLEL_DEFAULT

/**
 * §14.3/§14.11 whether a request in this lane may open beside the requests already open or working
 * (`active`, their lanes): a web request when no web request is; a program request when its surface
 * has fewer than its `parallel` and all program surfaces together fewer than PROGRAM_TOTAL. Web and
 * program requests never count against each other.
 */
export function mayOpen(lane: Lane | undefined, active: ReadonlyArray<Lane | undefined>, total = PROGRAM_TOTAL): boolean {
  return mayOpenIn({ lane }, active.map((lane) => ({ lane })), { ...FALLBACK_LIMITS, programTotal: total })
}

export const LIMIT_CEILING = 16
export interface Limits {
  /** web requests open or working at once, across the web sites (each site is also held to its catalog `parallel`) */
  webTotal: number
  /** program requests open or working at once across all surfaces (the download lane counts here too) */
  programTotal: number
  /** the download lane's own parallel */
  downloadTotal: number
}
export const FALLBACK_LIMITS: Readonly<Limits> = { webTotal: 1, programTotal: PROGRAM_TOTAL, downloadTotal: 1 }
const limitOf = (v: unknown, fallback: number): number => {
  const value = v && typeof v === 'object' ? (v as { value?: unknown }).value : undefined
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? Math.min(value, LIMIT_CEILING) : fallback
}
/** §28 the limits a heartbeat publishes (the document's data), each read alone: a bad or missing one is its fallback. */
export function queueLimitsOf(hb: unknown): Limits {
  const l = hb && typeof hb === 'object' ? (hb as { limits?: unknown }).limits : undefined
  const o = l && typeof l === 'object' ? (l as Record<string, unknown>) : {}
  return { webTotal: limitOf(o.webTotal, FALLBACK_LIMITS.webTotal), programTotal: limitOf(o.programTotal, FALLBACK_LIMITS.programTotal), downloadTotal: limitOf(o.downloadTotal, FALLBACK_LIMITS.downloadTotal) }
}

/** A request open, working or asking to open: its lane (a program's) and, for a web request, its site (the request body's `site`). */
export interface Slot {
  lane?: Lane | undefined
  site?: string | undefined
}

export function mayOpenIn(slot: Slot, active: ReadonlyArray<Slot>, limits: Limits = FALLBACK_LIMITS, siteParallel = 1): boolean {
  const lane = slot.lane
  if (!lane) {
    const web = active.filter((a) => !a.lane)
    return web.length < limits.webTotal && web.filter((a) => (a.site ?? '') === (slot.site ?? '')).length < siteParallel
  }
  const programs = active.filter((a) => !!a.lane)
  const parallel = lane.program === DOWNLOAD_LANE.program ? limits.downloadTotal : lane.parallel
  return programs.length < limits.programTotal && programs.filter((a) => a.lane!.program === lane.program).length < parallel
}

export async function enqueue(db: Firestore, uid: string, rid: string, body: RequestBody | CheckBody | DownloadBody, turn: { cid: string; tid: string; eventId: string; peerId: string }, now = Date.now(), lane?: Lane, route: 'seat' | 'video' = 'seat', node?: string): Promise<'open' | 'queued' | 'exists' | 'expired' | 'cancelled'> {
  const ref = requestsOf(db, uid).doc(rid)
  const status = await db.runTransaction(async (tx) => {
    if ((await tx.get(ref)).exists) return 'exists' as const
    const active = await tx.get(requestsOf(db, uid).where('status', 'in', ['open', 'working']))
    const owner = await tx.get(awayMark(db, uid))
    const site = typeof (body as { site?: unknown }).site === 'string' ? (body as { site: string }).site : undefined
    const read = await readHeartbeatAndCatalogs(txReader(db, tx), uid, !lane && site ? [site] : [], now)
    const hbTx = read.heartbeat
    const limits = queueLimitsOf(hbTx)
    const siteParallel = !lane && site ? parallelOf(read.catalogs.get(site)) : PROGRAM_PARALLEL_DEFAULT
    const at = Timestamp.fromMillis(now)
    const laneField = lane ? { [LANE]: { program: lane.program, parallel: lane.parallel } } : {}
    // §14.8: after a request closed for not being taken, a new one closes the same way while the
    // bridge is still away (its seat fails at once, as the queue did).
    const hbNow = owner.exists ? hbTx : undefined
    // §15.30 a request for the code alone opens at once or is never sent: written closed, so its seat moves on by the same path as any answer.
    // Whether the code can work was read from its own field, not `taking`, which is Claude's driver's.
    if (isByCode(body)) {
      const away = bridgeStale(hbTx, now)
      if (away || !mayOpenIn({ site }, active.docs.map(slotOf), limits, siteParallel)) {
        tx.create(ref, { route, body: { ...body, deadline_ms: null }, requestId: rid, status: 'cancelled', error: { code: 'cancelled', message: away ? CODE_AWAY_LINE : CODE_BUSY_LINE, detail: { kind: CODE_KIND } }, createdAt: at, finishedAt: at, expireAt: Timestamp.fromMillis(now + 24 * 3600_000), turn })
        return 'cancelled' as const
      }
    } else
    if (owner.exists && (route === 'video' ? bridgeStale(hbNow, now) : bridgeAway(hbNow, now))) {
      tx.create(ref, { route, body: route === 'video' ? body : { ...body, deadline_ms: null }, requestId: rid, status: 'expired', error: { code: 'expired', message: awayLine(hbNow) }, createdAt: at, finishedAt: at, expireAt: Timestamp.fromMillis(now + 24 * 3600_000), turn, ...laneField })
      return 'expired' as const
    }
    const open = mayOpenIn({ lane, ...(site ? { site } : {}) }, active.docs.map(slotOf), limits, siteParallel)
    // §14.7e 900 s for a request that carries either owner field, else twelve minutes (a check ten); §14.11 a program's thirty.
    const ttl = requestTtlOf(body, lane)
    tx.create(ref, {
      route,
      body: route === 'video' ? body : { ...body, deadline_ms: open ? now + ttl : null },
      requestId: rid,
      status: open ? 'open' : 'queued',
      ...(node ? { node } : {}),
      createdAt: at,
      ...(open ? { openedAt: at, deadlineAt: Timestamp.fromMillis(now + ttl) } : {}),
      expireAt: Timestamp.fromMillis(now + 24 * 3600_000),
      turn,
      ...laneField,
    })
    return open ? ('open' as const) : ('queued' as const)
  })
  await db.doc(`bridgeOwners/${uid}`).set({ uid, at: now }).catch(() => {})
  return status
}

/** Close a request from our side (expired, cancelled) when it is still ours to close. */
export async function closeRequest(db: Firestore, ref: DocumentReference, status: 'expired' | 'cancelled', why: string, kind?: string): Promise<boolean> {
  return db.runTransaction(async (tx) => {
    const r = await tx.get(ref)
    const s = r.get('status') as string | undefined
    if (!r.exists || !s || TERMINAL.has(s)) return false
    tx.update(ref, { status, error: { code: status, message: why, ...(kind ? { detail: { kind } } : {}) }, finishedAt: Timestamp.now() })
    return true
  })
}

/**
 * §15.30 close a request for the code that no computer has taken: only while it is `open` with no `startedAt`. False when it was taken in the
 * meantime (its answer is then waited for) or is closed already.
 */
export async function closeUntakenCode(db: Firestore, ref: DocumentReference): Promise<boolean> {
  return db.runTransaction(async (tx) => {
    const r = await tx.get(ref)
    if (!r.exists || r.get('status') !== 'open' || r.get('startedAt') || !isByCode(r.get('body'))) return false
    tx.update(ref, { status: 'cancelled', error: { code: 'cancelled', message: CODE_UNTAKEN_LINE, detail: { kind: CODE_KIND } }, finishedAt: Timestamp.now() })
    return true
  })
}

/**
 * Multi-node §14: the surfaces a request asks for, by name: its program's (a request with a lane; the download lane is no surface), its
 * web site's, or, for a placed respond, every candidate's. Empty for a download.
 */
function surfacesAsked(d: { get(path: string): unknown }): string[] {
  const lane = laneOf(d.get(LANE))
  if (lane?.program === DOWNLOAD_LANE.program) return []
  const body = d.get('body') as { site?: unknown; candidates?: unknown } | undefined
  const placed = Array.isArray(body?.candidates) ? (body!.candidates as Array<{ site?: unknown }>).map((c) => c?.site).filter((x): x is string => typeof x === 'string' && !!x) : []
  if (placed.length) return placed
  const one = lane ? lane.program : body?.site
  return typeof one === 'string' && one ? [one] : []
}

/**
 * Multi-node §14: whether a fresh machine serves a surface (the merged reading): a program surface is up when a fresh node publishes
 * its catalog; a web site, when a fresh web node lists it in its seats. A merged heartbeat with no `seats` list says nothing of the web
 * (no web node was ever paired): that is not "nobody serves it".
 */
function surfaceServed(read: { heartbeat: Record<string, unknown> | undefined; catalogs: ReadonlyMap<string, Record<string, unknown> | undefined> }, name: string, kind: 'program' | 'web' | 'either'): boolean {
  const seats = read.heartbeat?.seats
  const listed = Array.isArray(seats) ? seats.some((x) => (x as { site?: unknown } | undefined)?.site === name) : undefined
  const published = !!read.catalogs.get(name)
  if (kind === 'program') return published
  if (kind === 'web') return listed === undefined ? true : listed
  return published || listed !== false
}

export function notServedLine(names: ReadonlyArray<string>): string {
  const list = names.map((n) => surfaceName(n)).join(', ')
  return `${list}: no machine of yours that is on now serves ${names.length > 1 ? 'any of them' : 'it'}; the request was not taken for ${NOT_TAKEN_MS / 1000} s and was closed`
}

export async function dispatch(db: Firestore, uid: string, now = Date.now()): Promise<string | undefined> {
  const col = requestsOf(db, uid)
  const active = (await col.where('status', 'in', ['open', 'working']).get()).docs
  let read: { heartbeat: Record<string, unknown> | undefined; catalogs: ReadonlyMap<string, Record<string, unknown> | undefined> } | undefined
  const merged = mergedReaderOn()
  for (const d of active) {
    if (d.get('status') !== 'open' || d.get('startedAt')) continue
    // §15.30 a request for the code has its own, shorter wait (a waiting leg closes it first; this is for one that is gone).
    if (isByCode(d.get('body'))) {
      if (now - (msOf(d.get('openedAt')) ?? msOf(d.get('createdAt')) ?? now) >= CODE_UNTAKEN_MS) await closeUntakenCode(db, d.ref)
      continue
    }
    if (!read) {
      if (merged) {
        const names = new Set<string>()
        for (const a of active) if (a.get('status') === 'open' && !a.get('startedAt')) for (const n of surfacesAsked(a)) names.add(n)
        read = await readHeartbeatAndCatalogs(dbReader(db), uid, [...names], now)
      } else read = { heartbeat: await readHeartbeat(dbReader(db), uid, now), catalogs: new Map() }
    }
    const hb = read.heartbeat
    const program = !!laneOf(d.get(LANE))
    const gone = bridgeStale(hb, now)
    if (!notTaken(d.data(), program ? gone : bridgeAway(hb, now), now)) {
      // Not away: is it a surface nobody serves?
      if (merged && notTaken(d.data(), true, now)) {
        const names = surfacesAsked(d)
        const kind = Array.isArray((d.get('body') as { candidates?: unknown } | undefined)?.candidates) ? 'either' : laneOf(d.get(LANE)) ? 'program' : 'web'
        if (names.length && !names.some((n) => surfaceServed(read!, n, kind))) {
          const line = notServedLine(names)
          // A placed respond (candidates) lists every surface it may go to and none is served: nothing to move on to, so it carries no marker.
          const marker = kind === 'either' ? undefined : NOT_SERVED_KIND
          if (await closeRequest(db, d.ref, 'expired', line, marker)) {
            // The queued requests of the same surface, never another's.
            const key = names.join('|')
            for (const q of (await col.where('status', '==', 'queued').get()).docs) if (surfacesAsked(q).join('|') === key) await closeRequest(db, q.ref, 'expired', line, marker)
          }
        }
      }
      continue
    }
    // Marked before the close, so the dispatch its close triggers opens nothing either.
    await awayMark(db, uid).set({ uid, at: now })
    // §14.8: the driver's own reason when it cannot run, else the bridge is not taking requests.
    const line = gone ? NOT_TAKING_LINE : awayLine(hb)
    if (await closeRequest(db, d.ref, 'expired', line)) {
      for (const q of (await col.where('status', '==', 'queued').get()).docs) if (gone || !laneOf(q.get(LANE))) await closeRequest(db, q.ref, 'expired', line)
      return undefined
    }
  }
  for (const d of active) {
    const dl = (d.get('deadlineAt') as Timestamp | undefined)?.toMillis()
    if (dl && dl < now) await closeRequest(db, d.ref, 'expired', 'the bridge did not answer by the deadline')
  }
  return db.runTransaction(async (tx) => {
    const active = await tx.get(col.where('status', 'in', ['open', 'working']))
    const slots = active.docs.map(slotOf)
    const queued = await tx.get(col.where('status', '==', 'queued'))
    const order = queued.docs.sort((a, b) => (a.get('createdAt') as Timestamp).toMillis() - (b.get('createdAt') as Timestamp).toMillis())
    const names = [...new Set(order.map((d) => { const l = laneOf(d.get(LANE)); return l ? (l.program === DOWNLOAD_LANE.program ? undefined : l.program) : (slotOf(d).site) }).filter((x): x is string => !!x))]
    const read = await readHeartbeatAndCatalogs(txReader(db, tx), uid, names, now)
    const hbOpen = read.heartbeat
    const limits = queueLimitsOf(hbOpen)
    const current = new Map<string, number | undefined>()
    for (const name of names) {
      const data = read.catalogs.get(name)
      current.set(name, data ? parallelOf(data) : undefined)
    }
    // Each lane opens its oldest that fits; a web request never waits on a program one, nor the reverse.
    const opens = order.filter((d) => {
      const slot = slotOf(d)
      const own = slot.lane ? current.get(slot.lane.program) : undefined
      const lane = slot.lane && own !== undefined ? { ...slot.lane, parallel: own } : slot.lane
      const siteParallel = !slot.lane && slot.site ? current.get(slot.site) ?? PROGRAM_PARALLEL_DEFAULT : PROGRAM_PARALLEL_DEFAULT
      if (!mayOpenIn({ ...slot, lane }, slots, limits, siteParallel)) return false
      slots.push(slot)
      return true
    })
    if (!opens.length) return undefined
    const owner = await tx.get(awayMark(db, uid))
    let opening = opens
    if (owner.exists) {
      const hbTx = hbOpen
      const at = Timestamp.fromMillis(now)
      if (bridgeStale(hbTx, now)) {
        for (const q of queued.docs) tx.update(q.ref, { status: 'expired', error: { code: 'expired', message: awayLine(hbTx) }, finishedAt: at })
        return undefined
      }
      if (bridgeAway(hbTx, now)) {
        for (const q of queued.docs) if (!laneOf(q.get(LANE))) tx.update(q.ref, { status: 'expired', error: { code: 'expired', message: awayLine(hbTx) }, finishedAt: at })
        opening = opens.filter((d) => !!laneOf(d.get(LANE)))
        if (!opening.length) return undefined
      } else {
        tx.delete(owner.ref)
      }
    }
    for (const next of opening) {
      const ttl = requestTtlOf(next.get('body'), laneOf(next.get(LANE)))
      tx.update(next.ref, { status: 'open', openedAt: Timestamp.fromMillis(now), deadlineAt: Timestamp.fromMillis(now + ttl), ...(next.get('route') === 'video' ? {} : { 'body.deadline_ms': now + ttl }) })
    }
    return opening[0]!.id
  })
}

export async function expireOwnerRequests(db: Firestore, uid: string, why: string): Promise<number> {
  let n = 0
  for (const d of (await requestsOf(db, uid).where('status', 'in', ['queued', 'open', 'working']).get()).docs) if (await closeRequest(db, d.ref, 'expired', why)) n++
  return n
}

export async function expireNodeRequests(db: Firestore, uid: string, node: string, why: string): Promise<number> {
  let n = 0
  for (const d of (await requestsOf(db, uid).where('status', 'in', ['open', 'working']).get()).docs) {
    const w = d.get('worker')
    if ((typeof w === 'string' && w ? w : DEFAULT_NODE) !== node) continue
    if (await closeRequest(db, d.ref, 'expired', why)) n++
  }
  return n
}

export async function cancelTurnRequests(db: Firestore, uid: string, tid: string): Promise<number> {
  const col = requestsOf(db, uid)
  let n = 0
  for (const d of (await col.where('turn.tid', '==', tid).get()).docs) if (await closeRequest(db, d.ref, 'cancelled', 'the turn was cancelled')) n++
  if (n) await dispatch(db, uid)
  return n
}

export function fnv(text: string): string {
  let h = 0x811c9dc5
  for (const b of Buffer.from(text.replace(/\r\n?/g, '\n'), 'utf8')) {
    h ^= b
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

export interface BridgeOutcome {
  ok: boolean
  text: string
  /** §14.7d what an acting tool did, in the site's words (at most 50 items of 300 characters); `actionsCut` when more were shown. */
  actions?: Array<{ text: string }>
  actionsCut?: true
  /** §14.3 the answer's links, cleaned (linksOf). */
  links?: Array<{ url: string; label: string }>
  linksTruncated?: true
  linksDropped?: number
  /** §14.3 the read was asked for and failed (only beside an empty `links`). */
  linksRead?: false
  /** §14.3 a Gemini links turn's source chips: shown, and read into `links` (chipsOf). */
  chips?: { shown: number; read: number }
  answered?: AnsweredItem[]
  answeredDropped?: number
  granted?: GrantedItem[]
  grantedDropped?: number
  /** §14.11 a program's own record of its steps (`response.trace`) as trace items (programTraceOf). */
  programTrace?: TraceItem[]
  error?: string
  aborted?: boolean
  finish?: string
  /** What the event records under `bridge` (Event.bridge's fields beyond requestId, site, mode). */
  record: {
    status: string
    by?: unknown
    input?: { chars: number; fnv: string | number; rawDiffers?: boolean; reformatted?: true; files?: Array<{ n: number; sha256: string }> }
    reply?: { chars: number; fnv: string | number; from?: string; rendered?: { chars: number; fnv: string | number } }
    finish?: string
    code?: string
    kind?: string
    artifacts?: number
    /** §14.7 `response.media`: what the reply element held beside its text, as your bridge counted it. */
    media?: { images?: number; downloads?: number }
    retry?: true
    sent?: boolean
    retryAfter?: number
    /** §14.7e `needs_input`'s `detail.address`: the conversation at the seat's own site, https only (addressOf). */
    address?: string
    /** §14.11 kind `allowance`'s `detail.until`: when the plan resets (an ISO time as given, kept only when it parses). */
    until?: string
    /** §14.11 a program's `response.usage` (tokens or cost, in the program's own words), as given under the size cap. */
    usage?: Record<string, unknown>
    /** §15.28 B `response.kept` on a good turn, `error.kept` on a failed one: what a keep: false turn left on the computer (keptOf: capped, plain, a bad shape is missing). */
    kept?: KeptItem[]
    openedAt?: Timestamp
    startedAt?: Timestamp
    finishedAt?: Timestamp
  }
}

/** `response.media` as counts (non-negative integers); undefined when absent or empty. */
function mediaOf(v: unknown): { images?: number; downloads?: number } | undefined {
  if (!v || typeof v !== 'object') return undefined
  const n = (x: unknown) => (typeof x === 'number' && Number.isInteger(x) && x >= 0 ? x : undefined)
  const images = n((v as { images?: unknown }).images)
  const downloads = n((v as { downloads?: unknown }).downloads)
  return images !== undefined || downloads !== undefined ? { ...(images !== undefined ? { images } : {}), ...(downloads !== undefined ? { downloads } : {}) } : undefined
}

/**
 * §14.7 the failure line for a `done` whose text is empty and no file of which was stored: the
 * site made media we cannot bring back yet, or it gave nothing. Never an empty answer to judges.
 */
export function emptyAnswerLine(media: { images?: number; downloads?: number } | undefined): string {
  const images = media?.images ?? 0
  const downloads = media?.downloads ?? 0
  if (images > 0) return `bridge: the site made ${images} image${images === 1 ? '' : 's'}; bringing them back is not built yet`
  if (downloads > 0) return `bridge: the site made ${downloads} file${downloads === 1 ? '' : 's'} to download; bringing them back is not built yet`
  return 'bridge: the site gave no answer text'
}

/**
 * §14.4 a turn that ends (cancelled, or a leg's error) leaves no bridge event waiting: each still
 * 'awaiting' is closed as an error with the reason, so the page stops showing it at the bridge.
 * Media jobs' 'awaiting' events (§13.6) are left to the sweep.
 */
export async function endAwaitingBridgeEvents(tref: DocumentReference, why: string): Promise<number> {
  let n = 0
  for (const d of (await tref.collection('events').where('status', '==', 'awaiting').get()).docs) {
    if (!d.get('bridge')) continue
    await d.ref.update({ status: 'error', error: `bridge: ${why}`, done: true, receivedAt: Timestamp.now() })
    n++
  }
  return n
}

/** A reply longer than this cannot be held by its event (Firestore's 1 MiB, with the input beside it). */
export const BRIDGE_REPLY_MAX = 400_000
const SIDE_MAX = 8_000
const SIDE_DEPTH = 6
const depthOf = (v: unknown): number => (v && typeof v === 'object' ? 1 + Math.max(0, ...Object.values(v as object).map(depthOf)) : 0)
/** A plain object the event can hold (Firestore nests at most 20 levels), else undefined. */
function small<T>(v: unknown): T | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined
  try {
    return JSON.stringify(v).length <= SIDE_MAX && depthOf(v) <= SIDE_DEPTH ? (v as T) : undefined
  } catch {
    return undefined
  }
}
export const MEMORY_SAVED = 'memorySaved' as const
function byOf(v: unknown): Record<string, unknown> | undefined {
  const b = small<Record<string, unknown>>(v)
  if (!b || (!(MEMORY_SAVED in b) && !(BY_ACTING in b))) return b
  // §14.7c memorySaved and §14.7d acting: kept only as true.
  const { [MEMORY_SAVED]: saved, [BY_ACTING]: acting, ...rest } = b
  return { ...rest, ...(saved === true ? { [MEMORY_SAVED]: true } : {}), ...(acting === true ? { [BY_ACTING]: true } : {}) }
}

/** §14.7d `response.actions`, read field by field: at most 50 items, each `{ text }` capped at 300 characters. */
function actionsOf(v: unknown, cutFlag: unknown): { actions?: Array<{ text: string }>; actionsCut?: true } {
  if (!Array.isArray(v)) return cutFlag === true ? { actionsCut: true } : {}
  const items = v.filter((a): a is { text: string } => !!a && typeof a === 'object' && typeof (a as { text?: unknown }).text === 'string' && !!(a as { text: string }).text.trim())
  const actions = items.slice(0, ACTIONS_MAX.items).map((a) => ({ text: cap(a.text, ACTIONS_MAX.chars) }))
  const cut = cutFlag === true || items.length > ACTIONS_MAX.items
  return { ...(actions.length ? { actions } : {}), ...(cut ? { actionsCut: true as const } : {}) }
}

function inputOf(v: unknown): NonNullable<BridgeOutcome['record']['input']> | undefined {
  const i = small<NonNullable<BridgeOutcome['record']['input']> & { reformatted?: unknown }>(v)
  if (!i) return undefined
  const { reformatted, files, ...rest } = i as typeof i & { files?: unknown }
  const attached = Array.isArray(files)
    ? files
        .filter((f): f is { n: number; sha256: string } => !!f && typeof f === 'object' && Number.isInteger((f as { n?: unknown }).n) && typeof (f as { sha256?: unknown }).sha256 === 'string')
        .slice(0, 20)
        .map((f) => ({ n: f.n, sha256: cap(f.sha256, 64) }))
    : undefined
  return { ...rest, ...(reformatted === true ? { reformatted: true as const } : {}), ...(attached ? { files: attached } : {}) }
}
const cap = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)

export function outcomeOf(r: Record<string, unknown>): BridgeOutcome {
  const o = outcomeOnly(r)
  // §14.7d what an acting tool did: kept with the event's response, whatever the status (it may have acted before failing).
  const raw = r.response && typeof r.response === 'object' && !Array.isArray(r.response) ? (r.response as Record<string, unknown>) : {}
  const acts = actionsOf(raw[RESPONSE_ACTIONS], raw[ACTIONS_CUT])
  // §14.11 a program's own record of its steps, kept whatever the status (as actions are).
  const steps = programTraceOf(raw[PROGRAM_TRACE])
  // §14.3 the answer's links, when the seat asked for them (kept whatever the status, as actions are).
  return { ...o, ...acts, ...(steps.length ? { programTrace: steps } : {}), ...linksOf(raw[LINKS], raw[LINKS_TRUNCATED], raw[LINKS_READ]), ...chipsOf(raw[LINKS_CHIPS]), ...ownerAnswersOf(r) }
}

/** §14.11 the names inside `response` where a program answer carries its usage and its own trace (proposal §4). */
export const PROGRAM_USAGE = 'usage' as const
export const PROGRAM_TRACE = 'trace' as const
const TRACE_KINDS: ReadonlySet<string> = new Set(['status', 'output', 'message', 'reasoning', 'call'])
export function programTraceOf(v: unknown, now = Date.now()): TraceItem[] {
  if (!Array.isArray(v)) return []
  const out: TraceItem[] = []
  let chars = 0
  for (const [i, x] of v.entries()) {
    if (x === null || x === undefined) continue
    const o = typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : undefined
    const nm = o ? (typeof o.name === 'string' && o.name ? o.name : typeof o.tool === 'string' && o.tool ? o.tool : undefined) : undefined
    const said = o ? [o.text, o.output, o.result].find((t) => typeof t === 'string') : typeof x === 'string' ? x : undefined
    let text: string
    try {
      text = String(said ?? JSON.stringify(x) ?? '').slice(0, TRACE_ITEM_MAX)
    } catch {
      text = '[a trace item that could not be read]'
    }
    if (out.length >= TRACE_ITEMS_MAX || chars + text.length > TRACE_CHARS_MAX) {
      out.push({ kind: 'status', at: Timestamp.fromMillis(now), text: `…[omitted: ${v.length - i} more of the program's trace items, over the trace's size limit]` })
      break
    }
    chars += text.length
    const at = o ? (typeof o.at === 'number' ? o.at : typeof o.at === 'string' ? Date.parse(o.at) : NaN) : NaN
    const kind = (o && typeof o.kind === 'string' && TRACE_KINDS.has(o.kind) ? o.kind : nm ? 'call' : 'status') as TraceItem['kind']
    out.push({ kind, at: Timestamp.fromMillis(Number.isFinite(at) ? at : now), text, ...(nm ? { name: nm.slice(0, 200) } : {}) })
  }
  return out
}

function ownerAnswersOf(r: Record<string, unknown>): Pick<BridgeOutcome, 'answered' | 'answeredDropped' | 'granted' | 'grantedDropped'> {
  const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
  const raw = obj(r.response)
  const detail = r.status === 'error' ? obj(obj(r.error).detail) : {}
  const pick = (k: string) => (detail[k] !== undefined ? detail[k] : raw[k])
  return { ...answeredOf(pick(ANSWERED)), ...grantedOf(pick(GRANTED)) }
}

/** §14.3 whether a bridge request asks for the answer's links: the seat's own respond, and its synthesize when it writes (never a grade, a recall or a judge's call). */
export const asksLinks = (step: string, seat: { links?: unknown }, o: { recall?: boolean; judge?: boolean } = {}): boolean =>
  (step === 'respond' || step === 'synthesize') && seat.links === true && o.recall !== true && o.judge !== true

export const API_LINKS = true
/** §14.3 the request field a seat that asks for links carries, and the answer's fields. */
export const LINKS = 'links' as const
export const LINKS_TRUNCATED = 'linksTruncated' as const
export const LINKS_READ = 'linksRead' as const
export const LINKS_CHIPS = 'chips' as const

/** §14.3 the answer's `chips` as kept: only `{ shown, read }`, both whole numbers ≥ 0; anything else is dropped whole. */
export function chipsOf(v: unknown): { chips?: { shown: number; read: number } } {
  const c = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
  const n = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0
  return c && n(c.shown) && n(c.read) ? { chips: { shown: c.shown, read: c.read } } : {}
}
/** At most this many links are kept; a url at most LINK_URL_MAX characters, a label at most LINK_LABEL_MAX. */
export const LINKS_MAX = 50
export const LINK_URL_MAX = 2000
export const LINK_LABEL_MAX = 300

export function linksOf(v: unknown, truncated: unknown, read?: unknown): { links?: Array<{ url: string; label: string }>; linksTruncated?: true; linksDropped?: number; linksRead?: false } {
  const cut = truncated === true ? { linksTruncated: true as const } : {}
  if (v === undefined || v === null) return cut
  if (!Array.isArray(v)) return { ...cut, linksDropped: 1 }
  const links: Array<{ url: string; label: string }> = []
  let dropped = 0
  for (const x of v) {
    const o = (x && typeof x === 'object' ? x : {}) as { url?: unknown; label?: unknown }
    const url = typeof o.url === 'string' ? o.url : ''
    let web = false
    try {
      const u = new URL(url)
      web = (u.protocol === 'http:' || u.protocol === 'https:') && url.length <= LINK_URL_MAX
    } catch {
      web = false
    }
    const label = typeof o.label === 'string' ? o.label : o.label === undefined || o.label === null ? '' : undefined
    if (!web || label === undefined || label.length > LINK_LABEL_MAX || links.length >= LINKS_MAX) {
      dropped++
      continue
    }
    links.push({ url, label })
  }
  return { links, ...cut, ...(dropped ? { linksDropped: dropped } : {}), ...(read === false && v.length === 0 ? { linksRead: false as const } : {}) }
}

export const ANSWERED_MAX = { items: 3, question: 2000, option: 300, options: 20, answer: 500 } as const
export const GRANTED_MAX = { items: 10, label: 300, text: 2000 } as const
export type AnsweredItem = { n: number; question: string; options?: string[]; answer: string; how: 'choice' | 'text' }
export type GrantedItem = { n: number; label: string; class: 'read'; text: string }
const posInt = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 1
const text = (x: unknown, max: number, empty = false): x is string => typeof x === 'string' && x.length <= max && (empty || x.trim().length > 0)

export function answeredOf(v: unknown): { answered?: AnsweredItem[]; answeredDropped?: number } {
  if (v === undefined || v === null) return {}
  if (!Array.isArray(v)) return { answeredDropped: 1 }
  const answered: AnsweredItem[] = []
  let dropped = 0
  for (const x of v) {
    const o = (x && typeof x === 'object' && !Array.isArray(x) ? x : {}) as Record<string, unknown>
    const opts = o.options
    const optsOk = opts === undefined || (Array.isArray(opts) && opts.length <= ANSWERED_MAX.options && opts.every((s) => text(s, ANSWERED_MAX.option)))
    const ok = posInt(o.n) && text(o.question, ANSWERED_MAX.question) && optsOk && text(o.answer, ANSWERED_MAX.answer) && (o.how === 'choice' || o.how === 'text')
    if (!ok || answered.length >= ANSWERED_MAX.items) {
      dropped++
      continue
    }
    answered.push({ n: o.n as number, question: o.question as string, ...(opts !== undefined ? { options: [...(opts as string[])] } : {}), answer: o.answer as string, how: o.how as 'choice' | 'text' })
  }
  return { ...(answered.length ? { answered } : {}), ...(dropped ? { answeredDropped: dropped } : {}) }
}

export function grantedOf(v: unknown): { granted?: GrantedItem[]; grantedDropped?: number } {
  if (v === undefined || v === null) return {}
  if (!Array.isArray(v)) return { grantedDropped: 1 }
  const granted: GrantedItem[] = []
  let dropped = 0
  for (const x of v) {
    const o = (x && typeof x === 'object' && !Array.isArray(x) ? x : {}) as Record<string, unknown>
    const ok = posInt(o.n) && text(o.label, GRANTED_MAX.label) && o.class === 'read' && text(o.text, GRANTED_MAX.text, true)
    if (!ok || granted.length >= GRANTED_MAX.items) {
      dropped++
      continue
    }
    granted.push({ n: o.n as number, label: o.label as string, class: 'read', text: o.text as string })
  }
  return { ...(granted.length ? { granted } : {}), ...(dropped ? { grantedDropped: dropped } : {}) }
}

/** §14.7e the longest `detail.address` kept. */
export const ADDRESS_MAX = 2000
/**
 * §14.7e `needs_input`'s `detail.address` as kept on the event: an https URL of at most 2,000
 * characters, with no user or password in it, whose host is the seat's own site or a subdomain
 * of it. Anything else, or any other error kind, gives undefined.
 */
export function addressOf(v: unknown, site: string, kind: unknown): string | undefined {
  if (kind !== NEEDS_INPUT || typeof v !== 'string' || v.length > ADDRESS_MAX || !site) return undefined
  try {
    const u = new URL(v)
    const host = u.hostname.toLowerCase()
    const own = site.toLowerCase()
    if (u.protocol !== 'https:' || u.username || u.password) return undefined
    return host === own || host.endsWith(`.${own}`) ? v : undefined
  } catch {
    return undefined
  }
}

/** §14.7e the four fields as the event's `response` keeps them (none when absent). */
export function ownerAnswersKept(o: { answered?: AnsweredItem[]; answeredDropped?: number; granted?: GrantedItem[]; grantedDropped?: number }): { answered?: AnsweredItem[]; answeredDropped?: number; granted?: GrantedItem[]; grantedDropped?: number } {
  return {
    ...(o.answered?.length ? { answered: o.answered } : {}),
    ...(o.answeredDropped ? { answeredDropped: o.answeredDropped } : {}),
    ...(o.granted?.length ? { granted: o.granted } : {}),
    ...(o.grantedDropped ? { grantedDropped: o.grantedDropped } : {}),
  }
}

export function ownerAnswerLines(o: { answered?: unknown[]; granted?: unknown[] }): string[] {
  const a = o.answered?.length ?? 0
  const g = o.granted?.length ?? 0
  return [
    ...(a ? [`bloomwinnow: ${a} question${a === 1 ? '' : 's'} answered for you at the site`] : []),
    ...(g ? [`bloomwinnow: ${g} step${g === 1 ? '' : 's'} allowed to proceed`] : []),
  ]
}

function outcomeOnly(r: Record<string, unknown>): BridgeOutcome {
  const status = String(r.status ?? '')
  const raw = r.response && typeof r.response === 'object' && !Array.isArray(r.response) ? (r.response as Record<string, unknown>) : {}
  const resp = {
    text: typeof raw.text === 'string' ? raw.text : '',
    by: byOf(raw.by),
    input: inputOf(raw.input),
    reply: small<NonNullable<BridgeOutcome['record']['reply']>>(raw.reply),
    finish: typeof raw.finish === 'string' && raw.finish.length <= 100 ? raw.finish : undefined,
    artifacts: raw.artifacts,
  }
  const media = mediaOf(raw.media)
  const er = r.error
  const e = (typeof er === 'string' ? cap(er, 2000) : er && typeof er === 'object' ? er : undefined) as { code?: unknown; message?: unknown; detail?: { kind?: unknown; [DETAIL_SENT]?: unknown } } | string | undefined
  // §14.7d every seat error's `detail.sent`, a boolean as given (absent otherwise).
  const sent = e && typeof e === 'object' && typeof e.detail?.[DETAIL_SENT] === 'boolean' ? (e.detail[DETAIL_SENT] as boolean) : undefined
  const after = e && typeof e === 'object' ? (e.detail as Record<string, unknown> | undefined)?.[RETRY_AFTER] : undefined
  const retryAfter = typeof after === 'number' && Number.isFinite(after) && after > 0 ? Math.min(after, 86_400) : undefined
  const kind = e && typeof e === 'object' && typeof e.detail?.kind === 'string' && e.detail.kind ? cap(e.detail.kind, 60) : undefined
  // §14.11 kind `allowance`: the plan's reset time, when the program gave one that parses.
  const untilRaw = kind === ALLOWANCE_KIND && e && typeof e === 'object' ? (e.detail as Record<string, unknown> | undefined)?.[ALLOWANCE_UNTIL] : undefined
  const until = typeof untilRaw === 'string' && untilRaw.length <= 40 && Number.isFinite(Date.parse(untilRaw)) ? untilRaw : undefined
  // §14.11 a program's usage as it reports it (absent otherwise).
  const usage = small<Record<string, unknown>>(raw[PROGRAM_USAGE])
  // §15.28 B what a keep: false turn left on the computer: from `response` on a good turn, from `error` on a failed one; only a request that asked for it reads it, here, as the outside gave it.
  const kept = keptOf(status === 'done' ? raw.kept : status === 'error' && e && typeof e === 'object' ? (e as { kept?: unknown }).kept : undefined)
  const code = e && typeof e === 'object' && typeof e.code === 'string' && e.code ? cap(e.code, 60) : undefined
  // §14.7e `needs_input`'s `detail.address`: the seat's own site's https address only (addressOf), on that error only.
  const site = (r.body as { site?: unknown } | undefined)?.site
  const address = status === 'error' && e && typeof e === 'object' ? addressOf((e.detail as Record<string, unknown> | undefined)?.[DETAIL_ADDRESS], typeof site === 'string' ? site : '', e.detail?.kind) : undefined
  const ts = (k: string) => (r[k] instanceof Timestamp ? { [k]: r[k] as Timestamp } : {})
  const record: BridgeOutcome['record'] = {
    status,
    ...(resp.by ? { by: resp.by } : {}),
    ...(resp.input ? { input: resp.input } : {}),
    ...(resp.reply ? { reply: resp.reply } : {}),
    ...(resp.finish ? { finish: resp.finish } : {}),
    ...(Array.isArray(resp.artifacts) && resp.artifacts.length ? { artifacts: resp.artifacts.length } : {}),
    ...(media ? { media } : {}),
    ...(code ? { code } : {}),
    ...(status === 'error' && e && typeof e === 'object' && (e as { retry?: unknown }).retry === true ? { retry: true as const } : {}),
    ...(kind ? { kind } : {}),
    ...(status === 'error' && sent !== undefined ? { sent } : {}),
    ...(status === 'error' && retryAfter !== undefined ? { retryAfter } : {}),
    ...(address ? { address } : {}),
    ...(until ? { until } : {}),
    ...(usage ? { usage } : {}),
    ...(kept ? { kept } : {}),
    ...ts('openedAt'),
    ...ts('startedAt'),
    ...ts('finishedAt'),
  }
  if (status === 'done') {
    const text = resp.text
    if (text.length > BRIDGE_REPLY_MAX) return { ok: false, text: '', error: `bridge: the reply is ${text.length} characters, more than an event holds (${BRIDGE_REPLY_MAX})`, record }
    if (!text.trim() && !(Array.isArray(resp.artifacts) && resp.artifacts.length)) return { ok: false, text: '', error: emptyAnswerLine(media), record }
    return { ok: true, text, ...(resp.finish ? { finish: resp.finish } : {}), record }
  }
  const line = typeof e === 'string' ? e : e ? `${code ?? 'error'}${typeof e.message === 'string' && e.message ? `: ${cap(e.message, 2000)}` : ''}` : status
  // §14.8: a refusal of kind `driver` says why the driver cannot run, in our sentence.
  if (kind === DRIVER_KIND) return { ok: false, text: '', error: driverErrorLine(e && typeof e === 'object' ? e.detail : undefined), record }
  // Multi-node phase 0: the node that took the request stopped renewing its lease; our one line, whatever the surface.
  if (status === 'error' && code === NODE_LOST) return { ok: false, text: '', error: nodeLostLine(typeof site === 'string' ? site : ''), record }
  if (status === 'error' && code === 'unavailable' && kind === ELSEWHERE_KIND) return { ok: false, text: '', error: elsewhereLine(typeof site === 'string' ? site : ''), record }
  // §14.11 a plan's allowance used up: our one line, naming the surface and when it resets.
  if (status === 'error' && kind === ALLOWANCE_KIND) return { ok: false, text: '', error: allowanceLine(typeof site === 'string' ? site : '', until), record }
  // §14.7c the chat it would run in does not offer the model, effort or level asked for: nothing was sent, and it is not sent again.
  if (status === 'error' && code === 'unavailable' && kind === NOT_IN_CATALOG_KIND) return { ok: false, text: '', error: notInCatalogLine(typeof site === 'string' ? site : '', e && typeof e === 'object' && typeof e.message === 'string' ? e.message : undefined), record }
  // §14.11 (proposal §12, §13) a program surface's other errors: each its own plain line, with the program's own words.
  if (status === 'error' && laneOf(r[LANE]) && typeof site === 'string') {
    const said = e && typeof e === 'object' ? (e.detail as Record<string, unknown> | undefined)?.[DETAIL_LINE] : undefined
    const own = programErrorLine(site, { code, kind, message: e && typeof e === 'object' && typeof e.message === 'string' ? e.message : undefined, line: said })
    if (own) return { ok: false, text: '', error: own, record }
  }
  // §15.30 our own close of a request the code never took: not a cancelled turn.
  if (kind === CODE_KIND && (status === 'cancelled' || (status === 'error' && code === 'unavailable'))) return { ok: false, text: '', error: codePassedLine(e && typeof e === 'object' && typeof e.message === 'string' ? e.message : undefined), record }
  if (status === 'cancelled') return { ok: false, text: '', error: `bridge: ${line}`, aborted: true, record }
  return { ok: false, text: resp.text.length <= BRIDGE_REPLY_MAX ? resp.text : '', error: `bridge: ${line}`, record }
}

export const DETAIL_LINE = 'line' as const
const PROGRAM_LINE_MAX = 500
export function programErrorLine(site: string, o: { code?: string; kind?: string; message?: string; line?: unknown }, label?: unknown): string | undefined {
  const name = surfaceName(site, label)
  const said = typeof o.line === 'string' && o.line.trim() ? ` (${name} said: "${cap(o.line.trim(), PROGRAM_LINE_MAX)}")` : ''
  const message = o.message?.trim() ? `: ${cap(o.message.trim(), PROGRAM_LINE_MAX)}` : ''
  if (o.code === 'auth_required') return `${name} is not signed in on your bridge${said}`
  if (o.code === 'invalid') return `your bridge refused the request to ${name} as invalid${message}${said}`
  if (o.code === 'unavailable' && o.kind === CRASH_KIND) return `${name} stopped without an answer${said}`
  if (o.code === 'unavailable' && o.kind === BUSY_KIND) return `your bridge was too busy to start ${name} before its deadline${said}`
  return said ? `bridge: ${o.code ?? 'error'}${message}${said}` : undefined
}

const WEB_SITE_NAMES: Readonly<Record<string, string>> = { 'chatgpt.com': 'ChatGPT', 'gemini.google.com': 'Gemini', 'claude.ai': 'Claude' }

export function elsewhereLine(site: string, label?: unknown): string {
  const named = WEB_SITE_NAMES[site] ?? (site ? surfaceName(site, label) : 'this site')
  return `${named} is in use on another of your machines; nothing was sent`
}

export function notInCatalogLine(site: string, message?: string, label?: unknown): string {
  const named = WEB_SITE_NAMES[site] ?? (site ? surfaceName(site, label) : 'this site')
  const said = message?.trim() ? ` (your bridge said: "${cap(message.trim(), 500)}")` : ''
  return `${named}: the chat this call runs in does not offer the model or effort it asks for, so nothing was sent, and it was not sent again${said}`
}

/** Multi-node phase 0: the line for a `node_lost` answer: the node's own words are not needed; the seat is passed over and the request is not sent again. */
export function nodeLostLine(site: string): string {
  return `${site ? `${surfaceName(site)}: ` : ''}the machine that took the request stopped answering before it finished, so nobody knows whether it ran (node_lost); it was not sent again`
}

/** §14.8 the event line for a refusal of kind `driver`: the heartbeat's driver (or the error's detail) as our sentence. */
export function driverErrorLine(detail: unknown, hbDriver?: unknown): string {
  const d = (x: unknown) => (x && typeof x === 'object' ? { ok: false, ...(x as Record<string, unknown>) } : undefined)
  return driverLine(hbDriver && (hbDriver as { ok?: unknown }).ok === false ? hbDriver : undefined) ?? driverLine(d(detail)) ?? driverLine({ ok: false })!
}

export async function itemsOf(ref: DocumentReference): Promise<TraceItem[]> {
  const snap = await ref.collection('items').get()
  const items = snap.docs
    .map((d) => d.data() as { kind?: string; text?: string; at?: unknown; name?: string })
    .map((x, i) => ({ x, i, at: typeof x.at === 'number' ? x.at : ((x.at as Timestamp | undefined)?.toMillis?.() ?? i) }))
    .sort((a, b) => a.at - b.at || a.i - b.i)
  const out: TraceItem[] = []
  let chars = 0
  for (const { x, at } of items) {
    const text = String(x.text ?? '').slice(0, TRACE_ITEM_MAX)
    if (out.length >= TRACE_ITEMS_MAX || chars + text.length > TRACE_CHARS_MAX) {
      out.push({ kind: 'status', at: Timestamp.fromMillis(at), text: `…[omitted: ${items.length - out.length} more status items, over the trace's size limit]` })
      break
    }
    chars += text.length
    const asked = askedOf(x)
    if (asked) {
      out.push({ kind: 'status', at: Timestamp.fromMillis(at), text: askedLine(asked) })
      continue
    }
    out.push({ kind: (['status', 'output', 'message', 'reasoning', 'call'].includes(x.kind ?? '') ? x.kind : 'status') as TraceItem['kind'], at: Timestamp.fromMillis(at), text, ...(typeof x.name === 'string' && x.name ? { name: x.name.slice(0, 200) } : {}) })
  }
  return out
}
/** §14.10 one `{ status: 'asked', at, asked, answered }` item, read field by field; undefined for anything else. */
export function askedOf(x: unknown): { at: number; asked: 'plan' | 'question'; answered: 'start' | 'line' } | undefined {
  if (!x || typeof x !== 'object') return undefined
  const r = x as { status?: unknown; at?: unknown; asked?: unknown; answered?: unknown }
  if (r.status !== 'asked' || (r.asked !== 'plan' && r.asked !== 'question') || (r.answered !== 'start' && r.answered !== 'line')) return undefined
  const at = typeof r.at === 'number' ? r.at : typeof r.at === 'string' ? Date.parse(r.at) : ((r.at as Timestamp | undefined)?.toMillis?.() ?? NaN)
  return { at: Number.isFinite(at) ? at : 0, asked: r.asked, answered: r.answered }
}
export const askedLine = (a: { asked: string; answered: string }) =>
  a.asked === 'plan'
    ? `the site showed its research plan; the bridge started it (${a.answered === 'start' ? 'its own start control' : 'the fixed line'})`
    : `the site asked a question before researching; the bridge answered "Proceed with your best reading of the request; ask nothing further."`

const TRACE_ITEM_MAX = 16_000
const TRACE_ITEMS_MAX = 500
const TRACE_CHARS_MAX = 400_000

/**
 * Resolves with the request once it is closed (done, error, expired, cancelled), closing it as
 * expired at its deadline. `stop()` detaches (the leg parks; the wait carries over).
 */
export function watchRequest(ref: DocumentReference, db: Firestore): { closed: Promise<Record<string, unknown>>; stop: () => void; holdUntil: () => number | undefined } {
  let unsub: (() => void) | undefined
  // §14.8: while open and not taken, the leg stays (does not park) until just after the early check.
  let untakenSince: number | undefined
  let timer: NodeJS.Timeout | undefined
  let early: NodeJS.Timeout | undefined
  // Checking while the request is open and untaken; off once it is taken, closed, or the wait stops.
  let checking = false
  // §15.30 a request for the code is closed by us when it is still untaken 60 s after it opened.
  let untakenMs = NOT_TAKEN_MS
  let code: NodeJS.Timeout | undefined
  const stopEarly = () => {
    checking = false
    clearTimeout(early)
    clearTimeout(code)
    code = undefined
  }
  const stop = () => {
    unsub?.()
    clearTimeout(timer)
    stopEarly()
  }
  const uid = ref.parent.parent?.parent?.parent?.id
  const armEarly = (openedAt: number | undefined) => {
    if (checking || !uid || !openedAt) return
    checking = true
    const check = (after: number) => {
      early = setTimeout(() => {
        if (!checking) return
        void dispatch(db, uid)
          .catch(() => undefined)
          .finally(() => {
            if (checking) check(30_000)
          })
      }, after)
    }
    check(Math.max(0, openedAt + NOT_TAKEN_MS - Date.now()) + 1_000)
  }
  const closed = new Promise<Record<string, unknown>>((resolve, reject) => {
    const arm = (deadline: number | undefined) => {
      clearTimeout(timer)
      if (!deadline) return
      timer = setTimeout(() => void closeRequest(db, ref, 'expired', 'the bridge did not answer by the deadline').catch(() => {}), Math.max(0, deadline - Date.now()) + 2_000)
    }
    unsub = ref.onSnapshot(
      (s) => {
        const d = s.data()
        if (!d) return
        if (TERMINAL.has(String(d.status))) {
          stop()
          resolve(d)
        } else {
          arm((d.deadlineAt as Timestamp | undefined)?.toMillis())
          if (d.status === 'open' && !d.startedAt) {
            untakenSince = msOf(d.openedAt)
            if (isByCode(d.body) && !code) {
              untakenMs = CODE_UNTAKEN_MS
              code = setTimeout(() => void closeUntakenCode(db, ref).catch(() => {}), Math.max(0, (untakenSince ?? msOf(d.createdAt) ?? Date.now()) + CODE_UNTAKEN_MS - Date.now()))
            }
            armEarly(untakenSince)
          } else {
            untakenSince = undefined
            stopEarly()
          }
        }
      },
      (e) => {
        stop()
        reject(e)
      },
    )
  })
  const holdUntil = () => (untakenSince ? untakenSince + untakenMs + 5_000 : undefined)
  return { closed, stop, holdUntil }
}

/** Bookkeeping: an owner with no queued or active request leaves the sweep's list. */
export async function ownerIdle(db: Firestore, uid: string): Promise<boolean> {
  const live = await requestsOf(db, uid).where('status', 'in', ['queued', 'open', 'working']).limit(1).get()
  if (live.empty) await db.doc(`bridgeOwners/${uid}`).delete().catch(() => {})
  return live.empty
}

export { FieldValue }
