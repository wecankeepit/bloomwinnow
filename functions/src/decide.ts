
export const DECIDE = true

let forced: boolean | undefined
/** Tests only: DECIDE as this test wants it (undefined: the constant). */
export const forceDecide = (on: boolean | undefined): void => {
  forced = on
}
export const decideOn = (): boolean => forced ?? DECIDE

// ---------------------------------------------------------------- limits

export const MAX_MODELS = 5
export const MAX_STATE_CHARS = 400_000
export const MAX_QUESTIONS = 20
export const MAX_INSTRUCTIONS_CHARS = 20_000
export const MAX_CRITERION_CHARS = 20_000
export const MAX_REQUEST_ID_CHARS = 128
export const MIN_SCORE_LEVELS = 2
export const MAX_SCORE_LEVELS = 10
export const MIN_CHOICES = 2
export const MAX_CHOICES = 255
export const MAX_OPTION_CHARS = 200
/** The most that is passed on of an upstream message. */
export const MAX_UPSTREAM_MESSAGE = 300
/** A call is given up on this long after the request began (the function's own timeout is 60 s). */
export const DEADLINE_MS = 50_000
/** The plan's meters are calls stop at this percent: past 97 the next call could be paid from credit if "Use balance" were on. */
export const DECIDE_STOP_PERCENT = 97
/** The meters are read at most this often per instance (§15.24). */
export const METERS_TTL_MS = 15_000
export const METERS_ACTIVE_TTL_MS = 5_000
/** The plan's list is kept this long per instance, and an older copy is used for up to LIST_STALE_MS when a read fails. */
export const LIST_TTL_MS = 10 * 60_000
export const LIST_STALE_MS = 24 * 60 * 60_000
/** The profile and the sealed document (its ciphertext) may be kept this long per instance. The plain key is never kept. */
export const KEY_DOCS_TTL_MS = 30_000
/** Characters taken as a token when a model's room is counted before the call (a real count comes back; a model found too small answers `too_large` and the walk moves on). */
export const CHARS_PER_TOKEN = 4
/** TypeSafe's per-question limit: the state plus any one question (https://docs.typesafe.ai/models.md). Applies to the `jev` family. */
export const JEV_QUESTION_TOKENS = 32_000
/** The largest upstream answer read, in bytes. */
export const MAX_UPSTREAM_BYTES = 4 * 1024 * 1024

/** Every upstream URL starts with this, after parsing; the same paths without `/go/` are pay-as-you-go. */
export const PLAN_PREFIX = 'https://opencode.ai/inference/go/'
export const LIST_URL = `${PLAN_PREFIX}v1/models`
export const USAGE_URL = `${PLAN_PREFIX}v1/usage`

/** The upstream URL if, once parsed, it lies under PLAN_PREFIX (https, that host, no credentials, no port, no `..` that parsing resolved away); otherwise undefined. */
export function planUrl(u: unknown): string | undefined {
  if (typeof u !== 'string' || u.length > 500) return undefined
  let p: URL
  try {
    p = new URL(u)
  } catch {
    return undefined
  }
  if (p.protocol !== 'https:' || p.username || p.password || p.port || p.hash) return undefined
  return p.href.startsWith(PLAN_PREFIX) ? p.href : undefined
}

// ---------------------------------------------------------------- errors

export const ERROR_CODES = [
  'not_switched_on',
  'unauthenticated',
  'key_not_allowed',
  'bad_request',
  'paid_not_available',
  'model_not_served',
  'too_large',
  'content_refused',
  'allowance_out',
  'rate_limited',
  'overloaded',
  'unavailable',
  'timeout',
  'key_unavailable',
] as const
export type ErrorCode = (typeof ERROR_CODES)[number]

export const ERROR_STATUS: Readonly<Record<ErrorCode, number>> = {
  not_switched_on: 503,
  unauthenticated: 401,
  key_not_allowed: 403,
  bad_request: 400,
  paid_not_available: 400,
  model_not_served: 409,
  too_large: 413,
  content_refused: 422,
  allowance_out: 402,
  rate_limited: 429,
  overloaded: 503,
  unavailable: 502,
  timeout: 504,
  key_unavailable: 503,
}

export interface Reply {
  status: number
  headers: Record<string, string>
  body: unknown
}

