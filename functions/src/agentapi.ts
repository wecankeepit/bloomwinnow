import { plainText } from './outputs.js'
import { Timestamp } from 'firebase-admin/firestore'
import { SseSplitter, TRACE_TEXT_MAX, type ResponsesResult } from './hermes.js'
import type { ChatMedia, ChatParams } from './openrouter.js'
import type { ChatMessage, Stamp, TraceItem } from './run-types.js'
import type { SecretKind } from './secrets.js'
import { computerArgs, prepareComputerToken, runComputer } from './pplxcomputer.js'

// ---------------------------------------------------------------- roots

export type AdapterId = 'gemini' | 'xai' | 'perplexity' | 'anthropic' | 'manus' | 'openai' | 'computer' | 'qwen' | 'letta' | 'kimi'

/** A run.ts RootDef for an agent-api root, plus what the adapter needs. */
export interface AgentRootDef {
  host: string
  harness: string
  mode: 'free' | 'api'
  needsUserKey: boolean
  via: 'agent'
  adapter: AdapterId
  /** The user's secret kind the call runs on; on a free root, the kind of bloomwinnow's key. */
  kind: SecretKind
  /** Free roots: runs on bloomwinnow's system key for this kind. */
  systemKey?: boolean
  /** Not served to EEA, UK or CH callers (Google AI Studio's free tier, §10.3). */
  noEea?: boolean
  /** Free roots: the agent the weekly verify live-tests. */
  testModel?: string
  /**
   * Per-call bounds. maxTotalTokens: Antigravity's agent_config.max_total_tokens (uncached
   * input + output + thinking, best effort). maxInputTokens: our own cutoff on the running
   * total_input_tokens the stream reports, cached included. hint: a line added to the
   * instructions asking the agent to keep its research short.
   */
  budget?: { maxTotalTokens: number; maxInputTokens?: number; hint?: string }
}

export const AGENT_ROOTS: Record<string, AgentRootDef> = {
  'antigravity@free': {
    host: 'google.com',
    harness: 'antigravity',
    mode: 'free',
    needsUserKey: false,
    via: 'agent',
    adapter: 'gemini',
    kind: 'google',
    systemKey: true,
    noEea: true,
    testModel: 'google/antigravity-preview-09-2026',
    budget: {
      maxTotalTokens: 200_000,
      maxInputTokens: 250_000,
      hint: 'You have a small budget: use at most 3 tool calls in total, then answer from what you found.',
    },
  },
  'antigravity@google.com': {
    host: 'google.com',
    harness: 'antigravity',
    mode: 'api',
    needsUserKey: true,
    via: 'agent',
    adapter: 'gemini',
    kind: 'google',
    // On the user's own bill: room for real work, still well short of the 1.83M an unbounded run took.
    budget: { maxTotalTokens: 400_000 },
  },
  'deep-research@google.com': { host: 'google.com', harness: 'deep-research', mode: 'api', needsUserKey: true, via: 'agent', adapter: 'gemini', kind: 'google' },
  'agent-tools@x.ai': { host: 'x.ai', harness: 'agent-tools', mode: 'api', needsUserKey: true, via: 'agent', adapter: 'xai', kind: 'xai' },
  'agent@perplexity.ai': { host: 'perplexity.ai', harness: 'agent', mode: 'api', needsUserKey: true, via: 'agent', adapter: 'perplexity', kind: 'perplexity' },
  'managed-agents@anthropic.com': { host: 'anthropic.com', harness: 'managed-agents', mode: 'api', needsUserKey: true, via: 'agent', adapter: 'anthropic', kind: 'anthropic' },
  'manus@manus.im': { host: 'manus.im', harness: 'manus', mode: 'api', needsUserKey: true, via: 'agent', adapter: 'manus', kind: 'manus' },
  'agents@openai.com': { host: 'openai.com', harness: 'agents', mode: 'api', needsUserKey: true, via: 'agent', adapter: 'openai', kind: 'openai' },
  // The user's Perplexity account through the Computer MCP server's OAuth (pplxcomputer.ts).
  'computer@perplexity.ai': { host: 'perplexity.ai', harness: 'computer', mode: 'api', needsUserKey: true, via: 'agent', adapter: 'computer', kind: 'perplexity-computer' },
  // Alibaba Model Studio's hosted tool loop on the Responses wire, international (Singapore) endpoint.
  'model-studio@alibabacloud.com': { host: 'alibabacloud.com', harness: 'model-studio', mode: 'api', needsUserKey: true, via: 'agent', adapter: 'qwen', kind: 'alibaba' },
  // Letta's stateful agents: one is created per call and deleted after it.
  'letta@letta.com': { host: 'letta.com', harness: 'letta', mode: 'api', needsUserKey: true, via: 'agent', adapter: 'letta', kind: 'letta' },
  // Kimi Hosted Agents on Moonshot's China platform (its own key kind): agent, environment and session per call.
  'hosted-agents@kimi.com': { host: 'kimi.com', harness: 'hosted-agents', mode: 'api', needsUserKey: true, via: 'agent', adapter: 'kimi', kind: 'moonshot-cn' },
}

/** request.endpoint on an agent-api event. */
export const AGENT_ENDPOINT: Record<AdapterId, string> = {
  gemini: 'gemini:/v1beta/interactions',
  xai: 'xai:/v1/responses',
  perplexity: 'perplexity:/v1/agent',
  anthropic: 'anthropic:/v1/sessions',
  manus: 'manus:/v2/task.create',
  openai: 'openai:/v1/agents/sessions',
  computer: 'computer:/rest/computer/mcp',
  qwen: 'alibaba:/compatible-mode/v1/responses',
  letta: 'letta:/v1/agents',
  kimi: 'kimi:/v1/sessions',
}

export const AGENT_PROBES: Record<AdapterId, { url: string; method: 'POST'; headers?: Record<string, string>; body: unknown }> = {
  gemini: { url: 'https://generativelanguage.googleapis.com/v1beta/interactions', method: 'POST', body: {} },
  xai: { url: 'https://api.x.ai/v1/responses', method: 'POST', body: { model: 'grok-4.7', input: 'hi' } },
  perplexity: { url: 'https://api.perplexity.ai/v1/agent', method: 'POST', body: {} },
  anthropic: { url: 'https://api.anthropic.com/v1/agents', method: 'POST', body: {} },
  manus: { url: 'https://api.manus.ai/v2/task.create', method: 'POST', body: {} },
  openai: { url: 'https://api.openai.com/v1/agents/sessions', method: 'POST', headers: { 'OpenAI-Beta': 'agents=v1' }, body: {} },
  // An MCP initialize with no token: 401 with WWW-Authenticate naming the resource metadata.
  computer: {
    url: 'https://www.perplexity.ai/rest/computer/mcp',
    method: 'POST',
    headers: { Accept: 'application/json, text/event-stream' },
    body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'probe', version: '0' } } },
  },
  qwen: { url: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/responses', method: 'POST', body: {} },
  letta: { url: 'https://api.letta.com/v1/agents/', method: 'POST', body: {} },
  kimi: { url: 'https://api.moonshot.cn/v1/agents', method: 'POST', headers: { 'kimi-api-version': '2026-09-01-beta' }, body: {} },
}

/** Run a keyless probe: true when the vendor answered 401 or 403. */
export async function probeAgent(a: AdapterId, fetchFn: FetchLike = fetch): Promise<{ ok: boolean; status?: number }> {
  const p = AGENT_PROBES[a]
  try {
    const r = await fetchFn(p.url, { method: p.method, headers: { 'Content-Type': 'application/json', ...(p.headers ?? {}) }, body: JSON.stringify(p.body), signal: AbortSignal.timeout(15_000) })
    return { ok: r.status === 401 || r.status === 403, status: r.status }
  } catch {
    return { ok: false }
  }
}

// ---------------------------------------------------------------- shared

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>
// Vendor JSON is read defensively field by field.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any

export interface AgentRequest {
  key: string
  /** The seat's model id as the catalog or the root's fixed list names it. */
  model: string
  messages: ChatMessage[]
  /** Recorded on the event; agent loops do not take temperature or max_tokens. */
  params: ChatParams
  signal: AbortSignal
  onOpen?: () => void
  onDelta?: (text: string) => void
  onTrace?: (trace: TraceItem[], loops: number, toolCalls: number) => void
  /** ms since epoch when the step's budget runs out; adapters that can stop early do so before it. */
  until?: number
}

export interface AgentEnv {
  fetch: FetchLike
  sleep: (ms: number, signal: AbortSignal) => Promise<void>
  now: () => Stamp
  /** Poll interval override (tests). */
  pollMs?: number
  /** Stall window override (tests): see STALL_MS. */
  stallMs?: number
  /** First-step window override (tests): see FIRST_STEP_MS. */
  firstStepMs?: number
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    const t = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true })
  })

export const defaultEnv = (): AgentEnv => ({ fetch: (u, i) => fetch(u, i), sleep, now: () => Timestamp.now() })

/** System messages become the agent's instructions; the rest one input, roles marked when more than one. */
export function splitPrompt(messages: ChatMessage[]): { system: string; input: string } {
  // Agent-api wires carry text only (§13.3): run.ts sends them text, plainText is the guard.
  const system = messages.filter((m) => m.role === 'system').map((m) => plainText(m.content)).join('\n\n')
  const rest = messages.filter((m) => m.role !== 'system')
  const input = rest.length === 1 ? plainText(rest[0]!.content) : rest.map((m) => `${m.role}: ${plainText(m.content)}`).join('\n\n')
  return { system, input }
}

/** Catalog or fixed-list id to the vendor's own: drop the vendor segment. */
export const vendorModel = (id: string) => (id.includes('/') ? id.slice(id.indexOf('/') + 1) : id)
/** Anthropic's API spells versions with dashes where OpenRouter uses dots (claude-opus-5.5 → claude-opus-5-5). */
export const anthropicModel = (id: string) => vendorModel(id).replace(/\./g, '-')

const clip = (s: string) => (s.length > TRACE_TEXT_MAX ? `${s.slice(0, TRACE_TEXT_MAX)}…` : s)
const asText = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v))

/** The trace being built, reported whole after each item, as streamResponses does. */
export class TraceLog {
  items: TraceItem[] = []
  toolCalls = 0
  loops = 1
  constructor(
    private now: () => Stamp,
    private onTrace?: AgentRequest['onTrace'],
  ) {}
  add(kind: TraceItem['kind'], text: string, name?: string, callId?: string) {
    const t: TraceItem = { kind, at: this.now(), text: clip(text) }
    if (name) t.name = name
    if (callId) t.callId = callId
    if (kind === 'call') this.toolCalls++
    this.items.push(t)
    this.onTrace?.(this.items, this.loops, this.toolCalls)
  }
}

interface Got {
  ok: boolean
  status: number
  body: Json
  text: string
}

