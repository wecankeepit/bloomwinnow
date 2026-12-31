/**
 * The HTTP API's pure parts (§15): its routes, the council shorthand it accepts, and a run as
 * it answers with one. No Firebase here; api.ts does the reading and writing.
 */
import type { Artifact, Event, Turn } from './run-types.js'
import { API_FILL } from './apiseats.js'
import { API_CHAT } from './chat.js'
import { API_STREAM } from './stream.js'
import { answeredBy } from './subfallback.js'
import { ASK_AUDIO, ASK_KEEP, ASK_VIDEO, FRONT_DOOR, MAKE, SPEAK } from './frontdoor.js'

// ---------------------------------------------------------------- routes

export type Route =
  | { name: 'key' }
  | { name: 'picks' }
  | { name: 'start' }
  | { name: 'ask' }
  | { name: 'askDelete'; cid: string; tid: string }
  | { name: 'askHeldDelete'; id: string }
  | { name: 'askGet'; cid: string; tid: string }
  | { name: 'askHeld'; id: string }
  | { name: 'askVideo'; id: string }
  | { name: 'askAudio'; id: string }
  | { name: 'askMake'; id: string }
  | { name: 'askSpeech'; id: string }
  | { name: 'voices' }
  | { name: 'get'; cid: string; tid: string }
  | { name: 'cancel'; cid: string; tid: string }
  | { name: 'chat' }
  | { name: 'events'; cid: string; tid: string }
  | { name: 'models' }

const ID = '([A-Za-z0-9_-]{1,64})'
const RUN = new RegExp(`^/v1/runs/${ID}/${ID}$`)
const ASK = new RegExp(`^/v1/ask/${ID}/${ID}$`)
const HELD = new RegExp(`^/v1/ask/held/${ID}$`)
const VIDEO = new RegExp(`^/v1/ask/video/${ID}$`)
const AUDIO = new RegExp(`^/v1/ask/audio/${ID}$`)
const MAKEJOB = new RegExp(`^/v1/ask/make/${ID}$`)
const SPEECH = new RegExp(`^/v1/ask/speech/${ID}$`)
const CANCEL = new RegExp(`^/v1/runs/${ID}/${ID}/cancel$`)
const EVENTS = new RegExp(`^/v1/runs/${ID}/${ID}/events$`)

/** The route a request names; undefined when there is none (404). */
export function routeOf(method: string, rawPath: string, picks = API_FILL, chat = API_CHAT, stream = API_STREAM, front = FRONT_DOOR, video = ASK_VIDEO, audio = ASK_AUDIO, make = MAKE, speak = SPEAK, keep = ASK_KEEP): Route | undefined {
  const path = rawPath.replace(/\/+$/, '') || '/'
  const m = method.toUpperCase()
  if (m === 'GET' && path === '/v1/key') return { name: 'key' }
  // §15.8 GET /v1/picks (GET /v1/models is kept for slice 3's OpenAI-compatible list).
  if (picks && m === 'GET' && path === '/v1/picks') return { name: 'picks' }
  if (m === 'POST' && path === '/v1/runs') return { name: 'start' }
  // §15.18 the simple ask (panel, level, channel), and its run read back in the same shape.
  if (m === 'POST' && path === '/v1/ask') return { name: 'ask' }
  // §15.19 a held batch ask (only while the front door is on; while off this path is read as a run's, and is not found).
  const h = HELD.exec(path)
  if (front && m === 'GET' && h) return { name: 'askHeld', id: h[1]! }
  // §15.28 B a keep: false ask taken back, any state (only while ASK_KEEP and the front door are on; off, it is not found).
  if (front && keep && m === 'DELETE' && h) return { name: 'askHeldDelete', id: h[1]! }
  // §15.20 a video ask's job (only while ASK_VIDEO and the front door are on; read before the run pattern, which it would match).
  const vv = VIDEO.exec(path)
  if (front && video && m === 'GET' && vv) return { name: 'askVideo', id: vv[1]! }
  // §15.21 an audio ask's job (only while ASK_AUDIO and the front door are on; read before the run pattern, which it would match).
  const av = AUDIO.exec(path)
  if (front && audio && m === 'GET' && av) return { name: 'askAudio', id: av[1]! }
  // §15.25 a make's job (only while MAKE and the front door are on; read before the run pattern, which it would match).
  const mv = MAKEJOB.exec(path)
  if (front && make && m === 'GET' && mv) return { name: 'askMake', id: mv[1]! }
  // §15.26 the voices, and a text read aloud (only while SPEAK and the front door are on; read before the run pattern, which the second would match).
  if (front && speak && m === 'GET' && path === '/v1/voices') return { name: 'voices' }
  const sp = SPEECH.exec(path)
  if (front && speak && m === 'GET' && sp) return { name: 'askSpeech', id: sp[1]! }
  const a = ASK.exec(path)
  if (m === 'GET' && a) return { name: 'askGet', cid: a[1]!, tid: a[2]! }
  if (front && keep && m === 'DELETE' && a) return { name: 'askDelete', cid: a[1]!, tid: a[2]! }
  // §15.10 the OpenAI-compatible endpoint and its model list.
  if (chat && m === 'POST' && path === '/v1/chat/completions') return { name: 'chat' }
  if (chat && m === 'GET' && path === '/v1/models') return { name: 'models' }
  const g = RUN.exec(path)
  if (m === 'GET' && g) return { name: 'get', cid: g[1]!, tid: g[2]! }
  const c = CANCEL.exec(path)
  if (m === 'POST' && c) return { name: 'cancel', cid: c[1]!, tid: c[2]! }
  // §15.12 the run's events as a stream (served at /direct/v1 only).
  const e = EVENTS.exec(path)
  if (stream && m === 'GET' && e) return { name: 'events', cid: e[1]!, tid: e[2]! }
  return undefined
}

