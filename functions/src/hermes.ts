/**
 * Agent calls through bloomwinnow's private Cloud Run services: Hermes (run contract §8)
 * and the runner (§11), which speaks the same contract plus a `harness` field.
 *
 *   POST {HERMES_URL}/v1/responses   OpenAI Responses API, SSE
 *     Authorization: Bearer <HERMES_API_KEY>             Hermes's own bearer
 *     X-Serverless-Authorization: Bearer <ID token>      Cloud Run IAM
 *
 * Mirrors openrouter.ts's streamChat: never throws, retries 429/5xx before any output
 * item with the same backoff, and returns a ChatResult plus the agent's trace. There is no
 * timeout of its own: a cold start can hold the connection 30–90 s before the first byte,
 * and only the caller's AbortSignal ends a call.
 */
import { Timestamp } from 'firebase-admin/firestore'
import { GoogleAuth, type IdTokenClient } from 'google-auth-library'
import { BACKOFF_MS, retryable, sleep, type ChatParams, type ChatResult } from './openrouter.js'
import type { Stamp, TraceItem } from './run-types.js'
import type { WireMessage } from './outputs.js'

export const HERMES_URL = process.env.HERMES_URL || 'https://hermes-YOUR_PROJECT_NUMBER.us-central1.run.app'
export const HERMES_ENDPOINT = 'hermes:/v1/responses'
export const HERMES_HOST = 'bloomwinnow.com'
export const RUNNER_URL = process.env.RUNNER_URL || 'https://runner-YOUR_PROJECT_NUMBER.us-central1.run.app'
export const RUNNER_ENDPOINT = 'runner:/v1/responses'

/** Which service a Responses call goes to. */
export interface ResponsesTarget {
  /** Service base URL; also the Cloud Run ID token's audience. */
  url: string
  /** In messages: "Hermes", "runner". */
  name: string
  /** The runner's adapter id; absent for Hermes. */
  harness?: string
  /** Response header that names the run or session, noted at the top of the trace. */
  sessionHeader: string
}
export const HERMES_TARGET: ResponsesTarget = { url: HERMES_URL, name: 'Hermes', sessionHeader: 'x-hermes-session-id' }
export const runnerTarget = (harness: string): ResponsesTarget => ({ url: RUNNER_URL, name: 'runner', harness, sessionHeader: 'x-runner-run-id' })

/** One trace item's text is capped so a page dump cannot push the event past Firestore's 1 MiB. */
export const TRACE_TEXT_MAX = 16_000
/** And the whole trace: items past this keep their kind/name but lose their text. */
export const TRACE_TOTAL_MAX = 400_000

export interface ResponsesRequest {
  /** HERMES_API_KEY or RUNNER_API_KEY, matching the target. */
  key: string
  /** Default: Hermes. */
  target?: ResponsesTarget
  /** Runner only: the pipeline step and the wall-clock time (epoch ms) the run must end by. */
  run?: RunnerRun
  /**
   * Runner only, a seat on the user's own key (§12.4): the provider id and the key. The key
   * goes in X-Runner-User-Key and nowhere else (not the body, not request.raw).
   */
  provider?: string
  userKey?: string
  model: string
  messages: WireMessage[]
  /** Recorded on the event; Hermes does not honor temperature/max_tokens. */
  params: ChatParams
  signal: AbortSignal
  onOpen?: () => void
  onDelta?: (text: string) => void
  /** The whole trace so far, plus counters, after each item. */
  onTrace?: (trace: TraceItem[], loops: number, toolCalls: number) => void
  /**
   * Runner only (§13.2): each file the agent created or changed, as it completes on the
   * stream. The call's result waits for every returned promise (the store writes it).
   */
  onArtifact?: (file: StreamFile) => Promise<unknown>
  /** Runner only: the store's limits, so the runner leaves over-limit files off the stream. */
  artifactLimits?: { perArtifact: number; perEvent: number; count: number }
  /** Runner only (§17 SITE_HARNESSES): an approved site's context sources, which the runner places in the run's work dir before the CLI starts. */
  workspace?: unknown[]
  /** §17 auto seat: no retry with backoff on a refusal at the start (a 429, a 5xx); the caller walks to the next pair. */
  noRetry?: boolean
}