async function http(env: AgentEnv, url: string, init: RequestInit, signal: AbortSignal): Promise<Got | { error: string; aborted?: boolean }> {
  try {
    const r = await env.fetch(url, { ...init, signal })
    const text = await r.text()
    let body: Json = undefined
    try {
      body = text ? JSON.parse(text) : undefined
    } catch {
      /* not JSON */
    }
    return { ok: r.ok, status: r.status, body, text }
  } catch (e) {
    return signal.aborted ? { error: 'aborted', aborted: true } : { error: `network: ${(e as Error).message}` }
  }
}

// ---------------------------------------------------------------- §13.2 agent-api file capture
// Files an agent run made, fetched from the vendor's file API right after the run (several
// vendors keep them only briefly), handed to the run as media for the artifact store.

/**
 * §13.2 the agent-api roots whose adapter brings files back (the rest stay `artifacts: false`,
 * "text only" on the chip): Antigravity's environment, xAI's generated images, Perplexity's
 * shared files, Managed Agents' session outputs, Manus's attachments. Not yet: OpenAI's Agents
 * API (its seats run with no environment), Perplexity Computer (files only over its MCP),
 * Deep Research (no environment), Model Studio and Letta (no file outputs documented).
 */
export const AGENT_FILE_ROOTS: ReadonlySet<string> = new Set(['antigravity@free', 'antigravity@google.com', 'agent-tools@x.ai', 'agent@perplexity.ai', 'managed-agents@anthropic.com', 'manus@manus.im', 'hosted-agents@kimi.com'])

/** At most this many files a run, this large each (the store's own limits apply again). */
export const AGENT_FILES = { count: 20, perFile: 50 * 1024 * 1024 } as const

/** Paths an agent leaves that are not its answer: dotfiles and dependency or cache folders. */
export const skipAgentPath = (p: string) => p.split('/').some((seg) => seg.startsWith('.') || ['node_modules', '__pycache__', 'venv', '.venv', 'site-packages', 'dist-packages'].includes(seg))

/** Raw bytes from a vendor's file endpoint, bounded; the response's own type when it gives one. */
export async function download(env: AgentEnv, url: string, headers: Record<string, string>, signal: AbortSignal, max: number = AGENT_FILES.perFile): Promise<{ bytes: Buffer; mime?: string } | { error: string; tooLarge?: boolean }> {
  try {
    const r = await env.fetch(url, { headers, signal })
    if (!r.ok) return { error: `HTTP ${r.status}` }
    const len = Number(r.headers.get('content-length') ?? NaN)
    if (Number.isFinite(len) && len > max) return { error: `${len} bytes, over ${max}`, tooLarge: true }
    const bytes = Buffer.from(await r.arrayBuffer())
    if (bytes.length > max) return { error: `${bytes.length} bytes, over ${max}`, tooLarge: true }
    const type = r.headers.get('content-type')?.split(';')[0]?.trim()
    return { bytes, ...(type && type !== 'application/octet-stream' ? { mime: type } : {}) }
  } catch (e) {
    return { error: signal.aborted ? 'aborted' : `network: ${(e as Error).message}` }
  }
}

/** Told to agents whose vendor keeps a session's outputs from one folder (Anthropic). */
export const ANTHROPIC_OUTPUTS_NOTE = 'If you make files as part of your answer (images, charts, data, documents), save them in /mnt/session/outputs/ so they are returned with it.'

/** One listed file to fetch: its name (path), what the vendor says of it, and how to download it. */
export interface ListedFile {
  name: string
  url: string
  headers: Record<string, string>
  mime?: string
  size?: number
}

/**
 * Fetch the listed files (in order, skipping paths that are not the answer, at most
 * AGENT_FILES.count), each as media for the store: bytes in hand, or `lost` with what was
 * claimed. A status line in the trace says how many were brought back.
 */
export async function fetchAgentFiles(env: AgentEnv, log: TraceLog, from: string, files: ListedFile[], signal: AbortSignal): Promise<ChatMedia[]> {
  const out: ChatMedia[] = []
  const wanted = files.filter((f) => f.name && !skipAgentPath(f.name))
  for (const [i, f] of wanted.entries()) {
    const base = { kind: 'file' as const, name: f.name.replace(/^\/+/, '').slice(0, 300), how: 'file-api' as const, from, ...(f.mime ? { mime: f.mime } : {}) }
    if (i >= AGENT_FILES.count) {
      out.push({ ...base, lost: 'quota', ...(f.size !== undefined ? { claimedBytes: f.size } : {}) })
      continue
    }
    if (f.size !== undefined && f.size > AGENT_FILES.perFile) {
      out.push({ ...base, lost: 'too-large', claimedBytes: f.size })
      continue
    }
    const got = await download(env, f.url, f.headers, signal)
    if ('error' in got) out.push({ ...base, lost: got.tooLarge ? 'too-large' : 'fetch-failed', ...(f.size !== undefined ? { claimedBytes: f.size } : {}) })
    else out.push({ ...base, bytes: got.bytes, ...(f.mime ?? got.mime ? { mime: f.mime ?? got.mime } : {}) })
  }
  const kept = out.filter((m) => m.bytes).length
  if (files.length) log.add('status', `${files.length} file${files.length === 1 ? '' : 's'} from ${from}: ${kept} brought back${out.length > kept ? `, ${out.length - kept} not` : ''}${files.length > wanted.length ? `, ${files.length - wanted.length} skipped (dotfiles, dependencies)` : ''}`)
  return out
}

/** A vendor's error message from its JSON, for the event. */
export function errorMessage(g: Got): string {
  const e = g.body?.error
  const msg = typeof e === 'string' ? e : (e?.message ?? g.body?.message)
  return `${g.status}${msg ? `: ${String(msg).slice(0, 500)}` : ''}`
}

const fail = (log: TraceLog, error: string, extra: Partial<ResponsesResult> = {}): ResponsesResult => ({
  ok: false,
  text: '',
  error,
  tries: 1,
  trace: log.items,
  loops: log.loops,
  toolCalls: log.toolCalls,
  ...extra,
})

const done = (log: TraceLog, text: string, usage?: ResponsesResult['usage']): ResponsesResult => ({
  ok: true,
  text,
  tries: 1,
  trace: log.items,
  loops: log.loops,
  toolCalls: log.toolCalls,
  ...(usage ? { usage } : {}),
})

const fromGot = (log: TraceLog, g: Got | { error: string; aborted?: boolean }, what: string): ResponsesResult =>
  'error' in g ? fail(log, g.error, g.aborted ? { aborted: true } : {}) : fail(log, `${what} ${errorMessage(g)}`, { status: g.status, raw: g.text.slice(0, 2000) })

/**
 * SSE `data:` JSON events, in order, from a streamed body, with their `event:` names. With a
 * signal, an abort cancels the read even if the body ignores it.
 */
async function sse(r: Response, onEvent: (data: Json, event: string) => void, signal?: AbortSignal) {
  const split = new SseSplitter()
  const emit = (e: string, data: string) => {
    if (data === '[DONE]') return
    try {
      onEvent(JSON.parse(data), e)
    } catch {
      /* skip a malformed event */
    }
  }
  const reader = r.body!.getReader()
  if (signal) {
    if (signal.aborted) void reader.cancel().catch(() => {})
    else signal.addEventListener('abort', () => void reader.cancel().catch(() => {}), { once: true })
  }
  const dec = new TextDecoder()
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    split.push(dec.decode(value, { stream: true }), emit)
  }
  split.end(emit)
}

/**
 * One OpenAI-Responses-style output item to trace items: reasoning, message, function
 * calls, web search, code, MCP and command items. Shared by xAI, Perplexity and the
 * OpenAI Agents API. Returns the message text when the item is the answer.
 */
export function responsesItem(log: TraceLog, item: Json): string | undefined {
  const type = String(item?.type ?? '')
  const id = item?.call_id ?? item?.id
  switch (type) {
    case 'reasoning': {
      const s = (item.summary ?? []).map((x: Json) => x?.text ?? '').filter(Boolean).join('\n')
      if (s) log.add('reasoning', s)
      return undefined
    }
    case 'message': {
      const text = (item.content ?? []).map((c: Json) => c?.text ?? '').join('')
      // OpenAI Agents marks interim narration as phase 'commentary'.
      if (item.phase === 'commentary') {
        if (text) log.add('status', text)
        return undefined
      }
      if (text) log.add('message', text)
      return text
    }
    case 'function_call':
    case 'custom_tool_call':
    case 'mcp_call':
      log.add('call', asText(item.arguments ?? item.input), item.name ?? type, id)
      if (item.output != null) log.add('output', asText(item.output), item.name ?? type, id)
      return undefined
    case 'function_call_output':
      log.add('output', asText(item.output), undefined, id)
      return undefined
    case 'web_search_call':
      log.add('call', asText(item.action?.query ?? item.action ?? ''), 'web_search', id)
      if (item.action?.sources) log.add('output', item.action.sources.map((s: Json) => s?.url ?? asText(s)).join('\n'), 'web_search', id)
      return undefined
    case 'code_interpreter_call':
      log.add('call', asText(item.code ?? ''), 'code_interpreter', id)
      if (item.outputs) log.add('output', item.outputs.map((o: Json) => o?.logs ?? asText(o)).join('\n'), 'code_interpreter', id)
      return undefined
    case 'web_extractor_call':
      // Alibaba Model Studio: reads the pages a search found.
      log.add('call', asText(item.goal ?? item.urls ?? ''), 'web_extractor', id)
      if (item.output != null) log.add('output', `${(item.urls ?? []).join('\n')}${item.urls?.length ? '\n\n' : ''}${asText(item.output)}`, 'web_extractor', id)
      return undefined
    case 'web_search_image_call':
    case 'image_search_call':
      log.add('call', asText(item.arguments ?? ''), item.name ?? type.replace(/_call$/, ''), id)
      if (item.output != null) log.add('output', asText(item.output), item.name ?? type.replace(/_call$/, ''), id)
      return undefined
    case 'file_search_call':
      log.add('call', asText(item.queries ?? []), 'file_search', id)
      if (item.results != null) log.add('output', asText(item.results), 'file_search', id)
      return undefined
    case 'command_execution':
      log.add('call', asText(item.command ?? ''), 'command', id)
      if (item.output != null) log.add('output', `${asText(item.output)}${item.exit_code != null ? `\n(exit ${item.exit_code})` : ''}`, 'command', id)
      return undefined
    case 'search_results': {
      // Perplexity Agent API: the queries, then what came back.
      log.add('call', asText(item.queries ?? []), 'search_web', id)
      log.add('output', (item.results ?? []).map((r: Json) => `${r?.title ?? ''} ${r?.url ?? ''}`.trim()).join('\n'), 'search_web', id)
      return undefined
    }
    case 'fetch_url_results':
      log.add('output', (item.contents ?? []).map((c: Json) => `${c?.title ?? ''} ${c?.url ?? ''}`.trim()).join('\n'), 'fetch_url', id)
      return undefined
    default:
      if (type) log.add('status', type)
      return undefined
  }
}


const GEMINI = 'https://generativelanguage.googleapis.com/v1beta/interactions'

