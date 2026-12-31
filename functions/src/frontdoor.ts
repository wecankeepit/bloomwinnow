import type { Sub } from './subseats.js'
import { allowanceLine, surfaceName } from './bridgeseats.js'

export const FRONT_DOOR = true

export const ASK_IMAGES = true

export const ASK_VIDEO = true

export const VIDEO_SUB = true

export const VIDEO_YT = true

export const VIDEO_FREE: boolean = true

export const ASK_AUDIO = true

export const GENERAL_ASK = true

export const MAKE = true

export const SPEAK: boolean = true

export const PICTURE: boolean = true

export const MAKE_SUB: boolean = true

export const ASK_NO_TOOLS: boolean = false

export const ASK_KEEP: boolean = false
/** §15.28 B a keep: false run is deleted this long after it finishes (the pass; or at once on DELETE). */
export const KEEP_AFTER_MS = 3600_000
/** §15.28 B a run that never finishes is cancelled and deleted this long after its start. */
export const KEEP_OUTER_MS = 24 * 3600_000
/** §15.28 B a run still not ended or not counted this long after its start is deleted anyway (ids-only log): the backstop for a leg that never ends. */
export const KEEP_BACKSTOP_MS = 48 * 3600_000
/** §15.28 B a sweep that had to wait (the run not ended, a leg still holding it) or failed looks again after this long. */
export const KEEP_RETRY_MS = 10 * 60_000
/** §15.28 B markers handled in one pass. */
export const KEEP_PER_PASS = 20
/** §15.28 B the marker stays as a tombstone this long after the first sweep; a second sweep then removes what a late writer brought back, and the marker goes. */
export const KEEP_SWEEP_AGAIN_MS = 3600_000
/** §15.28 B what `keep: false` promises, and what it does not: said in the contract, the MCP description and every answer of such a run. */
export const KEEP_NOTE = "keep: false deletes bloomwinnow's own copy of this run an hour after it finishes, or at once on DELETE /v1/ask/{cid}/{tid}. The owner's computers remove what they can of what the program left there when the turn ends; most programs still leave something (a log, a copy of the answer), and the answer's keptReport names it for every computer that was asked; count the text as still there where a computer did not say. The AI companies may keep their own copies, and a chat on a website stays in the owner's account there."
/** §15.28 B the words a deleted run reads as. */
export const KEEP_GONE_LINE = 'this run was deleted (it was asked with keep: false)'
/** The conversation's title for such a run: no part of the prompt outlives the run in a title. */
export const KEEP_TITLE = 'private ask (keep: false)'

/** The fields the front door adds, in the order they are named in refusals. */
export const FRONT_FIELDS = ['first', 'requestId', 'kind', 'outputSchema', 'urgency', 'privacy', 'spend'] as const

export const FIRST_NAMES: Readonly<Record<string, Sub>> = { openai: 'openai', hermes: 'nous', nous: 'nous', opencode: 'opencode', google: 'google', claude: 'anthropic', anthropic: 'anthropic' }
export const FIRST_LINE = 'first is one of openai, hermes, opencode, google, claude (also nous, anthropic): the plan to start from'

export const KINDS = ['text'] as const
export const URGENCIES = ['interactive', 'batch'] as const
export type Urgency = (typeof URGENCIES)[number]
export const PRIVACIES = ['may_train', 'no_train'] as const
export type Privacy = (typeof PRIVACIES)[number]
export const DEFAULT_PRIVACY: Privacy = 'may_train'
export const DEFAULT_URGENCY: Urgency = 'interactive'

/** `requestId`: at most 128 characters of letters, digits and `._:-`; kept 24 h per key. */
export const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/
export const REQUEST_ID_LINE = 'requestId is up to 128 characters of letters, digits and . _ : -'
export const REQUEST_ID_TTL_MS = 24 * 3600_000

/** `outputSchema`: a JSON object, at most this many characters as JSON, at most this deep. */
export const OUTPUT_SCHEMA_MAX = 20_000
export const OUTPUT_SCHEMA_DEPTH = 12
/** Errors the answer's check lists at most. */
export const SCHEMA_ERRORS_MAX = 10

