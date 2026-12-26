/**
 * One streaming chat completion against any OpenAI-compatible endpoint (OpenRouter, Kilo,
 * Groq, Cloudflare Workers AI, Google AI Studio's OpenAI layer). Host differences live in
 * the caller's url, headers and body; the reader here is the same for all of them.
 *
 * Never throws: every outcome is a ChatResult, so the caller records it as an event.
 * 429, 408 and 5xx (and network failures) before any text arrives are retried with backoff
 * up to `retries` times; once text is flowing, an upstream error ends the call as an error.
 * With `firstByteMs` / `idleMs`, a host that sends nothing in time ends the call as a
 * timeout (never retried here: the caller moves on to another source).
 */

export interface ChatResult {
  ok: boolean
  text: string
  /** `calls`: a runner run's model calls, as its proxy counted them (§17 SITE_HARNESSES; absent on every other call). */
  usage?: { prompt: number; completion: number; cost: number; calls?: number }
  finish?: string
  error?: string
  /** Upstream error body, when there was one. */
  raw?: string
  aborted?: boolean
  /** Transport attempts made (1 = no retry). */
  tries: number
  /** HTTP status of the last failed attempt, when it got that far. */
  status?: number
  /** Ended by `firstByteMs` or `idleMs` (error starts with "timeout:"). */
  timedOut?: boolean
  /** The last failed attempt's retry-after header, uncapped (Groq sets it on a 429). */
  retryAfterMs?: number
  /**
   * §13.2 chat-wire capture: media the model generated in its message, in order. `url` is a
   * data: URI (inline base64) or an https URL the store fetches; audio arrives as base64
   * chunks, joined here.
   */
  media?: ChatMedia[]
}

export interface ChatMedia {
  /** 'file': any file an agent-api run made (§13.2 agent-api capture), its kind sniffed when stored. */
  kind: 'image' | 'audio' | 'video' | 'file'
  /** data: URI or a vendor URL. */
  url?: string
  /** Audio: the joined base64 and the format asked for. */
  data?: string
  format?: string
  /** Audio: its transcript, when the model sent one. */
  transcript?: string
  /** Media seats (§13.6): bytes already in hand, their name and how they arrived. */
  bytes?: Buffer
  mime?: string
  name?: string
  how?: 'inline' | 'url' | 'file-api'
  from?: string
  /** A file the producer named but we could not bring back: recorded `lost` with what it claimed. */
  lost?: 'too-large' | 'fetch-failed' | 'quota'
  claimedBytes?: number
}

export interface StreamRequest {
  url: string
  headers: Record<string, string>
  /** The exact JSON body; `stream: true` must already be in it. */
  body: Record<string, unknown>
  signal: AbortSignal
  onDelta?: (text: string) => void
  onOpen?: () => void
  /** Transport retries before giving up (default BACKOFF_MS.length). */
  retries?: number
  /** Give up when no response byte (headers and first body chunk) arrives within this. */
  firstByteMs?: number
  /** Once the body is flowing, give up after this long with no new bytes. */
  idleMs?: number
  firstTextMs?: number
  needFinish?: boolean
}

/** The error of a call ended by `needFinish`. */
export const CUT_OFF = 'stream ended before the reply finished'

export const BACKOFF_MS = [2_000, 6_000, 15_000]
export const retryable = (status: number) => status === 429 || status === 408 || status >= 500

/**
 * Why a failed call says to leave its host:model alone for a while, from its status or its
 * recorded error text (events keep only the text): a 429; a 503/504/529 or an
 * "overloaded"/"high demand" message; or a first-byte/idle timeout.
 */