export interface ErrorExtra {
  retryAfterMs?: number
  resetsAt?: string
  model?: string
  passedOver?: PassedOver[]
}

export interface PassedOver {
  model: string
  reason: 'not_served' | 'too_large' | 'overloaded' | 'unavailable'
}

/** `{ error: { code, message, … } }` with the code's status. */
export function errorReply(code: ErrorCode, message: string, extra: ErrorExtra = {}): Reply {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (extra.retryAfterMs !== undefined) headers['retry-after'] = String(Math.max(1, Math.ceil(extra.retryAfterMs / 1000)))
  return { status: ERROR_STATUS[code], headers, body: { error: { code, message, ...extra } } }
}

/** A name from the caller's own request kept to harmless characters and a length, for a message's words. */
export function safeName(s: unknown, max = 60): string {
  return String(s ?? '')
    .replace(/[^A-Za-z0-9_.:/\-[\]]/g, '?')
    .slice(0, max)
}

/** Upstream words kept to MAX_UPSTREAM_MESSAGE characters and cleared of the key (every place it stands, before the cut, so no part of it survives at the edge). */
export function cutUpstream(s: unknown, key: string | undefined): string {
  let t = typeof s === 'string' ? s : s === undefined || s === null ? '' : JSON.stringify(s) ?? ''
  if (key) t = t.split(key).join('[key]')
  return t.replace(/\s+/g, ' ').trim().slice(0, MAX_UPSTREAM_MESSAGE)
}

// ---------------------------------------------------------------- the request

export type Question =
  | { type: 'score'; instructions: string; criteria: string[] }
  | { type: 'choice'; instructions: string; criteria: Record<string, string> }
  | { type: 'noul'; instructions: string; criteria?: { true: string; false: string } }

export interface Ask {
  models: string[]
  state: string
  questions: Record<string, Question>
  requestId?: string
}

export type Parsed = { ok: true; ask: Ask } | { ok: false; code: 'bad_request' | 'paid_not_available'; message: string }

const ID = /^[A-Za-z0-9_-]{1,64}$/
const MODEL_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

class Bad extends Error {
  constructor(readonly code: 'bad_request' | 'paid_not_available', message: string) {
    super(message)
  }
}
const bad = (message: string): never => {
  throw new Bad('bad_request', message)
}

function text(v: unknown, field: string, min: number, max: number): string {
  if (typeof v !== 'string') return bad(`${field} must be text`)
  if (v.length < min) return bad(`${field} must not be empty`)
  if (v.length > max) return bad(`${field} is over ${max} characters`)
  return v
}

/** The model ids of `models` (1 to MAX_MODELS, each once) or of `model`. */
export function parseModelIds(raw: unknown, field: string): string[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_MODELS) return bad(`${field} is a list of 1 to ${MAX_MODELS} model ids`)
  const out: string[] = []
  for (const m of raw) {
    if (typeof m !== 'string' || !MODEL_ID.test(m)) return bad(`${field} holds an id that is not a model id`)
    if (out.includes(m)) return bad(`${field} names ${safeName(m)} twice`)
    out.push(m)
  }
  return out
}

/** `GET /v1/decide?models=a,b`: the ids, or the words that refuse them. */
export function parseModelsQuery(raw: unknown): { ok: true; models: string[] } | { ok: false; message: string } {
  try {
    const s = Array.isArray(raw) ? raw[0] : raw
    if (typeof s !== 'string' || !s) return { ok: false, message: 'models is required: the model ids, separated by commas' }
    return { ok: true, models: parseModelIds(s.split(','), 'models') }
  } catch (e) {
    if (e instanceof Bad) return { ok: false, message: e.message }
    throw e
  }
}

