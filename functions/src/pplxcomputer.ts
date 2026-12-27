import { SseSplitter, type ResponsesResult } from './hermes.js'
import type { ChatMessage } from './run-types.js'
import { TraceLog, splitPrompt, type AgentEnv, type AgentRequest, type FetchLike } from './agentapi.js'

export const PPLX_MCP = 'https://www.perplexity.ai/rest/computer/mcp'
export const PPLX_OAUTH = {
  authorize: `${PPLX_MCP}/authorize`,
  token: `${PPLX_MCP}/token`,
  register: `${PPLX_MCP}/register`,
  scope: 'asi:query',
  resource: PPLX_MCP,
}
/** Where the connect may return to: production's two addresses, the Firebase default domain, local dev. */
export const REDIRECT_ORIGINS = ['https://your-project-id.web.app', 'https://your-domain.example', 'https://your-project-id.firebaseapp.com', 'http://localhost:5173', 'http://localhost:5174']

export const allowedRedirect = (uri: unknown): uri is string => {
  if (typeof uri !== 'string') return false
  try {
    const u = new URL(uri)
    return REDIRECT_ORIGINS.includes(u.origin) && u.pathname === '/' && !u.search && !u.hash
  } catch {
    return false
  }
}

export interface ComputerTokens {
  client_id: string
  access_token: string
  refresh_token?: string
  /** ms since epoch; absent when the server gave no expires_in. */
  expires_at?: number
}

type Res<T> = { ok: true; value: T } | { ok: false; message: string; status?: number }

async function postJson(fetchFn: FetchLike, url: string, body: unknown, form = false): Promise<{ status: number; body: Record<string, unknown> } | { error: string }> {
  try {
    const r = await fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json', Accept: 'application/json' },
      body: form ? new URLSearchParams(body as Record<string, string>).toString() : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    })
    const text = await r.text()
    let parsed: Record<string, unknown> = {}
    try {
      parsed = text ? JSON.parse(text) : {}
    } catch {
      /* not JSON */
    }
    return { status: r.status, body: parsed }
  } catch (e) {
    return { error: (e as Error).message }
  }
}

const oauthError = (b: Record<string, unknown>) => String(b.error_description ?? b.error ?? '').slice(0, 300)

/** Dynamic client registration (RFC 7591): a public client for this redirect. */
export async function registerClient(redirectUri: string, fetchFn: FetchLike = fetch): Promise<Res<string>> {
  const r = await postJson(fetchFn, PPLX_OAUTH.register, {
    client_name: 'bloomwinnow',
    client_uri: 'https://your-project-id.web.app',
    redirect_uris: [redirectUri],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    scope: PPLX_OAUTH.scope,
  })
  if ('error' in r) return { ok: false, message: `could not reach Perplexity: ${r.error}` }
  const id = r.body.client_id
  if (r.status >= 300 || typeof id !== 'string') return { ok: false, status: r.status, message: `Perplexity refused the registration (${r.status}${oauthError(r.body) ? `: ${oauthError(r.body)}` : ''})` }
  return { ok: true, value: id }
}

const tokensFrom = (clientId: string, b: Record<string, unknown>, now: number, prev?: ComputerTokens): ComputerTokens | undefined => {
  if (typeof b.access_token !== 'string' || !b.access_token) return undefined
  const refresh = typeof b.refresh_token === 'string' ? b.refresh_token : prev?.refresh_token
  return {
    client_id: clientId,
    access_token: b.access_token,
    ...(refresh ? { refresh_token: refresh } : {}),
    ...(typeof b.expires_in === 'number' ? { expires_at: now + b.expires_in * 1000 } : {}),
  }
}

/** Authorization code + PKCE verifier → tokens. A bad or expired code answers 400. */
export async function exchangeComputerCode(
  o: { code: string; codeVerifier: string; clientId: string; redirectUri: string },
  fetchFn: FetchLike = fetch,
  now = Date.now(),
): Promise<Res<ComputerTokens>> {
  const r = await postJson(
    fetchFn,
    PPLX_OAUTH.token,
    { grant_type: 'authorization_code', code: o.code, code_verifier: o.codeVerifier, client_id: o.clientId, redirect_uri: o.redirectUri, resource: PPLX_OAUTH.resource },
    true,
  )
  if ('error' in r) return { ok: false, message: `could not reach Perplexity: ${r.error}` }
  const t = r.status < 300 ? tokensFrom(o.clientId, r.body, now) : undefined
  if (!t) return { ok: false, status: r.status, message: `Perplexity refused the connect code (${r.status}${oauthError(r.body) ? `: ${oauthError(r.body)}` : ''}); connect again` }
  return { ok: true, value: t }
}