export function geminiBody(model: string, messages: ChatMessage[], budget?: AgentRootDef['budget']) {
  const agent = vendorModel(model)
  const { system, input } = splitPrompt(messages)
  const antigravity = agent.startsWith('antigravity')
  return {
    input,
    agent,
    background: true,
    store: true,
    // Antigravity runs in a remote sandbox; Deep Research takes no environment.
    ...(antigravity ? { environment: 'remote' } : {}),
    // Its only documented bound: input + output + thinking tokens, best effort; on reaching it
    // the interaction ends 'incomplete' with its work kept (docs/antigravity-agent).
    ...(antigravity && budget ? { agent_config: { type: 'antigravity', max_total_tokens: budget.maxTotalTokens } } : {}),
    ...(system || budget?.hint ? { system_instruction: [system, budget?.hint].filter(Boolean).join('\n\n') } : {}),
  }
}

/** Stop this long before the step's budget ends, to cancel and keep a partial answer. */
export const DEADLINE_MARGIN_MS = 15_000
/** A per-minute 429 waits at most this long for its one retry. */
const MAX_RETRY_WAIT_MS = 65_000

/**
 * A Gemini 429 worth one retry: a per-minute limit with quota above zero (a 'limit: 0' tier
 * never admits the call). The wait is the error's RetryInfo delay, else 60 s.
 */
export function perMinuteRetry(g: { status: number; body?: Json }): number | undefined {
  if (g.status !== 429) return undefined
  const msg = String(g.body?.error?.message ?? '')
  if (!/per minute/i.test(msg) || /limit:\s*0\b/.test(msg)) return undefined
  const info = (g.body?.error?.details ?? []).find((d: Json) => String(d?.['@type'] ?? '').includes('RetryInfo'))
  const secs = Number(String(info?.retryDelay ?? '').replace(/s$/, ''))
  return Number.isFinite(secs) && secs > 0 ? Math.ceil(secs * 1000) : 60_000
}

/** The status line that puts a call's cost on its trace. */
export function usageLine(u: Json, toolCalls: number): string {
  const n = (v: unknown) => Number(v ?? 0).toLocaleString('en-US')
  const parts = [`tokens ${n(u?.total_input_tokens)} in`]
  if (u?.total_cached_tokens) parts.push(`${n(u.total_cached_tokens)} cached`)
  parts.push(`${n(u?.total_output_tokens)} out`)
  if (u?.total_thought_tokens) parts.push(`${n(u.total_thought_tokens)} thinking`)
  parts.push(`${toolCalls} tool calls`)
  return parts.join(' · ')
}

/** Interaction steps from index `from` on to trace items; returns the latest model_output text. */
export function geminiSteps(log: TraceLog, steps: Json[], from: number): string | undefined {
  let text: string | undefined
  for (const s of steps.slice(from)) {
    const type = String(s?.type ?? '')
    const id = s?.id ?? s?.call_id
    if (type === 'thought') {
      const t = (s.summary ?? []).map((x: Json) => x?.text ?? '').join('\n')
      if (t) log.add('reasoning', t)
    } else if (type === 'model_output') {
      text = (s.content ?? []).map((c: Json) => c?.text ?? '').join('')
      if (text) log.add('message', text)
    } else if (type.endsWith('_call')) {
      const name = type.slice(0, -'_call'.length)
      const a = s.arguments
      log.add('call', a?.code ?? (a?.queries ? a.queries.join('\n') : asText(a)), name, id)
    } else if (type.endsWith('_result')) {
      const name = type.slice(0, -'_result'.length)
      const r = s.result
      // Search results carry rendered suggestion HTML; keep titles and links only.
      const out = Array.isArray(r)
        ? r.map((x: Json) => (x?.url || x?.title ? `${x.title ?? ''} ${x.url ?? ''}`.trim() : x?.text ?? '')).filter(Boolean).join('\n') || `(${name} results)`
        : asText(r)
      log.add('output', s.is_error ? `error: ${out}` : out, name, s.call_id)
    } else if (type) log.add('status', type)
  }
  return text
}

export const geminiUsage = (u: Json): ResponsesResult['usage'] | undefined =>
  u ? { prompt: u.total_input_tokens ?? 0, completion: (u.total_output_tokens ?? 0) + (u.total_thought_tokens ?? 0), cost: 0 } : undefined

export const STALL_MS = 75_000
export const FIRST_STEP_MS = 240_000

/**
 * A Gemini Interactions stream (stream: true): interaction.created carries the id; each
 * step arrives as step.start (calls and results whole), step.delta (thought and answer text)
 * and step.stop (running usage); interaction.completed carries the final status and usage.
 */