function parseQuestion(id: string, q: unknown): Question {
  const at = `questions.${id}`
  if (!isObj(q)) return bad(`${at} must be an object`)
  for (const k of Object.keys(q)) if (k !== 'type' && k !== 'instructions' && k !== 'criteria') return bad(`${at} has a field that is not allowed: ${safeName(k)}`)
  const instructions = text(q.instructions, `${at}.instructions`, 1, MAX_INSTRUCTIONS_CHARS)
  const c = q.criteria
  if (q.type === 'score') {
    if (!Array.isArray(c) || c.length < MIN_SCORE_LEVELS || c.length > MAX_SCORE_LEVELS) return bad(`${at}.criteria is a list of ${MIN_SCORE_LEVELS} to ${MAX_SCORE_LEVELS} levels`)
    return { type: 'score', instructions, criteria: c.map((l, i) => text(l, `${at}.criteria[${i}]`, 1, MAX_CRITERION_CHARS)) }
  }
  if (q.type === 'choice') {
    if (!isObj(c)) return bad(`${at}.criteria is a map of options to what each means`)
    const keys = Object.keys(c)
    if (keys.length < MIN_CHOICES || keys.length > MAX_CHOICES) return bad(`${at}.criteria holds ${MIN_CHOICES} to ${MAX_CHOICES} options`)
    for (const k of keys) if (!k || k.length > MAX_OPTION_CHARS) return bad(`${at}.criteria has an option name that is empty or over ${MAX_OPTION_CHARS} characters`)
    return { type: 'choice', instructions, criteria: Object.fromEntries(keys.map((k) => [k, text(c[k], `${at}.criteria[${safeName(k, 40)}]`, 1, MAX_CRITERION_CHARS)])) }
  }
  if (q.type === 'noul') {
    if (c === undefined) return { type: 'noul', instructions }
    if (!isObj(c)) return bad(`${at}.criteria is { "true": …, "false": … }`)
    for (const k of Object.keys(c)) if (k !== 'true' && k !== 'false') return bad(`${at}.criteria has a field that is not allowed: ${safeName(k)}`)
    return { type: 'noul', instructions, criteria: { true: text(c.true, `${at}.criteria.true`, 1, MAX_CRITERION_CHARS), false: text(c.false, `${at}.criteria.false`, 1, MAX_CRITERION_CHARS) } }
  }
  return bad(`${at}.type is score, choice or noul`)
}

/** The POST body, kept to §15.24. The first thing wrong is the one named. */
export function parseAsk(body: unknown): Parsed {
  try {
    if (!isObj(body)) return bad('the body must be a JSON object')
    for (const k of Object.keys(body)) if (!['models', 'model', 'state', 'questions', 'spend', 'requestId'].includes(k)) return bad(`the field ${safeName(k)} is not allowed`)
    if (body.models !== undefined && body.model !== undefined) return bad('send models or model, not both')
    if (body.models === undefined && body.model === undefined) return bad('models is required: 1 to 5 exact model ids, in order (there is no default)')
    const models = body.models !== undefined ? parseModelIds(body.models, 'models') : parseModelIds([body.model], 'model')
    const state = text(body.state, 'state', 1, MAX_STATE_CHARS)
    if (!isObj(body.questions)) return bad('questions is an object of 1 to 20 questions')
    const ids = Object.keys(body.questions)
    if (ids.length < 1 || ids.length > MAX_QUESTIONS) return bad(`questions holds 1 to ${MAX_QUESTIONS} questions`)
    for (const id of ids) if (!ID.test(id)) return bad(`a question id must be 1 to 64 letters, digits, "_" or "-" (${safeName(id, 40)})`)
    const questions = Object.fromEntries(ids.map((id) => [id, parseQuestion(id, (body.questions as Record<string, unknown>)[id])]))
    let requestId: string | undefined
    if (body.requestId !== undefined) requestId = text(body.requestId, 'requestId', 1, MAX_REQUEST_ID_CHARS)
    if (body.spend !== undefined) {
      if (!isObj(body.spend)) return bad('spend is { "allowPaid": true | false }')
      for (const k of Object.keys(body.spend)) if (k !== 'allowPaid') return bad(`spend has a field that is not allowed: ${safeName(k)}`)
      if (body.spend.allowPaid !== undefined && typeof body.spend.allowPaid !== 'boolean') return bad('spend.allowPaid is true or false')
      if (body.spend.allowPaid === true) throw new Bad('paid_not_available', 'a paid step is not built yet: send allowPaid false, or leave spend out')
    }
    return { ok: true, ask: { models, state, questions, ...(requestId !== undefined ? { requestId } : {}) } }
  } catch (e) {
    if (e instanceof Bad) return { ok: false, code: e.code, message: e.message }
    throw e
  }
}

// ---------------------------------------------------------------- the plan's list

