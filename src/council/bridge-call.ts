import { bridgeRootId, bridgeView, isProgramSurface, modeOf, surfaceModeName, toolShown } from './bridge'
import { driverLine, localUntil } from './bridge-view'
import { fmtDuration } from './late'
import type { Peer } from './council'
import type { RunEvent, Stamp, TraceItem } from './run-types'

type Bridge = NonNullable<RunEvent['bridge']>

const ms = (s: Stamp | undefined): number | undefined => (s == null ? undefined : typeof s === 'number' ? s : s.toMillis())
const n = (x: number) => x.toLocaleString('en-US')

export function gapText(d: number): string {
  if (d < 10_000) return `${(Math.max(0, d) / 1000).toFixed(1)} s`
  if (d >= 3_600_000) return fmtDuration(d)
  const s = Math.round(d / 1000)
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`
}

export function statusRows(trace: TraceItem[] | undefined, openedAt?: Stamp): Array<{ text: string; at?: number; gap?: number }> {
  let prev = ms(openedAt)
  return (trace ?? [])
    .filter((t) => t.kind === 'status' && !isNotActingItem(t))
    .map((t) => {
      const at = ms(t.at)
      const gap = at != null && prev != null ? at - prev : undefined
      if (at != null) prev = at
      return { text: t.text, ...(at != null ? { at } : {}), ...(gap != null ? { gap } : {}) }
    })
}

export function byText(by: unknown): string | undefined {
  if (by == null || by === '') return undefined
  if (typeof by !== 'object') return String(by)
  const parts = Object.entries(by as Record<string, unknown>)
    // §14.11b a program's permissions have their own line (permissionsLine).
    .filter(([k, v]) => v != null && v !== '' && k !== 'permissions')
    .map(([k, v]) => `${k} ${typeof v === 'string' ? v : Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v.length ? v.join(', ') : 'none') : JSON.stringify(v)}`)
  return parts.length ? parts.join(' · ') : undefined
}

// ---- §14.11b a program seat's call ----

export function permissionsLine(by: unknown): string | undefined {
  const p = by && typeof by === 'object' ? (by as { permissions?: unknown }).permissions : undefined
  return typeof p === 'string' && p.trim() ? `permissions used: ${p.trim().slice(0, 120)}` : undefined
}

/**
 * "usage: input 1,204 · output 388 · cost 0.0123", as the program reported it (each field as given,
 * numbers formatted, nested values as JSON); undefined when absent or empty.
 */
export function usageLine(usage: unknown): string | undefined {
  if (usage == null || usage === '') return undefined
  if (typeof usage !== 'object') return `usage: ${String(usage).slice(0, 300)}`
  const parts = Object.entries(usage as Record<string, unknown>)
    .filter(([, v]) => v != null && v !== '')
    .map(([k, v]) => `${k} ${typeof v === 'number' ? (Number.isInteger(v) ? n(v) : String(v)) : typeof v === 'string' ? v : JSON.stringify(v)}`)
  return parts.length ? `usage: ${parts.join(' · ').slice(0, 300)}` : undefined
}

/** At most this many characters of a program's trace are shown (the rest is said to be cut). */
export const TRACE_CHARS = 200_000

/**
 * A program's trace as plain text, one step a line: a string as written; a list's strings as
 * written and other items as JSON; anything else as JSON. Never HTML: the card shows it as text.
 * Undefined when absent or empty.
 */
export function traceText(trace: unknown): { text: string; steps?: number } | undefined {
  if (trace == null || trace === '') return undefined
  const line = (x: unknown) => (typeof x === 'string' ? x : JSON.stringify(x) ?? String(x))
  const steps = Array.isArray(trace) ? trace.length : undefined
  if (steps === 0) return undefined
  const full = Array.isArray(trace) ? trace.map(line).join('\n') : line(trace)
  const text = full.length > TRACE_CHARS ? `${full.slice(0, TRACE_CHARS)}\n… (cut at ${n(TRACE_CHARS)} of ${n(full.length)} characters)` : full
  return { text, ...(steps != null ? { steps } : {}) }
}

export const checksum = (f: string | number) => (typeof f === 'number' ? (f >>> 0).toString(16).padStart(8, '0') : f)

/** "input 5,894 characters · checksum 9f3a12bc · equal to what was sent". */
export function inputLine(i: Bridge['input']): string | undefined {
  if (!i) return undefined
  return `input ${n(i.chars)} characters · checksum ${checksum(i.fnv)} · ${i.rawDiffers ? 'differs only in line breaks' : 'equal to what was sent'}`
}

export const REFORMATTED = 'the site applied markdown in the input as formatting'
export const REFORMATTED_TITLE =
  'the model was given the text with markdown applied as formatting, e.g. chatgpt.com breaks the line inside a markdown link; gemini.google.com drops "- ", "* " and "1. " at a line\'s start as list markers; claude.ai drops "~~". No character was changed.'

/** The reformatted note for the audit card's bridge detail; only when the record says `true`. */
export const reformattedLine = (i: Bridge['input']): { text: string; title: string } | undefined =>
  i?.reformatted === true ? { text: REFORMATTED, title: REFORMATTED_TITLE } : undefined

/**
 * §14.9 `input.files`, beside the input line: "attached 2 files"; the title gives each file's
 * number and sha256. Absent: nothing (the call named no file, or was recorded before §14.9).
 */
export function attachedLine(i: Bridge['input']): { text: string; title: string } | undefined {
  const f = Array.isArray(i?.files) ? i!.files! : undefined
  if (!f) return undefined
  return {
    text: f.length ? `attached ${f.length} file${f.length === 1 ? '' : 's'}` : 'attached no file',
    title: f.length ? f.map((x) => `file ${x.n} · sha256 ${x.sha256}`).join('\n') : 'your bridge reported no file attached',
  }
}

/** §14.9 `file_refused`'s `detail.kind` (the event's `bridge.kind`), in plain words. */
const REFUSED: Record<string, string> = {
  type: 'its type is not one the site takes',
  size: 'it is larger than the site takes',
  count: 'more files than the site takes',
  fetch: 'your bridge could not fetch it',
  hash: "its bytes did not match the request's checksum",
  site: 'the site refused it',
}

/** A request that failed before the send because a file was refused: one line, its kind in words. */
export function fileRefusedLine(b: Pick<Bridge, 'code' | 'kind'>): string | undefined {
  if (b.code !== 'file_refused') return undefined
  const why = b.kind ? (REFUSED[b.kind] ?? b.kind) : undefined
  return `a file was refused before anything was sent${why ? `: ${why}` : ''}`
}

export function replyLine(r: Bridge['reply']): string | undefined {
  if (!r) return undefined
  if (r.from === 'copy' && r.rendered && typeof r.rendered.chars === 'number')
    return `reply copied ${n(r.chars)} characters · checksum ${checksum(r.fnv)}; rendered ${n(r.rendered.chars)} · checksum ${checksum(r.rendered.fnv)}`
  const how = r.from === 'copy' ? 'as written (copy control)' : r.from === 'rendered' ? 'as rendered' : r.from ? `read by ${r.from}` : ''
  return [`reply ${n(r.chars)} characters`, `checksum ${checksum(r.fnv)}`, how].filter(Boolean).join(' · ')
}

export function finishView(finish: string | undefined): { amber: boolean; text: string } | undefined {
  if (!finish) return undefined
  if (finish === 'stop') return { amber: false, text: 'finish stop' }
  if (finish === 'cut') return { amber: true, text: 'finish cut: the reply was cut off · the reply may be incomplete' }
  if (finish === 'continue') return { amber: true, text: 'finish continue: the site showed a continue control · the reply may be incomplete' }
  return { amber: true, text: `finish ${finish} (not a value your bridge is known to write)` }
}

export function bridgeEnd(b: Pick<Bridge, 'status' | 'code' | 'kind'> & { site?: string; mode?: string }, error?: string): { tone: 'error' | 'muted'; text: string } | undefined {
  if (b.status === 'expired') return { tone: 'error', text: 'the bridge did not answer within the deadline' }
  if (b.status === 'cancelled') return { tone: 'muted', text: 'cancelled' }
  if (b.status !== 'error') return undefined
  const asks = needsInputLine(b) ?? driverErrorLine(b) ?? programErrorLine(b, error)
  if (asks) return { tone: 'error', text: asks }
  let msg = (error ?? '').replace(/^bridge:\s*/, '')
  if (b.code && msg.startsWith(`${b.code}: `)) msg = msg.slice(b.code.length + 2)
  else if (b.code && msg === b.code) msg = ''
  const head = [b.code, b.kind].filter(Boolean).join(' · ')
  return { tone: 'error', text: [head, msg].filter(Boolean).join(': ') || 'error' }
}

export function byTools(by: unknown): string[] {
  const t = by && typeof by === 'object' ? (by as { tools?: unknown }).tools : undefined
  return Array.isArray(t) ? t.filter((x): x is string => typeof x === 'string' && x !== '') : []
}

/** §14.3: said when the page showed the site's search on, on a turn whose web search is off. */
export const SITE_COULD_SEARCH = "the site could search on this call: the page showed its web search on, though this turn's web search is off"
/** Not said when the seat itself asked for the site's search (§14.7; the label read as the backend reads it). */
export const siteCouldSearch = (by: unknown, grounding: string | undefined, raw?: string) =>
  grounding === 'off' && byTools(by).includes('search') && !askedOf(raw)?.tools.some((t) => /web search|^search$/i.test(t)) ? SITE_COULD_SEARCH : undefined

export interface BridgeSplit {
  calls: number
  queued: number
  /** Summed over the calls whose times give it; undefined while none does. */
  waiting?: number
  turn?: number
  /** A call is still out and its times are not in yet (the record lands when it closes). */
  out: boolean
}

export function bridgeSplit(events: Pick<RunEvent, 'bridge' | 'sentAt' | 'status'>[]): BridgeSplit | undefined {
  const bs = events.filter((e) => e.bridge)
  if (!bs.length) return undefined
  let queued = 0
  let waiting: number | undefined
  let turn: number | undefined
  const add = (x: number | undefined, d: number) => (x ?? 0) + Math.max(0, d)
  for (const e of bs) {
    const b = e.bridge!
    const [sent, opened, started, finished] = [ms(e.sentAt), ms(b.openedAt), ms(b.startedAt), ms(b.finishedAt)]
    if (sent != null && opened != null) queued += Math.max(0, opened - sent)
    if (opened != null && started != null) waiting = add(waiting, started - opened)
    // Never taken (expired, or cancelled while open): all of its open time was waiting.
    else if (opened != null && finished != null) waiting = add(waiting, finished - opened)
    if (started != null && finished != null) turn = add(turn, finished - started)
  }
  return { calls: bs.length, queued, ...(waiting != null ? { waiting } : {}), ...(turn != null ? { turn } : {}), out: bs.some((e) => e.status === 'awaiting') }
}

/**
 * The phase line's bridge part: "bridge 2 calls: 25 s waiting to be taken, then 4 min at the
 * site". While a call is out, a part without a measure yet is named without a number.
 */
export function splitText(s: BridgeSplit): string {
  const parts = [
    s.queued >= 1000 ? `${gapText(s.queued)} queued` : '',
    s.waiting != null ? `${gapText(s.waiting)} waiting to be taken` : s.out ? 'waiting to be taken' : '',
    s.turn != null ? `then ${gapText(s.turn)} at the site` : s.out ? 'then at the site' : '',
  ].filter(Boolean)
  return `bridge ${s.calls} call${s.calls === 1 ? '' : 's'}${parts.length ? `: ${parts.join(', ')}` : ''}`
}

/**
 * §14.7: what a bridge call asked for, from the request as queued (`request.raw`, the backend's
 * `{ route, body }`): the tools by catalog label, and `chat` when it named one. Undefined when
 * the record is not a bridge request.
 */
export function askedOf(raw: string | undefined): { tools: string[]; chat?: string; effort?: string } | undefined {
  if (!raw) return undefined
  let x: unknown
  try {
    x = JSON.parse(raw)
  } catch {
    return undefined
  }
  // The backend's `{ route, body }`; a bare body is read the same.
  const o = x && typeof x === 'object' ? (x as { body?: unknown }) : undefined
  const body = o && o.body && typeof o.body === 'object' ? o.body : o
  if (!body || typeof body !== 'object') return undefined
  const b = body as { tools?: unknown; chat?: unknown; effort?: unknown }
  if (!Array.isArray(b.tools) && typeof b.chat !== 'string' && typeof b.effort !== 'string') return undefined
  const tools = Array.isArray(b.tools) ? b.tools.filter((t): t is string => typeof t === 'string' && t !== '') : []
  return { tools, ...(typeof b.chat === 'string' && b.chat ? { chat: b.chat } : {}), ...(typeof b.effort === 'string' && b.effort ? { effort: b.effort } : {}) }
}

export const byChat = (by: unknown) => {
  const c = by && typeof by === 'object' ? (by as { chat?: unknown }).chat : undefined
  return typeof c === 'string' && c ? c : undefined
}
const byHasTools = (by: unknown) => !!by && typeof by === 'object' && Array.isArray((by as { tools?: unknown }).tools)

export function toolLines(raw: string | undefined, by: unknown): string[] {
  const asked = askedOf(raw)
  const out: string[] = []
  if (asked) out.push(asked.tools.length ? `tools asked for: ${asked.tools.map(toolShown).join(', ')}` : 'tools asked for: none (all off)')
  if (byHasTools(by)) out.push(byTools(by).length ? `the page showed on: ${byTools(by).join(', ')}` : 'the page showed no tools on')
  const chat = byChat(by) ?? asked?.chat
  if (chat === 'ordinary') out.push(`${byChat(by) ? 'ran' : 'asked to run'} in an ordinary chat: it stays in your history at the site`)
  else if (chat === 'temporary' && byChat(by)) out.push('ran in a temporary chat')
  return out
}

/**
 * The response card's tag for a bridge answer (§14.7): the tools asked for, with what the page
 * showed in the title, and whether it ran in an ordinary chat.
 */
export function toolTag(raw: string | undefined, by: unknown): { tools?: string; title?: string; ordinary: boolean } {
  const asked = askedOf(raw)
  const lines = toolLines(raw, by)
  const ordinary = (byChat(by) ?? asked?.chat) === 'ordinary'
  const shown = byTools(by)
  const tools = [asked?.tools.length ? `tools: ${asked.tools.map(toolShown).join(', ')}` : '', shown.length ? `page showed ${shown.join(', ')}` : ''].filter(Boolean).join(' · ')
  return { ...(tools ? { tools } : {}), ...(lines.length ? { title: lines.join('\n') } : {}), ordinary }
}

const MEMORY_SAVED_FIELD = 'memorySaved'
export const MEMORY_SAVED = 'the site saved something to its memory from this chat'

export function memorySavedLine(e: { step: string; bridge?: { by?: unknown } }): string | undefined {
  if (e.step !== 'respond' && e.step !== 'synthesize') return undefined
  const by = e.bridge?.by
  return by && typeof by === 'object' && (by as Record<string, unknown>)[MEMORY_SAVED_FIELD] === true ? MEMORY_SAVED : undefined
}

/** §14.7 `Event.bridge.media`: "the reply held 2 images and 1 file to download", as your bridge counted. */
export function mediaLine(m: { images?: number; downloads?: number } | undefined): string | undefined {
  const images = m?.images ?? 0
  const downloads = m?.downloads ?? 0
  if (!images && !downloads) return undefined
  const parts = [images ? `${images} image${images === 1 ? '' : 's'}` : '', downloads ? `${downloads} file${downloads === 1 ? '' : 's'} to download` : ''].filter(Boolean)
  return `the reply held ${parts.join(' and ')} beside its text, as your bridge counted`
}

export function siteFilesLine(named: number | undefined, artifacts: Array<{ source?: { how?: string }; lost?: string }> | undefined): string | undefined {
  if (!named) return undefined
  const stored = (artifacts ?? []).filter((a) => a.source?.how === 'bridge' && !a.lost).length
  return `the site made ${named} file${named === 1 ? '' : 's'}; ${stored === named ? (named === 1 ? 'it came' : 'all came') : `${stored} came`} back with the answer`
}

/** The backend's line for a bridge event it closed because the turn ended (§14.4). */
const ENDED = /the turn was cancelled|the turn ended/

/**
 * A bridge seat with no answer once its turn is over (cancelled or ended): it says so and stops
 * promising ("waiting on the bridge"). Undefined while the turn runs, once it answered, and for
 * an error of its own (shown as it is).
 */
export function bridgeUnanswered(
  turn: { status: string; error?: string; cancelRequested?: boolean },
  e: { status?: string; error?: string } | undefined,
): string | undefined {
  if (turn.status !== 'done' && turn.status !== 'error') return undefined
  const s = e?.status
  if (s === 'ok' || s === 'salvaged') return undefined
  if (s === 'error' && !ENDED.test(e?.error ?? '')) return undefined
  const cancelled = !!turn.cancelRequested || turn.error === 'cancelled' || /the turn was cancelled/.test(e?.error ?? '')
  return `not answered: the turn ${cancelled ? 'was cancelled' : 'ended'} before the site answered`
}

/**
 * §14.7a: the effort the page showed (`by.effort`) beside the one asked for: amber when they
 * differ ("asked Medium, the page showed Instant"). Undefined when the call names neither.
 */
export function effortLine(raw: string | undefined, by: unknown): { text: string; amber: boolean } | undefined {
  const asked = askedOf(raw)?.effort
  const e = by && typeof by === 'object' ? (by as { effort?: unknown }).effort : undefined
  const shown = typeof e === 'string' && e ? e : undefined
  if (asked && shown) return asked === shown ? { text: `effort ${shown}, as asked`, amber: false } : { text: `asked ${asked}, the page showed ${shown}`, amber: true }
  if (asked) return { text: `asked ${asked}; the page did not say which effort it showed`, amber: false }
  if (shown) return { text: `the page showed effort ${shown} (none was asked)`, amber: false }
  return undefined
}

/** §14.7: a picture asked for (an image tool switched on) and none came: said on the answer and audit cards. */
export const NO_PICTURE = 'asked for a picture; the site made none'

export function noPictureLine(e: {
  step: string
  status: string
  request: { raw?: string }
  response: { artifacts?: Array<{ kind?: string; lost?: string }> }
  bridge?: { site?: string; mode?: string; status?: string; by?: unknown; media?: { images?: number } }
}): string | undefined {
  const b = e.bridge
  if (!b || (e.step !== 'respond' && e.step !== 'synthesize')) return undefined
  const done = b.status === 'done' || e.status === 'ok' || e.status === 'salvaged'
  if (!done || e.status === 'error') return undefined
  const asked = askedOf(e.request.raw)?.tools ?? []
  if (!asked.length) return undefined
  const mode = b.site && b.mode ? modeOf(`${b.site}@bridge`, b.mode) : undefined
  const askedImage = mode?.tools
    ? mode.tools.some((t) => t.does === 'image' && asked.includes(t.label))
    : byTools(b.by).includes('image')
  if (!askedImage) return undefined
  if ((b.media?.images ?? 0) > 0) return undefined
  if ((e.response.artifacts ?? []).some((a) => a.kind === 'image' && !a.lost)) return undefined
  return NO_PICTURE
}

// ---- §14.7d acting tools on a seat's answer: the answer card's reading (each field named once) ----

const BRIDGE_ACTING = 'acting'
const BY_ACTING = 'acting'
const ACTIONS = 'actions'
const ACTIONS_CUT = 'actionsCut'
const SENT = 'sent'
/** The backend's trace line when a respond that could have acted went without acting. */
const NOT_ACTING = /^bloomwinnow: not sent with acting\b/

export const COULD_ACT = 'could act for you'
export const COULD_ACT_TITLE = 'this seat could act for you on this answer: it ran with its acting tools allowed'
export const ACTIONS_NOT_SHOWN = 'what it did is not shown by this site'
export const MAY_HAVE_ACTED = 'it may have acted before failing'
export const ALLOWED_UNREPORTED = 'this seat was allowed to act; the site did not report whether it could'

const flag = (o: unknown, k: string) => !!o && typeof o === 'object' && (o as Record<string, unknown>)[k] === true

export const couldAct = (e: { bridge?: { by?: unknown } }): boolean => flag(e.bridge?.by, BY_ACTING)

/** We sent this respond with acting allowed (`Event.bridge.acting === true`). */
export const sentActing = (e: { bridge?: object }): boolean => flag(e.bridge, BRIDGE_ACTING)

/** Sent with acting, and the answer (or the error) does not confirm it: the card says so. */
export const allowedUnreported = (e: { bridge?: { by?: unknown } }): string | undefined =>
  sentActing(e) && !couldAct(e) ? ALLOWED_UNREPORTED : undefined

/**
 * The answer card's actions under the "could act for you" tag (or on an error that was sent with
 * acting): the texts as given and whether more were cut; or `notShown` when there are none and
 * the mode's catalog does not say `actionsShown: true`. Undefined for a call that could not act.
 */
export function actionsOf(e: { bridge?: { by?: unknown; site?: string; mode?: string }; response?: object }): { items: string[]; more: boolean } | { notShown: true } | undefined {
  const r = (e.response ?? {}) as Record<string, unknown>
  const raw = r[ACTIONS]
  const items = Array.isArray(raw) ? raw.map((a) => (a && typeof a === 'object' ? (a as { text?: unknown }).text : undefined)).filter((t): t is string => typeof t === 'string' && !!t.trim()) : []
  if (!couldAct(e) && !(sentActing(e) && items.length)) return undefined
  if (items.length) return { items, more: r[ACTIONS_CUT] === true }
  if (!couldAct(e)) return undefined
  const shown = e.bridge?.site ? modeOf(bridgeRootId(e.bridge.site), e.bridge.mode)?.actionsShown === true : false
  return shown ? undefined : { notShown: true }
}

/** Sent with acting and the error says the input was sent (`bridge.acting` and `bridge.sent`). */
export const mayHaveActed = (e: { bridge?: object }): boolean => sentActing(e) && flag(e.bridge, SENT)

/** §14.7d the backend's reason a respond that could have acted went without acting, as it wrote it. */
export const notActingReason = (trace: Array<{ text?: string }> | undefined): string | undefined =>
  (trace ?? []).find((t) => typeof t.text === 'string' && NOT_ACTING.test(t.text))?.text

/** A trace item that is that reason (shown on its own line, not among the status rows). */
export const isNotActingItem = (t: { text?: string }) => typeof t.text === 'string' && NOT_ACTING.test(t.text)


const NEEDS_INPUT = { code: 'site_error', kind: 'needs_input' } as const

export function needsInputLine(b: { code?: string; kind?: string; site?: string } | undefined): string | undefined {
  if (!b || b.code !== NEEDS_INPUT.code || b.kind !== NEEDS_INPUT.kind) return undefined
  return `the site's tool stopped to ask you something; the chat is in your history at ${b.site || 'the site'}`
}


