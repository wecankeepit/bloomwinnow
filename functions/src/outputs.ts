/**
 * Outputs as models see them (docs/run-contract.md §13.3, §13.4): what a seat perceives, how
 * an output is laid into a prompt under blind labels, and how stored message parts become
 * the bytes a wire carries.
 *
 *   Perceive      the artifact kinds a seat can be shown natively, from its model's `in`
 *                 and its wire
 *   PartsBuilder  prompt text with artifact parts in place (stored form: references only)
 *   toWire        stored messages → the wire's messages (OpenAI-style parts with data URIs,
 *                 or plain text for the text-only agent wires), and the audit form of the
 *                 same body with every data URI replaced by the artifact's reference
 */
import { WEB_IMAGES, humanBytes, lostLine, stored, toWebImage } from './artifacts.js'
import { PDF_PAGES, renderPdfPage } from './pdfpages.js'
import type { Artifact, ArtifactKind, ChatMessage, MessagePart } from './run-types.js'

// ---------------------------------------------------------------- perception

/**
 * Kinds a seat is shown natively. 'text' and 'binary' always (binary as a manifest line).
 * 'pdf-pages' (§13.3): the seat takes images but not files, so it perceives a PDF as its pages.
 */
/** 'binary-file' (§14.9a, a bridge seat whose upload takes any file): a binary artifact is laid as a file part. */
export type Perceive = ReadonlySet<ArtifactKind | 'pdf-pages' | 'binary-file'>

/** The wire form each perceivable kind takes. binary never reaches a model: a manifest line stands for it. */
export type ArtifactAs = Extract<MessagePart, { type: 'artifact' }>['as']
export function asFor(kind: ArtifactKind, p: Perceive): ArtifactAs | 'pages' | undefined {
  if (kind === 'binary') return p.has('binary-file') ? 'file' : undefined
  if (!p.has(kind)) return undefined
  if (kind === 'pdf' && p.has('pdf-pages')) return 'pages'
  return ({ image: 'image', pdf: 'file', audio: 'audio', video: 'video', text: 'text' } as const)[kind]
}

/**
 * Wire families and what they carry besides text (phase 1 of §13.7: images and PDFs on the
 * OpenAI-style chat wires; audio and video to judges are step 3). The runner, Hermes and
 * agent-api wires carry only `text` artifacts.
 */
export const CHAT_CARRIES: readonly ArtifactKind[] = ['image', 'pdf', 'audio', 'video']
/** Free hosts whose OpenAI layer documents image_url data URIs (OpenRouter, AI Studio, Groq, Kilo's OpenRouter-style gateway). */
export const IMAGE_HOSTS: ReadonlySet<string> = new Set(['openrouter.com', 'aistudio.google.com', 'groq.com'])
/** Hosts that document `file` parts for PDFs (OpenRouter). */
export const FILE_HOSTS: ReadonlySet<string> = new Set(['openrouter.com'])
export const AUDIO_HOSTS: ReadonlySet<string> = new Set(['openrouter.com', 'aistudio.google.com'])
export const VIDEO_HOSTS: ReadonlySet<string> = new Set(['openrouter.com'])
/**
 * What one audio or video part may weigh when sent (the providers state no numbers; Gemini
 * caps a whole inline request at 20 MB). Over it a judge skips that response with the
 * reason; it is never sent a shortened file (§13.3, no proxies).
 */
export const MEDIA_PART_MAX: Partial<Record<ArtifactKind, number>> = { audio: 20 * 1024 * 1024, video: 20 * 1024 * 1024 }
/** Formats the video_url part takes (OpenRouter). */
export const VIDEO_MIMES: ReadonlySet<string> = new Set(['video/mp4', 'video/mpeg', 'video/quicktime', 'video/webm'])

/** Catalog `in` (input modalities other than text) → artifact kinds. 'file' is a PDF part. */
export function kindsOfIn(inputs: readonly string[] | undefined): ArtifactKind[] {
  const out: ArtifactKind[] = []
  for (const m of inputs ?? []) {
    if (m === 'image') out.push('image')
    else if (m === 'file') out.push('pdf')
    else if (m === 'audio') out.push('audio')
    else if (m === 'video') out.push('video')
  }
  return out
}