export const MAX_WAIT_S = 45
/** Every /v1 response is answered within this long of the request's arrival, whatever is still going. */
export const REQUEST_DEADLINE_MS = 50_000
/** What a hold leaves before the deadline for reading the run it answers with. */
export const READ_MARGIN_MS = 3_000

/** `wait` (seconds) from the query or the body: 0 when absent or not a number, at most MAX_WAIT_S. */
export function waitSeconds(raw: unknown, max = MAX_WAIT_S): number {
  const n = typeof raw === 'string' && raw.trim() ? Number(raw) : typeof raw === 'number' ? raw : 0
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0
}

// ---------------------------------------------------------------- the council shorthand

/** The app's chip palette (src/council/council.ts PALETTE), so an API turn looks the same in history. */
export const PALETTE = ['#ffe119', '#3cb44b', '#fabed4', '#42d4f4', '#f58231', '#bfef45', '#4363d8', '#f032e6', '#aaffc3', '#ffd8b1', '#911eb4', '#469990']
export const ZEBRA = 'repeating-linear-gradient(135deg, #ffe119 0 10px, #3cb44b 10px 20px, #fabed4 20px 30px)'

/**
 * A council as the API takes it, made into what runTurn takes. The app sends ids, roles and
 * colours for every chip; a program need not: a seat may be just `{ root, model }` (ids
 * become s1, s2, …), and the secretary may be left out (then nothing is gated, as with an
 * app council whose secretary has no model). Everything a caller did send is kept as sent,
 * and startTurn validates the result exactly as it validates the app's.
 */
export function councilOf(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw
  const c = raw as Record<string, unknown>
  if (!Array.isArray(c.peers)) return raw
  const taken = new Set(c.peers.map((p) => (p && typeof p === 'object' ? (p as { id?: unknown }).id : undefined)).filter((x): x is string => typeof x === 'string' && !!x))
  let n = 0
  const nextId = () => {
    let id: string
    do id = `s${++n}`
    while (taken.has(id))
    taken.add(id)
    return id
  }
  const peers = c.peers.map((p, i) => {
    if (!p || typeof p !== 'object') return p
    const x = p as Record<string, unknown>
    return { ...x, id: typeof x.id === 'string' && x.id ? x.id : nextId(), color: typeof x.color === 'string' && x.color ? x.color : PALETTE[i % PALETTE.length] }
  })
  const s = c.secretary && typeof c.secretary === 'object' ? (c.secretary as Record<string, unknown>) : {}
  const secretary = { ...s, id: typeof s.id === 'string' && s.id ? s.id : taken.has('secretary') ? nextId() : 'secretary', color: typeof s.color === 'string' && s.color ? s.color : ZEBRA }
  return { ...c, peers, secretary }
}