export const HELD_RESET_WITHIN_MS = 6 * 3600_000
export const HELD_USED_PCT_UNDER = 50
/** A held ask that has not started in this long fails, saying so. */
export const HELD_MAX_MS = 7 * 24 * 3600_000
/** "Interactive work always goes first": no held ask of an account starts within this long of its last interactive ask. */
export const INTERACTIVE_FIRST_MS = 5 * 60_000

/** §12.1 the heartbeat's `surfaces.<id>.driver.why`, from a fixed set (`missing` read like `crash`). */
export const DRIVER_WHYS = ['asleep', 'challenge', 'signed_out', 'allowance', 'crash', 'missing'] as const
export const PASSED_REASONS = ['allowance', 'asleep', 'challenge', 'signed_out', 'crash', 'missing', 'no_train', 'group_provider', 'level_unheld', 'busy'] as const

export type FrontFields = {
  first?: Sub
  /** The caller's own word for `first` (claude, hermes, …), for the refusal. */
  firstWord?: string
  requestId?: string
  kind?: 'text'
  /** The schema as JSON text (kept so on the turn: a map key may be anything in JSON). */
  outputSchema?: string
  urgency?: Urgency
  privacy?: Privacy
  spend?: 'on_sub_only'
}

type Refuse = { refuse: string }
const given = (v: unknown) => v !== undefined && v !== null
const depth = (v: unknown): number => (v && typeof v === 'object' ? 1 + Math.max(0, ...Object.values(v as object).map(depth)) : 0)

/**
 * The front door's fields read from a request, each checked (a refusal names what is wrong). `payments`:
 * PAYMENTS_PROFILE. A spend other than on_sub_only is refused either way for now (§10.1: never from a
 * subscription to a non-subscription seat unless the caller named it; the wiring to paid seats is later).
 */
export function frontFieldsOf(a: Record<string, unknown>, o: { payments: boolean }): FrontFields | Refuse {
  const out: FrontFields = {}
  if (given(a.first)) {
    const sub = typeof a.first === 'string' ? FIRST_NAMES[a.first] : undefined
    if (!sub) return { refuse: FIRST_LINE }
    out.first = sub
    out.firstWord = a.first as string
  }
  if (given(a.requestId)) {
    if (typeof a.requestId !== 'string' || !REQUEST_ID.test(a.requestId)) return { refuse: REQUEST_ID_LINE }
    out.requestId = a.requestId
  }
  if (given(a.kind)) {
    if (typeof a.kind !== 'string' || !a.kind.trim()) return { refuse: 'kind is text (the only kind built)' }
    if (a.kind !== 'text') return { refuse: `kind ${a.kind.slice(0, 40)} is not built yet; only text` }
    out.kind = 'text'
  }
  if (given(a.outputSchema)) {
    const s = a.outputSchema
    if (typeof s !== 'object' || Array.isArray(s)) return { refuse: 'outputSchema is a JSON Schema object' }
    const text = JSON.stringify(s)
    if (text.length > OUTPUT_SCHEMA_MAX) return { refuse: `outputSchema is over ${OUTPUT_SCHEMA_MAX} characters as JSON` }
    if (depth(s) > OUTPUT_SCHEMA_DEPTH) return { refuse: `outputSchema is nested more than ${OUTPUT_SCHEMA_DEPTH} levels deep` }
    out.outputSchema = text
  }
  if (given(a.urgency)) {
    if (!(URGENCIES as readonly unknown[]).includes(a.urgency)) return { refuse: 'urgency is interactive (the default: refused at once when every plan is out) or batch (held and started later)' }
    out.urgency = a.urgency as Urgency
  }
  if (given(a.privacy)) {
    if (!(PRIVACIES as readonly unknown[]).includes(a.privacy)) return { refuse: 'privacy is may_train (the default) or no_train (only surfaces whose catalog says they do not train)' }
    out.privacy = a.privacy as Privacy
  }
  if (given(a.spend)) {
    const s = a.spend as unknown
    const cap = s && typeof s === 'object' && !Array.isArray(s) && Object.keys(s).length === 1 && typeof (s as { capUsd?: unknown }).capUsd === 'number' && Number.isFinite((s as { capUsd: number }).capUsd) && (s as { capUsd: number }).capUsd >= 0
    if (s !== 'on_sub_only' && !cap) return { refuse: 'spend is on_sub_only (the default) or { capUsd: <dollars> }' }
    if (s !== 'on_sub_only') {
      if (!o.payments) return { refuse: 'spend other than on_sub_only needs the payments profile, which is switched off; leave spend out (on_sub_only)' }
      return { refuse: 'spend is not wired to paid seats yet; leave spend out (on_sub_only)' }
    }
    out.spend = 'on_sub_only'
  }
  return out
}