export interface ModelRow {
  id: string
  family?: string
  /** The room for the input: `limit.input` where the list gives one, else `limit.context`. */
  contextTokens: number
  /** USD per million input tokens, and the dearer prices that apply above a context size (`cost.text.input.overrides`). */
  inputUsdPerMTok: number
  overrides: { gtTokens: number; inputUsdPerMTok: number }[]
  /** The address to POST to, under PLAN_PREFIX. */
  address: string
  /** The plan's monthly dollars for decision models on Go, where the list says. */
  monthlyUsd?: number
}

export interface ParsedList {
  rows: Map<string, ModelRow>
  /** Rows that were refused, and why (their address was outside the plan, or a figure was missing). */
  refused: { id: string; why: string }[]
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined)

/** The live list's decision rows. A row whose address is not under PLAN_PREFIX after parsing is refused, never called. */
export function parseModelList(json: unknown): ParsedList {
  const out: ParsedList = { rows: new Map(), refused: [] }
  const data = isObj(json) && Array.isArray(json.data) ? json.data : []
  for (const r of data) {
    if (!isObj(r) || r.type !== 'decision' || typeof r.id !== 'string' || !MODEL_ID.test(r.id)) continue
    const sys = isObj(r.api) && isObj(r.api.systemone) ? r.api.systemone : undefined
    const base = typeof sys?.base_url === 'string' ? sys.base_url.replace(/\/+$/, '') : undefined
    const address = base ? planUrl(`${base}/systemone`) : undefined
    if (!address) {
      out.refused.push({ id: r.id, why: 'its address is not under the plan' })
      continue
    }
    const limit = isObj(r.limit) ? r.limit : {}
    const input = isObj(r.cost) && isObj(r.cost.text) && isObj(r.cost.text.input) ? r.cost.text.input : undefined
    const contextTokens = num(limit.input) ?? num(limit.context)
    const price = num(input?.price)
    if (!contextTokens || price === undefined) {
      out.refused.push({ id: r.id, why: 'its context or price is missing' })
      continue
    }
    const overrides: ModelRow['overrides'] = []
    for (const o of Array.isArray(input?.overrides) ? (input.overrides as unknown[]) : []) {
      const when = isObj(o) && isObj(o.when) && isObj(o.when.context) ? num(o.when.context.gt) : undefined
      const p = isObj(o) ? num(o.price) : undefined
      if (when !== undefined && p !== undefined) overrides.push({ gtTokens: when, inputUsdPerMTok: p })
    }
    overrides.sort((a, b) => a.gtTokens - b.gtTokens)
    const monthly = isObj(r.go) && isObj(r.go.monthly_usage) ? num(r.go.monthly_usage.go) : undefined
    out.rows.set(r.id, {
      id: r.id,
      ...(typeof r.family === 'string' ? { family: r.family.slice(0, 40) } : {}),
      contextTokens,
      inputUsdPerMTok: price,
      overrides,
      address,
      ...(monthly !== undefined ? { monthlyUsd: monthly } : {}),
    })
  }
  return out
}

/** The list price per million input tokens at a context size: the base price, or the dearest override whose threshold the size is above. */
export function priceAt(row: ModelRow, tokens: number): number {
  let p = row.inputUsdPerMTok
  for (const o of row.overrides) if (tokens > o.gtTokens) p = o.inputUsdPerMTok
  return p
}

/** What a call of `tokens` input tokens takes from the plan at list price, USD. */
export const listUsdOf = (row: ModelRow, tokens: number): number => Math.round(((tokens * priceAt(row, tokens)) / 1e6) * 1e9) / 1e9

// ---------------------------------------------------------------- size, before the call

export interface Size {
  /** The state and every question, in estimated tokens. */
  total: number
  /** The state and the longest single question. */
  perQuestion: number
}

const tokensOf = (chars: number) => Math.ceil(chars / CHARS_PER_TOKEN)

const questionChars = (q: Question): number => {
  let n = q.instructions.length
  if (q.type === 'score') for (const l of q.criteria) n += l.length
  else if (q.type === 'choice') for (const [k, v] of Object.entries(q.criteria)) n += k.length + v.length
  else if (q.criteria) n += q.criteria.true.length + q.criteria.false.length
  return n
}

export function sizeOf(ask: Pick<Ask, 'state' | 'questions'>): Size {
  const qs = Object.values(ask.questions).map(questionChars)
  return { total: tokensOf(ask.state.length + qs.reduce((a, b) => a + b, 0)), perQuestion: tokensOf(ask.state.length + Math.max(0, ...qs)) }
}