/** The environment an interaction ran in (its id), under the names the API has used. */
export function environmentOf(i: Json): string | undefined {
  const v = i?.environment_id ?? i?.environment?.id ?? i?.environment?.name ?? (typeof i?.environment === 'string' && i.environment !== 'remote' ? i.environment : undefined)
  return typeof v === 'string' && v ? v.replace(/^environments\//, '') : undefined
}

const GEMINI_ENV = 'https://generativelanguage.googleapis.com/v1beta/environments'

/**
 * §13.2 Antigravity's files: the environment's listing (recursive), each file fetched with
 * ?alt=media. The environment id comes from the stream, else from the finished interaction.
 */
export async function geminiFiles(env: AgentEnv, log: TraceLog, key: string, interaction: string | undefined, environment: string | undefined, signal: AbortSignal): Promise<ChatMedia[]> {
  const headers = { 'x-goog-api-key': key }
  let envId = environment
  if (!envId && interaction) {
    const g = await http(env, `${GEMINI}/${interaction}`, { headers }, signal)
    if (!('error' in g) && g.ok) envId = environmentOf(g.body)
  }
  if (!envId) return []
  const l = await http(env, `${GEMINI_ENV}/${encodeURIComponent(envId)}/files?recursive=true`, { headers }, signal)
  if ('error' in l || !l.ok) {
    log.add('status', `could not list the environment's files: ${'error' in l ? l.error : `HTTP ${l.status}`}`)
    return []
  }
  const items: Json[] = l.body?.files ?? l.body?.entries ?? []
  const files: ListedFile[] = items
    .filter((f) => typeof f?.path === 'string' && f.type !== 'directory' && f.is_directory !== true && !f.path.endsWith('/'))
    .map((f) => ({
      name: String(f.path),
      url: `${GEMINI_ENV}/${encodeURIComponent(envId!)}/files/${String(f.path).replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/')}?alt=media`,
      headers,
      ...(typeof f.mime_type === 'string' ? { mime: f.mime_type } : {}),
      ...(Number.isFinite(Number(f.size_bytes)) ? { size: Number(f.size_bytes) } : {}),
    }))
  return fetchAgentFiles(env, log, 'google.com', files, signal)
}

export function geminiStream(log: TraceLog, req: Pick<AgentRequest, 'onDelta'>) {
  const steps = new Map<number, { step: Json; text: string }>()
  const st = { id: undefined as string | undefined, environment: undefined as string | undefined, status: 'in_progress', usage: undefined as Json, text: '', answer: '', error: undefined as string | undefined, final: false }
  return {
    st,
    onEvent(event: string, data: Json) {
      const type = String(data?.event_type ?? event ?? '')
      if (type === 'interaction.created') {
        st.id = data.interaction?.id ?? st.id
        st.environment = environmentOf(data.interaction) ?? st.environment
      }
      else if (type === 'interaction.status_update') st.status = data.status ?? st.status
      else if (type === 'step.start') steps.set(Number(data.index), { step: data.step ?? {}, text: '' })
      else if (type === 'step.delta') {
        const s = steps.get(Number(data.index))
        if (!s) return
        s.text += data.delta?.text ?? data.delta?.content?.text ?? ''
        if (s.step.type === 'model_output') req.onDelta?.(st.answer ? `${st.answer}\n\n${s.text}` : s.text)
      } else if (type === 'step.stop') {
        const s = steps.get(Number(data.index))
        if (data.usage) st.usage = data.usage
        if (!s) return
        steps.delete(Number(data.index))
        // Rebuild the step as a poll returns it, so geminiSteps maps both the same way.
        const step =
          s.step.type === 'thought' ? { ...s.step, summary: [{ text: s.text }] } : s.step.type === 'model_output' ? { ...s.step, content: [{ text: s.text }] } : s.step
        const t = geminiSteps(log, [step], 0)
        if (t) {
          st.answer = st.answer ? `${st.answer}\n\n${t}` : t
          st.text = t
        }
      } else if (type === 'interaction.completed') {
        st.final = true
        st.status = data.interaction?.status ?? 'completed'
        if (data.interaction?.usage) st.usage = data.interaction.usage
      } else if (type === 'error' || type === 'interaction.error') {
        st.error = String(data.error?.message ?? data.error ?? 'stream error')
      }
    },
  }
}

async function runGemini(req: AgentRequest, env: AgentEnv, def?: AgentRootDef): Promise<ResponsesResult> {
  const log = new TraceLog(env.now, req.onTrace)
  const ids: { interaction?: string; environment?: string } = {}
  const r = await geminiRun(req, env, def, log, ids)
  // §13.2: an Antigravity run that answered leaves its files in its environment (kept 7 days, stopped after 15 idle minutes).
  if (r.ok && vendorModel(req.model).startsWith('antigravity')) {
    const media = await geminiFiles(env, log, req.key, ids.interaction, ids.environment, AbortSignal.timeout(60_000))
    if (media.length) return { ...r, media, trace: log.items }
  }
  return r
}

async function geminiRun(req: AgentRequest, env: AgentEnv, def: AgentRootDef | undefined, log: TraceLog, ids: { interaction?: string; environment?: string }): Promise<ResponsesResult> {
  const headers = { 'x-goog-api-key': req.key, 'Content-Type': 'application/json' }
  const body = JSON.stringify({ ...geminiBody(req.model, req.messages, def?.budget), stream: true })
  const now = () => Date.now()
  const stopAt = req.until !== undefined ? req.until - DEADLINE_MARGIN_MS : Infinity
  // One watchdog for the stream: the caller's abort, a stall, or the step's deadline.
  const watch = new AbortController()
  let why: 'stall' | 'deadline' | 'input' | undefined
  const maxInput = def?.budget?.maxInputTokens
  let stallTimer: ReturnType<typeof setTimeout> | undefined
  const stallMs = env.stallMs ?? STALL_MS
  const firstStepMs = Math.max(env.firstStepMs ?? FIRST_STEP_MS, stallMs)
  // No step yet: the longer window; after the first step, the stall window between events.
  let stepped = false
  const windowFor = () => (stepped ? stallMs : firstStepMs)
  let windowMs = firstStepMs
  const alive = () => {
    clearTimeout(stallTimer)
    windowMs = windowFor()
    stallTimer = setTimeout(() => ((why ??= 'stall'), watch.abort()), windowMs)
  }
  const deadline = Number.isFinite(stopAt) ? setTimeout(() => ((why ??= 'deadline'), watch.abort()), Math.max(0, stopAt - now())) : undefined
  const signal = AbortSignal.any([req.signal, watch.signal])
  const s = geminiStream(log, req)
  const keep = () => {
    ids.interaction = s.st.id
    ids.environment = s.st.environment
  }
  const cancel = (id?: string) => (id ? http(env, `${GEMINI}/${id}/cancel`, { method: 'POST', headers, body: '{}' }, AbortSignal.timeout(10_000)) : undefined)
  try {
    alive()
    const create = async (): Promise<Response | Got | { error: string; aborted?: boolean }> => {
      try {
        const r = await env.fetch(GEMINI, { method: 'POST', headers: { ...headers, Accept: 'text/event-stream' }, body, signal })
        if (r.ok && r.body) return r
        const text = await r.text().catch(() => '')
        let b: Json
        try {
          b = JSON.parse(text)
        } catch {
          b = undefined
        }
        return { ok: false, status: r.status, body: b, text }
      } catch (e) {
        return signal.aborted ? { error: 'aborted', aborted: true } : { error: `network: ${(e as Error).message}` }
      }
    }
    let c = await create()
    // One retry on a per-minute free-tier 429, when the wait still leaves room to work.
    const wait = !(c instanceof Response) && !('error' in c) ? perMinuteRetry(c) : undefined
    if (wait !== undefined && wait <= MAX_RETRY_WAIT_MS && now() + wait + 20_000 < stopAt) {
      log.add('status', `rate limited (per-minute quota): waiting ${Math.round(wait / 1000)} s, then one retry`)
      clearTimeout(stallTimer)
      await env.sleep(wait, req.signal)
      if (req.signal.aborted) return fail(log, 'aborted', { aborted: true })
      alive()
      c = await create()
    }
    if (!(c instanceof Response)) {
      if (why) return fail(log, why === 'stall' ? `Antigravity did not answer the request in ${Math.round(windowMs / 1000)} s` : "stopped at the step's time budget before any answer")
      return fromGot(log, c, 'create')
    }
    req.onOpen?.()
    try {
      await sse(
        c,
        (data, event) => {
          // Once the watchdog has fired, events still buffered in the same chunk are ignored.
          if (why) return
          if (/^step\./.test(String(data?.event_type ?? event ?? ''))) stepped = true
          alive()
          s.onEvent(event, data)
          // Our own cutoff on total input, cached included (the vendor's cap excludes cached).
          if (maxInput && !s.st.final && Number(s.st.usage?.total_input_tokens ?? 0) >= maxInput && !why) {
            why = 'input'
            watch.abort()
          }
        },
        signal,
      )
    } catch {
      /* aborted by the watchdog or the caller: handled below */
    }
  } finally {
    clearTimeout(stallTimer)
    clearTimeout(deadline)
  }
  keep()
  const usageNote = () => (s.st.usage ? `; ${usageLine(s.st.usage, log.toolCalls)}` : '')
  if (req.signal.aborted) {
    await cancel(s.st.id)
    return fail(log, 'aborted', { aborted: true })
  }
  if (why) {
    await cancel(s.st.id)
    if (why === 'input') {
      log.add('status', `stopped at the free-tier token budget (${maxInput!.toLocaleString('en-US')} input tokens)${usageNote()}`)
      return s.st.answer
        ? { ...done(log, s.st.answer, geminiUsage(s.st.usage)), finish: 'budget' }
        : fail(log, 'Antigravity used its free-tier token budget before answering')
    }
    if (why === 'stall') {
      log.add('status', `no progress for ${Math.round(windowMs / 1000)} s${stepped ? '' : ' (no step yet)'}; cancelled${usageNote()}`)
      const msg = `Antigravity sent ${stepped ? 'nothing more' : 'no step'} for ${Math.round(windowMs / 1000)} s: Google's free tier is most likely queueing it (shared quota spent); try again later`
      return s.st.answer ? { ...done(log, s.st.answer, geminiUsage(s.st.usage)), finish: 'stalled' } : fail(log, msg)
    }
    log.add('status', `stopped at the step's time budget${usageNote()}`)
    return s.st.answer ? { ...done(log, s.st.answer, geminiUsage(s.st.usage)), finish: 'deadline' } : fail(log, "stopped at the step's time budget before any answer")
  }
  if (s.st.error && !s.st.final) return fail(log, s.st.error, s.st.answer ? { text: s.st.answer } : {})
  if (!s.st.final) return fail(log, 'the stream ended before the interaction finished', s.st.answer ? { text: s.st.answer } : {})
  if (s.st.usage) log.add('status', usageLine(s.st.usage, log.toolCalls))
  // max_total_tokens reached: the run ends 'incomplete'; its answer so far is the seat's answer.
  if (s.st.status === 'incomplete' && s.st.answer) {
    log.add('status', 'stopped at the token budget; partial answer')
    return { ...done(log, s.st.answer, geminiUsage(s.st.usage)), finish: 'max_tokens' }
  }
  if (s.st.status !== 'completed') return fail(log, `interaction ${s.st.status}${s.st.error ? `: ${s.st.error}` : ''}`)
  return done(log, s.st.answer, geminiUsage(s.st.usage))
}

// ---------------------------------------------------------------- xAI: Responses with server-side tools
// docs.x.ai/developers/tools/overview, /tools/streaming-and-sync, /rest-api-reference/inference/responses.

export function xaiBody(model: string, messages: ChatMessage[]) {
  const { system, input } = splitPrompt(messages)
  return {
    model: vendorModel(model),
    ...(system ? { instructions: system } : {}),
    input: [{ role: 'user', content: input }],
    tools: [{ type: 'web_search' }, { type: 'x_search' }, { type: 'code_interpreter' }],
    include: ['web_search_call.action.sources', 'code_interpreter_call.outputs'],
    stream: true,
  }
}

/** Responses usage (xAI, OpenAI): cost from xAI's cost_in_usd_ticks (1e10 ticks = $1) when present. */
export const responsesUsage = (u: Json): ResponsesResult['usage'] | undefined =>
  u ? { prompt: u.input_tokens ?? 0, completion: u.output_tokens ?? 0, cost: typeof u.cost_in_usd_ticks === 'number' ? u.cost_in_usd_ticks / 1e10 : (u.cost?.total_cost ?? 0) } : undefined

const runXai = (req: AgentRequest, env: AgentEnv) => runResponsesApi(req, env, 'https://api.x.ai/v1/responses', xaiBody(req.model, req.messages))

/** POST a streamed Responses request (xAI, Alibaba Model Studio) and map its events. */
async function runResponsesApi(req: AgentRequest, env: AgentEnv, url: string, body: unknown): Promise<ResponsesResult> {
  const log = new TraceLog(env.now, req.onTrace)
  let r: Response
  try {
    r = await env.fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${req.key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: req.signal,
    })
  } catch (e) {
    return fail(log, req.signal.aborted ? 'aborted' : `network: ${(e as Error).message}`, req.signal.aborted ? { aborted: true } : {})
  }
  if (!r.ok) {
    const text = await r.text().catch(() => '')
    let body: Json
    try {
      body = JSON.parse(text)
    } catch {
      body = undefined
    }
    return fromGot(log, { ok: false, status: r.status, body, text }, 'responses')
  }
  req.onOpen?.()
  const s = responsesStream(log, req)
  try {
    await sse(r, s.onEvent)
  } catch (e) {
    return fail(log, req.signal.aborted ? 'aborted' : `stream: ${(e as Error).message}`, req.signal.aborted ? { aborted: true } : {})
  }
  return s.result()
}

/** A Responses event stream (xAI): text deltas, finished items, usage at the end. */
export function responsesStream(log: TraceLog, req: Pick<AgentRequest, 'onDelta'>) {
  let text = ''
  let final: string | undefined
  let usage: ResponsesResult['usage']
  let error: string | undefined
  let finished = false
  const media: ChatMedia[] = []
  return {
    onEvent(ev: Json) {
      const type = String(ev?.type ?? '')
      if (type === 'response.output_text.delta' && typeof ev.delta === 'string') {
        text += ev.delta
        req.onDelta?.(text)
      } else if (type === 'response.output_item.done') {
        const t = responsesItem(log, ev.item)
        if (t) final = t
        // §13.2: an image the run generated arrives as base64 on its item.
        if (ev.item?.type === 'image_generation_call' && typeof ev.item.result === 'string' && ev.item.result) media.push({ kind: 'image', url: `data:image/png;base64,${ev.item.result}`, name: `image-${media.length + 1}`, how: 'inline' })
      } else if (type === 'response.completed' || type === 'response.incomplete') {
        usage = responsesUsage(ev.response?.usage)
        finished = true
        if (type === 'response.incomplete') error = `incomplete: ${ev.response?.incomplete_details?.reason ?? 'unknown'}`
      } else if (type === 'response.failed' || type === 'error') {
        error = ev.response?.error?.message ?? ev.error?.message ?? ev.message ?? type
      }
    },
    result(): ResponsesResult {
      const answer = final ?? text
      if (error && !answer) return fail(log, error, usage ? { usage } : {})
      if (!finished && !error) return fail(log, 'stream ended before the response completed', { text: answer })
      return media.length ? { ...done(log, answer, usage), media } : done(log, answer, usage)
    },
  }
}

// ---------------------------------------------------------------- Perplexity: Agent API
// docs.perplexity.ai/docs/agent-api/quickstart, /effort, /background-mode, /api-reference/agent-post.

/** Fixed-list ids `perplexity/agent-<effort>`; effort fast | low | medium | high | xhigh | ultra. */
export const perplexityEffort = (model: string) => vendorModel(model).replace(/^agent-/, '')

export function perplexityBody(model: string, messages: ChatMessage[]) {
  const { system, input } = splitPrompt(messages)
  return { effort: perplexityEffort(model), input, ...(system ? { instructions: system } : {}), background: true }
}

const PPLX = 'https://api.perplexity.ai/v1/agent'
const PPLX_DONE = new Set(['completed', 'failed', 'cancelled', 'incomplete'])

async function runPerplexity(req: AgentRequest, env: AgentEnv): Promise<ResponsesResult> {
  const log = new TraceLog(env.now, req.onTrace)
  const headers = { Authorization: `Bearer ${req.key}`, 'Content-Type': 'application/json' }
  const c = await http(env, PPLX, { method: 'POST', headers, body: JSON.stringify(perplexityBody(req.model, req.messages)) }, req.signal)
  if ('error' in c || !c.ok || !c.body?.id) return fromGot(log, 'error' in c ? c : { ...c, ok: false }, 'create')
  req.onOpen?.()
  const id = String(c.body.id)
  let obj: Json = c.body
  let seen = 0
  let text = ''
  for (;;) {
    const out: Json[] = obj?.output ?? []
    for (const item of out.slice(seen)) {
      const t = responsesItem(log, item)
      if (t) {
        text = t
        req.onDelta?.(text)
      }
    }
    seen = out.length
    if (PPLX_DONE.has(obj?.status)) break
    await env.sleep(env.pollMs ?? 3_000, req.signal)
    if (req.signal.aborted) {
      await http(env, `${PPLX}/${id}/cancel`, { method: 'POST', headers, body: '{}' }, AbortSignal.timeout(10_000))
      return fail(log, 'aborted', { aborted: true })
    }
    const g = await http(env, `${PPLX}/${id}`, { headers }, req.signal)
    if ('error' in g || !g.ok) return fromGot(log, g, 'poll')
    obj = g.body
  }
  if (obj.status !== 'completed') return fail(log, `agent ${obj.status}${obj.error?.message ? `: ${obj.error.message}` : ''}`, { raw: JSON.stringify(obj).slice(0, 2000) })
  // §13.2: files the sandbox shared (share_file), listed by response id.
  const media = await perplexityFiles(env, log, req.key, id, AbortSignal.timeout(60_000))
  return media.length ? { ...done(log, text, responsesUsage(obj.usage)), media } : done(log, text, responsesUsage(obj.usage))
}

