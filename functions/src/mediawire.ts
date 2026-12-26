import type { MediaGen } from './catalog.js'
import type { MediaWire } from './media-catalog.js'
import { OPENROUTER_HEADERS } from './openrouter.js'

export const OPENROUTER_API = 'https://openrouter.ai/api/v1'
export const FAL_QUEUE = 'https://queue.fal.run'

export interface MediaFile {
  kind: 'image' | 'video' | 'audio'
  /** Bytes already downloaded (OpenRouter), or a public URL the store fetches (fal). */
  bytes?: Buffer
  url?: string
  mime?: string
  name: string
}

export interface MediaResult {
  ok: boolean
  /** Whatever text the endpoint returned (often none). */
  text: string
  files: MediaFile[]
  error?: string
  aborted?: boolean
  /** USD, as the provider reported it. */
  cost?: number
  /** Compact status lines: submit, each change of poll status with its count, download, cost. */
  log: string[]
  /** Upstream error body, when there was one. */
  raw?: string
  /**
   * The job outlived the call (the step's budget, or a cancel the provider cannot honour):
   * it may still finish and bill, so its result is fetched later (mediasweep.ts). Never
   * regenerated.
   */
  pending?: MediaJob
  /** Speech: the generation id whose cost was not reported yet (looked up later). */
  costLookup?: string
}

/** A submitted generation that may still be running: what a later check needs. No key in it. */
export interface MediaJob {
  provider: 'openrouter' | 'fal'
  wire: MediaWire
  model: string
  jobId: string
  statusUrl: string
  resultUrl?: string
  cancelUrl?: string
  /** Epoch ms. */
  submittedAt: number
  /** It may finish and bill whatever we do (OpenRouter video has no cancel; fal ignores a late cancel). */
  mayBill: boolean
}

/** One status check of a job (the sweep calls it once per run; the call loops on it). */
export type JobCheck = { state: 'running'; status: string } | { state: 'done'; files: MediaFile[]; text: string; cost?: number; note: string } | { state: 'failed'; error: string }

export interface MediaCall {
  provider: 'openrouter' | 'fal'
  /** OpenRouter: the wire; fal: the category's wire, for naming only (the queue API is one). */
  wire: MediaWire
  model: string
  prompt: string
  key: string
  gen?: MediaGen
  signal: AbortSignal
  /** Epoch ms: stop polling and give up (cancelling upstream where the provider allows). */
  until: number
  /** Largest file to download, bytes. */
  maxBytes: number
  onLog?: (lines: string[]) => void
  fetchImpl?: typeof fetch
  /** Poll spacing, ms (tests shorten it). */
  pollMs?: number
  /** fal: the input field the prompt goes in (falPromptField); looked up when absent. */
  promptField?: string
}

/** The body a call submits (request.raw), before any provider-specific field lookup. */
export function mediaBody(c: Pick<MediaCall, 'provider' | 'wire' | 'model' | 'prompt' | 'gen'>, promptField = 'prompt'): Record<string, unknown> {
  if (c.provider === 'fal') return { [promptField]: c.prompt }
  if (c.wire === 'image') return { model: c.model, prompt: c.prompt, n: 1 }
  if (c.wire === 'video') return { model: c.model, prompt: c.prompt }
  // speech: the first listed voice (a voice is required unless the provider has a default);
  // mp3 where accepted, pcm for the providers that return only pcm (HeyGen, Gemini TTS).
  return { model: c.model, input: c.prompt, ...(c.gen?.voices?.[0] ? { voice: c.gen.voices[0] } : {}), response_format: speechFormat(c.model) }
}

/** OpenRouter's TTS page: HeyGen Voice and Gemini TTS return only pcm, MiniMax only mp3. */
export const speechFormat = (model: string) => (/^heygen\/|^google\/gemini/.test(model) ? 'pcm' : 'mp3')

/** request.endpoint for a media call. */
export const mediaEndpoint = (c: Pick<MediaCall, 'provider' | 'wire' | 'model'>) =>
  c.provider === 'fal' ? `fal:queue/${c.model}` : `openrouter:/api/v1/${c.wire === 'image' ? 'images' : c.wire === 'video' ? 'videos' : 'audio/speech'}`