/** Whether a listed model has room for this document. A wrong guess is corrected by the model itself (`too_large` from upstream moves the walk on). */
export const fits = (row: ModelRow, size: Size): boolean => size.total <= row.contextTokens && (row.family !== 'jev' || size.perQuestion <= JEV_QUESTION_TOKENS)

/** The System One request for one model (https://docs.typesafe.ai/api/system-one.md). Built from the checked values only. */
export function upstreamBody(ask: Ask, model: string): string {
  return JSON.stringify({
    model,
    state: ask.state,
    questions: Object.fromEntries(
      Object.entries(ask.questions).map(([id, q]) => [id, { type: q.type, instructions: q.instructions, ...(q.criteria !== undefined ? { criteria: q.criteria } : {}) }]),
    ),
  })
}

// ---------------------------------------------------------------- upstream failures

export type FailKind = 'too_large' | 'content_refused' | 'allowance_out' | 'rate_limited' | 'overloaded' | 'unavailable' | 'timeout' | 'key_unavailable' | 'bad_request'

export interface Failure {
  kind: FailKind
  message: string
  retryAfterMs?: number
  resetsAt?: string
}

/** Google's safety codes (HTTP 400): the body's code, or these words in its message. */
const SAFETY_CODES = ['safety', 'prohibited_content', 'blocklist', 'image_safety', 'content_blocked']
const SAFETY_WORDS = /\b(prohibited_content|image_safety|content_blocked|blocklist)\b/i

/** Every string a failure body offers as a code or a message (the shapes TypeSafe and OpenCode use, and a plain string). */
function wordsOf(body: unknown): { codes: string[]; messages: string[] } {
  const codes: string[] = []
  const messages: string[] = []
  const add = (v: unknown, into: string[]) => {
    if (typeof v === 'string' && v) into.push(v)
  }
  const visit = (o: unknown, depth: number) => {
    if (!isObj(o) || depth > 3) return
    add(o.code, codes)
    add(o.type, codes)
    add(o.error_code, codes)
    add(o.message, messages)
    if (typeof o.error === 'string') messages.push(o.error)
    else visit(o.error, depth + 1)
    if (typeof o.detail === 'string') messages.push(o.detail)
    else if (Array.isArray(o.detail)) for (const d of o.detail.slice(0, 3)) visit(d, depth + 1)
    else visit(o.detail, depth + 1)
  }
  visit(body, 0)
  return { codes: codes.map((c) => c.toLowerCase()), messages }
}

/** `Retry-After` as milliseconds (seconds, or an HTTP date), at most a minute; undefined when absent or unreadable. */
export function retryAfterMs(h: string | null | undefined, now: number): number | undefined {
  if (!h) return undefined
  const s = Number(h)
  const ms = Number.isFinite(s) ? s * 1000 : Date.parse(h) - now
  return Number.isFinite(ms) && ms >= 0 ? Math.min(60_000, Math.max(0, Math.round(ms))) : undefined
}

/**
 * An upstream answer that is not a 200, as one of our kinds. The status AND the body's code or message are read (the walk's moves depend on it):
 *   Google, HTTP 400, a safety code: content_refused (final for this document). TypeSafe: 400 max_tokens_exceeded and 413: too_large; 422: bad_request; 529: overloaded.
 *   OpenCode: 401, and 403 with an EntitlementError: key_unavailable. 429: rate_limited (the caller tells it from allowance_out by re-reading the meters).
 *   How OpenCode wraps any other failure is not documented: an unknown 4xx is `unavailable` with its status in the message, never content_refused; so is every 5xx.
 */
