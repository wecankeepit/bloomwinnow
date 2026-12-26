import type { ChatParams } from './openrouter.js'
import type { ChatMessage, RawMessage, RawParams, RawTurn } from './run-types.js'

export const API_RAW = false
export const RAW_FREE_FOR: 'all' | string = 'all'
/** At most this many messages in a raw turn. */
export const RAW_MAX_MESSAGES = 200
/**
 * At most this many characters across a raw turn's messages: the input limit the app applies
 * to a chat seat's prompt (run.ts MAX_PROMPT). The app computes no per-model input limit for
 * chat wires (catalog `context` is not read for one); a longer input is the host's to refuse.
 */
export const RAW_MAX_CHARS = 100_000
/** The parameters a raw turn passes on; any other is refused by name. */
export const RAW_PARAMS = ['temperature', 'top_p', 'max_tokens', 'stop', 'seed', 'response_format'] as const
const MAX_STOPS = 4
const MAX_STOP_CHARS = 200
const MAX_SCHEMA_CHARS = 20_000
const ROLES = new Set<RawMessage['role']>(['system', 'user', 'assistant'])

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** The caller's messages and params, checked and copied (only what is kept reaches the turn), or why not. */
export function cleanRaw(raw: unknown): { raw: RawTurn; prompt: string } | { refuse: string } {
  if (!isObj(raw)) return { refuse: 'a raw turn needs messages' }
  const list = raw.messages
  if (!Array.isArray(list) || !list.length) return { refuse: 'messages: at least one message' }
  if (list.length > RAW_MAX_MESSAGES) return { refuse: `messages: at most ${RAW_MAX_MESSAGES}` }
  const messages: RawMessage[] = []
  let chars = 0
  for (const [i, m] of list.entries()) {
    if (!isObj(m)) return { refuse: `messages[${i}]: not a message` }
    if (!ROLES.has(m.role as RawMessage['role'])) return { refuse: `messages[${i}]: role ${JSON.stringify(m.role ?? null)} is not supported (system, user or assistant)` }
    if (typeof m.content !== 'string') return { refuse: `messages[${i}]: content must be a string (content parts are not supported yet)` }
    chars += m.content.length
    messages.push({ role: m.role as RawMessage['role'], content: m.content })
  }
  if (chars > RAW_MAX_CHARS) return { refuse: `messages: ${chars} characters in all, over the ${RAW_MAX_CHARS} a seat takes` }
  const prompt = [...messages].reverse().find((m) => m.role === 'user')?.content.trim() ?? ''
  if (!prompt) return { refuse: 'messages: a raw turn needs a user message with text' }
  const params = cleanParams(raw.params)
  if ('refuse' in params) return params
  return { raw: { messages, params }, prompt }
}

function cleanParams(raw: unknown): RawParams | { refuse: string } {
  if (raw === undefined || raw === null) return {}
  if (!isObj(raw)) return { refuse: 'params: not an object' }
  const other = Object.keys(raw).filter((k) => !(RAW_PARAMS as readonly string[]).includes(k) && raw[k] !== undefined && raw[k] !== null)
  if (other.length) return { refuse: `not supported: ${other.join(', ')} (a raw turn passes on ${RAW_PARAMS.join(', ')})` }
  const out: RawParams = {}
  const num = (k: string, lo: number, hi: number, int = false): string | undefined => {
    const v = raw[k]
    if (v === undefined || v === null) return undefined
    if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi || (int && !Number.isInteger(v))) return `${k}: ${int ? 'a whole number' : 'a number'} from ${lo} to ${hi}`
    ;(out as Record<string, number>)[k] = v
    return undefined
  }
  const why = num('temperature', 0, 2) ?? num('top_p', 0, 1) ?? num('max_tokens', 1, 1_000_000, true) ?? num('seed', -(2 ** 53 - 1), 2 ** 53 - 1, true)
  if (why) return { refuse: why }
  const stop = raw.stop
  if (stop !== undefined && stop !== null) {
    const stops = typeof stop === 'string' ? [stop] : Array.isArray(stop) ? stop : undefined
    if (!stops || !stops.length || stops.length > MAX_STOPS || stops.some((s) => typeof s !== 'string' || !s || s.length > MAX_STOP_CHARS))
      return { refuse: `stop: a string or up to ${MAX_STOPS} strings, each 1 to ${MAX_STOP_CHARS} characters` }
    out.stop = typeof stop === 'string' ? stop : [...(stops as string[])]
  }
  const rf = raw.response_format
  if (rf !== undefined && rf !== null) {
    if (!isObj(rf)) return { refuse: 'response_format: an object with a type' }
    if (rf.type === 'text' || rf.type === 'json_object') out.response_format = { type: rf.type }
    else if (rf.type === 'json_schema' && isObj(rf.json_schema) && JSON.stringify(rf.json_schema).length <= MAX_SCHEMA_CHARS) out.response_format = { type: 'json_schema', json_schema: JSON.parse(JSON.stringify(rf.json_schema)) as Record<string, unknown> }
    else return { refuse: `response_format: type text, json_object, or json_schema with a json_schema object (at most ${MAX_SCHEMA_CHARS} characters)` }
  }
  return out
}

/** What startTurn knows of a raw turn's council and request, for rawProblem. */
export interface RawFacts {
  uid: string
  peers: number
  secretary: boolean
  judge: boolean
  /** The seat's root's `via` (run.ts viaOf). */
  via: string
  /** The seat's root. */
  root: string
  /** The seat's model is a media model (its catalog entry has `gen`). */
  media: boolean
  /** Tools or acting asked for on the seat. */
  tools: boolean
  attachments: number
  grounding: string
  cid: boolean
}

/** Why a raw turn cannot run as asked, or undefined. Checked before any quota is taken. */
export function rawProblem(f: RawFacts, freeFor: 'all' | string = RAW_FREE_FOR): string | undefined {
  if (f.peers !== 1) return 'a raw turn has exactly one seat'
  if (f.secretary) return 'a raw turn has no secretary'
  if (f.judge) return 'a raw turn has no judge'
  if (!['openrouter', 'provider', 'cascade'].includes(f.via)) return `a raw turn runs on a chat wire (openrouter@api, a provider's @api root, or free), not ${f.root}`
  if (f.media) return 'a raw turn runs a chat model, not a media model'
  if (f.tools) return 'a raw turn takes no tools'
  if (f.attachments) return 'a raw turn takes no attachments'
  if (f.grounding !== 'off') return 'a raw turn has grounding off'
  if (f.cid) return 'a raw turn always opens its own conversation (no cid)'
  if (f.via === 'cascade' && freeFor !== 'all' && freeFor !== f.uid) return 'raw turns on the free harness are not open to this account'
  return undefined
}

/** A raw turn's respond call: the caller's messages as given and its whitelisted params, nothing else. */
export function rawRespond(raw: RawTurn): { messages: ChatMessage[]; params: ChatParams } {
  const params: ChatParams = {}
  for (const k of RAW_PARAMS) if (raw.params[k] !== undefined) (params as Record<string, unknown>)[k] = raw.params[k]
  return { messages: raw.messages.map((m) => ({ role: m.role, content: m.content })), params }
}

/** The respond call of a seat: a raw turn's as given; any other turn's exactly as the pipeline makes it (`made`). */
export function respondOf(turn: { raw?: RawTurn }, made: () => { messages: ChatMessage[]; params: ChatParams }): { messages: ChatMessage[]; params: ChatParams } {
  return turn.raw ? rawRespond(turn.raw) : made()
}