export type Trouble = 'rate-limited' | 'overloaded' | 'timeout'
export function troubleOf(error: string | undefined, status?: number): Trouble | undefined {
  const e = error ?? ''
  if (tooLarge(e)) return undefined
  if (status === 429 || /\b429\b/.test(e)) return 'rate-limited'
  if (/^timeout:/.test(e)) return 'timeout'
  if (status === 503 || status === 504 || status === 529) return 'overloaded'
  if (/^(HTTP|upstream) (503|504|529)\b/.test(e) || /\boverloaded\b|high demand/i.test(e)) return 'overloaded'
  return undefined
}

/**
 * A request that can never fit the host's limit, whatever the minute: Groq's "Request too
 * large ... on output tokens per minute (OTPM): Limit 1000, Requested 1102". Not a rate
 * limit: the source is skipped for that call and not cooled. A 429 whose request alone
 * exceeds its limit ("Limit N, Used U, Requested R" with R > N) is the same.
 */
export function tooLarge(error: string | undefined): boolean {
  const e = error ?? ''
  if (/\bRequest too large\b/i.test(e)) return true
  const m = /\bLimit (\d+), (?:Used \d+, )?Requested (\d+)\b/.exec(e)
  return !!m && Number(m[2]) > Number(m[1])
}

const secs = (ms: number) => `${Math.round(ms / 100) / 10} s`

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const t = setTimeout(done, ms)
    function done() {
      clearTimeout(t)
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done)
  })
}

interface Usage {
  prompt_tokens?: number
  completion_tokens?: number
  cost?: number
}

/** OpenRouter's image item (message.images[] and, undocumented but seen, delta.images[]). */
interface ImageItem {
  type?: string
  image_url?: { url?: string } | string
}
interface MediaDelta {
  images?: ImageItem[] | null
  /** OpenRouter/OpenAI streamed audio: base64 chunks and transcript pieces. */
  audio?: { id?: string; data?: string; transcript?: string } | null
}
interface Chunk {
  choices?: Array<{
    delta?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null } & MediaDelta
    /** A non-streaming-shaped final chunk some hosts send. */
    message?: MediaDelta
    finish_reason?: string | null
  }>
  usage?: Usage | null
  /** Groq puts usage here on the final chunk. */
  x_groq?: { usage?: Usage }
  error?: { message?: string; code?: number | string; metadata?: unknown }
}

/** Reads `data:` lines of an OpenAI-style SSE stream into text, finish reason and usage. */
export class ChatStreamReader {
  text = ''
  finish: string | undefined
  usage: ChatResult['usage']
  /** Reasoning deltas seen (reasoning_content or reasoning), which are not answer text. */
  reasoning = 0
  /** An in-stream error object (OpenRouter and Kilo send these with a code). */
  error: { message: string; code?: number; raw: string } | undefined
  /** Generated media, in order (§13.2). */
  media: ChatMedia[] = []
  private audio: ChatMedia | undefined
  private contentSeen = false
  private seen = new Set<string>()
  private buf = ''
  /** The audio format the request asked for (the stream does not repeat it). */
  constructor(private audioFormat = 'wav') {}

  private images(items: ImageItem[] | null | undefined) {
    for (const it of items ?? []) {
      const url = typeof it.image_url === 'string' ? it.image_url : it.image_url?.url
      if (!url) continue
      // A final message may repeat what the deltas sent: keep each image once.
      const key = url.length > 256 ? `${url.length}:${url.slice(0, 128)}:${url.slice(-128)}` : url
      if (this.seen.has(key)) continue
      this.seen.add(key)
      this.media.push({ kind: 'image', url })
    }
  }

  /** Feed raw text; returns true when the text grew. */
  push(chunk: string): boolean {
    this.buf += chunk
    let grew = false
    let nl: number
    while ((nl = this.buf.indexOf('\n')) !== -1) {
      const line = this.buf.slice(0, nl).trim()
      this.buf = this.buf.slice(nl + 1)
      if (this.line(line)) grew = true
      if (this.error) break
    }
    return grew
  }

  end(): boolean {
    const rest = this.buf.trim()
    this.buf = ''
    return rest ? this.line(rest) : false
  }