export function classify(status: number, body: unknown, retryAfter: string | null | undefined, key: string | undefined, now: number): Failure {
  const w = wordsOf(body)
  const said = cutUpstream(w.messages[0] ?? w.codes[0], key)
  const tail = said ? `: ${said}` : ''
  const has = (code: string) => w.codes.includes(code) || w.messages.some((m) => m.toLowerCase().includes(code))
  if (status === 400 && (w.codes.some((c) => SAFETY_CODES.includes(c)) || w.messages.some((m) => SAFETY_WORDS.test(m))))
    return { kind: 'content_refused', message: `the model refused this document on safety grounds (HTTP 400${tail})` }
  if ((status === 400 && has('max_tokens_exceeded')) || status === 413) return { kind: 'too_large', message: `the model's context is too small for this document (HTTP ${status}${tail})` }
  if (status === 422) return { kind: 'bad_request', message: `the model refused the request's shape (HTTP 422${tail})` }
  if (status === 529) return { kind: 'overloaded', message: 'the model is overloaded (HTTP 529)', ...opt('retryAfterMs', retryAfterMs(retryAfter, now)) }
  if (status === 401) return { kind: 'key_unavailable', message: 'the plan refused its key (HTTP 401)' }
  if (status === 403 && has('entitlementerror')) return { kind: 'key_unavailable', message: `the plan does not cover this key (HTTP 403${tail})` }
  if (status === 429) return { kind: 'rate_limited', message: 'too many calls at once (HTTP 429)', ...opt('retryAfterMs', retryAfterMs(retryAfter, now)) }
  return { kind: 'unavailable', message: `the provider failed or refused in a way that is not known (HTTP ${status}${tail})` }
}

const opt = <K extends string, V>(k: K, v: V | undefined): { [P in K]?: V } => (v === undefined ? {} : ({ [k]: v } as { [P in K]?: V }))

// ---------------------------------------------------------------- the answer

export type Answer =
  | { type: 'score'; score: number; probabilities: Record<string, number>; confidence: number | null }
  | { type: 'choice'; choice: string; probabilities: Record<string, number>; confidence: number | null }
  | { type: 'noul'; noul: number; confidence: null }

export interface Answered {
  served: string | null
  answers: Record<string, Answer>
  usage: { inputTokens: number | null; outputTokens: number | null }
}

const prob = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 ? v : undefined)
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null)

/** A map of option or level to probability, kept to the ones asked about; every one asked about must be there. */
function probabilitiesOf(v: unknown, keys: readonly string[]): Record<string, number> | undefined {
  if (!isObj(v)) return undefined
  const out: [string, number][] = []
  for (const k of keys) {
    const p = Object.hasOwn(v, k) ? prob(v[k]) : undefined
    if (p === undefined) return undefined
    out.push([k, p])
  }
  return Object.fromEntries(out)
}

/**
 * A 200 body kept to the questions asked. Every question must be answered, in its own type, with the numbers in range; otherwise `{ ok: false }` and the call is `unavailable`:
 * never a half answer. `confidence` is null where the model gives none (a `noul` always has none).
 */
export function checkAnswer(body: unknown, questions: Record<string, Question>): { ok: true; value: Answered } | { ok: false; why: string } {
  if (!isObj(body) || !isObj(body.answers)) return { ok: false, why: 'the answer had no answers' }
  const answers: [string, Answer][] = []
  for (const [id, q] of Object.entries(questions)) {
    const a = Object.hasOwn(body.answers, id) ? body.answers[id] : undefined
    if (!isObj(a) || a.type !== q.type) return { ok: false, why: `the answer to ${safeName(id, 40)} is missing or not of its type` }
    const confidence = a.confidence === undefined || a.confidence === null ? null : prob(a.confidence)
    if (confidence === undefined) return { ok: false, why: `the confidence of ${safeName(id, 40)} is not a probability` }
    if (q.type === 'noul') {
      const n = prob(a.noul)
      if (n === undefined) return { ok: false, why: `the answer to ${safeName(id, 40)} is not a probability` }
      answers.push([id, { type: 'noul', noul: n, confidence: null }])
    } else if (q.type === 'choice') {
      const options = Object.keys(q.criteria)
      const p = probabilitiesOf(a.probabilities, options)
      if (!p || typeof a.choice !== 'string' || !options.includes(a.choice)) return { ok: false, why: `the answer to ${safeName(id, 40)} is not one of its options` }
      answers.push([id, { type: 'choice', choice: a.choice, probabilities: p, confidence }])
    } else {
      const levels = q.criteria.map((_, i) => String(i))
      const p = probabilitiesOf(a.probabilities, levels)
      const s = typeof a.score === 'number' && Number.isFinite(a.score) && a.score >= 0 && a.score <= levels.length - 1 ? a.score : undefined
      if (!p || s === undefined) return { ok: false, why: `the answer to ${safeName(id, 40)} is not a level of its rubric` }
      answers.push([id, { type: 'score', score: s, probabilities: p, confidence }])
    }
  }
  const usage = isObj(body.usage) ? body.usage : {}
  return {
    ok: true,
    value: {
      served: typeof body.model === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(body.model) ? body.model : null,
      answers: Object.fromEntries(answers),
      usage: { inputTokens: count(usage.input_tokens), outputTokens: count(usage.output_tokens) },
    },
  }
}