// ---------------------------------------------------------------- a run, as the API answers

const iso = (s: unknown): string | undefined => {
  const ms = typeof s === 'number' ? s : s && typeof (s as { toMillis?: unknown }).toMillis === 'function' ? (s as { toMillis(): number }).toMillis() : undefined
  return ms === undefined ? undefined : new Date(ms).toISOString()
}

/** Firestore values as JSON: timestamps become ISO strings, everything else is kept. */
export function plain(v: unknown): unknown {
  if (v === null || typeof v !== 'object') return v
  const t = iso(v)
  if (t) return t
  if (Array.isArray(v)) return v.map(plain)
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, plain(x)]))
}

export interface RunResponse {
  peerId: string
  eventId: string
  /** The model that answered (the substitute's after a substitution). */
  model: string
  path: string
  status: Event['status']
  sub?: SubAnswered
  text: string
  artifacts?: Artifact[]
  error?: string
  usage?: Event['response']['usage']
  links?: Event['response']['links']
  linksTruncated?: true
  linksDropped?: number
  /** §14.3 beside `links: []` only: the read was asked for and failed. */
  linksRead?: false
  /** §14.3 a Gemini links turn's source chips: shown, and read into `links`. */
  chips?: { shown: number; read: number }
  /** §15.15 an acting seat: what its acting tools did (at most 50, in the site's words), and whether more were shown. */
  actions?: Array<{ text: string }>
  actionsCut?: true
  answered?: Event['response']['answered']
  answeredDropped?: number
  granted?: Event['response']['granted']
  grantedDropped?: number
}

export type SubAnswered = NonNullable<ReturnType<typeof answeredBy>>

export interface RunOutput {
  /** synthesis: the writer's; stands: the rank-1 answer when no seat could write (§13.4); response: the best or only answer of a turn that was not synthesized. */
  from: 'synthesis' | 'stands' | 'response'
  text: string
  peerId: string
  model: string
  sub?: SubAnswered
  artifacts?: Artifact[]
  /** §14.3 the links of the event the output came from (a bridge writer's synthesis, or the answer that stands), when its seat asked for them. */
  links?: Event['response']['links']
  linksTruncated?: true
  linksDropped?: number
  linksRead?: false
  chips?: { shown: number; read: number }
  answered?: Event['response']['answered']
  answeredDropped?: number
  granted?: Event['response']['granted']
  grantedDropped?: number
}

export type StoredEvent = Event & { id: string }

/** §14.3 an event's links, as the view carries them (no field when there are none). */
const linksFrom = (r: { links?: Event['response']['links']; linksTruncated?: true; linksDropped?: number; linksRead?: false; chips?: { shown: number; read: number } } | undefined) => ({
  ...(r?.links ? { links: r.links } : {}),
  ...(r?.linksTruncated ? { linksTruncated: true as const } : {}),
  ...(r?.linksDropped ? { linksDropped: r.linksDropped } : {}),
  ...(r?.linksRead === false ? { linksRead: false as const } : {}),
  ...(r?.chips ? { chips: { shown: r.chips.shown, read: r.chips.read } } : {}),
})

/** §14.7e an event's answered questions and granted proceeds, as the view carries them (no field when there are none). */
const ownerAnswersFrom = (r: Pick<Event['response'], 'answered' | 'answeredDropped' | 'granted' | 'grantedDropped'> | undefined) => ({
  ...(r?.answered?.length ? { answered: r.answered } : {}),
  ...(r?.answeredDropped ? { answeredDropped: r.answeredDropped } : {}),
  ...(r?.granted?.length ? { granted: r.granted } : {}),
  ...(r?.grantedDropped ? { grantedDropped: r.grantedDropped } : {}),
})

const FINISHED: ReadonlyArray<Turn['status']> = ['done', 'error']
export const finished = (status: Turn['status'] | undefined): boolean => !!status && FINISHED.includes(status)