/** A file from the runner's `response.artifact` events: the bytes, or why they were not sent. */
export interface StreamFile {
  /** Workspace-relative path. */
  name: string
  mime?: string
  bytes?: Buffer
  /** The size the runner reported (the bytes' length when sent). */
  size: number
  lost?: 'too-large' | 'quota'
}

export interface ResponsesResult extends ChatResult {
  trace: TraceItem[]
  loops: number
  toolCalls: number
  /** The model response.completed / response.failed names (the runner's answering model). */
  model?: string
  /** The host that answered, when the runner's fallback left OpenRouter. */
  host?: string
  /** x-hermes-session-id or x-runner-run-id, when the service sent one. */
  session?: string
  /**
   * The last non-empty message item the stream closed, whole (not capped like its trace copy). A runner CLI says something before each tool call ("I'll look at the
   * folder…") and then its answer; `text` joins them all, this is the last one alone (§17: an approved site's seat answers with it).
   */
  finalMessage?: string
}

/**
 * What the runner is told about the pipeline (§11.2): the step, so it can cap the CLI's
 * turns, and the step's deadline, so the run ends (keeping its last answer) before the
 * pipeline aborts the call.
 */
export interface RunnerRun {
  step: string
  /** Epoch ms. */
  deadline: number
}

/** The exact body sent; run.ts records JSON.stringify of it as request.raw. */
export function responsesBody(model: string, messages: WireMessage[], harness?: string, run?: RunnerRun, provider = 'openrouter', artifacts?: ResponsesRequest['artifactLimits'], workspace?: unknown[]) {
  return {
    ...(harness ? { harness } : {}),
    ...(harness && run ? { step: run.step, deadline_ms: run.deadline } : {}),
    ...(harness && artifacts ? { artifacts: { max_file_bytes: artifacts.perArtifact, max_total_bytes: artifacts.perEvent, max_files: artifacts.count } } : {}),
    ...(harness && workspace?.length ? { workspace: { sources: workspace } } : {}),
    model,
    provider,
    input: messages.map((m) => ({ role: m.role, content: m.content })),
    stream: true,
    store: false,
  }
}

// ---------------------------------------------------------------- stream state (pure)

interface Item {
  type?: string
  name?: string
  call_id?: string
  arguments?: string
  output?: string | Array<{ type?: string; text?: string }>
  summary?: Array<{ text?: string }>
  content?: Array<{ text?: string }>
}

interface ResponseObj {
  status?: string
  model?: string
  host?: string
  usage?: { input_tokens?: number; output_tokens?: number; calls?: number }
  error?: { message?: string; code?: string } | null
  incomplete_details?: { reason?: string } | null
}

const outputText = (o: Item['output']): string =>
  typeof o === 'string' ? o : Array.isArray(o) ? o.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('') : ''

