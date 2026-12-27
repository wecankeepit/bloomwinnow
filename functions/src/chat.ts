import type { ModelEntry } from './catalog-types.js'
import { STOPS } from './pick.js'
import { poolFor } from './pool.js'
import { RAW_PARAMS } from './raw.js'
import type { Event, Turn } from './run-types.js'

export const API_CHAT = false

/** What a chat request is answered with when it fails: OpenAI's error shape. */
export interface OaError {
  status: number
  body: { error: { message: string; type: string; code: string; param?: string } }
}

const TYPES: Record<number, string> = { 400: 'invalid_request_error', 401: 'authentication_error', 403: 'permission_error', 404: 'not_found_error', 429: 'rate_limit_error' }
export const oaError = (status: number, message: string, code: string, param?: string): OaError => ({
  status,
  body: { error: { message, type: TYPES[status] ?? (status >= 500 ? 'server_error' : 'invalid_request_error'), code, ...(param ? { param } : {}) } },
})
const bad = (message: string, param?: string) => oaError(400, message, 'invalid-argument', param)

// ---------------------------------------------------------------- the model string

export type ModelTarget =
  /** A seat on `root` with `model`; `bare` when the caller named no root (the root was chosen by the account). */
  | { seat: { root: string; model: string }; bare?: true }
  | { pick: { root: string; stop?: string } }

/** A root prefix: `free`, `pick`, `council`, or anything with an `@` (`openrouter@api`, `<site>@bridge`, …). */
const rootish = (s: string) => s === 'free' || s === 'pick' || s === 'council' || s.includes('@')

/**
 * The seat a `model` string names, before the account is read. `via`: how a root runs (run.ts
 * rootVia). `bare` resolves an id with no root (bareRoot).
 */
export function targetOf(raw: unknown, via: (root: string) => string | undefined, bare: (id: string) => { root: string } | { refuse: string }): ModelTarget | OaError {
  if (typeof raw !== 'string' || !raw.trim()) return bad('model: name one, as "<root>:<model id>" or a model id (GET /v1/models lists them)', 'model')
  const s = raw.trim()
  const i = s.indexOf(':')
  const head = i > 0 ? s.slice(0, i) : ''
  if (!head || !rootish(head)) {
    const r = bare(s)
    return 'refuse' in r ? bad(r.refuse, 'model') : { seat: { root: r.root, model: s }, bare: true }
  }
  const rest = s.slice(i + 1).trim()
  if (head === 'council') return oaError(400, 'council: is not built yet; send a council to POST /v1/runs', 'unimplemented', 'model')
  if (head === 'pick') {
    const [root, stop, more] = rest.split(':')
    if (!root || more !== undefined) return bad('model: pick:<root> or pick:<root>:<stop>', 'model')
    if (!via(root)) return bad(`model: no such root ${root}`, 'model')
    return { pick: { root, ...(stop ? { stop } : {}) } }
  }
  const v = via(head)
  if (!v) return bad(`model: no such root ${head}`, 'model')
  if (!['openrouter', 'provider', 'cascade'].includes(v)) return bad(`model: ${head} is not a chat wire; send it as a seat to POST /v1/runs`, 'model')
  if (!rest) return bad(`model: name a model after ${head}:`, 'model')
  return { seat: { root: head, model: rest } }
}

/** A bare model id's root: the account's OpenRouter key when it holds one, else `free` when the id is free anywhere. */
export function bareRoot(id: string, o: { openrouter: boolean; freeAnywhere: boolean }): { root: string } | { refuse: string } {
  if (o.openrouter) return { root: 'openrouter@api' }
  if (o.freeAnywhere) return { root: 'free' }
  return { refuse: `${id} is not free, and this account holds no OpenRouter key: add one in the app, or name a root you hold a key for (e.g. "openai@api:<model id>"; GET /v1/models lists them)` }
}

export const PICK_NEEDS_STOP = 'name a stop in the model string, e.g. pick:openrouter@api:IQ (speed, balance, value or IQ), or name a model'

/**
 * Why a `pick:` cannot be filled as asked, before the fill runs: fills off (API_FILL), or a
 * root the caller's own key pays for named without a stop while paid picks are on (FILL_PAID).
 * Anything else (an unknown stop, a missing provider list) is the fill's own refusal.
 */