/** One seat's answer: its last respond event, a usable one when it has any. */
export function responsesOf(events: StoredEvent[]): RunResponse[] {
  const last = new Map<string, StoredEvent>()
  const usable = (e: StoredEvent) => e.status === 'ok' || e.status === 'salvaged'
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    if (e.step !== 'respond') continue
    const had = last.get(e.to.peerId)
    if (!had || usable(e) || !usable(had)) last.set(e.to.peerId, e)
  }
  return [...last.values()].map((e) => ({
    peerId: e.to.peerId,
    eventId: e.id,
    model: e.response?.model ?? e.to.model,
    path: e.to.path,
    status: e.status,
    text: e.response?.text ?? '',
    ...(e.response?.artifacts?.length ? { artifacts: e.response.artifacts } : {}),
    ...(e.error ? { error: e.error } : {}),
    ...(e.response?.usage ? { usage: e.response.usage } : {}),
    ...(e.response?.links ? { links: e.response.links } : {}),
    ...(e.response?.linksTruncated ? { linksTruncated: true as const } : {}),
    ...(e.response?.linksDropped ? { linksDropped: e.response.linksDropped } : {}),
    ...(e.response?.linksRead === false ? { linksRead: false as const } : {}),
    ...(e.response?.chips ? { chips: { shown: e.response.chips.shown, read: e.response.chips.read } } : {}),
    // §15.15 what an acting tool did, in the site's words, as the event keeps it (§14.7d).
    ...(e.response?.actions?.length ? { actions: e.response.actions } : {}),
    ...(e.response?.actionsCut ? { actionsCut: true as const } : {}),
    ...ownerAnswersFrom(e.response),
  }))
}

/**
 * The one answer of a finished turn, as the app shows it: the synthesis; else the rank-1
 * answer that stands; else, when nothing was synthesized, the top-ranked answer, or the only
 * usable one. Undefined while the turn runs, when it failed, or when several unranked
 * answers are all there is (they are in `responses`).
 */
export function outputOf(turn: Turn, responses: RunResponse[], synthesisEvent?: StoredEvent): RunOutput | undefined {
  if (turn.status !== 'done') return undefined
  const s = turn.synthesis
  // §14.3 a bridge writer that asked for links: its synthesis event's links (read only for such a writer).
  const sLinks = synthesisEvent && synthesisEvent.id === s?.eventId ? { ...linksFrom(synthesisEvent.response), ...ownerAnswersFrom(synthesisEvent.response) } : {}
  if (s) return { from: 'synthesis', text: s.text, peerId: s.writerPeerId, model: s.model, ...(s.artifacts?.length ? { artifacts: s.artifacts } : {}), ...sLinks }
  const dropped = new Set((turn.dropped ?? []).map((d) => d.peerId))
  const of = (peerId: string | undefined) => responses.find((r) => r.peerId === peerId && !dropped.has(r.peerId) && (r.status === 'ok' || r.status === 'salvaged'))
  const as = (from: RunOutput['from'], r: RunResponse): RunOutput => ({ from, text: r.text, peerId: r.peerId, model: r.model, ...(r.artifacts ? { artifacts: r.artifacts } : {}), ...linksFrom(r), ...ownerAnswersFrom(r) })
  const stands = of(turn.stands?.peerId)
  if (stands) return as('stands', stands)
  const top = of([...(turn.ranking ?? [])].sort((a, b) => a.rank - b.rank)[0]?.peerId)
  if (top) return as('response', top)
  const good = responses.filter((r) => of(r.peerId))
  return good.length === 1 ? as('response', good[0]!) : undefined
}