  private line(line: string): boolean {
    if (!line.startsWith('data:')) return false // comments (": OPENROUTER PROCESSING"), event: lines, blanks
    const data = line.slice(5).trim()
    if (!data || data === '[DONE]') return false
    let c: Chunk
    try {
      c = JSON.parse(data) as Chunk
    } catch {
      return false
    }
    if (c.error) {
      const code = Number(c.error.code)
      this.error = { message: c.error.message ?? 'error', ...(Number.isFinite(code) ? { code } : {}), raw: JSON.stringify(c.error) }
      return false
    }
    const choice = c.choices?.[0]
    const delta = choice?.delta?.content
    let grewMedia = false
    const before = this.media.length
    this.images(choice?.delta?.images)
    this.images(choice?.message?.images)
    const au = choice?.delta?.audio ?? choice?.message?.audio
    if (au && (au.data || au.transcript)) {
      if (!this.audio) {
        this.audio = { kind: 'audio', data: '', format: this.audioFormat }
        this.media.push(this.audio)
      }
      if (au.data) this.audio.data += au.data
      if (au.transcript) {
        this.audio.transcript = (this.audio.transcript ?? '') + au.transcript
        // The transcript is the model's own text: it is response.text (the audio is the
        // artifact), unless the model also streams content, which then wins.
        if (!this.contentSeen) {
          this.text += au.transcript
          return true
        }
      }
      grewMedia = true
    }
    if (this.media.length > before) grewMedia = true
    if (choice?.delta?.reasoning_content || choice?.delta?.reasoning) this.reasoning++
    if (choice?.finish_reason) this.finish = choice.finish_reason
    const u = c.usage ?? c.x_groq?.usage
    if (u) this.usage = { prompt: u.prompt_tokens ?? 0, completion: u.completion_tokens ?? 0, cost: u.cost ?? 0 }
    if (delta) {
      // Content after a transcript-only start: the content is the text.
      if (!this.contentSeen && this.audio?.transcript && this.text === this.audio.transcript) this.text = ''
      this.contentSeen = true
      this.text += delta
      return true
    }
    return grewMedia
  }
}

const audioFormat = (body: Record<string, unknown>) => String((body.audio as { format?: string } | undefined)?.format ?? 'wav')

async function attempt(req: StreamRequest): Promise<{ result: Omit<ChatResult, 'tries'>; retry: boolean; wait?: number }> {
  const r = new ChatStreamReader(audioFormat(req.body))
  // First-byte and idle watchdog: aborts the fetch and its body read; the caller's signal still wins.
  const watch = new AbortController()
  const signal = AbortSignal.any([req.signal, watch.signal])
  let timedOut: string | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const arm = (ms: number | undefined, why: string) => {
    clearTimeout(timer)
    if (ms === undefined) return
    timer = setTimeout(() => {
      timedOut = why
      watch.abort()
    }, ms)
  }
  // A second, independent watchdog: answer text by firstTextMs, however busy the stream is.
  const textTimer =
    req.firstTextMs === undefined
      ? undefined
      : setTimeout(() => {
          if (r.text || r.media.length) return
          timedOut = `timeout: no answer text in ${secs(req.firstTextMs!)}${r.reasoning ? ` (still reasoning after ${r.reasoning} reasoning chunks)` : ''}`
          watch.abort()
        }, req.firstTextMs)
  try {
    arm(req.firstByteMs, `timeout: no response in ${secs(req.firstByteMs ?? 0)}`)
    return await exchange(req, r, signal, () => timedOut, () => arm(req.idleMs, `timeout: stream stalled for ${secs(req.idleMs ?? 0)}`))
  } finally {
    clearTimeout(timer)
    clearTimeout(textTimer)
  }
}