const secs = (ms: number) => `${Math.round(ms / 1000)} s`

export class Log {
  lines: string[] = []
  private t0 = Date.now()
  private last = ''
  private n = 0
  constructor(private on?: (l: string[]) => void) {}
  add(line: string) {
    this.flushPolls()
    this.lines.push(`${secs(Date.now() - this.t0)}: ${line}`)
    this.on?.(this.lines)
  }
  /** One line per run of the same poll status: "poll ×7 IN_PROGRESS". */
  poll(status: string) {
    if (status === this.last) {
      this.n++
      return
    }
    this.flushPolls()
    this.last = status
    this.n = 1
  }
  flushPolls() {
    if (!this.last) return
    const line = `${secs(Date.now() - this.t0)}: poll ×${this.n} ${this.last}`
    this.last = ''
    this.n = 0
    this.lines.push(line)
    this.on?.(this.lines)
  }
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    const t = setTimeout(done, ms)
    function done() {
      clearTimeout(t)
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done)
  })

async function errorOf(r: Response): Promise<{ msg: string; raw: string }> {
  const raw = await r.text().catch(() => '')
  let msg = raw.slice(0, 300)
  try {
    const j = JSON.parse(raw) as { error?: { message?: string } | string; detail?: unknown; message?: string }
    if (typeof j.error === 'string') msg = j.error
    else if (j.error?.message) msg = j.error.message
    else if (typeof j.message === 'string') msg = j.message
    else if (j.detail) msg = JSON.stringify(j.detail).slice(0, 300)
  } catch {
    /* text */
  }
  return { msg: `HTTP ${r.status}: ${msg}`, raw: raw.slice(0, 4000) }
}

/** GET with up to three tries (a download is free to repeat), a size cap and the call's signal. */
export async function download(f: typeof fetch, url: string, headers: Record<string, string>, c: MediaCall, log: Log): Promise<{ bytes?: Buffer; mime?: string; error?: string }> {
  let last = ''
  for (let t = 1; t <= 3 && !c.signal.aborted; t++) {
    try {
      const r = await f(url, { headers, signal: c.signal })
      if (!r.ok) {
        last = (await errorOf(r)).msg
      } else {
        const len = Number(r.headers.get('content-length') ?? NaN)
        if (Number.isFinite(len) && len > c.maxBytes) return { error: `over the size cap (${len} bytes)` }
        const bytes = Buffer.from(await r.arrayBuffer())
        if (bytes.length > c.maxBytes) return { error: `over the size cap (${bytes.length} bytes)` }
        return { bytes, mime: (r.headers.get('content-type') ?? '').split(';')[0] || undefined }
      }
    } catch (e) {
      last = (e as Error).message
    }
    log.add(`download try ${t} failed: ${last}`)
    if (t < 3) await sleep(2000 * t, c.signal)
  }
  return { error: c.signal.aborted ? 'aborted' : last }
}

/** A WAV header for raw 16-bit little-endian PCM ("audio/pcm;rate=44100;channels=1"). */
export function pcmToWav(pcm: Buffer, rate = 24_000, channels = 1): Buffer {
  const h = Buffer.alloc(44)
  h.write('RIFF', 0)
  h.writeUInt32LE(36 + pcm.length, 4)
  h.write('WAVE', 8)
  h.write('fmt ', 12)
  h.writeUInt32LE(16, 16)
  h.writeUInt16LE(1, 20)
  h.writeUInt16LE(channels, 22)
  h.writeUInt32LE(rate, 24)
  h.writeUInt32LE(rate * channels * 2, 28)
  h.writeUInt16LE(channels * 2, 32)
  h.writeUInt16LE(16, 34)
  h.write('data', 36)
  h.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([h, pcm])
}

const orHeaders = (key: string) => ({ Authorization: `Bearer ${key}`, ...OPENROUTER_HEADERS })

// ---------------------------------------------------------------- OpenRouter