/** Refresh when the access token expires within this margin. */
export const REFRESH_MARGIN_MS = 5 * 60_000

/**
 * The stored secret ready for a call: its access token, and the new stored value when it
 * had to be refreshed (the caller persists it). A token with no expiry is used as is.
 */
export async function prepareComputerToken(
  stored: string,
  fetchFn: FetchLike = fetch,
  now = Date.now(),
): Promise<Res<{ access: string; updated?: string }>> {
  let t: ComputerTokens
  try {
    t = JSON.parse(stored) as ComputerTokens
  } catch {
    return { ok: false, message: 'the Perplexity Computer sign-in is unreadable; connect again' }
  }
  if (!t?.access_token || !t.client_id) return { ok: false, message: 'the Perplexity Computer sign-in is incomplete; connect again' }
  if (t.expires_at === undefined || t.expires_at - now > REFRESH_MARGIN_MS) return { ok: true, value: { access: t.access_token } }
  if (!t.refresh_token) return { ok: false, message: 'the Perplexity Computer sign-in expired; connect again' }
  const r = await postJson(fetchFn, PPLX_OAUTH.token, { grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: t.client_id, resource: PPLX_OAUTH.resource }, true)
  if ('error' in r) return { ok: false, message: `could not reach Perplexity to refresh the sign-in: ${r.error}` }
  const next = r.status < 300 ? tokensFrom(t.client_id, r.body, now, t) : undefined
  if (!next) return { ok: false, status: r.status, message: `Perplexity refused to refresh the sign-in (${r.status}); connect again` }
  return { ok: true, value: { access: next.access_token, updated: JSON.stringify(next) } }
}

// ---------------------------------------------------------------- MCP over HTTP

type Json = Record<string, unknown> & { [k: string]: any } // eslint-disable-line @typescript-eslint/no-explicit-any

/** A minimal MCP client for one seat call: initialize, then JSON-RPC requests on the same session. */
export class McpSession {
  private id = 0
  private session?: string
  constructor(
    private token: string,
    private fetchFn: FetchLike,
    private signal: AbortSignal,
  ) {}

  private async send(method: string, params: unknown, notify = false): Promise<{ status: number; result?: Json; error?: string }> {
    const body = notify ? { jsonrpc: '2.0', method, ...(params ? { params } : {}) } : { jsonrpc: '2.0', id: ++this.id, method, params }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2025-06-18',
      ...(this.session ? { 'Mcp-Session-Id': this.session } : {}),
    }
    let r: Response
    try {
      r = await this.fetchFn(PPLX_MCP, { method: 'POST', headers, body: JSON.stringify(body), signal: this.signal })
    } catch (e) {
      return { status: 0, error: this.signal.aborted ? 'aborted' : `network: ${(e as Error).message}` }
    }
    const sid = r.headers.get('mcp-session-id')
    if (sid) this.session = sid
    if (notify) return { status: r.status }
    const text = await r.text().catch(() => '')
    if (!r.ok) return { status: r.status, error: `${r.status}${text ? `: ${text.slice(0, 300)}` : ''}` }
    // The reply is JSON, or an SSE stream carrying it (progress notifications may come first).
    let msg: Json | undefined
    if ((r.headers.get('content-type') ?? '').includes('text/event-stream')) {
      const split = new SseSplitter()
      const take = (_e: string, data: string) => {
        try {
          const m = JSON.parse(data) as Json
          if (m.id === body.id) msg = m
        } catch {
          /* skip */
        }
      }
      split.push(text, take)
      split.end(take)
    } else {
      try {
        msg = JSON.parse(text) as Json
      } catch {
        /* below */
      }
    }
    if (!msg) return { status: r.status, error: 'no JSON-RPC reply' }
    if (msg.error) return { status: r.status, error: String(msg.error.message ?? JSON.stringify(msg.error)) }
    return { status: r.status, result: msg.result as Json }
  }

  async initialize() {
    const r = await this.send('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'bloomwinnow', version: '1' } })
    if (!r.error) await this.send('notifications/initialized', undefined, true)
    return r
  }

  /** tools/call; the tool's JSON payload (structuredContent, else the first text block). */
  async tool(name: string, args: Record<string, unknown>): Promise<{ status: number; payload?: Json; isError?: boolean; error?: string }> {
    const r = await this.send('tools/call', { name, arguments: args })
    if (r.error || !r.result) return { status: r.status, error: r.error ?? 'empty tool result' }
    return { status: r.status, payload: computerPayload(r.result), isError: !!r.result.isError }
  }
}