export function planOrder(first: Sub | undefined, owners: readonly Sub[]): Sub[] {
  return first ? [first, ...owners.filter((s) => s !== first)] : [...owners]
}

// ---------------------------------------------------------------- spend: which plans cost nothing per ask

export const ALLOWANCE_CONFIRMED: ReadonlySet<Sub> = new Set<Sub>(['openai', 'nous', 'opencode', 'google', 'anthropic'])

/** Whether a plan is confirmed to spend only its plan allowance (the one place a per-plan catalog field would be read); `confirmed`: the set, for a test. */
export const allowanceConfirmed = (sub: Sub, confirmed: ReadonlySet<Sub> = ALLOWANCE_CONFIRMED): boolean => confirmed.has(sub)

/**
 * Whether a request's `spend` keeps it to plans that cost nothing per ask: `on_sub_only`, and a request that
 * leaves `spend` out, which means the same (it is the default, and the only value taken: every other value is
 * refused by frontFieldsOf). So no default ask reaches a plan whose cost per ask is not confirmed.
 */
export const asksNoSpend = (spend: unknown): boolean => spend === undefined || spend === null || spend === 'on_sub_only'

/** Why a plan is passed over for a request that keeps to plans costing nothing (spend on_sub_only, named or by default). */
export const NOT_CONFIRMED_WHY = 'spend on_sub_only keeps to plans confirmed to cost nothing per ask; this plan is not confirmed yet'

export function spendOrder(first: Sub | undefined, noSpend: boolean, owners: readonly Sub[], confirmed: ReadonlySet<Sub> = ALLOWANCE_CONFIRMED): { order: Sub[]; left: Sub[] } {
  const all = planOrder(first, owners)
  if (!noSpend) return { order: all, left: [] }
  return { order: all.filter((s) => confirmed.has(s)), left: all.filter((s) => !confirmed.has(s)) }
}

/**
 * §15.20 a video's contact sheets restrict the plans an ordinary ask may use: `only` names them, in the order to try them (a plan not in `order`, or
 * left out for spend, is not added); `avoid` leaves plans out; neither: the order as it is. Pure.
 */
export function restrictPlans(order: readonly Sub[], o: { only?: readonly Sub[]; avoid?: readonly Sub[] } = {}): Sub[] {
  const keep = (x: Sub) => !o.avoid?.includes(x)
  return o.only ? o.only.filter((x) => order.includes(x) && keep(x)) : order.filter(keep)
}

/** The refusal for `first` naming a plan that spend on_sub_only passes over: one line, in the words of §15.19's other `first` refusals. */
export const firstSpendLine = (word: string, channel: string) =>
  `you named ${word} first, but it has no plan on the ${channel} channel that can take a seat now: ${NOT_CONFIRMED_WHY}; leave first out, or name another plan`

/** §15.19 the line a `first` gets when its plan cannot take a seat on the channel; keeps §15.18's phrase "no plan on the <channel> channel". */
export const firstLine = (word: string, channel: string, why: string) => `you named ${word} first, but it has no plan on the ${channel} channel that can take a seat now: ${why}`

// ---------------------------------------------------------------- the answer's shape (outputSchema)

/** What the prompt carries after the caller's own when an outputSchema is given (the answer is then checked; no retry). */
export function schemaPrompt(prompt: string, schemaJson: string): string {
  return `${prompt}\n\n[The answer's format]\nAnswer with JSON only: one JSON value matching this JSON Schema, with no text before or after it and no code fence.\n${schemaJson}`
}