export function pickProblem(pick: { root: string; stop?: string }, catalog: ModelEntry[], o: { fill: boolean; fillPaid: boolean }): OaError | undefined {
  if (!o.fill) return oaError(400, 'pick: is not switched on yet; name a model', 'unimplemented', 'model')
  const p = poolFor(pick.root, undefined, catalog)
  if (!('refuse' in p) && p.paid && o.fillPaid && !pick.stop) return oaError(400, PICK_NEEDS_STOP, 'invalid-argument', 'model')
  return undefined
}

/**
 * The `pick:` ids GET /v1/models lists: plain `pick:free`, and `pick:<root>:<stop>` for each
 * stop on every paid root the caller holds a key for (a plain `pick:<paid root>` would be
 * refused). None while fills are off; no paid ones while paid picks are off.
 */
export function pickIds(o: { fill: boolean; fillPaid: boolean; paidRoots: string[] }): Array<{ id: string; owned_by: string }> {
  if (!o.fill) return []
  return [{ id: 'pick:free', owned_by: 'free' }, ...(o.fillPaid ? o.paidRoots.flatMap((root) => STOPS.map((stop) => ({ id: `pick:${root}:${stop}`, owned_by: root }))) : [])]
}

// ---------------------------------------------------------------- the request

/** Keys a request may carry that we take: the model, the messages, the whitelist, and `stream`/`n` at their only values. */
const TAKEN = new Set(['model', 'messages', 'stream', 'stream_options', 'n', 'max_completion_tokens', 'user', ...RAW_PARAMS])
const TOOLS = ['tools', 'tool_choice', 'functions', 'function_call', 'parallel_tool_calls']

/**
 * The raw turn a chat request asks for (§15.9 shape), or the 400 it gets. Message and param
 * values are checked again by startTurn (cleanRaw); this names what is not supported yet.
 * `user` is accepted and not used. `max_completion_tokens` (OpenAI's newer name) is taken as
 * `max_tokens` when that is absent.
 */
export const STREAM_NOT_YET = 'streaming is not supported yet: send stream: false or leave it out'

/**
 * `streamRefusal`: why `stream: true` is refused here (false: it is taken, §15.12).
 * `stream_options` is taken only with `stream: true` (`include_usage` the one option read).
 */
export function rawOfChat(body: unknown, streamRefusal: string | false = STREAM_NOT_YET): { raw: { messages: unknown[]; params: Record<string, unknown> }; stream: boolean; includeUsage: boolean } | OaError {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return bad('send a JSON object')
  const b = body as Record<string, unknown>
  const tools = TOOLS.filter((k) => b[k] !== undefined && b[k] !== null)
  if (tools.length) return bad(`tools and tool calls are not supported yet (${tools.join(', ')})`, tools[0])
  if (b.stream !== undefined && b.stream !== null && b.stream !== false && b.stream !== true) return bad('stream: true or false', 'stream')
  const stream = b.stream === true
  if (stream && streamRefusal) return bad(streamRefusal, 'stream')
  if (b.stream_options !== undefined && b.stream_options !== null && !stream) return bad('stream_options: only with stream: true', 'stream_options')
  if (b.n !== undefined && b.n !== null && b.n !== 1) return bad('n: only 1 is supported', 'n')
  const other = Object.keys(b).filter((k) => !TAKEN.has(k) && b[k] !== undefined && b[k] !== null)
  if (other.length) return bad(`not supported: ${other.join(', ')} (supported: model, messages, ${RAW_PARAMS.join(', ')}, max_completion_tokens, stream, stream_options, n 1)`, other[0])
  if (!Array.isArray(b.messages) || !b.messages.length) return bad('messages: at least one message', 'messages')
  for (const [i, m] of b.messages.entries()) {
    const x = (m && typeof m === 'object' ? m : {}) as Record<string, unknown>
    if (x.role === 'developer') return bad(`messages[${i}]: send a developer message as role "system"`, `messages[${i}].role`)
    if (x.role === 'tool' || x.role === 'function' || x.tool_calls !== undefined || x.function_call !== undefined) return bad(`messages[${i}]: tools and tool calls are not supported yet`, `messages[${i}]`)
    if (Array.isArray(x.content)) return bad(`messages[${i}]: content parts (images, files, audio) are not supported yet; send content as a string`, `messages[${i}].content`)
  }
  const params: Record<string, unknown> = {}
  for (const k of RAW_PARAMS) if (b[k] !== undefined && b[k] !== null) params[k] = b[k]
  if (params.max_tokens === undefined && b.max_completion_tokens !== undefined && b.max_completion_tokens !== null) params.max_tokens = b.max_completion_tokens
  const includeUsage = stream && !!b.stream_options && typeof b.stream_options === 'object' && (b.stream_options as { include_usage?: unknown }).include_usage === true
  return { raw: { messages: b.messages, params }, stream, includeUsage }
}