/** What a seat perceives: its model's inputs that its wire carries, plus text and binary manifests. */
export function perceive(modelIn: readonly string[] | undefined, carries: readonly ArtifactKind[]): Perceive {
  const s = new Set<ArtifactKind | 'pdf-pages'>(['text', 'binary'])
  for (const k of kindsOfIn(modelIn)) if (carries.includes(k)) s.add(k)
  // §13.3: images but not files: a PDF goes as its pages (an exact rendering, `altered`).
  if (s.has('image') && !s.has('pdf')) {
    s.add('pdf')
    s.add('pdf-pages')
  }
  return s
}

/** §13.3 how many of a PDF's pages go as images (its page count when known, else the cap), and whether that cuts it. */
export function pagesOf(a: Pick<Artifact, 'meta'>): { send: number; total?: number; cut: boolean } {
  const total = a.meta?.pages
  const send = Math.min(total ?? PDF_PAGES, PDF_PAGES)
  return { send, ...(total ? { total } : {}), cut: !!total && total > PDF_PAGES }
}

/** Lay a PDF as its page images under `label`; returns whether pages were cut. */
function layPages(b: PartsBuilder, label: string, eventId: string, a: Artifact): boolean {
  const { send, total, cut } = pagesOf(a)
  b.text(`${label}, ${cut ? `pages 1–${send} of ${total}` : `${total ?? 'its'} page${total === 1 ? '' : 's'}`} as images:\n`)
  for (let i = 1; i <= send; i++) {
    const plabel = `${label}, page ${i}`
    b.artifact({ eventId, id: a.id, sha256: a.sha256, label: plabel, as: 'image', page: i, altered: `page ${i}${total ? ` of ${total}` : ''}, rendered from application/pdf` })
    b.text('\n')
  }
  if (cut) b.text(`[${label}: pages ${send + 1}–${total} not shown]\n`)
  return cut
}

/** The first stored artifact kind in `list` a seat cannot perceive, or undefined when it sees them all. */
export function unperceived(list: Artifact[] | undefined, p: Perceive): ArtifactKind | undefined {
  // An invalid artifact (an image that does not decode) goes to everyone as a line: never a skip.
  return stored(list).find((a) => !a.invalid && (!p.has(a.kind) || sendLimit(a)))?.kind
}

/** Why an artifact of a perceived kind still cannot be sent (size, format), or undefined. */
export function sendLimit(a: Artifact): string | undefined {
  const max = MEDIA_PART_MAX[a.kind]
  if (max !== undefined && a.bytes > max) return `${a.kind} over the ${Math.round(max / 1048576)} MB a judge is sent`
  if (a.kind === 'video' && !VIDEO_MIMES.has(a.mime)) return `video format ${a.mime} is not one judges take`
  return undefined
}

/** The skip reason for a response a judge cannot take whole (§13.3), or undefined. */
export function skipReason(list: Artifact[] | undefined, p: Perceive): string | undefined {
  for (const a of stored(list)) {
    if (a.invalid) continue
    if (!p.has(a.kind)) return `cannot perceive ${a.kind}`
    const limit = sendLimit(a)
    if (limit) return limit
  }
  return undefined
}

/** The input_audio format for a mime (OpenRouter passes the provider's own format names). */
export const audioFormat = (mime: string) =>
  ({ 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/flac': 'flac', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/aiff': 'aiff' })[mime] ?? mime.split('/')[1]!

/** "[response 2 · artifact 4 (image/png, 119 B) is not a decodable image]" */
export const invalidLine = (prefix: string, i: number, a: Artifact) => `[${prefix} · artifact ${i + 1} (${a.mime}, ${humanBytes(a.bytes)}) ${a.invalid}]`

/** "image" → "images" for the enough-judges line. */
export const plural = (k: ArtifactKind) => (k === 'audio' ? 'audio' : k === 'pdf' ? 'PDFs' : k === 'text' ? 'text' : `${k}s`)

// ---------------------------------------------------------------- prompt parts

/** One output as a prompt shows it: its text and its artifacts, with the event that holds them. */
export interface OutputRef {
  text: string
  eventId?: string
  artifacts?: Artifact[]
}