export type AnsweredView = { n: number; question: string; options?: string[]; answer: string; how: 'choice' | 'text' }
export type GrantedView = { n: number; label: string; text: string }

const str = (x: unknown): x is string => typeof x === 'string'
const count = (x: unknown): number => (typeof x === 'number' && Number.isInteger(x) && x > 0 ? x : 0)

/**
 * §14.7e the event's `response.answered` and `response.granted` (kept there on a done seat and on
 * one that ended in an error alike), read item by item: an item not in shape is not shown and is
 * counted with the backend's own `answeredDropped` / `grantedDropped`. Undefined when there is
 * nothing to show.
 */
export function ownerAnswersOf(e: { response?: object }): { answered: AnsweredView[]; answeredDropped: number; granted: GrantedView[]; grantedDropped: number } | undefined {
  const r = (e.response ?? {}) as Record<string, unknown>
  let answeredDropped = count(r.answeredDropped)
  let grantedDropped = count(r.grantedDropped)
  const answered: AnsweredView[] = []
  for (const x of Array.isArray(r.answered) ? r.answered : []) {
    const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>
    const opts = o.options
    if (!str(o.question) || !str(o.answer) || (o.how !== 'choice' && o.how !== 'text') || (opts !== undefined && !(Array.isArray(opts) && opts.every(str)))) {
      answeredDropped++
      continue
    }
    answered.push({ n: count(o.n) || answered.length + 1, question: o.question, ...(Array.isArray(opts) ? { options: opts as string[] } : {}), answer: o.answer, how: o.how })
  }
  const granted: GrantedView[] = []
  for (const x of Array.isArray(r.granted) ? r.granted : []) {
    const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>
    if (!str(o.label) || !str(o.text) || o.class !== 'read') {
      grantedDropped++
      continue
    }
    granted.push({ n: count(o.n) || granted.length + 1, label: o.label, text: o.text })
  }
  if (!answered.length && !answeredDropped && !granted.length && !grantedDropped) return undefined
  return { answered, answeredDropped, granted, grantedDropped }
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

export const answeredLine = (n: number) => `answered for you at the site: ${plural(n, 'question', 'questions')}`
export const grantedLine = (n: number) => `allowed to proceed for you: ${plural(n, 'step', 'steps')}`
/** §14.7e said once above the granted list. */
export const READ_ONLY_PROCEED = 'only reading and browsing is ever allowed to proceed this way'
/** §14.7e how an answer was given. */
export const howText = (how: 'choice' | 'text') => (how === 'choice' ? 'a choice clicked' : 'text typed')

/** §14.7e items reported in a shape the page cannot read: one plain sentence (none when n is 0). */
export function droppedLine(what: 'answered' | 'granted', n: number, shown: number): string | undefined {
  if (!n) return undefined
  const were = n === 1 ? 'was' : 'were'
  const are = n === 1 ? 'is' : 'are'
  const noun = what === 'answered' ? (n === 1 ? 'question answered for you' : 'questions answered for you') : n === 1 ? 'step allowed to proceed for you' : 'steps allowed to proceed for you'
  return `${n} ${shown ? 'more' : noun} ${were} reported in a shape we could not read and ${are} not shown`
}

export const FINISH_AT_SITE = 'finish it at the site'

/**
 * §14.7e `needs_input`'s `bridge.address`, checked again on the page before it becomes a link:
 * https, at most 2,000 characters, no user or password, and a host that is the seat's own site
 * or a subdomain of it. Anything else, or any other kind, gives no link.
 */
export function finishAddress(b: { kind?: string; site?: string; address?: unknown } | undefined): string | undefined {
  if (!b || b.kind !== 'needs_input' || !str(b.address) || b.address.length > 2000 || !b.site) return undefined
  try {
    const u = new URL(b.address)
    const host = u.hostname.toLowerCase()
    const own = b.site.toLowerCase()
    if (u.protocol !== 'https:' || u.username || u.password) return undefined
    return host === own || host.endsWith(`.${own}`) ? u.href : undefined
  } catch {
    return undefined
  }
}

/** The answer card's error text: the needs-input line for that error, a program's own errors in words, else the event's error as written. */
export const errorText = (e: { error?: string; bridge?: { code?: string; kind?: string; site?: string; mode?: string; status?: string } }): string | undefined =>
  needsInputLine(e.bridge) ?? driverErrorLine(e.bridge) ?? programErrorLine(e.bridge, e.error) ?? e.error

/** The audit card's header for a bridge call: "chatgpt.com work" as recorded; §14.11b a program by its name as shown ("Codex · your plan"). */
export const callSurface = (b: { site: string; mode: string }) =>
  isProgramSurface(b.site) ? surfaceModeName(b.site, modeOf(bridgeRootId(b.site), b.mode), b.mode) : `${b.site} ${b.mode}`

// ---- §14.11b a program's own errors (proposal §12, §13) ----

export const MINI_LINE_CHARS = 300
export function miniLine(error: string | undefined, code: string | undefined): string | undefined {
  let msg = (error ?? '').trim().replace(/^bridge:\s*/, '')
  if (code && msg.startsWith(`${code}: `)) msg = msg.slice(code.length + 2)
  else if (code && msg === code) msg = ''
  msg = msg.trim()
  if (!msg) return undefined
  return msg.length > MINI_LINE_CHARS ? `${msg.slice(0, MINI_LINE_CHARS - 1)}…` : msg
}

export function programFailure(b: { site?: string; code?: string; kind?: string; status?: string } | undefined, error?: string): { what: string; line?: string } | undefined {
  if (!b?.site || !isProgramSurface(b.site) || (b.status !== undefined && b.status !== 'error')) return undefined
  const what =
    b.code === 'auth_required'
      ? 'is not signed in on your bridge'
      : b.code === 'invalid'
        ? 'refused the request: it named a model, effort, permission level or tool the program does not list'
        : b.code === 'unavailable' && b.kind === 'crash'
          ? 'stopped without an answer: the program exited on your bridge'
          : b.code === 'unavailable' && b.kind === 'busy'
            ? 'could not start: your bridge stayed too busy until the deadline passed'
            : undefined
  if (!what) return undefined
  const line = miniLine(error, b.code)
  return { what, ...(line ? { line } : {}) }
}
const quoted = (f: { line?: string }) => (f.line ? ` (your bridge: “${f.line}”)` : '')

/** §14.11b a program seat's failure in one line: "Codex · your plan is not signed in on your bridge (your bridge: “…”)". */
export function programErrorLine(b: { site?: string; mode?: string; code?: string; kind?: string; status?: string } | undefined, error?: string): string | undefined {
  const f = programFailure(b, error)
  if (!f) return undefined
  return `${surfaceModeName(b!.site!, modeOf(bridgeRootId(b!.site!), b!.mode), b!.mode)} ${f.what}${quoted(f)}`
}
/** §14.11b the same, after "<seat> did not grade: " in the grades table ("it is not signed in on your bridge"). */
export function programFailReason(b: { site?: string; code?: string; kind?: string; status?: string } | undefined, error?: string): string | undefined {
  const f = programFailure(b, error)
  return f ? `it ${f.what}${quoted(f)}` : undefined
}

/**
 * §14.8 a request refused because the bridge's driver is down (`Event.bridge.kind === 'driver'`):
 * the sentence the estimate line uses, from the heartbeat while it holds; once it has passed,
 * the plain form (the event does not say which).
 */
export function driverErrorLine(b: { kind?: string } | undefined): string | undefined {
  if (b?.kind !== 'driver') return undefined
  return driverLine(bridgeView().driver ?? { why: '' })
}


export const SUB_NAME: Record<string, string> = { openai: 'OpenAI', anthropic: 'Anthropic', google: 'Google', nous: 'Nous Research', opencode: 'OpenCode Go' }
const subName = (sub: string) => SUB_NAME[sub] ?? sub
type Candidate = NonNullable<NonNullable<Peer['asked']>['candidates']>[number]
/** A candidate's surface as the page names it: "Codex · your plan", "ChatGPT · Chat". */
const candidateName = (c: Pick<Candidate, 'site' | 'route'>) => surfaceModeName(c.site, modeOf(bridgeRootId(c.site), c.route), c.route)

/**
 * §15.16 on a respond the seat answered, when the seat was asked for over several subscriptions
 * (its `asked.candidates`, written by the server): which subscription answered, by the event's own
 * site among the candidates, and one line per earlier candidate tried, from `asked.attempts`
 * ("after ChatGPT · Chat: allowance used up"). The API's run view carries the same as
 * `sub: { sub, site, surface, fellBack }`; the page reads it from the stored seat and the event.
 * Undefined for any other seat or call.
 */
export function fallbackView(
  peer: Pick<Peer, 'asked'> | undefined,
  e: { step: string; status: string; bridge?: { site?: string } },
  now = Date.now(),
): { answered: string; fellBack: boolean; after: string[] } | undefined {
  const all = Array.isArray(peer?.asked?.candidates) ? peer!.asked!.candidates!.filter((c) => c && typeof c.site === 'string' && typeof c.sub === 'string') : []
  const site = e.bridge?.site
  if (!all.length || e.step !== 'respond' || (e.status !== 'ok' && e.status !== 'salvaged') || !site) return undefined
  const i = all.findIndex((c) => c.site === site)
  if (i < 0) return undefined
  const c = all[i]!
  const attempts = Array.isArray(peer!.asked!.attempts) ? peer!.asked!.attempts! : []
  const after: string[] = []
  for (const a of attempts) {
    const j = all.findIndex((x) => x.site === a?.site)
    if (j < 0 || j >= i) continue
    const until = a.outcome === 'allowance' && typeof a.until === 'string' ? Date.parse(a.until) : NaN
    const what = a.outcome === 'allowance' ? `allowance used up${Number.isFinite(until) ? ` (until ${localUntil(until, now)})` : ''}` : a.outcome === 'failed' ? 'failed' : a.outcome === 'node_lost' ? 'the machine running it stopped answering' : a.outcome === 'passed' && a.reason === 'elsewhere' ? 'in use on another of your machines; nothing was sent' : a.outcome === 'passed' && a.reason === 'not_served' ? 'no machine of yours serves it' : String(a.outcome)
    after.push(`after ${candidateName(all[j]!)}: ${what}`)
  }
  return { answered: `answered by your ${subName(c.sub)} subscription: ${candidateName(c)}`, fellBack: i > 0, after }
}