// ---------------------------------------------------------------- the answer

type RespondEvent = Pick<Event, 'status' | 'to' | 'response' | 'error' | 'seq'> & { id: string }

/** OpenAI's finish_reason from what the host reported: stop, length or content_filter (stop when it reported none). */
export function finishReason(f: string | undefined): 'stop' | 'length' | 'content_filter' {
  const x = (f ?? '').toLowerCase()
  if (x === 'length' || x === 'max_tokens' || x === 'max_output_tokens') return 'length'
  if (x === 'content_filter' || x === 'safety' || x === 'recitation') return 'content_filter'
  return 'stop'
}

/** The model that answered, as a catalog id where the event has one (a free source names its host's own id in `to.model`). */
export const answeredBy = (e: Pick<Event, 'to' | 'response'>): string => e.to.entry ?? e.response?.model ?? e.to.model

const seconds = (s: unknown): number => {
  const ms = s && typeof (s as { toMillis?: unknown }).toMillis === 'function' ? (s as { toMillis(): number }).toMillis() : typeof s === 'number' ? s : Date.now()
  return Math.floor(ms / 1000)
}

/**
 * A finished raw turn as OpenAI's chat.completion, or the error it ended with. `events`: the
 * turn's respond events (one seat: its last usable one answers).
 */
export function completionOf(cid: string, tid: string, turn: Pick<Turn, 'status' | 'startedAt' | 'error' | 'dropped'>, events: RespondEvent[]): { status: 200; body: Record<string, unknown> } | OaError {
  const sorted = [...events].sort((a, b) => a.seq - b.seq)
  const usable = sorted.filter((e) => e.status === 'ok' || e.status === 'salvaged')
  const ev = usable.at(-1)
  const dropped = turn.dropped?.[0]
  if (turn.status !== 'done' || !ev || dropped) {
    const last = sorted.at(-1)
    const why = dropped?.reason ?? last?.error ?? turn.error ?? 'the run ended without an answer'
    const message = `the model did not answer: ${why} (the run: GET /v1/runs/${cid}/${tid})`
    return /\b429\b|rate.?limit|quota/i.test(why) ? oaError(429, message, 'upstream-rate-limited') : oaError(502, message, 'upstream-failed')
  }
  const u = ev.response?.usage
  const usage =
    u && typeof u.prompt === 'number' && typeof u.completion === 'number' ? { usage: { prompt_tokens: u.prompt, completion_tokens: u.completion, total_tokens: u.prompt + u.completion } } : {}
  return {
    status: 200,
    body: {
      id: `${cid}/${tid}`,
      object: 'chat.completion',
      created: seconds(turn.startedAt),
      model: answeredBy(ev),
      choices: [{ index: 0, message: { role: 'assistant', content: ev.response?.text ?? '' }, finish_reason: finishReason(ev.response?.finish), logprobs: null }],
      ...usage,
    },
  }
}

/** Not finished within the request's hold or deadline: a 504 in OpenAI's error shape, with the run to read later. */
export const notYet = (cid: string, tid: string, waited: number): OaError & { body: { error: { run: string } } } => {
  const x = oaError(504, `the run did not finish within ${waited} s; it goes on: read it with GET /v1/runs/${cid}/${tid}?wait=45`, 'deadline-exceeded')
  return { status: x.status, body: { error: { ...x.body.error, run: `${cid}/${tid}` } } }
}

// ---------------------------------------------------------------- GET /v1/models

/** OpenAI's model list: every `<root>:<id>` this caller could send now, chat models only, and the `pick:` ids (pickIds) while fills are on. */
export function modelList(pools: Array<{ root: string; models: ModelEntry[] }>, picks: Array<{ id: string; owned_by: string }> = []) {
  const data: Array<{ id: string; object: 'model'; created: number; owned_by: string }> = []
  const seen = new Set<string>()
  for (const { root, models } of pools)
    for (const m of models) {
      const id = `${root}:${m.id}`
      if (m.gen || seen.has(id)) continue
      seen.add(id)
      data.push({ id, object: 'model', created: 0, owned_by: root })
    }
  for (const x of picks) data.push({ id: x.id, object: 'model', created: 0, owned_by: x.owned_by })
  return { object: 'list' as const, data }
}