/** §13.2 the files a Perplexity agent response shared: GET /v1/agent/{id}/files, then each one's content. */
export async function perplexityFiles(env: AgentEnv, log: TraceLog, key: string, id: string, signal: AbortSignal): Promise<ChatMedia[]> {
  const headers = { Authorization: `Bearer ${key}` }
  const l = await http(env, `${PPLX}/${encodeURIComponent(id)}/files`, { headers }, signal)
  if ('error' in l || !l.ok) return []
  const items: Json[] = l.body?.data ?? []
  const files: ListedFile[] = items
    .filter((f) => f?.id)
    .map((f) => ({ name: String(f.filename ?? f.name ?? f.id), url: `${PPLX}/${encodeURIComponent(id)}/files/${encodeURIComponent(String(f.id))}/content`, headers, ...(Number.isFinite(Number(f.bytes)) ? { size: Number(f.bytes) } : {}) }))
  return fetchAgentFiles(env, log, 'perplexity.ai', files, signal)
}

// ---------------------------------------------------------------- Anthropic: Managed Agents (beta)
// platform.claude.com/docs/en/managed-agents/quickstart, /events-and-streaming, /reference.
// Each call creates an agent, an environment and a session, sends the prompt, and polls
// the session's events until it goes idle. UNCONFIRMED: the list-events envelope (`data`)
// and the 'unrestricted' networking type.

const ANTHROPIC = 'https://api.anthropic.com/v1'
const anthropicHeaders = (key: string) => ({
  'x-api-key': key,
  'anthropic-version': '2023-06-01',
  'anthropic-beta': 'managed-agents-2026-04-01',
  'content-type': 'application/json',
})

export function anthropicAgentBody(model: string, messages: ChatMessage[]) {
  const { system } = splitPrompt(messages)
  // Seats run unattended (§8.1 autonomy ruling): no tool call may wait for a confirmation.
  return {
    name: 'bloomwinnow seat',
    model: anthropicModel(model),
    // §13.2: the session's outputs come back from /mnt/session/outputs/ only.
    system: [system, ANTHROPIC_OUTPUTS_NOTE].filter(Boolean).join('\n\n'),
    tools: [{ type: 'agent_toolset_20260401', default_config: { enabled: true, permission_policy: { type: 'always_allow' } } }],
  }
}

/** Session events to trace items; returns the answer text so far and whether the turn is over. */
export function anthropicEvents(log: TraceLog, events: Json[], from: number): { text?: string; idle?: { stop: string }; error?: string } {
  const out: { text?: string; idle?: { stop: string }; error?: string } = {}
  for (const e of events.slice(from)) {
    const type = String(e?.type ?? '')
    if (type === 'agent.message') {
      const t = (e.content ?? []).map((c: Json) => c?.text ?? '').join('')
      if (t) {
        log.add('message', t)
        out.text = (out.text ? `${out.text}\n\n` : '') + t
      }
    } else if (type === 'agent.tool_use' || type === 'agent.mcp_tool_use' || type === 'agent.custom_tool_use') {
      log.add('call', asText(e.input), e.name ?? type, e.id)
    } else if (type === 'agent.tool_result' || type === 'agent.mcp_tool_result') {
      const t = (e.content ?? []).map((c: Json) => c?.text ?? asText(c)).join('\n')
      log.add('output', e.is_error ? `error: ${t}` : t, undefined, e.tool_use_id)
    } else if (type === 'session.error') {
      if (e.error?.retry_status?.type !== 'retrying') out.error = e.error?.message ?? 'session error'
    } else if (type === 'session.status_idle') {
      out.idle = { stop: e.stop_reason?.type ?? 'end_turn' }
    } else if (type === 'session.status_terminated') out.error = 'session terminated'
    else if (type.startsWith('agent.')) log.add('status', type)
  }
  return out
}

/**
 * Leave nothing on the user's account: delete the session, then the environment it ran in,
 * then archive the agent (agents can be archived, not deleted). Best effort, never throws;
 * runs on its own timeout even when the turn was aborted. Docs: /api/beta/sessions/delete,
 * /environments/delete, /agents/archive.
 */
export async function anthropicCleanup(env: AgentEnv, key: string, ids: { agent?: string; environment?: string; session?: string }) {
  const headers = anthropicHeaders(key)
  const signal = AbortSignal.timeout(15_000)
  const gone: string[] = []
  if (ids.session && !('error' in (await http(env, `${ANTHROPIC}/sessions/${ids.session}`, { method: 'DELETE', headers }, signal)))) gone.push('session')
  if (ids.environment && !('error' in (await http(env, `${ANTHROPIC}/environments/${ids.environment}`, { method: 'DELETE', headers }, signal)))) gone.push('environment')
  if (ids.agent && !('error' in (await http(env, `${ANTHROPIC}/agents/${ids.agent}/archive`, { method: 'POST', headers, body: '{}' }, signal)))) gone.push('agent')
  return gone
}

async function runAnthropic(req: AgentRequest, env: AgentEnv): Promise<ResponsesResult> {
  const ids: { agent?: string; environment?: string; session?: string } = {}
  try {
    return await anthropicRun(req, env, ids)
  } finally {
    await anthropicCleanup(env, req.key, ids)
  }
}

async function anthropicRun(req: AgentRequest, env: AgentEnv, ids: { agent?: string; environment?: string; session?: string }): Promise<ResponsesResult> {
  const log = new TraceLog(env.now, req.onTrace)
  const headers = anthropicHeaders(req.key)
  const post = (path: string, body: unknown) => http(env, `${ANTHROPIC}${path}`, { method: 'POST', headers, body: JSON.stringify(body) }, req.signal)
  const agent = await post('/agents', anthropicAgentBody(req.model, req.messages))
  if ('error' in agent || !agent.ok || !agent.body?.id) return fromGot(log, 'error' in agent ? agent : { ...agent, ok: false }, 'agent')
  ids.agent = String(agent.body.id)
  const envr = await post('/environments', { name: 'bloomwinnow', config: { type: 'cloud', networking: { type: 'unrestricted' } } })
  if ('error' in envr || !envr.ok || !envr.body?.id) return fromGot(log, 'error' in envr ? envr : { ...envr, ok: false }, 'environment')
  ids.environment = String(envr.body.id)
  const sess = await post('/sessions', { agent: ids.agent, environment_id: ids.environment, title: 'bloomwinnow' })
  if ('error' in sess || !sess.ok || !sess.body?.id) return fromGot(log, 'error' in sess ? sess : { ...sess, ok: false }, 'session')
  const sid = String(sess.body.id)
  ids.session = sid
  const { input } = splitPrompt(req.messages)
  const sent = await post(`/sessions/${sid}/events`, { events: [{ type: 'user.message', content: [{ type: 'text', text: input }] }] })
  if ('error' in sent || !sent.ok) return fromGot(log, sent, 'send')
  req.onOpen?.()
  let seen = 0
  let text = ''
  for (;;) {
    await env.sleep(env.pollMs ?? 3_000, req.signal)
    if (req.signal.aborted) {
      await http(env, `${ANTHROPIC}/sessions/${sid}/events`, { method: 'POST', headers, body: JSON.stringify({ events: [{ type: 'user.interrupt' }] }) }, AbortSignal.timeout(10_000))
      return fail(log, 'aborted', { aborted: true })
    }
    const g = await http(env, `${ANTHROPIC}/sessions/${sid}/events?limit=1000`, { headers }, req.signal)
    if ('error' in g || !g.ok) return fromGot(log, g, 'events')
    const events: Json[] = g.body?.data ?? g.body?.events ?? []
    const r = anthropicEvents(log, events, seen)
    seen = events.length
    if (r.text) {
      text = text ? `${text}\n\n${r.text}` : r.text
      req.onDelta?.(text)
    }
    if (r.error) return fail(log, r.error, { text })
    if (r.idle) {
      if (r.idle.stop !== 'end_turn') return fail(log, `session stopped: ${r.idle.stop}`, { text })
      break
    }
  }
  const s = await http(env, `${ANTHROPIC}/sessions/${sid}`, { headers }, AbortSignal.timeout(10_000))
  const u = 'error' in s ? undefined : s.body?.usage
  const result = done(log, text, u ? { prompt: u.input_tokens ?? 0, completion: u.output_tokens ?? 0, cost: 0 } : undefined)
  // §13.2: the session's outputs, before the cleanup deletes the session.
  const media = await anthropicFiles(env, log, req.key, sid, AbortSignal.timeout(60_000))
  return media.length ? { ...result, media, trace: log.items } : result
}

/**
 * §13.2 a Managed Agents session's outputs: the Files API listing scoped to the session (files
 * can land a few seconds after it goes idle: one more look after 5 s when none is listed yet),
 * each downloadable one fetched, then deleted so nothing stays on the user's account.
 */
export async function anthropicFiles(env: AgentEnv, log: TraceLog, key: string, sid: string, signal: AbortSignal): Promise<ChatMedia[]> {
  const headers = anthropicHeaders(key)
  const list = async () => {
    const g = await http(env, `${ANTHROPIC}/files?scope_id=${encodeURIComponent(sid)}&limit=100`, { headers }, signal)
    return 'error' in g || !g.ok ? [] : ((g.body?.data ?? []) as Json[])
  }
  let items = await list()
  if (!items.length) {
    await env.sleep(env.pollMs ?? 5_000, signal)
    items = await list()
  }
  const usable = items.filter((f) => f?.id && f.downloadable !== false)
  const files: ListedFile[] = usable.map((f) => ({
    name: String(f.filename ?? f.id),
    url: `${ANTHROPIC}/files/${encodeURIComponent(String(f.id))}/content`,
    headers: { 'x-api-key': key, 'anthropic-version': headers['anthropic-version'] },
    ...(typeof f.mime_type === 'string' ? { mime: f.mime_type } : {}),
    ...(Number.isFinite(Number(f.size_bytes)) ? { size: Number(f.size_bytes) } : {}),
  }))
  const media = await fetchAgentFiles(env, log, 'anthropic.com', files, signal)
  for (const f of usable) await http(env, `${ANTHROPIC}/files/${encodeURIComponent(String(f.id))}`, { method: 'DELETE', headers }, AbortSignal.timeout(10_000))
  return media
}