/** A run as `GET /v1/runs/{cid}/{tid}` answers (§15.3). `events`: the whole audit trail, when asked for. */
export function runView(cid: string, tid: string, turn: Turn, events: StoredEvent[], withEvents = false, synthesisEvent?: StoredEvent): Record<string, unknown> {
  const seats = new Map((turn.council?.peers ?? []).map((p) => [p.id, p]))
  const byId = new Map(events.map((e) => [e.id, e]))
  const responses = responsesOf(events).map((r) => {
    const sub = answeredBy(seats.get(r.peerId), byId.get(r.eventId)?.bridge?.site)
    return sub ? { ...r, sub } : r
  })
  const out0 = outputOf(turn, responses, synthesisEvent ?? events.find((e) => e.id === turn.synthesis?.eventId))
  const outSub = out0 ? responses.find((r) => r.peerId === out0.peerId)?.sub : undefined
  const out = out0 && outSub ? { ...out0, sub: outSub } : out0
  const view: Record<string, unknown> = {
    id: `${cid}/${tid}`,
    cid,
    tid,
    status: turn.status,
    finished: finished(turn.status),
    prompt: turn.prompt,
    council: turn.council,
    startedAt: turn.startedAt,
    finishedAt: turn.finishedAt,
    error: turn.error,
    output: out ?? null,
    responses,
    ranking: turn.ranking,
    synthesis: turn.synthesis,
    stands: turn.stands,
    // `after` is the page's (§5), not part of the API.
    dropped: turn.dropped?.map(({ after: _after, ...d }) => d),
    substitutions: turn.substitutions,
    partial: turn.partial,
    unjudged: turn.unjudged,
    skipped: turn.skipped,
    answersOnly: turn.answersOnly,
    generating: turn.generating,
    api: turn.api,
    ...(withEvents ? { events: [...events].sort((a, b) => a.seq - b.seq) } : {}),
  }
  return plain(Object.fromEntries(Object.entries(view).filter(([, v]) => v !== undefined))) as Record<string, unknown>
}

// ---------------------------------------------------------------- a waiting seat's bridge state (§15.3)

/** The bridge reads of one run view stop waiting after this long: the view then goes out without them. */
export const BRIDGE_READS_MS = 2_000
/** A request's own status, as far as it helps a caller (anything else: no `bridge` field). */
const WAITING = new Set(['queued', 'open', 'working', 'running'])

/**
 * A run view with each seat that waits on the bridge described: for a response whose event is
 * `awaiting` a bridge request, that request's `status` (queued, open, working, running),
 * `openedAt` and `startedAt` (nothing else of the request is read into the view), and for a
 * research seat its next check time and checks so far (from the event's own `bridge.long`);
 * and, at the top, `parked: { wakeAt }` while the turn is parked. One read per waiting seat,
 * all at once, within `ms`; late or failed reads leave the view as it was. A view with no
 * waiting seat and no parked turn is returned unchanged (no read).
 */
export async function withBridgeState(
  view: Record<string, unknown>,
  turn: Pick<Turn, 'status' | 'parked'>,
  events: StoredEvent[],
  read: (requestId: string) => Promise<Record<string, unknown> | undefined>,
  ms = BRIDGE_READS_MS,
): Promise<Record<string, unknown>> {
  let out = view
  if (turn.status === 'parked' && turn.parked?.wakeAt) {
    // At the top, after `finished`.
    const parked = plain({ wakeAt: turn.parked.wakeAt })
    out = Object.fromEntries(Object.entries(view).flatMap(([k, v]) => (k === 'finished' ? [[k, v], ['parked', parked]] : [[k, v]])))
  }
  const responses = (Array.isArray(view.responses) ? view.responses : []) as Array<RunResponse & Record<string, unknown>>
  const byId = new Map(events.map((e) => [e.id, e]))
  const waiting = responses.map((r) => byId.get(r.eventId)).filter((e): e is StoredEvent => !!e && e.status === 'awaiting' && !!e.bridge?.requestId)
  if (!waiting.length) return out
  const reads = Promise.all(waiting.map(async (e) => [e.id, await read(e.bridge!.requestId).catch(() => undefined)] as const))
  let timer: ReturnType<typeof setTimeout> | undefined
  const got = await Promise.race([reads, new Promise<undefined>((r) => (timer = setTimeout(() => r(undefined), ms)))])
  clearTimeout(timer)
  if (!got) return out
  const req = new Map(got)
  return {
    ...out,
    responses: responses.map((r) => {
      const e = byId.get(r.eventId)
      const q = req.get(r.eventId)
      const state = typeof q?.status === 'string' ? q.status : undefined
      if (!e || !q || !state || !WAITING.has(state)) return r
      const long = e.bridge?.long
      const bridge = plain({
        state,
        ...(q.openedAt ? { openedAt: q.openedAt } : {}),
        ...(q.startedAt ? { startedAt: q.startedAt } : {}),
        ...(long ? { ...(long.nextCheckAt ? { nextCheckAt: long.nextCheckAt } : {}), checks: long.checks ?? 0 } : {}),
      })
      return { ...r, bridge }
    }),
  }
}
