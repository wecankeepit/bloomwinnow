/**
 * Pure pieces of the runner server, unit-tested without spawning anything:
 * prompt composition, the Responses SSE writer, the uid pool and line splitting.
 */
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto'

/** Constant-time bearer check: both sides hashed so lengths never leak. */
export function bearerOk(header, key) {
  if (!key || typeof header !== 'string') return false
  const m = /^bearer\s+(.+)$/i.exec(header.trim())
  if (!m) return false
  const a = createHash('sha256').update(m[1]).digest()
  const b = createHash('sha256').update(key).digest()
  return timingSafeEqual(a, b)
}

export const newId = (prefix) => `${prefix}${randomBytes(12).toString('hex')}`

/** The data URI of an image part (chat `image_url` or Responses `input_image`), else undefined. */
const imageUrlOf = (p) => {
  const u = p?.type === 'image_url' ? (typeof p.image_url === 'string' ? p.image_url : p.image_url?.url) : p?.type === 'input_image' ? p.image_url : undefined
  return typeof u === 'string' && /^data:image\/(png|jpeg|gif|webp);base64,/.test(u) ? u : undefined
}

/** At most this many images per run; the rest stay lines. */
export const MAX_IMAGES = 16

export const imageMarker = (n) => `[attached image ${n}]`

const textOf = (content, images) =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content
          .map((p) => {
            if (typeof p === 'string') return p
            if (typeof p?.text === 'string') return p.text
            const url = imageUrlOf(p)
            if (url && images) {
              if (images.length >= MAX_IMAGES) return `[an image: over this runner's limit of ${MAX_IMAGES}]`
              const marker = imageMarker(images.length + 1)
              images.push({ marker, url, mime: url.slice(5, url.indexOf(';')) })
              return marker
            }
            return ''
          })
          .join('')
      : ''

/**
 * Turns Responses `input` (a string or message items) into { system, prompt }.
 * One user message is the prompt as is; a longer conversation is laid out as a transcript
 * ending with the request to answer the last user message.
 */
export function composePrompt(input) {
  const images = []
  if (typeof input === 'string') return { system: '', prompt: input, images }
  if (!Array.isArray(input)) return { system: '', prompt: '', images }
  const system = []
  const turns = []
  for (const m of input) {
    if (!m || typeof m !== 'object') continue
    // Images only in user turns; a system or assistant image is dropped.
    const text = textOf(m.content, m.role === 'user' ? images : undefined)
    if (!text.trim()) continue
    if (m.role === 'system' || m.role === 'developer') system.push(text)
    else turns.push({ role: m.role === 'assistant' ? 'assistant' : 'user', text })
  }
  let prompt = ''
  if (turns.length === 1 && turns[0].role === 'user') prompt = turns[0].text
  else if (turns.length)
    prompt = `${turns.map((t) => `[${t.role}]\n${t.text}`).join('\n\n')}\n\n[Respond to the last user message above.]`
  return { system: system.join('\n\n'), prompt, images }
}

/**
 * Puts the run's images back where their markers stand in a model call the CLI made (§13.3):
 * each image once, in the first message text that holds its marker, in that wire's own part
 * form. `api`: 'chat', 'responses', 'messages' (Anthropic) or 'gemini'. Returns the body and
 * how many were placed.
 */