// ---------------------------------------------------------------- Manus: task API v2 (async)
// open.manus.ai/docs/v2/task.create, /task.listMessages, /task-lifecycle, /task.stop.

const MANUS = 'https://api.manus.ai/v2'

/** Fixed-list ids `manus/<agent_profile>`: lite, standard, max. Manus has no system field, so it leads the message. */
export function manusBody(model: string, messages: ChatMessage[]) {
  const { system, input } = splitPrompt(messages)
  return { message: { content: system ? `${system}\n\n${input}` : input }, agent_profile: vendorModel(model) }
}

/** Task messages to trace items; returns the latest assistant text and the agent status. */
export function manusMessages(log: TraceLog, messages: Json[], from: number): { text?: string; status?: string; error?: string; attachments?: Json[] } {
  const out: { text?: string; status?: string; error?: string; attachments?: Json[] } = {}
  for (const m of messages.slice(from)) {
    const type = String(m?.type ?? '')
    if (type === 'assistant_message') {
      const t = String(m.assistant_message?.content ?? '')
      if (t) {
        log.add('message', t)
        out.text = t
      }
      // §13.2: files the task made ride on its assistant messages.
      const att: Json[] = (m.assistant_message?.attachments ?? []).filter((a: Json) => typeof a?.url === 'string' && a.url)
      if (att.length) out.attachments = [...(out.attachments ?? []), ...att]
    } else if (type === 'tool_used') {
      const u = m.tool_used ?? {}
      log.add('call', asText(u.params ?? u.message ?? u.brief), u.tool ?? 'tool', u.action_id ?? m.id)
      log.add('output', [u.status, u.description ?? u.brief].filter(Boolean).join(': '), u.tool ?? 'tool', u.action_id ?? m.id)
    } else if (type === 'explanation') log.add('reasoning', asText(m.explanation?.content ?? m.content))
    else if (type === 'plan_update' || type === 'new_plan_step') log.add('status', `${type}: ${asText(m[type]?.content ?? m[type] ?? '')}`)
    else if (type === 'error_message') out.error = String(m.error_message?.content ?? m.content ?? 'error')
    else if (type === 'status_update') out.status = String(m.status_update?.agent_status ?? '')
  }
  return out
}

async function runManus(req: AgentRequest, env: AgentEnv): Promise<ResponsesResult> {
  const log = new TraceLog(env.now, req.onTrace)
  const headers = { 'x-manus-api-key': req.key, 'Content-Type': 'application/json' }
  const c = await http(env, `${MANUS}/task.create`, { method: 'POST', headers, body: JSON.stringify(manusBody(req.model, req.messages)) }, req.signal)
  if ('error' in c || !c.ok || !c.body?.task_id) return fromGot(log, 'error' in c ? c : { ...c, ok: false }, 'task.create')
  req.onOpen?.()
  const task = String(c.body.task_id)
  const stop = () => http(env, `${MANUS}/task.stop`, { method: 'POST', headers, body: JSON.stringify({ task_id: task }) }, AbortSignal.timeout(10_000))
  const state = { status: 'running', stopped: false }
  try {
    return await manusPoll(req, env, log, headers, task, state, async () => {
      await stop()
      state.stopped = true
    })
  } finally {
    // Leave nothing on the user's account: a task must be stopped before task.delete.
    if (state.status !== 'stopped' && !state.stopped) await stop()
    await http(env, `${MANUS}/task.delete`, { method: 'POST', headers, body: JSON.stringify({ task_id: task }) }, AbortSignal.timeout(10_000))
  }
}

async function manusPoll(
  req: AgentRequest,
  env: AgentEnv,
  log: TraceLog,
  headers: Record<string, string>,
  task: string,
  state: { status: string },
  stop: () => Promise<void>,
): Promise<ResponsesResult> {
  let seen = 0
  let text = ''
  // Latest attachment per file (a later message may carry a re-signed URL).
  const attachments = new Map<string, Json>()
  const withFiles = async (r: ResponsesResult): Promise<ResponsesResult> => {
    if (!attachments.size) return r
    // Signed CDN URLs: fetched without the API key, before the task (and its files) are deleted.
    const files: ListedFile[] = [...attachments.values()].map((a) => ({ name: String(a.filename ?? a.path ?? 'file'), url: String(a.url), headers: {}, ...(typeof a.content_type === 'string' ? { mime: a.content_type } : {}) }))
    const media = await fetchAgentFiles(env, log, 'manus.im', files, AbortSignal.timeout(60_000))
    return media.length ? { ...r, media, trace: log.items } : r
  }
  for (;;) {
    // task.listMessages allows 100 a minute per user; one every 5 s leaves room.
    await env.sleep(env.pollMs ?? 5_000, req.signal)
    if (req.signal.aborted) {
      await stop()
      return fail(log, 'aborted', { aborted: true })
    }
    const g = await http(env, `${MANUS}/task.listMessages?task_id=${encodeURIComponent(task)}&order=asc&limit=100&verbose=true`, { headers }, req.signal)
    if ('error' in g || !g.ok) return fromGot(log, g, 'task.listMessages')
    const msgs: Json[] = g.body?.messages ?? []
    const r = manusMessages(log, msgs, seen)
    seen = msgs.length
    for (const a of r.attachments ?? []) attachments.set(String(a.file_uid ?? a.path ?? a.filename ?? a.url), a)
    if (r.text) {
      text = r.text
      req.onDelta?.(text)
    }
    if (r.status) state.status = r.status
    if (r.error) return fail(log, r.error, { text })
    if (state.status === 'error') return fail(log, 'Manus reported an error', { text })
    if (state.status === 'waiting') {
      // A council seat cannot answer Manus's confirmation prompts.
      await stop()
      return text ? withFiles(done(log, text)) : fail(log, 'Manus stopped to ask for a confirmation a council seat cannot give')
    }
    if (state.status === 'stopped') break
  }
  return text ? withFiles(done(log, text)) : fail(log, 'Manus finished without an answer')
}

// ---------------------------------------------------------------- OpenAI: Agents API (beta)
// developers.openai.com/api/docs/guides/agents-api/overview, /quickstart, /sessions/events.

export function openaiAgentBody(model: string, messages: ChatMessage[]) {
  const { system, input } = splitPrompt(messages)
  return { agent: { model: vendorModel(model), ...(system ? { instructions: system } : {}) }, environment: { type: 'none' }, input, stream: true }
}

/** The Agents API event stream: text deltas, finished items, the root turn's end. */
export function openaiAgentStream(log: TraceLog, req: Pick<AgentRequest, 'onDelta'>) {
  let text = ''
  let final: string | undefined
  let usage: ResponsesResult['usage']
  let error: string | undefined
  let finished = false
  let session: string | undefined
  return {
    get session() {
      return session
    },
    onEvent(ev: Json) {
      const type = String(ev?.type ?? '')
      if (ev?.session_id) session = String(ev.session_id)
      const root = ev?.turn?.subagent_id == null
      if (type === 'agent.session.turn.output_text.delta' && typeof ev.delta === 'string') {
        text += ev.delta
        req.onDelta?.(text)
      } else if (type === 'agent.session.turn.item.done') {
        const t = responsesItem(log, ev.item)
        if (t) final = t
      } else if (type === 'agent.session.turn.completed' && root) {
        usage = responsesUsage(ev.usage ?? ev.turn?.usage)
        finished = true
      } else if ((type === 'agent.session.turn.failed' || type === 'agent.session.turn.cancelled') && root) {
        error = ev.turn?.error?.message ?? type
        finished = true
      } else if (type === 'error' || type === 'agent.session.failed') error = ev.error?.message ?? type
    },
    result(): ResponsesResult {
      const answer = final ?? text
      if (error) return fail(log, error, answer ? { text: answer } : {})
      if (!finished) return fail(log, 'stream ended before the turn completed', { text: answer })
      return done(log, answer, usage)
    },
  }
}

async function runOpenai(req: AgentRequest, env: AgentEnv): Promise<ResponsesResult> {
  const log = new TraceLog(env.now, req.onTrace)
  const headers = { Authorization: `Bearer ${req.key}`, 'OpenAI-Beta': 'agents=v1', 'Content-Type': 'application/json' }
  let r: Response
  try {
    r = await env.fetch('https://api.openai.com/v1/agents/sessions', { method: 'POST', headers, body: JSON.stringify(openaiAgentBody(req.model, req.messages)), signal: req.signal })
  } catch (e) {
    return fail(log, req.signal.aborted ? 'aborted' : `network: ${(e as Error).message}`, req.signal.aborted ? { aborted: true } : {})
  }
  if (!r.ok) {
    const text = await r.text().catch(() => '')
    let body: Json
    try {
      body = JSON.parse(text)
    } catch {
      body = undefined
    }
    return fromGot(log, { ok: false, status: r.status, body, text }, 'sessions')
  }
  req.onOpen?.()
  const s = openaiAgentStream(log, req)
  try {
    await sse(r, s.onEvent)
  } catch (e) {
    if (req.signal.aborted && s.session)
      await http(env, `https://api.openai.com/v1/agents/sessions/${s.session}/events`, { method: 'POST', headers, body: JSON.stringify({ events: [{ type: 'agent.session.input.cancel' }] }) }, AbortSignal.timeout(10_000))
    return fail(log, req.signal.aborted ? 'aborted' : `stream: ${(e as Error).message}`, req.signal.aborted ? { aborted: true } : {})
  }
  return s.result()
}


export const QWEN_RESPONSES = 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/responses'

export function qwenBody(model: string, messages: ChatMessage[]) {
  const { system, input } = splitPrompt(messages)
  return {
    model: vendorModel(model),
    ...(system ? { instructions: system } : {}),
    input,
    // web_extractor only works together with web_search.
    tools: [{ type: 'web_search' }, { type: 'web_extractor' }, { type: 'code_interpreter' }],
    stream: true,
  }
}

const runQwen = (req: AgentRequest, env: AgentEnv) => runResponsesApi(req, env, QWEN_RESPONSES, qwenBody(req.model, req.messages))


const LETTA = 'https://api.letta.com/v1'

/** Model handles are provider/model-name; letta/auto lets Letta pick. */
export function lettaAgentBody(model: string, messages: ChatMessage[]) {
  const { system } = splitPrompt(messages)
  return {
    name: 'bloomwinnow-seat',
    model,
    ...(system ? { system } : {}),
    tools: ['web_search', 'fetch_webpage', 'run_code'],
    tags: ['bloomwinnow'],
  }
}