function cap(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n…[truncated ${text.length - max} characters]` : text
}

/**
 * Folds Responses-API stream events into the final text, the trace, and counts.
 *
 * Hermes keeps ONE assistant message item open across the whole run: narration such as
 * "Let me confirm on the source page." streams into it between tool calls, and the item
 * only closes at the end. So the trace records a `message` item for each stretch of text,
 * flushed when the next reasoning/call item starts, and `text` is the whole message.
 */
export class ResponsesStream {
  text = ''
  trace: TraceItem[] = []
  loops = 1
  toolCalls = 0
  usage: ChatResult['usage']
  finish: string | undefined
  /** Set by response.completed / response.failed. */
  ended: 'completed' | 'failed' | undefined
  error: string | undefined
  /** The model the final response event names. */
  model: string | undefined
  /** The host it names, when not OpenRouter. */
  host: string | undefined
  /** Any output item or text has arrived (no transport retry after this). */
  started = false
  /** Files completed on the stream (§13.2), in order. */
  files: StreamFile[] = []
  /** The last non-empty closed message item, whole. */
  finalMessage = ''
  private parts = new Map<number, { name: string; mime?: string; size: number; chunks: Buffer[] }>()

  private flushedTo = 0
  private afterOutput = true // start counts as "after an output" for the loop rule
  private traceChars = 0

  constructor(
    private now: () => Stamp = () => Timestamp.now(),
    private name = 'Hermes',
  ) {}

  /** A status line from bloomwinnow's side (e.g. the Hermes session id). */
  note(text: string) {
    this.push({ kind: 'status', text })
  }

  private push(item: Omit<TraceItem, 'at'>) {
    let text = cap(item.text, TRACE_TEXT_MAX)
    if (this.traceChars + text.length > TRACE_TOTAL_MAX) text = '…[omitted: trace size limit]'
    this.traceChars += text.length
    const t: TraceItem = { kind: item.kind, at: this.now(), text }
    if (item.name) t.name = item.name
    if (item.callId) t.callId = item.callId
    this.trace.push(t)
  }

  private flushMessage() {
    const seg = this.text.slice(this.flushedTo)
    this.flushedTo = this.text.length
    if (seg.trim()) this.push({ kind: 'message', text: seg })
  }

  /** Feed one SSE event. Returns what changed so the caller can stream it. */
  handle(event: string, data: unknown): { text?: boolean; trace?: boolean; file?: StreamFile } {
    const d = (data ?? {}) as Record<string, unknown>
    const type = event || (typeof d.type === 'string' ? d.type : '')
    switch (type) {
      case 'response.output_text.delta': {
        const delta = typeof d.delta === 'string' ? d.delta : ''
        if (!delta) return {}
        this.started = true
        this.text += delta
        return { text: true }
      }
      case 'response.output_item.added': {
        const item = (d.item ?? {}) as Item
        this.started = true
        if (item.type !== 'message' && this.text.length > this.flushedTo) {
          this.flushMessage()
          return { trace: true }
        }
        return {}
      }
      case 'response.output_item.done': {
        const item = (d.item ?? {}) as Item
        this.started = true
        switch (item.type) {
          case 'reasoning': {
            const text = (item.summary ?? []).map((s) => s?.text ?? '').join('\n\n')
            if (!text.trim()) return {}
            this.push({ kind: 'reasoning', text })
            return { trace: true }
          }
          case 'function_call':
            this.flushMessage()
            // A new assistant turn starts at the first call after the start or a tool output;
            // parallel calls in one turn count once.
            if (this.afterOutput) this.loops++
            this.afterOutput = false
            this.toolCalls++
            this.push({ kind: 'call', name: item.name, callId: item.call_id, text: item.arguments ?? '' })
            return { trace: true }
          case 'function_call_output': {
            this.afterOutput = true
            const call = [...this.trace].reverse().find((t) => t.kind === 'call' && t.callId === item.call_id)
            this.push({ kind: 'output', name: call?.name, callId: item.call_id, text: outputText(item.output) })
            return { trace: true }
          }
          case 'message': {
            // The closed item is authoritative for the final text.
            const full = (item.content ?? []).map((c) => c?.text ?? '').join('')
            if (full && full.length >= this.text.length) this.text = full
            if (full.trim()) this.finalMessage = full.trim()
            this.flushMessage()
            return { text: true, trace: true }
          }
          default:
            return {}
        }
      }
      case 'response.artifact': {
        // {index, name, mime?, bytes, data (base64 chunk), last} or {index, name, bytes, lost}.
        this.started = true
        const index = Number(d.index)
        const name = typeof d.name === 'string' ? d.name : `file-${index}`
        const size = Number(d.bytes) || 0
        const mime = typeof d.mime === 'string' ? d.mime : undefined
        if (d.lost === 'too-large' || d.lost === 'quota') {
          const f: StreamFile = { name, size, lost: d.lost, ...(mime ? { mime } : {}) }
          this.files.push(f)
          this.push({ kind: 'status', text: `file ${name} (${size} bytes) not sent: ${d.lost}` })
          return { trace: true, file: f }
        }
        const part = this.parts.get(index) ?? { name, size, chunks: [], ...(mime ? { mime } : {}) }
        this.parts.set(index, part)
        if (typeof d.data === 'string' && d.data) part.chunks.push(Buffer.from(d.data, 'base64'))
        if (d.last !== true) return {}
        this.parts.delete(index)
        const bytes = Buffer.concat(part.chunks)
        const f: StreamFile = { name: part.name, size: bytes.length, bytes, ...(part.mime ? { mime: part.mime } : {}) }
        this.files.push(f)
        this.push({ kind: 'status', text: `file ${part.name} (${bytes.length} bytes)` })
        return { trace: true, file: f }
      }
      case 'hermes.status':
      case 'runner.status': {
        const text = typeof d.text === 'string' ? d.text : typeof (d as { status?: { text?: string } }).status?.text === 'string' ? (d as { status: { text: string } }).status.text : JSON.stringify(d)
        this.push({ kind: 'status', text })
        return { trace: true }
      }
      case 'response.completed':
      case 'response.incomplete':
      case 'response.failed': {
        const r = (d.response ?? {}) as ResponseObj
        if (typeof r.model === 'string' && r.model) this.model = r.model
        if (typeof r.host === 'string' && r.host) this.host = r.host
        if (r.usage) this.usage = { prompt: r.usage.input_tokens ?? 0, completion: r.usage.output_tokens ?? 0, cost: 0, ...(typeof r.usage.calls === 'number' ? { calls: r.usage.calls } : {}) }
        if (this.text.length > this.flushedTo) this.flushMessage()
        if (type === 'response.failed') {
          this.ended = 'failed'
          this.error = r.error?.message || `${this.name} reported the response failed`
          this.finish = 'failed'
        } else {
          this.ended = 'completed'
          const reason = r.incomplete_details?.reason
          this.finish = reason === 'max_output_tokens' ? 'length' : reason || r.status || 'completed'
        }
        return { trace: true }
      }
      case 'error': {
        // A bare error event (transport-level) rather than response.failed.
        this.ended = 'failed'
        this.error = typeof d.message === 'string' ? d.message : JSON.stringify(d)
        return {}
      }
      default:
        return {}
    }
  }
}

/** Splits an SSE byte stream into (event, data) pairs. */
export class SseSplitter {
  private buf = ''
  private event = ''
  private data: string[] = []

  push(chunk: string, emit: (event: string, data: string) => void) {
    this.buf += chunk
    let nl: number
    while ((nl = this.buf.indexOf('\n')) !== -1) {
      const line = this.buf.slice(0, nl).replace(/\r$/, '')
      this.buf = this.buf.slice(nl + 1)
      if (line === '') {
        if (this.data.length) emit(this.event, this.data.join('\n'))
        this.event = ''
        this.data = []
      } else if (line.startsWith(':')) continue
      else if (line.startsWith('event:')) this.event = line.slice(6).trim()
      else if (line.startsWith('data:')) this.data.push(line.slice(5).replace(/^ /, ''))
    }
  }

  end(emit: (event: string, data: string) => void) {
    this.push('\n\n', emit)
  }
}

// ---------------------------------------------------------------- transport

const idClients = new Map<string, Promise<IdTokenClient>>()
const idTokens = new Map<string, { value: string; until: number }>()

/** A Cloud Run ID token for one service (the audience is its URL), cached for 45 min. */
async function serverlessToken(audience: string): Promise<string> {
  const cached = idTokens.get(audience)
  if (cached && Date.now() < cached.until) return cached.value
  let client = idClients.get(audience)
  if (!client) idClients.set(audience, (client = new GoogleAuth().getIdTokenClient(audience)))
  const value = await (await client).idTokenProvider.fetchIdToken(audience)
  idTokens.set(audience, { value, until: Date.now() + 45 * 60_000 }) // Google ID tokens live 1 h
  return value
}

/** Where the Cloud Run ID token comes from; tests swap it (no Google credentials locally). */
let tokenSource: (audience: string) => Promise<string> = serverlessToken
/** A Cloud Run ID token for the runner (its URL is the audience), for the one light request that wakes it (runnerwake.ts). */
export const runnerIdToken = (): Promise<string> => tokenSource(RUNNER_URL)
export function setTokenSourceForTest(fn: (audience: string) => Promise<string>) {
  tokenSource = fn
}

async function attempt(req: ResponsesRequest): Promise<{ result: Omit<ResponsesResult, 'tries'>; retry: boolean; wait?: number }> {
  const target = req.target ?? HERMES_TARGET
  const s = new ResponsesStream(undefined, target.name)
  const pack = (ok: boolean, error?: string, raw?: string, aborted?: boolean): Omit<ResponsesResult, 'tries'> => {
    const r: Omit<ResponsesResult, 'tries'> = { ok, text: s.text, trace: s.trace, loops: s.loops, toolCalls: s.toolCalls }
    if (s.usage) r.usage = s.usage
    if (s.finish) r.finish = s.finish
    if (s.model) r.model = s.model
    if (s.host) r.host = s.host
    if (s.finalMessage) r.finalMessage = s.finalMessage
    if (error) r.error = error
    if (raw) r.raw = raw
    if (aborted) r.aborted = true
    return r
  }
  const fail = (error: string, retry: boolean, raw?: string, wait?: number) => ({
    result: pack(false, error, raw),
    retry: retry && !s.started,
    wait,
  })

  let token: string
  try {
    token = await tokenSource(target.url)
  } catch (e) {
    return fail(`could not get a Cloud Run ID token: ${(e as Error).message}`, true)
  }

  let res: Response
  try {
    res = await fetch(`${target.url}/v1/responses`, {
      method: 'POST',
      signal: req.signal,
      headers: {
        Authorization: `Bearer ${req.key}`,
        'X-Serverless-Authorization': `Bearer ${token}`,
        ...(target.harness && req.userKey ? { 'X-Runner-User-Key': req.userKey, 'X-Runner-Provider': req.provider ?? '' } : {}),
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(responsesBody(req.model, req.messages, target.harness, req.run, target.harness && req.userKey ? req.provider : undefined, req.artifactLimits, req.workspace)),
    })
  } catch (e) {
    if (req.signal.aborted) return { result: pack(false, 'aborted', undefined, true), retry: false }
    return fail(`network: ${(e as Error).message}`, true)
  }

  if (!res.ok || !res.body) {
    const raw = await res.text().catch(() => '')
    let msg = raw.slice(0, 500)
    try {
      const j = JSON.parse(raw) as { error?: { message?: string } | string }
      if (typeof j.error === 'string') msg = j.error
      else if (j.error?.message) msg = j.error.message
    } catch {
      /* raw text */
    }
    const after = Number(res.headers.get('retry-after'))
    return fail(`HTTP ${res.status}: ${msg}`, retryable(res.status), raw || undefined, after > 0 ? Math.min(after, 30) * 1000 : undefined)
  }

  req.onOpen?.()
  const session = res.headers.get(target.sessionHeader) ?? undefined
  if (session) {
    s.note(target.harness ? `runner ${target.harness} ${session}` : `hermes session ${session}`)
    req.onTrace?.(s.trace, s.loops, s.toolCalls)
  }
  const sse = new SseSplitter()
  const stores: Promise<unknown>[] = []
  const emit = (event: string, data: string) => {
    let parsed: unknown
    try {
      parsed = JSON.parse(data)
    } catch {
      return
    }
    const changed = s.handle(event, parsed)
    if (changed.file && req.onArtifact) stores.push(req.onArtifact(changed.file).catch(() => undefined))
    if (changed.text) req.onDelta?.(s.text)
    if (changed.trace) req.onTrace?.(s.trace, s.loops, s.toolCalls)
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      sse.push(decoder.decode(value, { stream: true }), emit)
      if (s.ended) break
    }
    sse.end(emit)
  } catch (e) {
    if (req.signal.aborted) return { result: { ...pack(false, 'aborted', undefined, true), session }, retry: false }
    const f = fail(`stream: ${(e as Error).message}`, true)
    return { ...f, result: { ...f.result, session } }
  }

  // Every file the stream carried is stored (or recorded lost) before the call settles.
  await Promise.all(stores)
  if (s.ended === 'failed') return { result: { ...pack(false, s.error), session }, retry: false }
  if (!s.ended) return { result: { ...pack(false, `the ${target.name} stream ended without response.completed`), session }, retry: !s.started }
  return { result: { ...pack(true), session }, retry: false }
}

export async function streamResponses(req: ResponsesRequest): Promise<ResponsesResult> {
  let tries = 0
  const errors: string[] = []
  for (;;) {
    tries++
    const { result, retry, wait } = await attempt(req)
    if (result.ok || result.aborted || !retry || req.noRetry || tries > BACKOFF_MS.length) {
      if (!result.ok && errors.length) result.error = `${result.error} (after ${tries} tries: ${errors.join('; ')})`
      return { ...result, tries }
    }
    errors.push(result.error ?? 'error')
    await sleep(wait ?? BACKOFF_MS[tries - 1]!, req.signal)
    if (req.signal.aborted) return { ok: false, text: '', error: 'aborted', aborted: true, tries, trace: [], loops: 1, toolCalls: 0 }
  }
}
