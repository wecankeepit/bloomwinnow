/**
 * The runner's model proxy (run contract §11.1). It listens on 127.0.0.1 only and holds the
 * provider key. A CLI is given a per-run dummy key (its "run token") and the local base URL;
 * the proxy looks the token up, applies the spend guard, swaps in the real key, forwards to
 * OpenRouter and counts calls and tokens for that run.
 *
 *   POST /v1/chat/completions   OpenAI chat completions
 *   POST /v1/responses          OpenAI Responses
 *   POST /v1/messages           Anthropic messages
 *   GET  /v1/models             the run's one model (some CLIs list models at start)
 *
 * The same paths are accepted with an /api prefix and without /v1.
 *
 * Spend guard, on bloomwinnow's system key: every model id in the body (`model` and any
 * OpenRouter `models` fallback list) must be an OpenRouter `:free` id, or the call is
 * refused with 403. Paid extras that free models would still bill (the `web` plugin,
 * `web_search_options`, server-side tools such as web_search) are stripped, and the run
 * gets a status line saying so.
 *
 * Free fallback: free models share upstream pools and are often rate-limited. A call that
 * gets a 429, a 5xx or "model not found" moves at once to the next free, tool-capable model
 * from `fallbacks()` (at most 3), with a status line per switch; a model that answers in
 * place of the asked one is used for the rest of the run. Every model tried is :free.
 *
 * A run on the user's own key (run contract §12.4; RUNNER_USER_KEYS=1): the run carries the
 * user's key and a provider from the registry (providers.mjs). Its calls go to that
 * provider's endpoint for the wire the CLI speaks, with that key: no free-only guard, no
 * stripping, no fallback to another model or host, no answer timeout (paid reasoning may
 * think long). The CLI may only use the model the user chose: another model id is sent as
 * the chosen one. The key lives in the run's memory here: never in a status line, a log, a
 * file or the CLI's environment, and error bodies are scrubbed of it before they go back.
 */
import http from 'node:http'
import { authHeaders, endpointUrl } from './providers.mjs'
import { withImages } from './lib.mjs'