/** The answer's JSON: the text as it is, or inside one ```json fence; undefined when it does not parse. */
export function answerJson(text: string): { ok: true; value: unknown } | { ok: false; why: string } {
  const t = text.trim()
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n?```$/i.exec(t)
  try {
    return { ok: true, value: JSON.parse(fenced ? fenced[1]! : t) }
  } catch (e) {
    return { ok: false, why: `the answer is not JSON (${(e as Error).message.slice(0, 120)})` }
  }
}

const typeOf = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'number' ? (Number.isInteger(v) ? 'integer' : 'number') : typeof v)
const typeOk = (v: unknown, t: string): boolean => (t === 'number' ? typeof v === 'number' : typeOf(v) === t)

/**
 * The subset of JSON Schema the answer is checked against: `type` (one or a list; `integer` is a
 * whole number, `number` any), `properties`, `required`, `items` (one schema for every item) and
 * `enum`. Other keywords (`$schema`, `description`, `minimum`, `pattern`, `additionalProperties`,
 * `oneOf`, …) are not checked. Each error names where (`$`, `$.a`, `$.list[2]`) and what.
 */
export function schemaErrors(value: unknown, schema: unknown, at = '$', out: string[] = []): string[] {
  if (out.length >= SCHEMA_ERRORS_MAX || !schema || typeof schema !== 'object' || Array.isArray(schema)) return out
  const s = schema as Record<string, unknown>
  const push = (e: string) => out.length < SCHEMA_ERRORS_MAX && out.push(e)
  if (s.type !== undefined) {
    const types = (Array.isArray(s.type) ? s.type : [s.type]).filter((x): x is string => typeof x === 'string')
    if (types.length && !types.some((t) => typeOk(value, t))) {
      push(`${at}: expected ${types.join(' or ')}, got ${typeOf(value)}`)
      return out
    }
  }
  if (Array.isArray(s.enum) && !s.enum.some((x) => JSON.stringify(x) === JSON.stringify(value))) push(`${at}: not one of the enum values`)
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const o = value as Record<string, unknown>
    for (const k of Array.isArray(s.required) ? s.required : []) if (typeof k === 'string' && !(k in o)) push(`${at}: missing required ${k}`)
    const props = s.properties && typeof s.properties === 'object' && !Array.isArray(s.properties) ? (s.properties as Record<string, unknown>) : {}
    for (const [k, sub] of Object.entries(props)) if (k in o) schemaErrors(o[k], sub, `${at}.${k}`, out)
  }
  if (Array.isArray(value) && s.items && typeof s.items === 'object' && !Array.isArray(s.items)) value.forEach((x, i) => schemaErrors(x, s.items, `${at}[${i}]`, out))
  return out
}

/** §15.19 the answer checked against the schema as kept on the turn: `schemaOk`, and when false `schemaErrors`. */
export function schemaCheck(answer: string, schemaJson: string): { schemaOk: boolean; schemaErrors?: string[] } {
  let schema: unknown
  try {
    schema = JSON.parse(schemaJson)
  } catch {
    return { schemaOk: false, schemaErrors: ['the outputSchema kept with the run could not be read'] }
  }
  const j = answerJson(answer)
  if (!j.ok) return { schemaOk: false, schemaErrors: [j.why] }
  const errors = schemaErrors(j.value, schema)
  return errors.length ? { schemaOk: false, schemaErrors: errors } : { schemaOk: true }
}


const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined)
const surfaceBlock = (hb: Record<string, unknown> | undefined, site: string) => obj(obj(hb?.surfaces)?.[site])

/** `surfaces.<id>.driver.why` when it is one of the fixed set, else undefined. */
export function driverWhyOf(hb: Record<string, unknown> | undefined, site: string): (typeof DRIVER_WHYS)[number] | undefined {
  const w = obj(surfaceBlock(hb, site)?.driver)?.why
  return typeof w === 'string' && (DRIVER_WHYS as readonly string[]).includes(w) ? (w as (typeof DRIVER_WHYS)[number]) : undefined
}

export interface AllowanceWindow {
  name: string
  usedPct: number
  resetsAt: string
  readAt?: string
}

/** `surfaces.<id>.allowance.windows`, each item read field by field (one that does not fit is left out); [] when none. */
export function windowsOf(hb: Record<string, unknown> | undefined, site: string): AllowanceWindow[] {
  const w = obj(surfaceBlock(hb, site)?.allowance)?.windows
  if (!Array.isArray(w)) return []
  return w.flatMap((x) => {
    const o = obj(x)
    if (!o || typeof o.usedPct !== 'number' || !Number.isFinite(o.usedPct) || typeof o.resetsAt !== 'string' || !Number.isFinite(Date.parse(o.resetsAt))) return []
    return [{ name: typeof o.name === 'string' ? o.name.slice(0, 60) : '', usedPct: o.usedPct, resetsAt: o.resetsAt, ...(typeof o.readAt === 'string' ? { readAt: o.readAt } : {}) }]
  })
}

export function fullWindow(ws: AllowanceWindow[], now = Date.now()): AllowanceWindow | undefined {
  return ws.filter((w) => w.usedPct >= 100 && Date.parse(w.resetsAt) > now).sort((a, b) => Date.parse(b.resetsAt) - Date.parse(a.resetsAt))[0]
}

/** §9.2 headroom that would otherwise expire: a window resetting within HELD_RESET_WITHIN_MS with under HELD_USED_PCT_UNDER used. */
export function spareWindow(ws: AllowanceWindow[], now = Date.now(), within = HELD_RESET_WITHIN_MS, under = HELD_USED_PCT_UNDER): AllowanceWindow | undefined {
  return ws.find((w) => {
    const t = Date.parse(w.resetsAt)
    return t > now && t - now <= within && w.usedPct < under
  })
}

/** §12.2 the catalog's `trains`: true, false, or null when not known (absent or anything else). */
export function trainsOf(cat: unknown): boolean | null {
  const t = obj(cat)?.trains
  return t === true || t === false ? t : null
}

/** §12.2 the catalog's `kinds` when it lists any (strings only), else undefined (not said: text assumed). */
export function kindsOf(cat: unknown): string[] | undefined {
  const k = obj(cat)?.kinds
  return Array.isArray(k) ? k.filter((x): x is string => typeof x === 'string') : undefined
}

export function vendorOf(cat: unknown, sub: string, level: number | undefined): string | null {
  if (level === undefined) return sub
  const row = obj(obj(obj(cat)?.levels)?.[String(level)])
  if (!row || !('provider' in row)) return sub
  return typeof row.provider === 'string' && row.provider ? row.provider : null
}

export function passedOverOf(v: unknown): Array<{ site: string; reason: string }> {
  if (!Array.isArray(v)) return []
  return v.slice(0, 20).flatMap((x) => {
    const o = obj(x)
    if (!o || typeof o.site !== 'string' || !o.site) return []
    const reason = typeof o.reason === 'string' && (PASSED_REASONS as readonly string[]).includes(o.reason) ? o.reason : 'other'
    return [{ site: o.site.slice(0, 100), reason }]
  })
}

export function frontProblem(cat: { site: string; label?: unknown }, hb: Record<string, unknown> | undefined, o: { privacy?: Privacy; now?: number }): { why: string; until?: string } | undefined {
  const name = surfaceName(cat.site, cat.label)
  const kinds = kindsOf(cat)
  if (kinds && !kinds.includes('text')) return { why: `${name}: takes no text requests (its catalog's kinds: ${kinds.join(', ') || 'none'})` }
  if (o.privacy === 'no_train') {
    const t = trainsOf(cat)
    if (t !== false) return { why: `${name}: no_train: it may train on what it is sent (its catalog's trains is ${t === true ? 'true' : 'not known'})` }
  }
  const full = fullWindow(windowsOf(hb, cat.site), o.now)
  if (full) return { why: allowanceLine(cat.site, full.resetsAt, cat.label), until: full.resetsAt }
  return undefined
}