// ---------------------------------------------------------------- the meters

export interface Meter {
  percent: number
  resetsAt: string | null
  limited: boolean
}
export interface Meters {
  rolling: Meter
  weekly: Meter
  monthly: Meter
}

export type Verdict =
  | { state: 'fine'; meters: Meters }
  | { state: 'out'; meters: Meters; resetsAt?: string; why: string }
  | { state: 'unreadable'; why: string }

const NAMES = ['rolling', 'weekly', 'monthly'] as const

/** The plan's meters (`…/v1/usage`: `{ usage: { rolling, weekly, monthly } }`, each `{ status, percent, resetsAt }`) read as a verdict. All three must be readable. */
export function meterVerdict(json: unknown, stopPercent: number = DECIDE_STOP_PERCENT): Verdict {
  const u = isObj(json) && isObj(json.usage) ? json.usage : undefined
  if (!u) return { state: 'unreadable', why: 'the plan\u2019s meters had no usage' }
  const meters = {} as Meters
  for (const n of NAMES) {
    const m = u[n]
    if (!isObj(m) || (m.status !== 'ok' && m.status !== 'rate-limited') || typeof m.percent !== 'number' || !Number.isFinite(m.percent) || m.percent < 0 || m.percent > 100)
      return { state: 'unreadable', why: `the plan's ${n} meter could not be read` }
    const at = typeof m.resetsAt === 'string' && Number.isFinite(Date.parse(m.resetsAt)) ? new Date(m.resetsAt).toISOString() : null
    meters[n] = { percent: m.percent, resetsAt: at, limited: m.status === 'rate-limited' }
  }
  const out = NAMES.filter((n) => meters[n].limited || meters[n].percent >= stopPercent)
  if (!out.length) return { state: 'fine', meters }
  // It frees when the latest of the meters that are out resets.
  const resets = out.map((n) => meters[n].resetsAt).filter((x): x is string => !!x).sort()
  return {
    state: 'out',
    meters,
    ...(resets.length ? { resetsAt: resets[resets.length - 1]! } : {}),
    why: `the plan's ${out.join(' and ')} limit ${out.length > 1 ? 'are' : 'is'} ${out.some((n) => meters[n].limited) ? 'reached' : `at ${stopPercent}% or more`}`,
  }
}

// ---------------------------------------------------------------- the projection

export const GO_WINDOW_SHARE = { rolling: 0.2, weekly: 0.5, monthly: 1 } as const
/** The monthly figure when a list row gives none: Go's $10 for decision models (the page above). */
export const GO_MONTHLY_USD_DEFAULT = 10

const roundUsd = (n: number) => Math.round(n * 1e6) / 1e6
const monthlyOf = (monthlyUsd: number | undefined) => (typeof monthlyUsd === 'number' && monthlyUsd > 0 ? monthlyUsd : GO_MONTHLY_USD_DEFAULT)

/** Each window's percent as it stands after `extraUsd` more list-price dollars (what this instance started since the reading, and the call about to start). */
export function projectedPercent(m: Meters, extraUsd: number, monthlyUsd: number | undefined): Record<(typeof NAMES)[number], number> {
  const month = monthlyOf(monthlyUsd)
  const at = (n: (typeof NAMES)[number]) => m[n].percent + (100 * Math.max(0, extraUsd)) / (month * GO_WINDOW_SHARE[n])
  return { rolling: at('rolling'), weekly: at('weekly'), monthly: at('monthly') }
}

/**
 * The meters as read, moved forward by what this instance has started since: `out` when any window's projected percent reaches `stopPercent`. An `out` or unreadable
 * reading stays as it is. What it cannot see is what OTHER instances started since their own readings (decidehttp.ts says the bound).
 */