/** One Letta message (streamed or in a LettaResponse) to trace items; returns assistant text. */
export function lettaMessage(log: TraceLog, m: Json): { text?: string; stop?: string; usage?: ResponsesResult['usage']; error?: string } {
  switch (String(m?.message_type ?? '')) {
    case 'reasoning_message':
      if (m.reasoning) log.add('reasoning', String(m.reasoning))
      return {}
    case 'tool_call_message': {
      const calls: Json[] = m.tool_calls?.length ? m.tool_calls : m.tool_call ? [m.tool_call] : []
      for (const c of calls) log.add('call', asText(c.arguments), c.name ?? 'tool', c.tool_call_id)
      return {}
    }
    case 'tool_return_message':
      log.add('output', `${m.status === 'error' ? 'error: ' : ''}${asText(m.tool_return)}`, undefined, m.tool_call_id)
      return {}
    case 'assistant_message': {
      const text = typeof m.content === 'string' ? m.content : (m.content ?? []).map((c: Json) => c?.text ?? '').join('')
      if (text) log.add('message', text)
      return { text }
    }
    case 'stop_reason':
      return { stop: String(m.stop_reason ?? '') }
    case 'usage_statistics':
      return { usage: { prompt: m.prompt_tokens ?? 0, completion: m.completion_tokens ?? 0, cost: 0 } }
    case 'error_message':
      return { error: String(m.message ?? m.error_type ?? 'Letta error') }
    default:
      return {}
  }
}

async function runLetta(req: AgentRequest, env: AgentEnv): Promise<ResponsesResult> {
  const log = new TraceLog(env.now, req.onTrace)
  const headers = { Authorization: `Bearer ${req.key}`, 'Content-Type': 'application/json' }
  const created = await http(env, `${LETTA}/agents/`, { method: 'POST', headers, body: JSON.stringify(lettaAgentBody(req.model, req.messages)) }, req.signal)
  if ('error' in created || !created.ok || !created.body?.id) return fromGot(log, 'error' in created ? created : { ...created, ok: false }, 'agent')
  const id = String(created.body.id)
  try {
    const { input } = splitPrompt(req.messages)
    let r: Response
    try {
      r = await env.fetch(`${LETTA}/agents/${id}/messages`, { method: 'POST', headers, body: JSON.stringify({ input, streaming: true, max_steps: 20 }), signal: req.signal })
    } catch (e) {
      return fail(log, req.signal.aborted ? 'aborted' : `network: ${(e as Error).message}`, req.signal.aborted ? { aborted: true } : {})
    }
    if (!r.ok) {
      const text = await r.text().catch(() => '')
      let body: Json
      try {
        body = JSON.parse(text)
      } catch {
        body = undefined
      }
      return fromGot(log, { ok: false, status: r.status, body, text }, 'messages')
    }
    req.onOpen?.()
    let text = ''
    let stop: string | undefined
    let usage: ResponsesResult['usage']
    let error: string | undefined
    try {
      await sse(r, (m) => {
        const x = lettaMessage(log, m)
        if (x.text) {
          text = text ? `${text}\n\n${x.text}` : x.text
          req.onDelta?.(text)
        }
        if (x.stop) stop = x.stop
        if (x.usage) usage = x.usage
        if (x.error) error = x.error
      })
    } catch (e) {
      return fail(log, req.signal.aborted ? 'aborted' : `stream: ${(e as Error).message}`, req.signal.aborted ? { aborted: true } : { text })
    }
    if (error) return fail(log, error, { text })
    if (stop && stop !== 'end_turn') return text ? done(log, text, usage) : fail(log, `Letta stopped: ${stop}`)
    return text ? done(log, text, usage) : fail(log, 'Letta finished without an answer')
  } finally {
    // Leave nothing on the user's account (docs: DELETE /v1/agents/{id} returns {}).
    await http(env, `${LETTA}/agents/${id}`, { method: 'DELETE', headers }, AbortSignal.timeout(15_000))
  }
}


const KIMI = 'https://api.moonshot.cn/v1'
/** The only API version the spec names (`kimi-api-version`; missing or unknown: 400). */
export const KIMI_API_VERSION = '2026-09-01-beta'
/** Told to the agent: files come back only when saved with save_artifact (default_toolset_20260901). */
export const KIMI_OUTPUTS_NOTE = 'If you make files as part of your answer (images, charts, data, documents), save each one with the save_artifact tool so it is returned with it.'
/** How long an environment may take to build before the seat gives up (bounded by the step's own budget too). */
export const KIMI_ENV_READY_MS = 180_000
/** At most this many rounds of tool confirmations a run (each answers every pending one). */
const KIMI_CONFIRM_ROUNDS = 50

/** The headers every call carries; a Content-Type only on a call with a JSON body. */
export const kimiHeaders = (key: string, body = false): Record<string, string> => ({
  Authorization: `Bearer ${key}`,
  'kimi-api-version': KIMI_API_VERSION,
  ...(body ? { 'Content-Type': 'application/json' } : {}),
})

/**
 * The agent: a model id (`moonshotai/kimi-k3.1-pro` → `kimi-k3.1-pro`) and the system prompt.
 * No `tools`: an agent that declares no agent_toolset loads the whole default_toolset_20260901
 * (shell, files, ipython, web_search, web_open_url, save_artifact, …).
 */
export function kimiAgentBody(model: string, messages: ChatMessage[]) {
  const { system } = splitPrompt(messages)
  return { name: 'bloomwinnow seat', model: vendorModel(model), system: [system, KIMI_OUTPUTS_NOTE].filter(Boolean).join('\n\n') }
}

/** A cloud environment with the defaults (networking unrestricted when the block is left out). */
export const kimiEnvironmentBody = () => ({ name: 'bloomwinnow', config: { type: 'cloud' } })

const kimiText = (content: Json, field = 'text') => (Array.isArray(content) ? content.map((c: Json) => (typeof c?.[field] === 'string' ? c[field] : '')).join('') : '')

/**
 * Session events (`{ id, type, data }`, oldest first) to trace items. Returns the answer text the
 * new events add, and what the session's last status says: `idle` with its stop reason (and the
 * event ids it waits on), `terminated`, or an error (`session.error`: `error_type: message`).
 */
export function kimiEvents(log: TraceLog, events: Json[]): { text?: string; idle?: { stop: string; waiting: string[] }; terminated?: true; error?: string; toolUses: Record<string, string> } {
  const out: { text?: string; idle?: { stop: string; waiting: string[] }; terminated?: true; error?: string; toolUses: Record<string, string> } = { toolUses: {} }
  for (const e of events) {
    const type = String(e?.type ?? '')
    const d = e?.data ?? {}
    if (type === 'agent.message') {
      const t = kimiText(d.content)
      if (t) {
        log.add('message', t)
        out.text = (out.text ? `${out.text}\n\n` : '') + t
      }
    } else if (type === 'agent.thinking') {
      const t = kimiText(d.content, 'thinking')
      if (t) log.add('reasoning', t)
    } else if (type === 'agent.tool_use' || type === 'agent.custom_tool_use') {
      const u = d.tool_use ?? d.custom_tool_use ?? d
      log.add('call', asText(u?.input ?? {}), String(u?.name ?? type), u?.id)
      if (e?.id) out.toolUses[String(e.id)] = type
    } else if (type === 'agent.tool_result') {
      const r = d.tool_result ?? d
      const t = Array.isArray(r?.content) ? r.content.map((c: Json) => (typeof c?.text === 'string' ? c.text : c?.type ? `[${c.type}]` : asText(c))).join('\n') : asText(r?.content ?? '')
      log.add('output', `${r?.is_error ? 'error: ' : ''}${t}`, undefined, r?.tool_use_id ?? d.tool_use_id)
    } else if (type === 'session.error') {
      out.error = `${d.error_type ?? 'error'}${d.message ? `: ${String(d.message).slice(0, 500)}` : ''}${d.mcp_server_name ? ` (${d.mcp_server_name})` : ''}`
    } else if (type === 'session.status') {
      if (d.status === 'idle') {
        out.idle = { stop: String(d.stop_reason?.type ?? 'end_turn'), waiting: Array.isArray(d.stop_reason?.event_ids) ? d.stop_reason.event_ids.map(String) : [] }
        delete out.terminated
      } else if (d.status === 'terminated') out.terminated = true
      else delete out.idle
    } else if (type.startsWith('agent.') && !type.endsWith('_started') && type !== 'agent.delta') log.add('status', type)
  }
  return out
}

/**
 * Leave nothing on the user's account: interrupt a session that may still run, archive and
 * delete it, archive and delete the environment (delete needs it archived, with no live session),
 * archive the agent (agents have no DELETE). Best effort, never throws, on its own timeout.
 */
export async function kimiCleanup(env: AgentEnv, key: string, ids: { agent?: string; environment?: string; session?: string }, interrupt = false) {
  const signal = AbortSignal.timeout(20_000)
  const call = async (path: string, method: 'POST' | 'DELETE', body?: unknown) => {
    const g = await http(env, `${KIMI}${path}`, { method, headers: kimiHeaders(key, body !== undefined), ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }, signal)
    return !('error' in g) && g.ok
  }
  const gone: string[] = []
  if (ids.session) {
    if (interrupt) await call(`/sessions/${ids.session}/events`, 'POST', { events: [{ type: 'user.interrupt' }] })
    if ((await call(`/sessions/${ids.session}/archive`, 'POST')) && (await call(`/sessions/${ids.session}`, 'DELETE'))) gone.push('session')
  }
  if (ids.environment && (await call(`/environments/${ids.environment}/archive`, 'POST')) && (await call(`/environments/${ids.environment}`, 'DELETE'))) gone.push('environment')
  if (ids.agent && (await call(`/agents/${ids.agent}/archive`, 'POST'))) gone.push('agent')
  return gone
}

async function runKimi(req: AgentRequest, env: AgentEnv): Promise<ResponsesResult> {
  const ids: { agent?: string; environment?: string; session?: string } = {}
  let settled = false
  try {
    const r = await kimiRun(req, env, ids)
    settled = r.ok
    return r
  } finally {
    await kimiCleanup(env, req.key, ids, !settled)
  }
}