/** Builds message content: plain string while no artifact is added, parts once one is. */
export class PartsBuilder {
  private parts: MessagePart[] = []
  private buf = ''
  text(s: string): this {
    this.buf += s
    return this
  }
  private flush() {
    if (this.buf) this.parts.push({ type: 'text', text: this.buf })
    this.buf = ''
  }
  artifact(part: Omit<Extract<MessagePart, { type: 'artifact' }>, 'type'>): this {
    this.flush()
    this.parts.push({ type: 'artifact', ...part })
    return this
  }
  done(): string | MessagePart[] {
    if (!this.parts.length) return this.buf
    this.flush()
    return this.parts
  }
}

/** A manifest line for an artifact a recipient is not shown (no name: names leak makers). */
export function manifestLine(label: string, a: Artifact): string {
  if (a.lost) return lostLine(a)
  const dim = a.meta?.width && a.meta?.height ? `, ${a.meta.width}×${a.meta.height}` : a.meta?.pages ? `, ${a.meta.pages} pages` : ''
  return `[${label}, ${humanBytes(a.bytes)}${dim}: not shown${a.kind === 'binary' ? '; binary file' : ''}]`
}

/**
 * Lay an output's artifacts into `b` under `prefix` ("response 2"): each perceived artifact
 * as a part, labelled "response 2 · artifact 1 (image/png)"; the rest as plain lines.
 * Returns whether the recipient saw the output only in part: a lost artifact, or a binary
 * one, which no model perceives and which goes as a manifest line (§13.3 Binaries). A grade
 * on such an output is `partial`.
 */
export function layArtifacts(b: PartsBuilder, prefix: string, o: OutputRef, p: Perceive, labelOf?: (i: number, a: Artifact) => string, part: LayPart = 'all'): { lost: boolean; sourceOnly: boolean; cut: boolean } {
  let lost = false
  let sourceOnly = false
  let cut = false
  ;(o.artifacts ?? []).forEach((a, i) => {
    const label = labelOf ? labelOf(i, a) : `${prefix} · artifact ${i + 1} (${a.mime})`
    if (part !== 'all') {
      const as = !a.lost && !a.invalid && o.eventId ? asFor(a.kind, p) : undefined
      const media = !!as && as !== 'text'
      const render = as === 'text' && a.mime === 'image/svg+xml' && p.has('image')
      if (part === 'media') {
        if (as === 'pages') {
          if (layPages(b, label, o.eventId!, a)) cut = true
        } else if (media) {
          b.text(`${label}:\n`)
          const altered = as === 'image' && !WEB_IMAGES.has(a.mime) ? `converted from ${a.mime} to image/png` : undefined
          b.artifact({ eventId: o.eventId!, id: a.id, sha256: a.sha256, label, as: as as ArtifactAs, ...(altered ? { altered } : {}) })
          b.text('\n')
        } else if (render) {
          const rlabel = `${label}, rendered`
          b.text(`${rlabel}:\n`)
          b.artifact({ eventId: o.eventId!, id: a.id, sha256: a.sha256, label: rlabel, as: 'image', altered: 'rendered from image/svg+xml' })
          b.text('\n')
        }
        return
      }
      if (media) {
        b.text(`[${label}: shown in the next message]\n`)
        return
      }
      if (render) {
        b.text(`${label}:\n`)
        b.artifact({ eventId: o.eventId!, id: a.id, sha256: a.sha256, label, as: 'text' })
        b.text(`\n[${label}, rendered: shown in the next message]\n`)
        return
      }
    }
    if (a.lost) {
      lost = true
      b.text(`${lostLine(a)}\n`)
      return
    }
    if (a.invalid) {
      b.text(`${invalidLine(prefix, i, a)}\n`)
      return
    }
    const as = asFor(a.kind, p)
    if (!as || !o.eventId) {
      if (a.kind === 'binary') lost = true
      b.text(`${manifestLine(label, a)}\n`)
      return
    }
    // §13.3: a PDF to a model that takes images but not files: its pages, rendered.
    if (as === 'pages') {
      if (layPages(b, label, o.eventId, a)) cut = true
      return
    }
    b.text(`${label}:\n`)
    const altered = as === 'image' && !WEB_IMAGES.has(a.mime) ? `converted from ${a.mime} to image/png` : undefined
    b.artifact({ eventId: o.eventId, id: a.id, sha256: a.sha256, label, as, ...(altered ? { altered } : {}) })
    b.text('\n')
    if (a.mime === 'image/svg+xml' && as === 'text' && !p.has('image')) sourceOnly = true
    if (a.mime === 'image/svg+xml' && as === 'text' && p.has('image')) {
      const rlabel = `${label}, rendered`
      b.text(`${rlabel}:\n`)
      b.artifact({ eventId: o.eventId, id: a.id, sha256: a.sha256, label: rlabel, as: 'image', altered: 'rendered from image/svg+xml' })
      b.text('\n')
    }
  })
  return { lost, sourceOnly, cut }
}