export function withImages(api, body, images) {
  if (!images?.length || !body || typeof body !== 'object') return { body, placed: 0 }
  const left = new Map(images.map((im) => [im.marker, im]))
  const re = new RegExp(images.map((im) => im.marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g')
  const imagePart = (im) => {
    const data = im.url.slice(im.url.indexOf(',') + 1)
    if (api === 'chat') return { type: 'image_url', image_url: { url: im.url } }
    if (api === 'responses') return { type: 'input_image', image_url: im.url }
    if (api === 'messages') return { type: 'image', source: { type: 'base64', media_type: im.mime, data } }
    return { inlineData: { mimeType: im.mime, data } }
  }
  const textPart = (t) => (api === 'chat' ? { type: 'text', text: t } : api === 'responses' ? { type: 'input_text', text: t } : api === 'messages' ? { type: 'text', text: t } : { text: t })
  /** One text → parts, or undefined when it holds no marker still left. */
  const split = (t) => {
    if (typeof t !== 'string' || !left.size) return undefined
    const out = []
    let at = 0
    let hit = false
    for (const m of t.matchAll(re)) {
      const im = left.get(m[0])
      if (!im) continue
      hit = true
      left.delete(m[0])
      if (m.index > at) out.push(textPart(t.slice(at, m.index)))
      out.push(imagePart(im))
      at = m.index + m[0].length
    }
    if (!hit) return undefined
    if (at < t.length) out.push(textPart(t.slice(at)))
    return out
  }
  /** A content (string or parts) → new parts, or undefined when unchanged. */
  const content = (c, textKey) => {
    if (typeof c === 'string') return split(c)
    if (!Array.isArray(c)) return undefined
    let changed = false
    const out = c.flatMap((p) => {
      const s = p && typeof p[textKey] === 'string' && (api === 'gemini' || p.type === 'text' || p.type === 'input_text') ? split(p[textKey]) : undefined
      if (!s) return [p]
      changed = true
      return s
    })
    return changed ? out : undefined
  }
  const b = { ...body }
  if (api === 'chat' || api === 'messages') {
    if (!Array.isArray(b.messages)) return { body, placed: 0 }
    b.messages = b.messages.map((m) => {
      if (m?.role !== 'user') return m
      const c = content(m.content, 'text')
      return c ? { ...m, content: c } : m
    })
  } else if (api === 'responses') {
    if (typeof b.input === 'string') {
      const c = split(b.input)
      if (c) b.input = [{ role: 'user', content: c }]
    } else if (Array.isArray(b.input)) {
      b.input = b.input.map((m) => {
        if (m?.role !== 'user') return m
        const c = content(m.content, 'text')
        return c ? { ...m, content: c } : m
      })
    }
  } else if (api === 'gemini') {
    if (!Array.isArray(b.contents)) return { body, placed: 0 }
    b.contents = b.contents.map((m) => {
      if (m?.role && m.role !== 'user') return m
      const c = content(m?.parts, 'text')
      return c ? { ...m, parts: c } : m
    })
  }
  const placed = images.length - left.size
  return placed ? { body: b, placed } : { body, placed: 0 }
}

/** For CLIs with no system-prompt option: the system text goes first, marked as such. */
export function withSystem(system, prompt) {
  return system ? `[System instructions]\n${system}\n\n[Request]\n${prompt}` : prompt
}

/**
 * Writes the Hermes SSE contract (run contract §8.2) with `runner.status` for lifecycle lines.
 * Every item is sent as output_item.added then output_item.done; a message also streams its
 * text as one output_text.delta. Later messages' deltas start with a blank line so the
 * cumulative text (what Functions keep) reads as paragraphs.
 */
export class ResponsesWriter {
  constructor(write, { id, model }) {
    this.write = write
    this.id = id
    this.model = model
    this.output = []
    this.text = ''
    this.n = 0
    this.done = false
  }
  send(type, obj) {
    if (this.done) return
    this.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...obj })}\n\n`)
  }
  response(status, extra = {}) {
    // `host`: set when a host other than OpenRouter answered (the runner's z.ai fallback).
    const host = this.host && this.host !== 'openrouter.com' ? { host: this.host } : {}
    return { id: this.id, object: 'response', model: this.model, ...host, status, output: this.output, ...extra }
  }
  created() {
    this.send('response.created', { response: this.response('in_progress') })
  }
  item(item) {
    const it = { id: `${this.id}_${++this.n}`, status: 'completed', ...item }
    const index = this.output.length
    this.output.push(it)
    this.send('response.output_item.added', { output_index: index, item: it })
    this.send('response.output_item.done', { output_index: index, item: it })
  }
  reasoning(text) {
    if (text?.trim()) this.item({ type: 'reasoning', summary: [{ type: 'summary_text', text }] })
  }
  call(name, args, callId) {
    this.item({ type: 'function_call', name: name || 'tool', arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}), call_id: callId || `call_${this.n + 1}` })
  }
  callOutput(callId, output) {
    this.item({ type: 'function_call_output', call_id: callId, output: typeof output === 'string' ? output : JSON.stringify(output ?? '') })
  }
  message(text) {
    if (!text?.trim()) return
    const id = `${this.id}_${++this.n}`
    const index = this.output.length
    const delta = this.text ? `\n\n${text}` : text
    this.text += delta
    const done = { id, type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }
    this.output.push(done)
    this.send('response.output_item.added', { output_index: index, item: { ...done, status: 'in_progress', content: [] } })
    this.send('response.output_text.delta', { output_index: index, item_id: id, content_index: 0, delta })
    this.send('response.output_item.done', { output_index: index, item: done })
  }
  status(text) {
    // CLIs often print the same warning twice (as an item and as an event); keep one.
    if (!text || text === this.lastStatus) return
    this.lastStatus = text
    this.send('runner.status', { kind: 'lifecycle', text })
  }
  completed(usage) {
    this.send('response.completed', { response: this.response('completed', { usage: { input_tokens: usage.input, output_tokens: usage.output, total_tokens: usage.input + usage.output, ...(typeof usage.calls === 'number' ? { calls: usage.calls } : {}) } }) })
    this.done = true
  }
  failed(message, usage) {
    const extra = { error: { code: 'runner_error', message } }
    if (usage) extra.usage = { input_tokens: usage.input, output_tokens: usage.output, total_tokens: usage.input + usage.output, ...(typeof usage.calls === 'number' ? { calls: usage.calls } : {}) }
    this.send('response.failed', { response: this.response('failed', extra) })
    this.done = true
  }
  /** Applies one adapter event. */
  apply(e) {
    switch (e.type) {
      case 'reasoning':
        return this.reasoning(e.text)
      case 'call':
        return this.call(e.name, e.args, e.id)
      case 'output':
        return this.callOutput(e.id, e.text)
      case 'message':
        return this.message(e.text)
      case 'status':
        return this.status(e.text)
      default:
        return undefined
    }
  }
}

/**
 * Turn caps per pipeline step (§11.2), passed to CLIs that have a turn or step limit.
 * Respond may research; grading, extraction and the gate should answer from what they
 * were given; synthesis merges.
 */
export const STEP_TURNS = { respond: 24, grade: 6, extract: 4, gate: 3, synthesize: 8 }
export const DEFAULT_TURNS = 24
/** Seconds kept back from the caller's deadline: stopping the CLI and closing the stream. */
export const DEADLINE_MARGIN_S = 10
/** The shortest run the runner will start. */
export const MIN_RUN_S = 15

/**
 * The run's limits from the request: `step` (a pipeline step name) and `deadline_ms` (epoch
 * ms the caller will give up at). Seconds are the smaller of the runner's own limit and
 * the time to the deadline less the margin; undefined `tooLate` when there is time.
 */
export function runLimits(body, maxSeconds, now = Date.now()) {
  const step = typeof body?.step === 'string' && body.step in STEP_TURNS ? body.step : undefined
  const turns = step ? STEP_TURNS[step] : DEFAULT_TURNS
  let seconds = maxSeconds
  const deadline = Number(body?.deadline_ms)
  if (Number.isFinite(deadline) && deadline > 0) seconds = Math.min(seconds, Math.floor((deadline - now) / 1000) - DEADLINE_MARGIN_S)
  return { step, turns, seconds, tooLate: seconds < MIN_RUN_S }
}

/**
 * The wire a run uses (§12.4): the provider's own preference among the wires the adapter
 * speaks (Anthropic lists messages first, so a CLI that speaks both uses Anthropic's native
 * API there and chat elsewhere), or `asked` when both serve it; Google's native API when the
 * adapter speaks only that. On the free route (no provider) the adapter's first wire.
 * Returns { wire } or { error }.
 */
export function chooseWire(adapterWires, provider, asked = '') {
  const shared = provider ? provider.wires.filter((w) => adapterWires.includes(w)) : adapterWires
  if (asked) return shared.includes(asked) ? { wire: asked } : { error: `wire ${JSON.stringify(asked)} is not one both sides serve` }
  const wire = shared[0] ?? (provider && adapterWires.includes('gemini') && provider.geminiBase ? 'gemini' : undefined)
  return wire ? { wire } : { error: 'no wire in common' }
}

/** A fixed pool of unprivileged uids, one per concurrent run. */
export class UidPool {
  constructor(uids) {
    this.free = [...uids]
  }
  take() {
    return this.free.length ? this.free.shift() : undefined
  }
  give(uid) {
    if (uid !== undefined && !this.free.includes(uid)) this.free.push(uid)
  }
}

/** "2001-2008" or "2001,2002" → [2001, …]. */
export function parseUids(spec) {
  const out = []
  for (const part of String(spec || '').split(',')) {
    const m = /^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(part)
    if (!m) continue
    const a = Number(m[1])
    const b = m[2] ? Number(m[2]) : a
    for (let u = a; u <= b && out.length < 64; u++) out.push(u)
  }
  return out
}

/** Splits a byte stream into lines. */
export class LineSplitter {
  buf = ''
  push(chunk, emit) {
    this.buf += chunk
    let nl
    while ((nl = this.buf.indexOf('\n')) !== -1) {
      const line = this.buf.slice(0, nl).replace(/\r$/, '')
      this.buf = this.buf.slice(nl + 1)
      emit(line)
    }
  }
  end(emit) {
    if (this.buf) emit(this.buf)
    this.buf = ''
  }
}

/** Parses a JSONL line, or undefined. */
export function jsonLine(line) {
  const t = line.trim()
  if (!t.startsWith('{') && !t.startsWith('[')) return undefined
  try {
    return JSON.parse(t)
  } catch {
    return undefined
  }
}

/** Caps a tool output so one page dump cannot flood the stream. */
export const clip = (s, max = 16_000) => (typeof s === 'string' && s.length > max ? `${s.slice(0, max)}\n…[truncated ${s.length - max} characters]` : s ?? '')