async function orImage(c: MediaCall, f: typeof fetch, log: Log): Promise<MediaResult> {
  const r = await f(`${OPENROUTER_API}/images`, { method: 'POST', headers: { ...orHeaders(c.key), 'Content-Type': 'application/json' }, body: JSON.stringify(mediaBody(c)), signal: c.signal })
  if (!r.ok) {
    const e = await errorOf(r)
    return { ok: false, text: '', files: [], error: e.msg, raw: e.raw, log: log.lines }
  }
  let j: { data?: Array<{ b64_json?: string; url?: string; media_type?: string }>; usage?: { cost?: number } }
  try {
    j = (await r.json()) as typeof j
  } catch (e) {
    // Billed, and the body is gone: never generate again (cost guard).
    return { ok: false, text: '', files: [], error: `the image response did not parse: ${(e as Error).message} (not retried: a generation is billed)`, log: log.lines }
  }
  const files: MediaFile[] = (j.data ?? []).map((d, i) => ({ kind: 'image' as const, name: `image-${i + 1}`, ...(d.b64_json ? { bytes: Buffer.from(d.b64_json, 'base64') } : d.url ? { url: d.url } : {}), ...(d.media_type ? { mime: d.media_type } : {}) }))
  const cost = typeof j.usage?.cost === 'number' ? j.usage.cost : undefined
  log.add(`${files.length} image${files.length === 1 ? '' : 's'}${cost !== undefined ? ` · $${cost}` : ''}`)
  return { ok: files.length > 0, text: '', files, ...(cost !== undefined ? { cost } : {}), ...(files.length ? {} : { error: 'the response held no image' }), log: log.lines }
}

async function orVideo(c: MediaCall, f: typeof fetch, log: Log): Promise<MediaResult> {
  const r = await f(`${OPENROUTER_API}/videos`, { method: 'POST', headers: { ...orHeaders(c.key), 'Content-Type': 'application/json' }, body: JSON.stringify(mediaBody(c)), signal: c.signal })
  if (!r.ok) {
    const e = await errorOf(r)
    return { ok: false, text: '', files: [], error: e.msg, raw: e.raw, log: log.lines }
  }
  const sub = (await r.json().catch(() => ({}))) as { id?: string; polling_url?: string; status?: string }
  if (!sub.id) return { ok: false, text: '', files: [], error: 'the video submit returned no job id', log: log.lines }
  const job: MediaJob = { provider: 'openrouter', wire: 'video', model: c.model, jobId: sub.id, statusUrl: sub.polling_url ?? `${OPENROUTER_API}/videos/${sub.id}`, submittedAt: Date.now(), mayBill: true }
  log.add(`job ${sub.id} ${sub.status ?? 'pending'}`)
  return pollJob(c, f, log, job)
}

/** Poll a submitted job until it ends, the step's budget ends, or the turn is cancelled. */
async function pollJob(c: MediaCall, f: typeof fetch, log: Log, job: MediaJob): Promise<MediaResult> {
  let wait = c.pollMs ?? (job.provider === 'fal' ? 2000 : 5000)
  for (;;) {
    if (c.signal.aborted || Date.now() >= c.until) {
      const why = c.signal.aborted ? 'the turn was cancelled' : "the step's time ran out"
      if (job.provider === 'fal' && c.signal.aborted && job.cancelUrl) {
        const r = await falCancel(f, job, c.key, log)
        // 200: removed from the queue, it will not run or bill. 202/400: running or done: fetch it later.
        if (r === 200) return { ok: false, text: '', files: [], error: 'aborted', aborted: true, log: log.lines }
      }
      log.flushPolls()
      const note =
        job.provider === 'openrouter'
          ? `${why}; OpenRouter has no cancel for video jobs, so job ${job.jobId} may still finish and bill; its result is fetched when it does`
          : `${why}; fal request ${job.jobId} is still running and its result is fetched when it finishes`
      log.add(note)
      return { ok: false, text: '', files: [], error: note, ...(c.signal.aborted ? { aborted: true } : {}), pending: { ...job, mayBill: true }, log: log.lines }
    }
    await sleep(wait, c.signal)
    if (job.provider === 'fal') wait = Math.min(wait * 1.5, 8000)
    if (c.signal.aborted) continue
    const k = await checkJob(job, c.key, { fetchImpl: f, maxBytes: c.maxBytes, signal: c.signal, log })
    if (k.state === 'running') {
      log.poll(k.status)
      continue
    }
    log.flushPolls()
    if (k.state === 'failed') return { ok: false, text: '', files: [], error: k.error, log: log.lines }
    log.add(k.note)
    const got = k.files.some((x) => x.bytes || x.url)
    return { ok: got || !!k.text, text: k.text, files: k.files, ...(k.cost !== undefined ? { cost: k.cost } : {}), ...(got || k.text ? {} : { error: 'the job finished with no file' }), log: log.lines }
  }
}