/** A Computer tool result's JSON: structuredContent, else the first text content block parsed. */
export function computerPayload(result: Json): Json {
  if (result.structuredContent && typeof result.structuredContent === 'object') return result.structuredContent as Json
  const first = (result.content ?? []).find((c: Json) => c?.type === 'text')
  try {
    return JSON.parse(first?.text ?? '{}') as Json
  } catch {
    return { text: first?.text ?? '' }
  }
}

/** Events that end a seat call. Interactive ones need a person: the seat cancels and stops. */
const FINAL = new Set(['complete', 'error', 'cancelled', 'insufficient_credits', 'access_denied'])
const INTERACTIVE = new Set(['ask_user_question', 'confirm_action', 'auth_required', 'interaction_required', 'two_factor_required'])

/** Fixed-list ids `perplexity/computer-<mode>`; mode light | standard | high | ultra. */
export const computerMode = (model: string) => model.slice(model.indexOf('/') + 1).replace(/^computer-/, '')

export function computerArgs(model: string, messages: ChatMessage[]) {
  const { system, input } = splitPrompt(messages)
  // The tool takes one message; instructions lead it.
  return { message: system ? `${system}\n\n${input}` : input, mode: computerMode(model) }
}

/** One payload to trace items; returns its text when it carries the answer. */
export function computerPayloadTrace(log: TraceLog, p: Json): string | undefined {
  const event = String(p.event ?? '')
  const status = p.task_status ? ` (${p.task_status})` : ''
  if (event && event !== 'complete') log.add('status', `${event}${status}${p.error_code ? `: ${p.error_code}` : ''}`)
  const sources: Json[] = Array.isArray(p.sources) ? p.sources : []
  if (sources.length) log.add('output', sources.map((s) => (typeof s === 'string' ? s : `${s?.title ?? ''} ${s?.url ?? ''}`.trim())).join('\n'), 'sources')
  if (event === 'complete' && typeof p.text === 'string' && p.text) {
    log.add('message', p.text)
    return p.text
  }
  return undefined
}

export async function runComputer(req: AgentRequest, env: AgentEnv): Promise<ResponsesResult> {
  const log = new TraceLog(env.now, req.onTrace)
  const fail = (error: string, extra: Partial<ResponsesResult> = {}): ResponsesResult => ({ ok: false, text: '', error, tries: 1, trace: log.items, loops: log.loops, toolCalls: log.toolCalls, ...extra })
  const mcp = new McpSession(req.key, env.fetch, req.signal)
  const init = await mcp.initialize()
  if (init.error) return fail(`initialize ${init.error}`, { status: init.status })
  req.onOpen?.()
  log.add('call', JSON.stringify(computerArgs(req.model, req.messages)), 'call_perplexity_computer')
  let r = await mcp.tool('call_perplexity_computer', computerArgs(req.model, req.messages))
  let thread: string | undefined
  for (;;) {
    if (r.error) return fail(r.error === 'aborted' ? 'aborted' : `tool ${r.error}`, r.error === 'aborted' ? { aborted: true } : { status: r.status })
    const p = r.payload ?? {}
    if (typeof p.thread_id === 'string') thread = p.thread_id
    const text = computerPayloadTrace(log, p)
    const event = String(p.event ?? '')
    if (text) {
      req.onDelta?.(text)
      return { ok: true, text, tries: 1, trace: log.items, loops: log.loops, toolCalls: log.toolCalls }
    }
    if (INTERACTIVE.has(event) || p.interactive === true) {
      if (thread) await mcp.tool('cancel_task', { thread_id: thread })
      return fail(`Perplexity Computer stopped for ${event || 'input'}, which a council seat cannot give`)
    }
    if (FINAL.has(event)) return fail(`Perplexity Computer ${event}${p.error_code ? `: ${p.error_code}` : ''}${typeof p.text === 'string' && p.text ? `: ${p.text.slice(0, 300)}` : ''}`)
    if (!thread) return fail(`Perplexity Computer returned ${event || 'no event'} without a thread`)
    // timeout, sleep, waiting or still working: Computer keeps going; poll the thread.
    await env.sleep(env.pollMs ?? 10_000, req.signal)
    if (req.signal.aborted) {
      // The turn's signal is spent: cancel on a fresh session of its own.
      const stop = new McpSession(req.key, env.fetch, AbortSignal.timeout(15_000))
      if (!(await stop.initialize()).error) await stop.tool('cancel_task', { thread_id: thread })
      return fail('aborted', { aborted: true })
    }
    r = await mcp.tool('read_thread', { thread_id: thread })
  }
}