export function redact(text, key) {
  let out = String(text ?? '')
  if (key && key.length >= 8) out = out.split(key).join('[key]')
  return out
    .replace(/((?:api[ _-]?key|token|credential)s?(?: provided)?\s*[:=]?\s*)["']?[A-Za-z0-9_\-*…]{6,}["']?/gi, '$1[key]')
    .replace(/\b(sk|xai|gsk|fw|pk|key)[-_][A-Za-z0-9_\-*…]{8,}/g, '[key]')
    .replace(/\bAIza[0-9A-Za-z_\-]{20,}/g, '[key]')
}

export const UPSTREAM = process.env.RUNNER_UPSTREAM || 'https://openrouter.ai/api/v1'

/** An OpenRouter free model id: vendor/name:free, nothing after the suffix. */
const FREE_RE = /^[a-z0-9][\w.-]*\/[\w.-]+(?::[\w.-]+)*:free$/i
export const isFreeModel = (id) => typeof id === 'string' && FREE_RE.test(id) && !/:online(?::|$)/i.test(id)

/**
 * The guard. Returns { ok: true, body, stripped[] } with paid extras removed, or
 * { ok: false, status: 403, error } when a model is not free.
 */
export function guard(api, body, { system = true } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, status: 400, error: 'the body is not a JSON object' }
  if (!system) return { ok: true, body, stripped: [] }
  const ids = [body.model, ...(Array.isArray(body.models) ? body.models : [])]
  if (body.model === undefined || body.model === null || body.model === '')
    return { ok: false, status: 403, error: 'no model given: on the bloomwinnow key every call must name a :free model' }
  for (const id of ids)
    if (!isFreeModel(id)) return { ok: false, status: 403, error: `model ${JSON.stringify(id)} is not a :free model; the bloomwinnow key runs free models only` }
  const out = { ...body }
  const stripped = []
  if ('plugins' in out) {
    delete out.plugins
    stripped.push('plugins')
  }
  if ('web_search_options' in out) {
    delete out.web_search_options
    stripped.push('web_search_options')
  }
  if (Array.isArray(out.tools)) {
    // Client tools pass; server-side tools (billed by OpenRouter or the vendor) do not.
    const client = (t) => {
      if (!t || typeof t !== 'object') return false
      if (api === 'messages') return t.type === undefined || t.type === 'custom'
      return t.type === 'function'
    }
    const keep = out.tools.filter(client)
    for (const t of out.tools) if (!client(t)) stripped.push(`tool ${t?.type ?? '?'}`)
    out.tools = keep
    if (!keep.length) {
      delete out.tools
      if (out.tool_choice !== undefined) delete out.tool_choice
    }
  }
  return { ok: true, body: out, stripped }
}

/** Which API a path is, or null. */
export function apiOf(method, path) {
  // Google's native Gemini API (gemini-cli): /v1beta/models[/<model>:<method>].
  if (/^\/v1(beta)?\/models(\/|$|\?)/.test(path) && /^\/v1(beta)?\/models\/[^/?]+:\w+/.test(path)) return method === 'POST' ? 'gemini' : null
  if (/^\/v1beta\/models\/?(\?|$)/.test(path)) return method === 'GET' ? 'gemini-models' : null
  const p = path.split('?')[0].replace(/\/+$/, '').replace(/^\/api/, '').replace(/^\/v1/, '')
  if (method === 'GET' && p === '/models') return 'models'
  if (method !== 'POST') return null
  if (p === '/chat/completions') return 'chat'
  if (p === '/responses') return 'responses'
  if (p === '/messages') return 'messages'
  return null
}

/** The run token a CLI presents: Bearer, x-api-key, or api-key. */
export function tokenOf(headers, url = '') {
  const auth = headers['authorization']
  if (typeof auth === 'string' && /^bearer\s+/i.test(auth)) return auth.replace(/^bearer\s+/i, '').trim()
  for (const h of ['x-api-key', 'api-key', 'x-goog-api-key']) if (typeof headers[h] === 'string') return headers[h].trim()
  // Gemini clients may send the key as ?key=.
  const q = url.indexOf('?')
  return q >= 0 ? (new URLSearchParams(url.slice(q + 1)).get('key') ?? '').trim() : ''
}

/**
 * The Gemini path with the run's model in place of whatever the CLI asked for, and the
 * query without any `key` (the user's key goes in x-goog-api-key).
 */
export function geminiPath(url, model) {
  const [path, query = ''] = url.split('?')
  const m = model.replace(/^models\//, '')
  const pinned = path.replace(/^(\/v1(?:beta)?\/models\/)[^/:]+(:\w+)/, (_, pre, method) => `${pre}${m}${method}`)
  const q = new URLSearchParams(query)
  q.delete('key')
  const rest = q.toString()
  return { path: pinned, query: rest ? `?${rest}` : '', asked: /^\/v1(?:beta)?\/models\/([^/:]+):/.exec(path)?.[1] }
}

/**
 * Pulls token counts out of one parsed JSON object from any of the three APIs, streamed or
 * not. Returns { input, output } with what this object says, or null.
 */
export function usageOf(o) {
  if (!o || typeof o !== 'object') return null
  // Gemini: usageMetadata { promptTokenCount, candidatesTokenCount }, per chunk or in an array.
  const gm = o.usageMetadata ?? (Array.isArray(o) ? o.findLast?.((x) => x?.usageMetadata)?.usageMetadata : undefined)
  if (gm && typeof gm === 'object') return { input: gm.promptTokenCount, output: (gm.candidatesTokenCount ?? 0) + (gm.thoughtsTokenCount ?? 0) || undefined }
  const u = o.usage ?? o.response?.usage ?? o.message?.usage
  if (!u || typeof u !== 'object') return null
  const input = u.prompt_tokens ?? u.input_tokens
  const output = u.completion_tokens ?? u.output_tokens
  if (typeof input !== 'number' && typeof output !== 'number') return null
  return { input: typeof input === 'number' ? input : undefined, output: typeof output === 'number' ? output : undefined }
}

/** Feeds a response body (SSE or JSON) chunk by chunk; keeps the largest counts seen. */
export class UsageScanner {
  input = 0
  output = 0
  buf = ''
  sse = false
  constructor(contentType = '') {
    this.sse = /event-stream/.test(contentType)
  }
  push(chunk) {
    this.buf += chunk
    if (!this.sse) return
    let nl
    while ((nl = this.buf.indexOf('\n')) !== -1) {
      const line = this.buf.slice(0, nl).trim()
      this.buf = this.buf.slice(nl + 1)
      if (line.startsWith('data:')) this.take(line.slice(5).trim())
    }
  }
  end() {
    if (this.sse) this.push('\n')
    else this.take(this.buf)
    this.buf = ''
    return { input: this.input, output: this.output }
  }
  take(text) {
    if (!text || text === '[DONE]') return
    try {
      const u = usageOf(JSON.parse(text))
      if (u?.input !== undefined) this.input = Math.max(this.input, u.input)
      if (u?.output !== undefined) this.output = Math.max(this.output, u.output)
    } catch {
      /* not JSON */
    }
  }
}

/** Upstream answers that move a call to the next free model. */
const SWITCH_STATUS = new Set([404, 408, 429, 500, 502, 503, 504, 529])
const RETRY_WAIT_MS = [3000, 8000]
/** Fallback models tried after the one asked for, at most. */
export const MAX_FALLBACKS = 3
/** Attempts per call, at most (models × their sources). */
export const MAX_ATTEMPTS = 6
/** After the answer starts: a stream silent this long is ended. */
export const IDLE_MS = 90_000
/**
 * Before the answer: no response headers by firstByteMs, or no answer (text or a tool
 * call) by firstTextMs while the model keeps reasoning, moves the call on. The run's own
 * firstTextMs (per pipeline step, server.mjs) wins over the default. Same idea as the
 * Functions' oaistream firstTextMs (Cloudflare qwen3.8-27b reasoned 120 s with no text).
 */
export const TIMEOUTS = { firstByteMs: 60_000, firstTextMs: 90_000 }

/**
 * Hosts besides OpenRouter that the proxy can send chat calls to (sources.ts in the
 * Functions has the same hosts for the @free cascade). Enabled per deploy with
 * RUNNER_HOSTS and a key; only hosts that neither train on prompts nor share a daily
 * budget with the chat cascade are offered for agent runs (docs/run-contract.md §11.4).
 */
export const HOST_DEFS = {
  'z.ai': {
    // Z.ai international (Singapore). Free Flash models allow about one concurrent call
    // per model (error 1302 beyond it), so calls are held to one per model.
    base: 'https://api.z.ai/api/paas/v4',
    concurrency: 1,
    shape: (body) => {
      const out = { ...body }
      for (const k of ['models', 'provider', 'transforms', 'route', 'usage', 'plugins', 'reasoning', 'stream_options', 'web_search_options', 'parallel_tool_calls'])
        delete out[k]
      return out
    },
  },
}

/**
 * The attempts for one call, in order: the model that last worked in this run (with its
 * host) and the one asked, then 2 OpenRouter fallbacks, then the extra hosts' models (a
 * separate pool, so they come early), then the remaining OpenRouter fallbacks; at most
 * MAX_ATTEMPTS. Extra hosts serve chat calls only; a non-:free id never goes to OpenRouter
 * on the system key. Without switching (a user key or an explicit `models` list) only the
 * asked model on OpenRouter.
 */
export function planAttempts({ asked, sticky, fallbacks = [], sources = {}, hosts = {}, api = 'chat', canSwitch = true, userKey = false }) {
  if (!canSwitch) return [{ host: 'openrouter.com', id: asked, model: asked }]
  const onOpenRouter = (m) => (isFreeModel(m) || userKey ? [{ host: 'openrouter.com', id: m, model: m }] : [])
  const onHosts = (m) => (api === 'chat' ? (sources[m] ?? []).filter((s) => hosts[s.host]).map((s) => ({ host: s.host, id: s.id, model: m })) : [])
  const first = []
  if (sticky) first.push(...[...onOpenRouter(sticky.model), ...onHosts(sticky.model)].filter((a) => a.host === sticky.host))
  first.push(...onOpenRouter(asked), ...onHosts(asked))
  const rest = fallbacks.filter((m) => m !== asked)
  const orAlts = rest.flatMap(onOpenRouter)
  const hostAlts = rest.flatMap(onHosts)
  const all = [...first, ...orAlts.slice(0, 2), ...hostAlts, ...orAlts.slice(2)]
  const seen = new Set()
  return all.filter((a) => !seen.has(`${a.host} ${a.id}`) && seen.add(`${a.host} ${a.id}`)).slice(0, MAX_ATTEMPTS)
}

/** "model" on OpenRouter, "model on host" elsewhere. */
export const attemptLabel = (a) => (a.host === 'openrouter.com' ? a.model : `${a.model} on ${a.host}`)

/** An error body's message, for status lines. */
export function errorMessage(text) {
  let msg = String(text ?? '').slice(0, 300)
  try {
    const j = JSON.parse(text)
    msg = j.error?.metadata?.raw || j.error?.message || (typeof j.error === 'string' ? j.error : '') || j.message || msg
  } catch {
    /* raw */
  }
  return String(msg).slice(0, 300)
}

/**
 * Watches a response for the start of an answer: answer text or a tool call, not
 * reasoning. True once one shows, or once the stream carries an error or its end.
 */
export class AnswerWatch {
  reasoning = 0
  buf = ''
  /** The reply ended (finish, [DONE], completed) before any text or tool call: an empty answer. */
  empty = false
  constructor(api, sse) {
    this.api = api
    this.sse = sse
    this.decoder = new TextDecoder()
  }
  push(chunk) {
    this.buf += typeof chunk === 'string' ? chunk : this.decoder.decode(chunk, { stream: true })
    if (!this.sse) return false // a JSON body is whole when it ends
    let nl
    while ((nl = this.buf.indexOf('\n')) !== -1) {
      const line = this.buf.slice(0, nl).trim()
      this.buf = this.buf.slice(nl + 1)
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (data === '[DONE]') return (this.empty = true)
      let o
      try {
        o = JSON.parse(data)
      } catch {
        continue
      }
      if (this.answers(o)) return true
    }
    return false
  }
  answers(o) {
    if (o.error) return true
    if (this.api === 'chat') {
      for (const c of o.choices ?? []) {
        const d = c.delta ?? c.message ?? {}
        if ((typeof d.content === 'string' && d.content.length) || (Array.isArray(d.tool_calls) && d.tool_calls.length)) return true
        if (d.reasoning || d.reasoning_content || d.reasoning_details) this.reasoning++
        if (c.finish_reason) return (this.empty = true)
      }
      return false
    }
    if (this.api === 'responses') {
      const t = o.type ?? ''
      if (t === 'response.output_text.delta' || t === 'response.function_call_arguments.delta' || t === 'response.failed') return true
      if (t === 'response.output_item.added' && (o.item?.type === 'function_call' || o.item?.type === 'custom_tool_call')) return true
      if (t.startsWith('response.reasoning')) this.reasoning++
      if (t === 'response.completed' || t === 'response.incomplete') return (this.empty = true)
      return false
    }
    // Anthropic messages
    const t = o.type ?? ''
    if (t === 'content_block_start' && (o.content_block?.type === 'text' || o.content_block?.type === 'tool_use')) return true
    if (t === 'content_block_delta' && (o.delta?.type === 'text_delta' || o.delta?.type === 'input_json_delta')) return true
    if (t === 'content_block_delta' && o.delta?.type === 'thinking_delta') this.reasoning++
    if (t === 'message_delta' || t === 'message_stop') return (this.empty = true)
    return false
  }

  /**
   * At the end of the body: true when the reply held no text and no tool call (a JSON body
   * is read whole here; a stream that ended before any answer counts as empty).
   */
  endedEmpty() {
    if (this.sse) return true
    let o
    try {
      o = JSON.parse(this.buf)
    } catch {
      return false // not JSON: passed on as it came
    }
    if (o.error) return false
    if (this.api === 'chat') return !(o.choices ?? []).some((c) => (typeof c.message?.content === 'string' && c.message.content.trim()) || c.message?.tool_calls?.length)
    if (this.api === 'responses') return !(o.output ?? []).some((i) => i.type === 'function_call' || i.type === 'custom_tool_call' || (i.content ?? []).some((c) => typeof c.text === 'string' && c.text.trim()))
    return !(o.content ?? []).some((c) => c.type === 'tool_use' || (c.type === 'text' && c.text?.trim()))
  }
}

/** Why a free attempt that answered with nothing moves on (the run's fallback, not an empty success). */
export const emptyWhy = (watch) => `ended its reply with no text or tool call${watch.reasoning ? ` (after ${watch.reasoning} reasoning chunks)` : ''}`

/** reader.read() with a time limit; rejects with Error(label) when it passes. */
export function readWithin(reader, ms, signal, label = 'idle') {
  return new Promise((resolve, reject) => {
    // No limit (Infinity): no timer (setTimeout would clamp a huge delay to 1 ms).
    const t = Number.isFinite(ms) ? setTimeout(() => reject(new Error(label)), Math.max(0, ms)) : undefined
    const onAbort = () => {
      clearTimeout(t)
      reject(new Error('aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    reader.read().then(
      (r) => {
        clearTimeout(t)
        signal?.removeEventListener('abort', onAbort)
        resolve(r)
      },
      (e) => {
        clearTimeout(t)
        signal?.removeEventListener('abort', onAbort)
        reject(e)
      },
    )
  })
}

const emptyReader = () => ({ read: async () => ({ done: true }), cancel: async () => {} })

/** Why an upstream answer should move to another model, or '' when it should not. */
export function switchReason(status, text = '') {
  if (status === 429) return /upstream_provider_shared_pool|rate-limited upstream/i.test(text) ? 'rate-limited upstream (shared free pool, 429)' : 'rate-limited (429)'
  if (status === 404) return 'not available (404)'
  if (status === 400) return /not a valid model|no endpoints found|model .*not (found|available)|is not available/i.test(text) ? 'not available (400)' : ''
  if (SWITCH_STATUS.has(status)) return `failed upstream (HTTP ${status})`
  return ''
}

/**
 * Creates the proxy. `runs` maps run token → run state:
 *   { model, userKey?, calls, input, output, onStatus(text), onModel(id, host)?, sticky?,
 *     firstTextMs? }
 * `fallbacks()` gives free, tool-capable catalog models to switch to, best first;
 * `sources()` maps a catalog model to its extra free sources [{ host, id }]; `hostKeys`
 * enables hosts in HOST_DEFS.
 * Returns { server, listen(): Promise<port> }.
 */
export function createProxy({
  runs,
  systemKey,
  userKeys = false,
  upstream = UPSTREAM,
  fetchImpl = fetch,
  retryWaits = RETRY_WAIT_MS,
  fallbacks = () => [],
  sources = () => ({}),
  hostKeys = {},
  timeouts = TIMEOUTS,
}) {
  /** Enabled extra hosts: a definition and a key. */
  const hosts = { 'openrouter.com': { key: systemKey } }
  for (const [h, def] of Object.entries(HOST_DEFS)) if (hostKeys[h]) hosts[h] = { ...def, key: hostKeys[h] }
  const inFlight = new Set()
  const server = http.createServer(async (req, res) => {
    const send = (status, obj) => {
      if (res.headersSent) return res.end()
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(obj))
    }
    const api = apiOf(req.method, req.url)
    if (!api) return send(404, { error: { message: `the runner proxy has no ${req.method} ${req.url}` } })
    const run = runs.get(tokenOf(req.headers, req.url))
    if (!run) return send(401, { error: { message: 'unknown run token' } })
    if (api === 'models') return send(200, { object: 'list', data: [{ id: run.model, object: 'model', owned_by: 'openrouter' }] })
    if (api === 'gemini-models') return send(200, { models: [{ name: `models/${run.model.replace(/^models\//, '')}`, supportedGenerationMethods: ['generateContent', 'streamGenerateContent', 'countTokens'] }] })
    if (api === 'gemini') return gemini(req, res, run, send)

    let raw = ''
    for await (const c of req) raw += c
    let body
    try {
      body = JSON.parse(raw)
    } catch {
      return send(400, { error: { message: 'the body is not JSON' } })
    }
    const userKey = userKeys && run.userKey ? run.userKey : ''
    // A run on the user's key: the provider and model the user chose, nothing else.
    const provider = userKey ? run.provider : undefined
    if (userKey && !provider) return send(400, { error: { message: 'a user-key run needs a provider' } })
    if (provider && !provider.wires.includes(api))
      return send(400, api === 'messages' ? { type: 'error', error: { type: 'invalid_request_error', message: `${provider.name} does not serve the ${api} API` } } : { error: { message: `${provider.name} does not serve the ${api} API` } })
    if (provider && body && typeof body === 'object' && !Array.isArray(body) && body.model !== run.model) {
      run.pinnedSeen ??= new Set()
      if (!run.pinnedSeen.has(String(body.model))) {
        run.pinnedSeen.add(String(body.model))
        run.onStatus?.(`model call ${run.calls + 1}: ${body.model ? JSON.stringify(body.model) : 'no model'} asked, sent as ${run.model}: a run on your key uses only the model you chose`)
      }
      body = { ...body, model: run.model }
    }
    const g = guard(api, body, { system: !userKey })
    const n = ++run.calls
    if (!g.ok) {
      run.refused = (run.refused ?? 0) + 1
      run.onStatus?.(`model call ${n} refused (${g.status}): ${g.error}`)
      return send(g.status, api === 'messages' ? { type: 'error', error: { type: 'permission_error', message: g.error } } : { error: { message: g.error, code: g.status } })
    }
    // Said once per run per kind: CLIs send the same tool list on every call.
    run.strippedSeen ??= new Set()
    const fresh = g.stripped.filter((s) => !run.strippedSeen.has(s))
    for (const s of fresh) run.strippedSeen.add(s)
    if (fresh.length) run.onStatus?.(`model call ${n}: removed paid extras (${fresh.join(', ')})`)

    const t0 = Date.now()
    const ac = new AbortController()
    res.on('close', () => {
      if (!res.writableFinished) ac.abort()
    })

    // Attempts, in order: each model of [the one that last worked in this run (when the CLI
    // asks for the run's model), the one asked for, the free fallbacks], on each of its
    // free sources: OpenRouter for :free ids, then the enabled extra hosts (chat API only).
    // A shared-pool 429, a 5xx, a missing model, no response, or reasoning with no answer
    // moves to the next attempt at once; when all have failed, the first is retried after a
    // wait. Never with a user key or an explicit `models` list.
    const asked = g.body.model
    const canSwitch = !userKey && !Array.isArray(g.body.models)
    const chain = provider
      ? [{ host: provider.host, id: run.model, model: run.model, provider }]
      : planAttempts({
      asked,
      sticky: run.sticky && asked === run.model ? run.sticky : undefined,
      fallbacks: fallbacks(),
      sources: sources(),
      hosts: Object.fromEntries(Object.keys(hosts).filter((h) => h !== 'openrouter.com').map((h) => [h, true])),
      api,
      canSwitch,
      userKey: !!userKey,
    })
    if (!chain.length) return send(403, { error: { message: `no free source for ${asked}` } })
    const label = attemptLabel

    let got // { a, up, reader, buffered[], decoder } once an attempt is answering
    let failed // { status, type, text, why, after } of the last failure, already read
    let a = chain[0]
    for (let i = 0, waits = 0; ; ) {
      a = chain[i]
      failed = undefined
      const headers = a.provider ? providerHeaders(a.provider, api, req, userKey, run) : hostHeaders(a.host, req, userKey)
      const r = await tryAttempt({ a, api, g, headers, signal: ac.signal, run })
      if (ac.signal.aborted) return
      if (r.ok) {
        got = { a, ...r }
        break
      }
      failed = r.failed
      if (!failed.why) break // a plain 400 goes back as it came
      if (i + 1 < chain.length) {
        run.onStatus?.(`model call ${n}: ${label(a)} ${failed.why}; using ${label(chain[i + 1])}`)
        i++
        continue
      }
      if (waits >= retryWaits.length) {
        run.onStatus?.(`model call ${n}: ${label(a)} ${failed.why}; ${provider ? 'gave up' : 'no free model left to try'}`)
        break
      }
      const wait = failed.after > 0 ? Math.min(failed.after * 1000, 30_000) : retryWaits[waits]
      run.onStatus?.(`model call ${n}: ${label(a)} ${failed.why}${chain.length > 1 ? ' (every free fallback too)' : ''}; retrying ${label(chain[0])} in ${Math.round(wait / 1000)} s`)
      waits++
      i = 0
      await new Promise((r) => setTimeout(r, wait))
      if (ac.signal.aborted) return
    }

    if (failed) {
      const text = redact(failed.text, userKey)
      res.writeHead(failed.status, { 'Content-Type': failed.type })
      res.end(text)
      const secs = ((Date.now() - t0) / 1000).toFixed(1)
      run.onStatus?.(`model call ${n} (${api}, ${label(a)}): HTTP ${failed.status} · ${secs} s · ${redact(errorMessage(text), userKey)}`)
      // The user's key refused: no retry can fix it, so the run ends now with the reason.
      if (provider && (failed.status === 401 || failed.status === 403)) run.onFatal?.(`your ${provider.name} key was refused (HTTP ${failed.status}): ${redact(errorMessage(text), userKey)}`)
      return
    }

    const isAsked = !!provider || (got.a.model === asked && got.a.host === 'openrouter.com')
    if (!isAsked && (run.sticky?.model !== got.a.model || run.sticky?.host !== got.a.host)) {
      run.sticky = { model: got.a.model, host: got.a.host }
      run.onModel?.(got.a.model, got.a.host)
      run.onStatus?.(`model call ${n}: ${label(got.a)} answered for ${asked}; the rest of this run uses it`)
    } else if (isAsked && run.sticky) {
      run.sticky = undefined
      run.onModel?.(asked, 'openrouter.com')
    }

    // Answer (or a non-switchable status) in hand: send what was held, then stream the rest.
    const up = got.up
    const type = up.headers.get('content-type') || 'application/json'
    res.writeHead(up.status, { 'Content-Type': type })
    const scan = new UsageScanner(type)
    const decoder = new TextDecoder()
    let errText = ''
    const pass = (chunk) => {
      res.write(chunk)
      const s = decoder.decode(chunk, { stream: true })
      scan.push(s)
      if (up.status >= 400 && errText.length < 600) errText += s
    }
    for (const c of got.buffered) pass(c)
    try {
      for (;;) {
        const { value, done } = await readWithin(got.reader, IDLE_MS, ac.signal)
        if (done) break
        pass(value)
      }
    } catch (e) {
      if (!ac.signal.aborted) run.onStatus?.(`model call ${n}: stream ${e.message === 'idle' ? `stalled for ${IDLE_MS / 1000} s; ended` : `broke: ${e.message}`}`)
      got.reader.cancel().catch(() => {})
    } finally {
      got.release?.()
    }
    res.end()
    const u = scan.end()
    run.input += u.input
    run.output += u.output
    const secs = ((Date.now() - t0) / 1000).toFixed(1)
    let line = `model call ${n} (${api}, ${label(got.a)}): HTTP ${up.status} · ${u.input} in / ${u.output} out · ${secs} s`
    if (up.status >= 400) line += ` · ${redact(errorMessage(errText), userKey)}`
    run.onStatus?.(line)
  })

  /**
   * Google's native Gemini API, passed through on a user's Google key only (gemini-cli,
   * §12.4): the run's model in the path, the key in x-goog-api-key, the body untouched,
   * tokens counted from usageMetadata, error bodies scrubbed. Never on bloomwinnow's keys.
   */
  async function gemini(req, res, run, send) {
    const key = userKeys && run.userKey ? run.userKey : ''
    const base = run.provider?.geminiBase
    if (!key || !base) return send(403, { error: { code: 403, message: "the Gemini API runs only on the user's own Google key", status: 'PERMISSION_DENIED' } })
    let raw = ''
    for await (const c of req) raw += c
    const n = ++run.calls
    if (run.images?.length) {
      try {
        const w = withImages('gemini', JSON.parse(raw), run.images)
        if (w.placed) raw = JSON.stringify(w.body)
      } catch {
        // not JSON: passed through as it came, and Google answers it
      }
    }
    const { path, query, asked } = geminiPath(req.url, run.model)
    if (asked && asked !== run.model.replace(/^models\//, '')) {
      run.pinnedSeen ??= new Set()
      if (!run.pinnedSeen.has(asked)) {
        run.pinnedSeen.add(asked)
        run.onStatus?.(`model call ${n}: "${asked}" asked, sent as ${run.model}: a run on your key uses only the model you chose`)
      }
    }
    const t0 = Date.now()
    const ac = new AbortController()
    res.on('close', () => {
      if (!res.writableFinished) ac.abort()
    })
    let up
    try {
      up = await fetchImpl(`${base}${path}${query}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body: raw, signal: ac.signal })
    } catch (e) {
      if (ac.signal.aborted) return
      run.onStatus?.(`model call ${n} (gemini, ${run.model}): network error (${redact(e.message, key)})`)
      return send(502, { error: { code: 502, message: 'runner proxy: network error', status: 'UNAVAILABLE' } })
    }
    const type = up.headers.get('content-type') || 'application/json'
    const scan = new UsageScanner(type)
    let line
    if (up.status >= 400) {
      const text = redact(await up.text().catch(() => ''), key)
      res.writeHead(up.status, { 'Content-Type': type })
      res.end(text)
      line = `HTTP ${up.status} · ${redact(errorMessage(text), key)}`
      if (up.status === 401 || up.status === 403) run.onFatal?.(`your ${run.provider.name} key was refused (HTTP ${up.status}): ${redact(errorMessage(text), key)}`)
    } else {
      res.writeHead(up.status, { 'Content-Type': type })
      const decoder = new TextDecoder()
      try {
        for await (const chunk of up.body ?? []) {
          res.write(chunk)
          scan.push(decoder.decode(chunk, { stream: true }))
        }
      } catch (e) {
        if (!ac.signal.aborted) run.onStatus?.(`model call ${n}: stream broke: ${redact(e.message, key)}`)
      }
      res.end()
      const u = scan.end()
      run.input += u.input
      run.output += u.output
      line = `HTTP ${up.status} · ${u.input} in / ${u.output} out`
    }
    run.onStatus?.(`model call ${n} (gemini, ${run.model} on ${run.provider.host}): ${line} · ${((Date.now() - t0) / 1000).toFixed(1)} s`)
  }

  /** Headers for a user-key call: the provider's auth form with the user's key, its extras. */
  function providerHeaders(p, api, req, key, run) {
    const h = { 'Content-Type': 'application/json', ...authHeaders(p, key, api, run.session) }
    if (api === 'messages' && req.headers['anthropic-version']) h['anthropic-version'] = req.headers['anthropic-version']
    if (req.headers['anthropic-beta']) h['anthropic-beta'] = req.headers['anthropic-beta']
    return h
  }

  /** Headers for one host: its key (the user's on OpenRouter when allowed), its quirks. */
  function hostHeaders(host, req, userKey) {
    const h = { 'Content-Type': 'application/json' }
    if (host === 'openrouter.com') {
      h.Authorization = `Bearer ${userKey || systemKey}`
      h['HTTP-Referer'] = 'https://bloomwinnow.com'
      h['X-Title'] = 'bloomwinnow runner'
      if (req.headers['anthropic-version'] || apiOf(req.method, req.url) === 'messages') h['anthropic-version'] = req.headers['anthropic-version'] || '2023-06-01'
      if (req.headers['anthropic-beta']) h['anthropic-beta'] = req.headers['anthropic-beta']
    } else h.Authorization = `Bearer ${hosts[host].key}`
    return h
  }

  /**
   * One attempt: send, then hold the response until it shows an answer (text or a tool
   * call) or a status that is not a reason to move on. Resolves { ok, up, reader,
   * buffered, release } or { ok: false, failed }.
   */
  async function tryAttempt({ a, api, g, headers, signal, run }) {
    const def = a.provider ? {} : hosts[a.host]
    const release = def.concurrency ? hold(a) : () => {}
    if (!release) return { ok: false, failed: { status: 429, type: 'application/json', text: '{"error":{"message":"busy"}}', why: 'busy (one call at a time on this host)' } }
    let body = a.provider || a.host === 'openrouter.com' ? (a.id === g.body.model ? g.body : { ...g.body, model: a.id }) : def.shape({ ...g.body, model: a.id })
    // §13.3: the input's images go only to the run's own model (checked for image input by
    // the caller); a fallback gets the marker lines, and the run's answering model says so.
    if (run.images?.length) {
      if (a.provider || a.model === run.model) {
        const w = withImages(api, body, run.images)
        body = w.body
        if (w.placed && !run.imagesSaid) {
          run.imagesSaid = true
          run.onStatus?.(`model call ${run.calls}: ${w.placed} image${w.placed === 1 ? '' : 's'} placed in the prompt`)
        }
      } else if (!run.imagesNotSaid?.has(a.model)) {
        ;(run.imagesNotSaid ??= new Set()).add(a.model)
        run.onStatus?.(`model call ${run.calls}: images not sent to ${attemptLabel(a)}, a fallback; it reads their lines`)
      }
    }
    const url = a.provider
      ? endpointUrl(a.provider, api)
      : a.host === 'openrouter.com'
        ? upstream + (api === 'chat' ? '/chat/completions' : `/${api}`)
        : `${def.base}/chat/completions`
    const ctl = new AbortController()
    const onAbort = () => ctl.abort()
    signal.addEventListener('abort', onAbort, { once: true })
    const done = (r) => {
      signal.removeEventListener('abort', onAbort)
      if (!r.ok) release()
      return r.ok ? { ...r, release } : r
    }
    let up
    const byteTimer = setTimeout(() => ctl.abort(new Error('no response')), timeouts.firstByteMs)
    try {
      up = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body), signal: ctl.signal })
    } catch (e) {
      clearTimeout(byteTimer)
      const why = ctl.signal.reason?.message === 'no response' && !signal.aborted ? `sent no response in ${timeouts.firstByteMs / 1000} s` : `network error (${e.message})`
      return done({ ok: false, failed: { status: 502, type: 'application/json', text: JSON.stringify({ error: { message: `runner proxy: ${why}` } }), why } })
    }
    clearTimeout(byteTimer)
    // Every error body is read here, so a key echoed in it is scrubbed before it goes on.
    if (up.status >= 400) {
      const text = await up.text().catch(() => '')
      const why = switchReason(up.status, text)
      return done({ ok: false, failed: { status: up.status, type: up.headers.get('content-type') || 'application/json', text, why, after: Number(up.headers.get('retry-after')) } })
    }
    const reader = up.body?.getReader()
    if (!reader || up.status !== 200) return done({ ok: true, up, reader: reader ?? emptyReader(), buffered: [] })
    // Hold chunks until an answer shows, or give up after firstTextMs.
    const sse = /event-stream/.test(up.headers.get('content-type') || '')
    const watch = new AnswerWatch(api, sse)
    const buffered = []
    // On the user's key there is no other model to move to: no answer timeout.
    const limit = a.provider ? Infinity : Date.now() + (run.firstTextMs ?? timeouts.firstTextMs)
    try {
      for (;;) {
        const left = limit - Date.now()
        if (left <= 0) throw new Error('no answer')
        const { value, done: end } = await readWithin(reader, left, signal, 'no answer')
        // Free attempts: a reply with no text and no tool call moves on like a failure (a free
        // model that returned nothing would otherwise end the CLI's run with no answer).
        // On the user's key it goes to the CLI as it came.
        if (end) return a.provider || !watch.endedEmpty() ? done({ ok: true, up, reader, buffered }) : done(emptyFail(watch))
        buffered.push(value)
        if (watch.push(value)) {
          if (watch.empty && !a.provider) {
            reader.cancel().catch(() => {})
            ctl.abort()
            return done(emptyFail(watch))
          }
          return done({ ok: true, up, reader, buffered })
        }
      }
    } catch (e) {
      reader.cancel().catch(() => {})
      ctl.abort()
      if (signal.aborted) return done({ ok: false, failed: { status: 499, type: 'application/json', text: '{}', why: 'aborted' } })
      const secs = Math.round((run.firstTextMs ?? timeouts.firstTextMs) / 1000)
      const why = e.message === 'no answer' ? `gave no answer in ${secs} s${watch.reasoning ? ` (still reasoning after ${watch.reasoning} chunks)` : ''}` : `stream broke (${e.message})`
      return done({ ok: false, failed: { status: 504, type: 'application/json', text: JSON.stringify({ error: { message: `runner proxy: ${why}` } }), why } })
    }
  }

  /** A free attempt that answered with nothing: a switchable failure (502). */
  function emptyFail(watch) {
    const why = emptyWhy(watch)
    return { ok: false, failed: { status: 502, type: 'application/json', text: JSON.stringify({ error: { message: `runner proxy: the model ${why}` } }), why } }
  }

  /** One call at a time per (host, model) where the host needs it; undefined when busy. */
  function hold(a) {
    const key = `${a.host} ${a.id}`
    if (inFlight.has(key)) return undefined
    inFlight.add(key)
    let freed = false
    return () => {
      if (!freed) inFlight.delete(key)
      freed = true
    }
  }

  return {
    server,
    listen: (port = 0) =>
      new Promise((resolve) => {
        server.listen(port, '127.0.0.1', () => resolve(server.address().port))
      }),
    close: () => new Promise((r) => server.close(r)),
  }
}