export function projectVerdict(v: Verdict, extraUsd: number, monthlyUsd: number | undefined, stopPercent: number = DECIDE_STOP_PERCENT): Verdict {
  if (v.state !== 'fine') return v
  const p = projectedPercent(v.meters, extraUsd, monthlyUsd)
  const out = NAMES.filter((n) => p[n] >= stopPercent)
  if (!out.length) return v
  const resets = out.map((n) => v.meters[n].resetsAt).filter((x): x is string => !!x).sort()
  return {
    state: 'out',
    meters: v.meters,
    ...(resets.length ? { resetsAt: resets[resets.length - 1]! } : {}),
    why: `the plan's ${out.join(' and ')} limit would be at ${stopPercent}% or more with the calls this instance has started since the meters were read`,
  }
}

/** List-price dollars until the first window stops (0 when out), after `extraUsd` already started here. */
export function leftUsdOf(v: Verdict, extraUsd: number, monthlyUsd: number | undefined, stopPercent: number = DECIDE_STOP_PERCENT): number {
  if (v.state !== 'fine') return 0
  const month = monthlyOf(monthlyUsd)
  const left = NAMES.map((n) => ((stopPercent - v.meters[n].percent) / 100) * month * GO_WINDOW_SHARE[n] - Math.max(0, extraUsd))
  return roundUsd(Math.max(0, Math.min(...left)))
}

// ---------------------------------------------------------------- the walk

export type AttemptResult = { ok: true; answered: Answered; listUsd: number } | ({ ok: false } & Failure)

export type Walked =
  | { ok: true; model: string; answered: Answered; listUsd: number; passedOver: PassedOver[] }
  | { ok: false; code: ErrorCode; message: string; model?: string; retryAfterMs?: number; resetsAt?: string; passedOver: PassedOver[] }

/** Failures that move the walk to the next model: this model cannot take the document or is not answering. Every other failure stops it. */
export const MOVES_ON: ReadonlySet<FailKind> = new Set(['too_large', 'overloaded', 'unavailable'])

/**
 * The walk, over the models in the order the caller gave. A model not listed, or too small for the document, is passed over without a call. A call that fails with too_large,
 * overloaded or unavailable moves to the next model; content_refused, rate_limited, allowance_out, key_unavailable, bad_request and timeout STOP it (the first is final for the
 * document, the rest hold for the whole plan, or may already have been counted). bloomwinnow never repeats a call. When no model answered and none stopped it: no model listed is
 * `model_not_served`; every listed model too small is `too_large`; otherwise the last failure.
 */
export async function walkModels(o: {
  models: readonly string[]
  rows: ReadonlyMap<string, ModelRow>
  size: Size
  attempt: (row: ModelRow) => Promise<AttemptResult>
}): Promise<Walked> {
  const passedOver: PassedOver[] = []
  let last: { kind: FailKind; message: string; model: string; retryAfterMs?: number } | undefined
  let listed = 0
  let tooLarge = 0
  for (const id of o.models) {
    const row = o.rows.get(id)
    if (!row) {
      passedOver.push({ model: id, reason: 'not_served' })
      continue
    }
    listed++
    if (!fits(row, o.size)) {
      passedOver.push({ model: id, reason: 'too_large' })
      tooLarge++
      continue
    }
    const r = await o.attempt(row)
    if (r.ok) return { ok: true, model: id, answered: r.answered, listUsd: r.listUsd, passedOver }
    if (!MOVES_ON.has(r.kind)) return { ok: false, code: r.kind, message: r.message, model: id, ...opt('retryAfterMs', r.retryAfterMs), ...opt('resetsAt', r.resetsAt), passedOver }
    if (r.kind === 'too_large') tooLarge++
    passedOver.push({ model: id, reason: r.kind as PassedOver['reason'] })
    last = { kind: r.kind, message: r.message, model: id, ...opt('retryAfterMs', r.retryAfterMs) }
  }
  if (!listed) return { ok: false, code: 'model_not_served', message: 'no plan lists any of these models now', passedOver }
  if (tooLarge === listed) return { ok: false, code: 'too_large', message: "the document is over the context of every listed model asked for", passedOver }
  return { ok: false, code: last?.kind === 'overloaded' ? 'overloaded' : 'unavailable', message: last?.message ?? 'no model answered', ...(last ? { model: last.model } : {}), ...opt('retryAfterMs', last?.retryAfterMs), passedOver }
}