async function falCancel(f: typeof fetch, job: MediaJob, key: string, log: Log): Promise<number | undefined> {
  if (!job.cancelUrl) return undefined
  try {
    const x = await f(job.cancelUrl, { method: 'PUT', headers: { Authorization: `Key ${key}` }, signal: AbortSignal.timeout(10_000) })
    const b = (await x.json().catch(() => ({}))) as { status?: string }
    log.add(`cancel → ${x.status} ${b.status ?? ''}`.trim())
    return x.status
  } catch (e) {
    log.add(`cancel failed (${(e as Error).message})`)
    return undefined
  }
}

/**
 * One status check of a job; when it has finished, its files (OpenRouter video downloaded
 * with the key; fal files as URLs for the store). Free to repeat: it never generates.
 */
export async function checkJob(job: MediaJob, key: string, o: { fetchImpl?: typeof fetch; maxBytes: number; signal?: AbortSignal; log?: Log }): Promise<JobCheck> {
  const f = o.fetchImpl ?? fetch
  const log = o.log ?? new Log()
  const signal = o.signal ?? AbortSignal.timeout(60_000)
  const call: MediaCall = { provider: job.provider, wire: job.wire, model: job.model, prompt: '', key, signal, until: Infinity, maxBytes: o.maxBytes, fetchImpl: f }
  try {
    if (job.provider === 'openrouter') {
      const p = await f(job.statusUrl, { headers: orHeaders(key), signal })
      if (!p.ok) return { state: 'running', status: `HTTP ${p.status}` }
      const s = (await p.json()) as { status?: string; error?: unknown; unsigned_urls?: string[]; usage?: { cost?: number } }
      if (s.status === 'failed' || s.status === 'cancelled' || s.status === 'expired')
        return { state: 'failed', error: `video ${s.status}: ${typeof s.error === 'string' ? s.error : JSON.stringify(s.error ?? '')}`.slice(0, 500) }
      if (s.status !== 'completed') return { state: 'running', status: s.status ?? '?' }
      const cost = typeof s.usage?.cost === 'number' ? s.usage.cost : undefined
      const urls = s.unsigned_urls?.length ? s.unsigned_urls : [`${OPENROUTER_API}/videos/${job.jobId}/content?index=0`]
      const files: MediaFile[] = []
      for (const [i, u] of urls.entries()) {
        const d = await download(f, u, orHeaders(key), call, log)
        files.push({ kind: 'video', name: `video-${i + 1}`, ...(d.bytes ? { bytes: d.bytes } : { url: '' }), ...(d.mime ? { mime: d.mime } : {}) })
        if (d.error) log.add(`video ${i + 1} not downloaded: ${d.error}`)
      }
      const n = files.filter((x) => x.bytes).length
      return { state: 'done', files, text: '', ...(cost !== undefined ? { cost } : {}), note: `${n} of ${urls.length} video${urls.length === 1 ? '' : 's'} downloaded${cost !== undefined ? ` · $${cost}` : ''}` }
    }
    const headers = { Authorization: `Key ${key}` }
    const p = await f(job.statusUrl, { headers, signal })
    if (!p.ok) return { state: 'running', status: `HTTP ${p.status}` }
    const s = (await p.json()) as { status?: string; error?: unknown; error_type?: string }
    if (s.status !== 'COMPLETED') return { state: 'running', status: s.status ?? '?' }
    if (s.error) return { state: 'failed', error: `fal: ${s.error_type ?? 'error'}: ${typeof s.error === 'string' ? s.error : JSON.stringify(s.error)}`.slice(0, 500) }
    let result: unknown
    for (let t = 1; t <= 3 && result === undefined; t++) {
      try {
        const x = await f(job.resultUrl!, { headers, signal })
        if (x.ok) result = await x.json()
        else log.add(`result try ${t}: HTTP ${x.status}`)
      } catch (e) {
        log.add(`result try ${t}: ${(e as Error).message}`)
      }
      if (result === undefined && t < 3) await sleep(1500 * t, signal)
    }
    if (result === undefined) return { state: 'running', status: 'result not readable yet' }
    const fallback: MediaFile['kind'] = job.wire === 'video' ? 'video' : job.wire === 'image' ? 'image' : 'audio'
    const files: MediaFile[] = falFiles(result).map((x, i) => ({ kind: kindOfKey(x.key, x.mime, fallback), url: x.url, name: x.name ?? `${x.key || 'file'}-${i + 1}`, ...(x.mime ? { mime: x.mime } : {}) }))
    const text = typeof (result as { text?: unknown }).text === 'string' ? (result as { text: string }).text : ''
    return { state: 'done', files, text, note: `${files.length} file${files.length === 1 ? '' : 's'}${text ? ' and text' : ''}` }
  } catch (e) {
    return { state: 'running', status: `check failed: ${(e as Error).message}` }
  }
}