async function exchange(
  req: StreamRequest,
  r: ChatStreamReader,
  signal: AbortSignal,
  timedOut: () => string | undefined,
  gotBytes: () => void,
): Promise<{ result: Omit<ChatResult, 'tries'>; retry: boolean; wait?: number }> {
  const fail = (error: string, retry: boolean, raw?: string, afterMs?: number, status?: number) => {
    const result: Omit<ChatResult, 'tries'> = { ok: false, text: r.text, error }
    if (r.media.length) result.media = r.media
    if (r.finish) result.finish = r.finish
    if (r.usage) result.usage = r.usage
    if (raw) result.raw = raw
    if (status) result.status = status
    if (afterMs) result.retryAfterMs = afterMs
    return { result, retry: retry && !r.text && !r.media.length, ...(afterMs ? { wait: Math.min(afterMs, 30_000) } : {}) }
  }
  const aborted = () => ({ result: { ok: false, text: r.text, error: 'aborted', aborted: true }, retry: false })
  /** After a thrown fetch or read: the caller's abort, else our timeout, else `other`. */
  const thrown = (other: string) => {
    if (req.signal.aborted) return aborted()
    const t = timedOut()
    if (t) {
      const out = fail(t, false)
      out.result.timedOut = true
      return out
    }
    return fail(other, true)
  }

  let res: Response
  try {
    res = await fetch(req.url, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json', ...req.headers },
      body: JSON.stringify(req.body),
    })
  } catch (e) {
    return thrown(`network: ${(e as Error).message}`)
  }

  if (!res.ok || !res.body) {
    let raw: string
    try {
      raw = await res.text()
    } catch {
      if (req.signal.aborted || timedOut()) return thrown('')
      raw = ''
    }
    let msg = raw.slice(0, 500)
    try {
      const j = JSON.parse(raw) as { error?: { message?: string } | string } | Array<{ error?: { message?: string } }>
      const e = Array.isArray(j) ? j[0]?.error : j.error // Google's errors arrive as a one-element array
      if (typeof e === 'string') msg = e
      else if (e?.message) msg = e.message
    } catch {
      /* raw text */
    }
    const after = Number(res.headers.get('retry-after'))
    return fail(`HTTP ${res.status}: ${msg}`, retryable(res.status), raw || undefined, after > 0 ? after * 1000 : undefined, res.status)
  }

  req.onOpen?.()
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      gotBytes()
      if (r.push(decoder.decode(value, { stream: true }))) req.onDelta?.(r.text)
      if (r.error) break
    }
    if (r.end()) req.onDelta?.(r.text)
  } catch (e) {
    return thrown(`stream: ${(e as Error).message}`)
  }
  if (r.error) {
    const code = r.error.code
    return fail(`upstream ${code ?? ''}: ${r.error.message}`.replace('  ', ' '), code !== undefined && retryable(code), r.error.raw, undefined, code)
  }
  if (r.finish === 'error') return fail('upstream finish_reason: error', true)
  if (req.needFinish && !r.finish && r.text && !r.media.length) return fail(CUT_OFF, false)
  const result: Omit<ChatResult, 'tries'> = { ok: true, text: r.text }
  if (r.media.length) result.media = r.media
  if (r.finish) result.finish = r.finish
  if (r.usage) result.usage = r.usage
  return { result, retry: false }
}

export async function streamOpenAI(req: StreamRequest): Promise<ChatResult> {
  const max = req.retries ?? BACKOFF_MS.length
  let tries = 0
  const errors: string[] = []
  for (;;) {
    tries++
    const { result, retry, wait } = await attempt(req)
    if (result.ok || result.aborted || !retry || tries > max) {
      if (!result.ok && errors.length) result.error = `${result.error} (after ${tries} tries: ${errors.join('; ')})`
      return { ...result, tries }
    }
    errors.push(result.error ?? 'error')
    await sleep(wait ?? BACKOFF_MS[Math.min(tries - 1, BACKOFF_MS.length - 1)]!, req.signal)
    if (req.signal.aborted) return { ok: false, text: '', error: 'aborted', aborted: true, tries }
  }
}