async function kimiRun(req: AgentRequest, env: AgentEnv, ids: { agent?: string; environment?: string; session?: string }): Promise<ResponsesResult> {
  const log = new TraceLog(env.now, req.onTrace)
  const post = (path: string, body: unknown) => http(env, `${KIMI}${path}`, { method: 'POST', headers: kimiHeaders(req.key, true), body: JSON.stringify(body) }, req.signal)
  const get = (path: string) => http(env, `${KIMI}${path}`, { headers: kimiHeaders(req.key) }, req.signal)
  const created = (g: Awaited<ReturnType<typeof post>>, what: string) => ('error' in g || !g.ok || !g.body?.id ? fromGot(log, 'error' in g ? g : { ...g, ok: false }, what) : String(g.body.id))
  const agent = created(await post('/agents', kimiAgentBody(req.model, req.messages)), 'agent')
  if (typeof agent !== 'string') return agent
  ids.agent = agent
  const envr = await post('/environments', kimiEnvironmentBody())
  const envId = created(envr, 'environment')
  if (typeof envId !== 'string') return envId
  ids.environment = envId
  // The build is asynchronous: a session needs a `ready` version.
  let build = 'error' in envr ? undefined : envr.body?.build_status
  const readyBy = Math.min(Date.now() + KIMI_ENV_READY_MS, req.until ? req.until - DEADLINE_MARGIN_MS : Infinity)
  while (build !== 'ready') {
    if (build === 'failed') return fail(log, 'the Kimi environment failed to build')
    if (req.signal.aborted) return fail(log, 'aborted', { aborted: true })
    if (Date.now() > readyBy) return fail(log, `the Kimi environment was not ready after ${Math.round(KIMI_ENV_READY_MS / 1000)} s (${build ?? 'no status'})`)
    await env.sleep(env.pollMs ?? 3_000, req.signal)
    const g = await get(`/environments/${envId}`)
    if ('error' in g || !g.ok) return fromGot(log, g, 'environment')
    build = g.body?.build_status
  }
  const sid = created(await post('/sessions', { agent_id: agent, environment_id: envId, title: 'bloomwinnow' }), 'session')
  if (typeof sid !== 'string') return sid
  ids.session = sid
  const { input } = splitPrompt(req.messages)
  const sent = await post(`/sessions/${sid}/events`, { events: [{ type: 'user.message', data: { content: [{ type: 'text', text: input }] } }] })
  if ('error' in sent || !sent.ok) return fromGot(log, sent, 'send')
  req.onOpen?.()
  const seen = new Set<string>()
  const toolUses: Record<string, string> = {}
  let text = ''
  let started = false
  let rounds = 0
  for (;;) {
    await env.sleep(env.pollMs ?? 3_000, req.signal)
    if (req.signal.aborted) return fail(log, 'aborted', { aborted: true, text })
    // Every page, oldest first (the list holds no deltas); events already read are skipped by id.
    const fresh: Json[] = []
    let token: string | undefined
    for (let page = 0; page < 20; page++) {
      const g = await get(`/sessions/${sid}/events?order=asc&page_size=1000${token ? `&page_token=${encodeURIComponent(token)}` : ''}`)
      if ('error' in g || !g.ok) return fromGot(log, g, 'events')
      for (const e of (g.body?.items ?? []) as Json[]) {
        const id = String(e?.id ?? '')
        if (id && seen.has(id)) continue
        if (id) seen.add(id)
        fresh.push(e)
      }
      token = typeof g.body?.next_page_token === 'string' && g.body.next_page_token ? g.body.next_page_token : undefined
      if (!token) break
    }
    const r = kimiEvents(log, fresh)
    Object.assign(toolUses, r.toolUses)
    if (r.text) {
      text = text ? `${text}\n\n${r.text}` : r.text
      req.onDelta?.(text)
    }
    if (fresh.some((e) => e?.type === 'session.status' && e?.data?.status === 'running')) started = true
    if (r.error) return fail(log, `Kimi: ${r.error}`, { text })
    if (r.terminated) return fail(log, 'the Kimi session was terminated', { text })
    // An idle status from before the message was taken is not the end of this turn.
    if (!r.idle || (!started && !text)) continue
    if (r.idle.stop === 'end_turn') break
    if (r.idle.stop === 'requires_action') {
      // §8.1 seats run unattended: an always_ask tool is allowed; a custom tool (we declare none) cannot be answered.
      const custom = r.idle.waiting.filter((id) => toolUses[id] === 'agent.custom_tool_use')
      if (custom.length || !r.idle.waiting.length) return fail(log, 'the Kimi session waits on a tool result bloomwinnow cannot give', { text })
      if (++rounds > KIMI_CONFIRM_ROUNDS) return fail(log, `the Kimi session asked to confirm tools more than ${KIMI_CONFIRM_ROUNDS} times`, { text })
      const ok = await post(`/sessions/${sid}/events`, { events: r.idle.waiting.map((event_id) => ({ type: 'user.tool_confirmation', data: { event_id, result: 'allow' } })) })
      if ('error' in ok || !ok.ok) return fromGot(log, ok, 'confirm')
      log.add('status', `allowed ${r.idle.waiting.length} tool call${r.idle.waiting.length === 1 ? '' : 's'} (seats run unattended)`)
      continue
    }
    return fail(log, `the Kimi session stopped: ${r.idle.stop}`, { text })
  }
  if (!text.trim()) return fail(log, 'Kimi finished without an answer')
  const result = done(log, text)
  // §13.2: what the agent saved with save_artifact, before the cleanup deletes the session.
  const media = await kimiFiles(env, log, req.key, sid, AbortSignal.timeout(60_000))
  return media.length ? { ...result, media, trace: log.items } : result
}

/** §13.2 a session's artifacts (the latest version of each), each downloaded from /artifacts/{id}/content. */
export async function kimiFiles(env: AgentEnv, log: TraceLog, key: string, sid: string, signal: AbortSignal): Promise<ChatMedia[]> {
  const g = await http(env, `${KIMI}/artifacts?session_id=${encodeURIComponent(sid)}&page_size=100`, { headers: kimiHeaders(key) }, signal)
  const items = 'error' in g || !g.ok ? [] : ((g.body?.items ?? []) as Json[])
  const files: ListedFile[] = items
    .filter((a) => a?.id)
    .map((a) => ({
      name: String(a.path ?? a.name ?? a.id),
      url: `${KIMI}/artifacts/${encodeURIComponent(String(a.id))}/content`,
      headers: kimiHeaders(key),
      ...(typeof a.mime_type === 'string' ? { mime: a.mime_type } : {}),
      ...(Number.isFinite(Number(a.size_bytes)) ? { size: Number(a.size_bytes) } : {}),
    }))
  return fetchAgentFiles(env, log, 'kimi.com', files, signal)
}

// ---------------------------------------------------------------- entry points

const RUN: Record<AdapterId, (req: AgentRequest, env: AgentEnv, def: AgentRootDef) => Promise<ResponsesResult>> = {
  gemini: runGemini,
  xai: runXai,
  perplexity: runPerplexity,
  anthropic: runAnthropic,
  manus: runManus,
  openai: runOpenai,
  computer: runComputer,
  qwen: runQwen,
  letta: runLetta,
  kimi: runKimi,
}

/** The exact first request body, recorded as request.raw. */
export function agentBody(root: string, model: string, messages: ChatMessage[]): unknown {
  const a = AGENT_ROOTS[root]?.adapter
  if (a === 'gemini') return geminiBody(model, messages, AGENT_ROOTS[root]?.budget)
  if (a === 'xai') return xaiBody(model, messages)
  if (a === 'perplexity') return perplexityBody(model, messages)
  if (a === 'anthropic') return anthropicAgentBody(model, messages)
  if (a === 'manus') return manusBody(model, messages)
  if (a === 'openai') return openaiAgentBody(model, messages)
  if (a === 'computer') return { tool: 'call_perplexity_computer', arguments: computerArgs(model, messages) }
  if (a === 'qwen') return qwenBody(model, messages)
  if (a === 'letta') return lettaAgentBody(model, messages)
  if (a === 'kimi') return kimiAgentBody(model, messages)
  return undefined
}

/** Run one agent-api call for a seat on `root`. Never throws. */
export async function runAgent(root: string, req: AgentRequest, env: AgentEnv = defaultEnv()): Promise<ResponsesResult> {
  const def = AGENT_ROOTS[root]
  if (!def) return { ok: false, text: '', error: `unknown agent root ${root}`, tries: 0, trace: [], loops: 0, toolCalls: 0 }
  if (!req.key) {
    const error = def.kind === 'perplexity-computer' ? 'the Perplexity sign-in is missing or expired; connect Perplexity again' : `no ${def.kind} key for ${root}`
    return { ok: false, text: '', error, tries: 0, trace: [], loops: 0, toolCalls: 0 }
  }
  return RUN[def.adapter](req, env, def)
}

/**
 * The keys a turn's agent-api seats need: kinds the user must hold, and whether a free root
 * asks for bloomwinnow's system Google key. A free root refuses EEA, UK and CH callers.
 */
export function agentNeeds(roots: (string | undefined)[], region?: string): { userKinds: SecretKind[]; system: SecretKind[]; refused?: string } {
  const userKinds = new Set<SecretKind>()
  const system = new Set<SecretKind>()
  for (const id of roots) {
    const def = id ? AGENT_ROOTS[id] : undefined
    if (!def) continue
    if (def.noEea && region === 'eea') return { userKinds: [], system: [], refused: `${id} runs on Google AI Studio's free tier, which does not serve the EEA, UK or Switzerland` }
    if (def.systemKey) system.add(def.kind)
    else userKinds.add(def.kind)
  }
  return { userKinds: [...userKinds], system: [...system] }
}

/** The env var holding bloomwinnow's system key for a kind (free agent roots). */
export const SYSTEM_KEY_ENV: Partial<Record<SecretKind, string>> = { google: 'GOOGLE_AI_STUDIO_KEY' }

/**
 * Harness verify (docs/harness-registry.md §3) for agent-api connectors: a free root gets
 * one real, cheap run on bloomwinnow's system key; a user-key root gets its keyless probe.
 * undefined: not an agent-api root (the caller's other checks apply).
 */
export async function verifyAgentConnector(
  connector: string,
  env: Record<string, string | undefined>,
  deps: { fetch?: FetchLike; agentEnv?: AgentEnv } = {},
): Promise<{ ok: boolean; note: string } | undefined> {
  const def = AGENT_ROOTS[connector]
  if (!def) return undefined
  if (!def.systemKey) {
    const p = await probeAgent(def.adapter, deps.fetch)
    return { ok: p.ok, note: p.ok ? `keyless probe answered ${p.status}; proven by unit tests + probe` : `keyless probe answered ${p.status ?? 'nothing'}` }
  }
  const name = SYSTEM_KEY_ENV[def.kind]
  const key = name ? env[name] : undefined
  if (!key) return { ok: false, note: `${name ?? `a ${def.kind} system key`} is not set` }
  const r = await runAgent(
    connector,
    // Google's own examples allow 300 s; the first step alone may take FIRST_STEP_MS.
    { key, model: def.testModel!, messages: [{ role: 'user', content: 'Reply with the single word: ok' }], params: {}, signal: AbortSignal.timeout(300_000) },
    deps.agentEnv,
  )
  // Never echo the key, even if a vendor error quotes it.
  const note = (r.ok ? `${def.testModel} answered` : (r.error ?? 'empty output')).split(key).join('<key>')
  return { ok: r.ok && !!r.text.trim(), note }
}

/**
 * A stored secret as the call's key. OAuth kinds hold token JSON: their access token, plus
 * the refreshed JSON to persist when it was near expiry. API keys are used as stored.
 */
export async function prepareAgentKey(
  kind: SecretKind,
  stored: string,
  fetchFn: FetchLike = fetch,
  now = Date.now(),
): Promise<{ ok: true; key: string; updated?: string } | { ok: false; message: string }> {
  if (kind !== 'perplexity-computer') return { ok: true, key: stored }
  const r = await prepareComputerToken(stored, fetchFn, now)
  return r.ok ? { ok: true, key: r.value.access, ...(r.value.updated ? { updated: r.value.updated } : {}) } : { ok: false, message: r.message }
}