async function orSpeech(c: MediaCall, f: typeof fetch, log: Log): Promise<MediaResult> {
  let body = mediaBody(c)
  let r = await f(`${OPENROUTER_API}/audio/speech`, { method: 'POST', headers: { ...orHeaders(c.key), 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: c.signal })
  if (r.status === 400) {
    // A refused format is not billed: one retry with the other format.
    const e = await errorOf(r)
    if (/format|pcm|mp3/i.test(e.msg)) {
      body = { ...body, response_format: body.response_format === 'mp3' ? 'pcm' : 'mp3' }
      log.add(`format refused (${e.msg.slice(0, 120)}); retrying as ${String(body.response_format)}`)
      r = await f(`${OPENROUTER_API}/audio/speech`, { method: 'POST', headers: { ...orHeaders(c.key), 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: c.signal })
    } else return { ok: false, text: '', files: [], error: e.msg, raw: e.raw, log: log.lines }
  }
  if (!r.ok) {
    const e = await errorOf(r)
    return { ok: false, text: '', files: [], error: e.msg, raw: e.raw, log: log.lines }
  }
  const type = r.headers.get('content-type') ?? ''
  const gen = r.headers.get('x-generation-id') ?? undefined
  let bytes: Buffer = Buffer.from(await r.arrayBuffer())
  if (/^audio\/pcm/i.test(type)) {
    const rate = Number(/rate=(\d+)/i.exec(type)?.[1]) || 24_000
    const ch = Number(/channels=(\d+)/i.exec(type)?.[1]) || 1
    bytes = pcmToWav(bytes, rate, ch)
    log.add(`pcm ${rate} Hz × ${ch} wrapped as wav`)
  }
  const cost = gen ? await orCost(f, c.key, gen) : undefined
  log.add(`speech ${bytes.length} bytes${gen ? ` · ${gen}` : ''}${cost !== undefined ? ` · $${cost}` : gen ? ' · cost looked up later' : ''}`)
  return { ok: true, text: '', files: [{ kind: 'audio', name: 'speech', bytes }], ...(cost !== undefined ? { cost } : gen ? { costLookup: gen } : {}), log: log.lines }
}

/** The generation's cost from /generation?id= (it can lag a moment behind the response). */
export async function orCost(f: typeof fetch, key: string, id: string, tries = 2): Promise<number | undefined> {
  for (let t = 0; t < tries; t++) {
    try {
      const r = await f(`${OPENROUTER_API}/generation?id=${encodeURIComponent(id)}`, { headers: orHeaders(key), signal: AbortSignal.timeout(10_000) })
      if (r.ok) {
        const d = ((await r.json()) as { data?: { total_cost?: number; usage?: number } }).data
        const v = d?.total_cost ?? d?.usage
        if (typeof v === 'number') return v
      }
    } catch {
      /* try again */
    }
    if (t + 1 < tries) await new Promise((res) => setTimeout(res, 2000))
  }
  return undefined
}

// ---------------------------------------------------------------- fal

/** The input field a fal endpoint takes its prompt in, from its public OpenAPI schema (keyless). */
export async function falPromptField(f: typeof fetch, endpoint: string): Promise<string> {
  try {
    const r = await f(`https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=${encodeURIComponent(endpoint)}`, { signal: AbortSignal.timeout(15_000) })
    if (!r.ok) return 'prompt'
    const schemas = ((await r.json()) as { components?: { schemas?: Record<string, { required?: string[]; properties?: Record<string, { type?: string }> }> } }).components?.schemas ?? {}
    const input = Object.entries(schemas).find(([k]) => /Input$/.test(k))?.[1]
    const props = input?.properties ?? {}
    for (const k of ['prompt', 'text', 'input', 'lyrics', 'script'])
      if (k in props && (input?.required?.includes(k) || k === 'prompt' || k === 'text')) return k
    return input?.required?.find((k) => props[k]?.type === 'string') ?? 'prompt'
  } catch {
    return 'prompt'
  }
}

/** Every file object in a fal result (`{url, content_type?, file_name?}`), in document order. */
export function falFiles(result: unknown): Array<{ url: string; mime?: string; name?: string; key: string }> {
  const out: Array<{ url: string; mime?: string; name?: string; key: string }> = []
  const walk = (v: unknown, key: string) => {
    if (Array.isArray(v)) v.forEach((x) => walk(x, key))
    else if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>
      if (typeof o.url === 'string' && /^https?:\/\//.test(o.url)) {
        out.push({ url: o.url, ...(typeof o.content_type === 'string' ? { mime: o.content_type } : {}), ...(typeof o.file_name === 'string' ? { name: o.file_name } : {}), key })
        return
      }
      for (const [k, x] of Object.entries(o)) walk(x, k)
    }
  }
  walk(result, '')
  return out
}

const kindOfKey = (key: string, mime?: string, fallback: MediaFile['kind'] = 'image'): MediaFile['kind'] =>
  mime?.startsWith('video/') || /video/i.test(key) ? 'video' : mime?.startsWith('audio/') || /audio|speech|music/i.test(key) ? 'audio' : mime?.startsWith('image/') || /image/i.test(key) ? 'image' : fallback

async function fal(c: MediaCall, f: typeof fetch, log: Log): Promise<MediaResult> {
  const headers = { Authorization: `Key ${c.key}` }
  const field = c.promptField ?? (await falPromptField(f, c.model))
  const r = await f(`${FAL_QUEUE}/${c.model}`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(mediaBody(c, field)), signal: c.signal })
  if (!r.ok) {
    const e = await errorOf(r)
    return { ok: false, text: '', files: [], error: e.msg, raw: e.raw, log: log.lines }
  }
  const q = (await r.json().catch(() => ({}))) as { request_id?: string; status_url?: string; response_url?: string; cancel_url?: string }
  if (!q.request_id || !q.status_url || !q.response_url) return { ok: false, text: '', files: [], error: 'the fal submit returned no request urls', log: log.lines }
  log.add(`request ${q.request_id} queued (prompt in "${field}")`)
  const job: MediaJob = { provider: 'fal', wire: c.wire, model: c.model, jobId: q.request_id, statusUrl: q.status_url, resultUrl: q.response_url, ...(q.cancel_url ? { cancelUrl: q.cancel_url } : {}), submittedAt: Date.now(), mayBill: false }
  return pollJob(c, f, log, job)
}