/** All of an output's artifacts; or, for an assistant message, its text ('text') and its media for the next user message ('media'). */
export type LayPart = 'all' | 'text' | 'media'

/** Whether an output has anything a 'media' lay would carry for this perception. */
export function hasMediaFor(o: OutputRef, p: Perceive): boolean {
  return !!o.eventId && (o.artifacts ?? []).some((a) => {
    if (a.lost || a.invalid) return false
    const as = asFor(a.kind, p)
    return (!!as && as !== 'text') || (as === 'text' && a.mime === 'image/svg+xml' && p.has('image'))
  })
}

// ---------------------------------------------------------------- the wire

export type WirePart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }
  | { type: 'file'; file: { filename: string; file_data: string } }
  | { type: 'input_audio'; input_audio: { data: string; format: string } }
  | { type: 'video_url'; video_url: { url: string } }
export interface WireMessage {
  role: ChatMessage['role']
  content: string | WirePart[]
}

/** Resolves an artifact part to its record and bytes (this run's cache, else Storage). */
export interface ArtifactResolver {
  record(eventId: string, id: string): Artifact | undefined
  bytes(eventId: string, a: Artifact): Promise<Buffer>
}

/** A fence longer than any run of backticks in `s`. */
export function fenced(s: string): string {
  const longest = Math.max(2, ...[...s.matchAll(/`+/g)].map((m) => m[0].length))
  const f = '`'.repeat(longest + 1)
  return `${f}\n${s}${s.endsWith('\n') ? '' : '\n'}${f}`
}

/** True when any message carries an artifact part. */
export const hasArtifacts = (messages: ChatMessage[]) => messages.some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'artifact'))

/** A message's content as plain text (artifact parts as their labels): for logs, gates and parsers. */
export function plainText(content: ChatMessage['content']): string {
  if (typeof content === 'string') return content
  return content.map((p) => (p.type === 'text' ? p.text : `[${p.label}]`)).join('')
}

/**
 * Stored messages → wire messages.
 *   'chat'  OpenAI-style parts; images and PDFs as data URIs; text artifacts as fenced text.
 *   'text'  one string per message (runner, Hermes, agent-api): text artifacts fenced inline;
 *           any other part (never sent there by the skip rule) as its label.
 * `audit`: the same shape with every artifact's bytes or text replaced by its reference
 * "artifact:{eventId}/{id}#{sha256 prefix}", so `request.raw` records what was sent without
 * copying artifacts into Firestore (never base64, §13.3).
 * Messages without artifact parts come back unchanged (string content, byte-identical bodies).
 */
export async function toWire(messages: ChatMessage[], r: ArtifactResolver, mode: 'chat' | 'text', audit = false): Promise<WireMessage[]> {
  const out: WireMessage[] = []
  for (const m of messages) {
    if (typeof m.content === 'string') {
      out.push({ role: m.role, content: m.content })
      continue
    }
    const parts: WirePart[] = []
    const text = (t: string) => {
      const last = parts.at(-1)
      if (last?.type === 'text') last.text += t
      else parts.push({ type: 'text', text: t })
    }
    for (const p of m.content) {
      if (p.type === 'text') {
        text(p.text)
        continue
      }
      const a = r.record(p.eventId, p.id)
      const ref = `artifact:${p.eventId}/${p.id}#${p.sha256.slice(0, 16)}${p.page !== undefined ? `@page${p.page}` : ''}`
      if (!a) {
        text(`[${p.label}: unavailable]`)
        continue
      }
      if (p.as === 'text') {
        text(audit ? `[${ref}]` : fenced(a.text ?? (await r.bytes(p.eventId, a)).toString('utf8')))
        continue
      }
      if (mode === 'text') {
        text(`[${p.label}: not shown on this wire]`)
        continue
      }
      let data = ref
      if (!audit) {
        const raw = await r.bytes(p.eventId, a)
        // Images in formats the wires do not take go as PNG (recorded on the part as `altered`).
        if (p.as === 'image' && a.mime === 'image/svg+xml' && svgReferences(raw)) {
          text(`[${p.label}: not rendered: the SVG references external files]`)
          continue
        }
        // §13.3: a PDF page as an image, rendered here (cached by the PDF's hash and the page).
        if (p.page !== undefined) {
          try {
            data = `data:image/png;base64,${(await renderPdfPage(raw, p.page, a.sha256)).toString('base64')}`
          } catch (e) {
            text(`[${p.label}: could not be rendered: ${(e as Error).message}]`)
            continue
          }
        } else {
          const sent = p.as === 'image' ? await toWebImage(raw, a.mime) : { bytes: raw, mime: a.mime }
          data = `data:${sent.mime};base64,${sent.bytes.toString('base64')}`
        }
      }
      if (p.as === 'image') parts.push({ type: 'image_url', image_url: { url: data } })
      else if (p.as === 'file') parts.push({ type: 'file', file: { filename: `${p.label.replace(/[^\w.-]+/g, '-')}.pdf`, file_data: data } })
      else if (p.as === 'audio') parts.push({ type: 'input_audio', input_audio: { data: audit ? ref : data.slice(data.indexOf(',') + 1), format: audioFormat(a.mime) } })
      else parts.push({ type: 'video_url', video_url: { url: data } })
    }
    const onlyText = parts.every((x) => x.type === 'text')
    out.push({ role: m.role, content: mode === 'text' || onlyText ? parts.map((x) => (x.type === 'text' ? x.text : '')).join('') : parts })
  }
  return out
}

/** The non-text kinds a message list sends natively (a cascade call keeps to hosts that carry them). */
export function sentKinds(messages: ChatMessage[], r: Pick<ArtifactResolver, 'record'>): Set<ArtifactKind> {
  const k = new Set<ArtifactKind>()
  for (const m of messages)
    if (Array.isArray(m.content))
      for (const p of m.content)
        if (p.type === 'artifact' && p.as !== 'text') k.add(p.as === 'file' ? 'pdf' : p.as === 'image' || p.as === 'audio' || p.as === 'video' ? p.as : (r.record(p.eventId, p.id)?.kind ?? 'binary'))
  return k
}

/**
 * §13.9 "Anonymous attachments": every artifact part for which `line` gives a replacement becomes that text (a prompt file the runner seat has been given in its
 * work folder is named by the prompt's line, not also sent in the body); the rest stay as they are. The input is not changed.
 */
export function replaceArtifactParts(messages: ChatMessage[], line: (p: Extract<MessagePart, { type: 'artifact' }>) => string | undefined): ChatMessage[] {
  return messages.map((m) => {
    if (typeof m.content === 'string') return m
    const b = new PartsBuilder()
    for (const p of m.content) {
      if (p.type === 'text') b.text(p.text)
      else {
        const l = line(p)
        if (l !== undefined) b.text(l)
        else {
          const { type: _t, ...rest } = p
          b.artifact(rest)
        }
      }
    }
    return { role: m.role, content: b.done() }
  })
}

/** The runner refuses a request body over this (server.mjs: 16 000 000 bytes); we keep under it with room for headers' worth of slack. */
export const RUNNER_BODY_MAX = 15_500_000

/**
 * A runner request kept under RUNNER_BODY_MAX: while the body (`baseBytes` for everything but the messages, plus the messages as JSON) is over, the largest
 * inline file part (image, PDF, audio, video) becomes a text line saying it was not sent, rather than the runner answering 413. `dropped`: one line per part, for
 * the seat's trace. Text and everything else stay. The input is not changed.
 */
export function fitRunnerBody(messages: WireMessage[], baseBytes: number, max = RUNNER_BODY_MAX): { messages: WireMessage[]; dropped: string[] } {
  const size = (m: WireMessage[]) => baseBytes + Buffer.byteLength(JSON.stringify(m))
  let total = size(messages)
  if (total <= max) return { messages, dropped: [] }
  const weight = (p: WirePart): number => (p.type === 'image_url' ? p.image_url.url.length : p.type === 'file' ? p.file.file_data.length : p.type === 'input_audio' ? p.input_audio.data.length : p.type === 'video_url' ? p.video_url.url.length : 0)
  const what = (p: WirePart): string => (p.type === 'image_url' ? 'an image' : p.type === 'file' ? `the file ${p.file.filename}` : p.type === 'input_audio' ? 'an audio file' : 'a video')
  const out = messages.map((m) => (typeof m.content === 'string' ? m : { ...m, content: [...m.content] }))
  const dropped: string[] = []
  while (total > max) {
    let best: { mi: number; pi: number; w: number } | undefined
    for (const [mi, m] of out.entries())
      if (typeof m.content !== 'string')
        for (const [pi, p] of m.content.entries()) {
          const w = weight(p)
          if (w > (best?.w ?? 0)) best = { mi, pi, w }
        }
    if (!best) break
    const m = out[best.mi]!
    const parts = m.content as WirePart[]
    const p = parts[best.pi]!
    const line = `[${what(p)} (${Math.round(best.w / 1048576 * 10) / 10} MB) was not sent: the request would pass the runner's 16 MB limit]`
    parts[best.pi] = { type: 'text', text: line }
    dropped.push(`bloomwinnow: ${line.slice(1, -1)}`)
    total -= best.w
  }
  return { messages: out, dropped }
}

/**
 * The one retry after a provider rejected a call's media (§13 fix): every artifact part
 * other than text replaced by a line saying the provider could not process it. Returns the
 * new messages and the parts replaced.
 */
export function stripMedia(messages: ChatMessage[]): { messages: ChatMessage[]; stripped: Array<Extract<MessagePart, { type: 'artifact' }>> } {
  const stripped: Array<Extract<MessagePart, { type: 'artifact' }>> = []
  const out = messages.map((m) => {
    if (typeof m.content === 'string') return m
    const b = new PartsBuilder()
    for (const p of m.content) {
      if (p.type === 'text') b.text(p.text)
      else if (p.as === 'text') b.artifact({ eventId: p.eventId, id: p.id, sha256: p.sha256, label: p.label, as: p.as, ...(p.altered ? { altered: p.altered } : {}) })
      else {
        stripped.push(p)
        b.text(`[${p.label}: this model's provider could not process it, so it is not shown]`)
      }
    }
    return { role: m.role, content: b.done() }
  })
  return { messages: out, stripped }
}

/**
 * A provider's refusal of the media in a call (a 400 or 422 naming the image, file or input):
 * the same payload fails on every host, so the call is not cascaded or substituted with it.
 */
export function mediaRejected(r: { ok: boolean; error?: string; raw?: string; status?: number }): boolean {
  if (r.ok) return false
  const text = `${r.error ?? ''} ${r.raw ?? ''}`
  const badRequest = r.status === 400 || r.status === 422 || /\b(HTTP|upstream) (400|422)\b/.test(r.error ?? '')
  return badRequest && /image|picture|media|file|pdf|audio|video|decod|base64|mime|content.?type|input/i.test(text)
}

/**
 * A failed call that its media may have caused: a 400/422 naming it (mediaRejected), a server
 * error (5xx, once the call's sources are spent), or a stream cut off mid-reply. A call that
 * carried media is retried once without it on any of these (recorded as request.stripped).
 * Not a host that says it is too busy ("high demand", "overloaded"): the media had no part in
 * that, and an answer given without it would answer another question.
 */
export function mediaSuspect(r: { ok: boolean; error?: string; raw?: string; status?: number }): boolean {
  if (mediaRejected(r)) return true
  if (r.ok || /high demand|overloaded/i.test(`${r.error ?? ''} ${r.raw ?? ''}`)) return false
  const status = r.status ?? Number(/\b(?:HTTP|upstream) (5\d\d)\b/.exec(r.error ?? '')?.[1] ?? 0)
  return (status >= 500 && status < 600) || /stream ended|terminated|finish_reason: error|socket hang up|ECONNRESET|premature close/i.test(r.error ?? '')
}

/** An SVG that pulls in anything but inline data or its own fragments is not rendered (no file or URL reads). */
export function svgReferences(bytes: Buffer): boolean {
  const s = bytes.toString('utf8')
  return /\b(?:xlink:)?href\s*=\s*["'](?!\s*(?:data:|#))/i.test(s) || /url\(\s*["']?(?!\s*(?:data:|#))/i.test(s) || /<!ENTITY|<\?xml-stylesheet/i.test(s)
}