/** What a submit came to (docs/run-contract.md §15.25). `refused`: the provider answered with a 4xx, so nothing was started or billed; otherwise the start may have happened. */
export type Submitted = { ok: true; job: MediaJob } | { ok: false; error: string; refused: boolean; status?: number }

/** A 4xx answer to a submit means nothing was started, except 408: the request timed out, and a provider may have gone on with it. */
export const notStarted = (status: number): boolean => status >= 400 && status < 500 && status !== 408

/**
 * ONE submit of a video job and nothing more (a make's own checks poll it later, from checkLongRuns): OpenRouter /videos or a fal queue request, the caller's `fields` beside the prompt (the
 * model's own settings, already checked). Never retried, never throws: the answer is a job to check, a refusal (4xx: not billed), or a failure where the start may have happened (a lost answer,
 * a 5xx, a body that cannot be read), which the caller must treat as possibly billed and never send again. The prompt field of a fal endpoint is looked up first when not given.
 */
export async function submitMedia(c: Pick<MediaCall, 'provider' | 'model' | 'prompt' | 'key' | 'signal' | 'fetchImpl' | 'promptField'> & { fields?: Record<string, unknown> }): Promise<Submitted> {
  const f = c.fetchImpl ?? fetch
  try {
    if (c.provider === 'fal') {
      const field = c.promptField ?? (await falPromptField(f, c.model))
      const headers = { Authorization: `Key ${c.key}`, 'Content-Type': 'application/json' }
      const r = await f(`${FAL_QUEUE}/${c.model}`, { method: 'POST', headers, body: JSON.stringify({ ...c.fields, [field]: c.prompt }), signal: c.signal })
      if (!r.ok) return { ok: false, error: (await errorOf(r)).msg, refused: notStarted(r.status), status: r.status }
      const q = (await r.json().catch(() => ({}))) as { request_id?: string; status_url?: string; response_url?: string; cancel_url?: string }
      if (!q.request_id || !q.status_url || !q.response_url) return { ok: false, error: 'the fal submit returned no request urls', refused: false }
      return { ok: true, job: { provider: 'fal', wire: 'video', model: c.model, jobId: q.request_id, statusUrl: q.status_url, resultUrl: q.response_url, ...(q.cancel_url ? { cancelUrl: q.cancel_url } : {}), submittedAt: Date.now(), mayBill: false } }
    }
    const r = await f(`${OPENROUTER_API}/videos`, { method: 'POST', headers: { ...orHeaders(c.key), 'Content-Type': 'application/json' }, body: JSON.stringify({ ...c.fields, model: c.model, prompt: c.prompt }), signal: c.signal })
    if (!r.ok) return { ok: false, error: (await errorOf(r)).msg, refused: notStarted(r.status), status: r.status }
    const sub = (await r.json().catch(() => ({}))) as { id?: string; polling_url?: string }
    if (!sub.id) return { ok: false, error: 'the video submit returned no job id', refused: false }
    return { ok: true, job: { provider: 'openrouter', wire: 'video', model: c.model, jobId: sub.id, statusUrl: sub.polling_url ?? `${OPENROUTER_API}/videos/${sub.id}`, submittedAt: Date.now(), mayBill: true } }
  } catch (e) {
    return { ok: false, error: `network: ${(e as Error).message}`, refused: false }
  }
}

/** One media generation. Never throws. */
export async function runMedia(c: MediaCall): Promise<MediaResult> {
  const f = c.fetchImpl ?? fetch
  const log = new Log(c.onLog)
  try {
    if (c.provider === 'fal') return await fal(c, f, log)
    if (c.wire === 'image') return await orImage(c, f, log)
    if (c.wire === 'video') return await orVideo(c, f, log)
    if (c.wire === 'speech') return await orSpeech(c, f, log)
    return { ok: false, text: '', files: [], error: `OpenRouter has no ${c.wire} endpoint; this model runs on the chat wire`, log: log.lines }
  } catch (e) {
    if (c.signal.aborted) return { ok: false, text: '', files: [], error: 'aborted', aborted: true, log: log.lines }
    return { ok: false, text: '', files: [], error: `network: ${(e as Error).message}`, log: log.lines }
  }
}
