import { DOCX_MIME, XLSX_MIME } from './artifacts.js'
import { binaryTaken } from './bridgefiles.js'
import { createHash } from 'node:crypto'
import { bridgeTakes, modeOf, modelEntryOf, resolveSeat, surfaceName, type SiteCatalog } from './bridgeseats.js'
import type { Peer } from './run-types.js'

/** §13.1 how many images an ask takes, and each image's and the whole list's size. */
export const IMAGES_MAX = 12
export const IMAGE_BYTES_MAX = 10 * 1024 * 1024
export const IMAGES_TOTAL_MAX = 60 * 1024 * 1024
/** The image types an ask takes, and the extension each is stored under. */
export const IMAGE_MIMES: Readonly<Record<string, string>> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }
/** What a mode's `takes.mimes` means when it lists none (§14.9: png, jpeg and webp). */
export const DEFAULT_TAKEN_MIMES = ['image/png', 'image/jpeg', 'image/webp'] as const
/** One image's fetch: at most this long, redirects within the allowed hosts at most this many. */
export const IMAGE_FETCH_MS = 20_000
export const IMAGE_REDIRECTS_MAX = 3
export const IMAGES_DEADLINE_MS = 900_000

export interface ImageRef {
  url: string
  mime?: string
}

export const IMAGES_LINE = `images is a list of 1 to ${IMAGES_MAX} { url, mime? }: each url an https link to a Google Cloud Storage object (storage.googleapis.com, firebasestorage.googleapis.com or *.storage.googleapis.com) that stays valid for an hour or more; mime, when given, is image/jpeg, image/png or image/webp`

/** Whether a host is one of Google Cloud Storage's (the only hosts an image link may name, also after a redirect). */
export const storageHost = (host: string): boolean => {
  const h = host.toLowerCase()
  return h === 'storage.googleapis.com' || h === 'firebasestorage.googleapis.com' || h.endsWith('.storage.googleapis.com')
}

const given = (v: unknown) => v !== undefined && v !== null

/** `images` as sent, checked by shape, count, scheme, host and declared type; no link is fetched. */
export function imagesOf(raw: unknown): { images: ImageRef[] } | { refuse: string } {
  if (!Array.isArray(raw) || !raw.length) return { refuse: IMAGES_LINE }
  if (raw.length > IMAGES_MAX) return { refuse: `images takes at most ${IMAGES_MAX} images (this has ${raw.length})` }
  const out: ImageRef[] = []
  for (const [i, x] of raw.entries()) {
    const at = `images[${i}]`
    if (!x || typeof x !== 'object' || Array.isArray(x)) return { refuse: `${at} is { url, mime? }` }
    const o = x as Record<string, unknown>
    const extra = Object.keys(o).filter((k) => k !== 'url' && k !== 'mime')
    if (extra.length) return { refuse: `${at} takes url and mime; not ${extra.slice(0, 5).join(', ')}` }
    if (typeof o.url !== 'string' || !o.url || o.url.length > 4096) return { refuse: `${at}.url is an https link (at most 4096 characters)` }
    let u: URL
    try {
      u = new URL(o.url)
    } catch {
      return { refuse: `${at}.url is not a link` }
    }
    if (u.protocol !== 'https:') return { refuse: `${at}.url is not https` }
    if (u.username || u.password || (u.port && u.port !== '443')) return { refuse: `${at}.url carries credentials or a port` }
    if (!storageHost(u.hostname)) return { refuse: `${at}.url is on ${u.hostname.slice(0, 80)}; an image link is a Google Cloud Storage one (storage.googleapis.com, firebasestorage.googleapis.com or *.storage.googleapis.com)` }
    if (given(o.mime) && (typeof o.mime !== 'string' || !IMAGE_MIMES[o.mime])) return { refuse: `${at}.mime is image/jpeg, image/png or image/webp` }
    out.push({ url: o.url, ...(typeof o.mime === 'string' ? { mime: o.mime } : {}) })
  }
  return { images: out }
}

/** A file's type by its own first bytes: JPEG, PNG or WebP; undefined for anything else. */
export function sniffImage(b: Uint8Array): keyof typeof IMAGE_MIMES | undefined {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v)) return 'image/png'
  const at = (i: number, s: string) => [...s].every((c, k) => b[i + k] === c.charCodeAt(0))
  if (b.length >= 12 && at(0, 'RIFF') && at(8, 'WEBP')) return 'image/webp'
  return undefined
}

/** One image, fetched and checked, in the caller's order (n counts from 1). */
export interface FetchedImage {
  n: number
  mime: string
  size: number
  sha256: string
  name: string
  bytes: Buffer
}

/** A refusal in words, as the caller reads it (the route makes it a 400). */
export class ImagesError extends Error {}

export type ImageFetch = (url: string, init: { redirect: 'manual'; signal: AbortSignal; headers?: Record<string, string> }) => Promise<Response>

/** The body of a response, never more than `max` + 1 bytes of it (so "over" is known without reading a huge object). */
async function readCapped(res: Response, max: number): Promise<Buffer> {
  const reader = res.body?.getReader()
  if (!reader) return Buffer.from(await res.arrayBuffer())
  const parts: Buffer[] = []
  let n = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    parts.push(Buffer.from(value))
    n += value.byteLength
    if (n > max) {
      await reader.cancel().catch(() => {})
      break
    }
  }
  return Buffer.concat(parts)
}

/**
 * Each link fetched once, in order: https and a Google Cloud Storage host at every hop (a redirect to
 * any other host is refused), a timeout, at most IMAGE_BYTES_MAX each and IMAGES_TOTAL_MAX in all, the
 * type by the file's signature (a declared `mime` that disagrees is refused), the sha256 recorded.
 * `fetchFn`: tests pass their own; nothing else is read from the network.
 */
export async function fetchImages(refs: ImageRef[], o: { fetchFn?: ImageFetch; timeoutMs?: number } = {}): Promise<FetchedImage[]> {
  const doFetch: ImageFetch = o.fetchFn ?? ((u, init) => fetch(u, init))
  const out: FetchedImage[] = []
  let total = 0
  for (const [i, ref] of refs.entries()) {
    const at = `images[${i}]`
    let url = ref.url
    let res: Response | undefined
    for (let hop = 0; hop <= IMAGE_REDIRECTS_MAX; hop++) {
      const u = new URL(url)
      if (u.protocol !== 'https:' || !storageHost(u.hostname)) throw new ImagesError(`${at} was sent on to ${u.hostname.slice(0, 80)}, which is not a Google Cloud Storage host; it is refused`)
      try {
        res = await doFetch(url, { redirect: 'manual', signal: AbortSignal.timeout(o.timeoutMs ?? IMAGE_FETCH_MS) })
      } catch (e) {
        const timedOut = (e as Error)?.name === 'TimeoutError' || (e as Error)?.name === 'AbortError'
        throw new ImagesError(`${at} could not be fetched from ${u.hostname.slice(0, 80)}: ${timedOut ? 'it took too long' : 'the connection failed'}`)
      }
      if (res.status >= 300 && res.status < 400) {
        const next = res.headers.get('location')
        if (!next) throw new ImagesError(`${at}: ${u.hostname.slice(0, 80)} sent a redirect with nowhere to go`)
        try {
          url = new URL(next, url).toString()
        } catch {
          throw new ImagesError(`${at}: ${u.hostname.slice(0, 80)} sent a redirect that is not a link`)
        }
        res = undefined
        continue
      }
      break
    }
    if (!res) throw new ImagesError(`${at} was sent on more than ${IMAGE_REDIRECTS_MAX} times; it is refused`)
    const host = new URL(url).hostname.slice(0, 80)
    if (!res.ok) throw new ImagesError(`${at} could not be fetched from ${host} (HTTP ${res.status}${res.status === 403 || res.status === 401 ? '; has the link expired?' : ''})`)
    const length = Number(res.headers.get('content-length'))
    if (Number.isFinite(length) && length > IMAGE_BYTES_MAX) throw new ImagesError(`${at} is ${Math.ceil(length / 1024 / 1024)} MB; an image can be at most ${IMAGE_BYTES_MAX / 1024 / 1024} MB`)
    const bytes = await readCapped(res, IMAGE_BYTES_MAX)
    if (bytes.length > IMAGE_BYTES_MAX) throw new ImagesError(`${at} is over ${IMAGE_BYTES_MAX / 1024 / 1024} MB; an image can be at most that`)
    if (!bytes.length) throw new ImagesError(`${at} is empty`)
    const mime = sniffImage(bytes)
    if (!mime) throw new ImagesError(`${at} is not a JPEG, PNG or WebP image (by its own bytes)`)
    if (ref.mime && ref.mime !== mime) throw new ImagesError(`${at} says ${ref.mime} but the file is ${mime}`)
    total += bytes.length
    if (total > IMAGES_TOTAL_MAX) throw new ImagesError(`the images come to more than ${IMAGES_TOTAL_MAX / 1024 / 1024} MB in all (stopped at images[${i}])`)
    out.push({ n: i + 1, mime, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), name: `image-${i + 1}.${IMAGE_MIMES[mime]}`, bytes })
  }
  return out
}

/** What a candidate must take for an ask's images: how many, which types, and the largest. */
export interface ImageNeed {
  n: number
  mimes: string[]
  maxBytes: number
}

export const needOf = (images: Array<Pick<FetchedImage, 'mime' | 'size'>>): ImageNeed => ({ n: images.length, mimes: [...new Set(images.map((x) => x.mime))], maxBytes: Math.max(0, ...images.map((x) => x.size)) })

/**
 * §15.19 D all or none, never lines: why this candidate surface cannot take the ask's images, or
 * undefined when it takes every one. Read from the catalog as onebrowser's §14.3 and §14.4 say it:
 * the resolved mode's `takes` (a program publishes it once at the top, read as its mode's) must list
 * `image` in `kinds`, every image's type in `mimes` (absent: png, jpeg, webp), a `count` of at least N
 * and a `bytes` of at least the largest, and the chat the step runs in in `chats` (bridgeTakes decides
 * that, as it does for a page upload: respond, and with a panel of more than one seat, grade and
 * synthesize too); and neither the resolved model's `models[]` entry nor a `levels` row that resolves
 * to it may say `images: false`. A seat on the harness's own default has no model to check: its
 * mode's `takes` decide.
 */
export function imagesProblem(cat: SiteCatalog, seat: Pick<Peer, 'root' | 'route' | 'model' | 'effort' | 'tools'>, need: ImageNeed, o: { alone: boolean }): string | undefined {
  const r = resolveSeat(seat, cat)
  if (!r.ok) return undefined
  const name = `${surfaceName(cat.site, cat.label)}${cat.kind === 'program' ? '' : ` ${r.mode}`}`
  const what = `${need.n} image${need.n === 1 ? '' : 's'}`
  for (const step of o.alone ? (['respond'] as const) : (['respond', 'grade', 'synthesize'] as const)) {
    const t = bridgeTakes(cat, r.mode, step, seat)
    if (!t) return `${name}: takes no file in the ${step} step, so not ${what}`
    if (!t.kinds.includes('image')) return `${name}: takes no image`
    const mimes: readonly string[] = t.mimes ?? DEFAULT_TAKEN_MIMES
    const no = need.mimes.find((m) => !mimes.includes(m))
    if (no) return `${name}: takes no ${no} (it takes ${mimes.join(', ') || 'none'})`
    if (t.count < need.n) return `${name}: takes ${t.count} file${t.count === 1 ? '' : 's'} a message, not ${what}`
    if (t.bytes < need.maxBytes) return `${name}: takes files of at most ${Math.floor(t.bytes / 1024 / 1024)} MB`
  }
  return imagesOff(cat, seat)
}

export function imagesOff(cat: SiteCatalog, seat: Pick<Peer, 'root' | 'route' | 'model' | 'effort'>): string | undefined {
  const r = resolveSeat(seat, cat)
  if (!r.ok || r.harnessDefault) return undefined
  const name = `${surfaceName(cat.site, cat.label)}${cat.kind === 'program' ? '' : ` ${r.mode}`}`
  const entry = modelEntryOf(modeOf(cat, r.mode)?.models, seat.model)
  if (entry?.images === false) return `${name}: "${entry.label}" cannot see images`
  for (const row of Object.values(cat.levels ?? {})) {
    if (!row || row.images !== false || (row.mode ?? r.mode) !== r.mode) continue
    if ((row.modelLabel && row.modelLabel === entry?.label) || (row.model && entry?.id && row.model === entry.id)) return `${name}: its level row for "${entry?.label}" says it cannot see images`
  }
  return undefined
}

/** One file a request carries, as placement checks it against a candidate (kind, type, size). */
export interface FileFacts {
  kind: string
  mime: string
  bytes: number
}

/**
 * §15.19 B/D whether a candidate's mode takes every one of these files on a respond: bridgeTakes (the
 * chat the step runs in, `takes.kinds`, `takes.count`, `takes.bytes`), an image's type in `takes.mimes`
 * (absent: png, jpeg, webp), and no `images: false` on the resolved model when one is an image. The same
 * rule as imagesProblem's, for any files.
 */
export function takesAllFiles(cat: SiteCatalog, seat: Pick<Peer, 'root' | 'route' | 'model' | 'effort' | 'tools'>, files: FileFacts[]): boolean {
  if (!files.length) return true
  const r = resolveSeat(seat, cat)
  if (!r.ok) return false
  const t = bridgeTakes(cat, r.mode, 'respond', seat)
  if (!t || files.length > t.count) return false
  const mimes: readonly string[] = t.mimes ?? DEFAULT_TAKEN_MIMES
  if (!files.every((f) => t.kinds.includes(f.kind as never) && f.bytes <= t.bytes && (f.kind !== 'image' || mimes.includes(f.mime)) && (f.kind !== 'binary' || binaryTaken(t.mimes, f.mime)))) return false
  return !(files.some((f) => f.kind === 'image') && imagesOff(cat, seat))
}

const TEXT_NAME = /\.(txt|md|markdown|csv|tsv|json|jsonl|xml|ya?ml|toml|ini|log|html?|css|jsx?|tsx?|mjs|cjs|py|rb|go|rs|java|kt|swift|c|h|cc|cpp|hpp|cs|php|sh|zsh|sql|r|tex|svg)$/i
const KIND_BY_NAME: Array<[RegExp, string, string]> = [
  [/\.pdf$/i, 'pdf', 'application/pdf'],
  [/\.png$/i, 'image', 'image/png'],
  [/\.jpe?g$/i, 'image', 'image/jpeg'],
  [/\.(mp4|m4v)$/i, 'video', 'video/mp4'],
  [/\.mov$/i, 'video', 'video/quicktime'],
  [/\.mp3$/i, 'audio', 'audio/mpeg'],
  [/\.m4a$/i, 'audio', 'audio/mp4'],
  [/\.wav$/i, 'audio', 'audio/wav'],
  [/\.docx$/i, 'binary', DOCX_MIME],
  [/\.xlsx$/i, 'binary', XLSX_MIME],
]
/**
 * §17 SITE_OWN_TOOLS: a request's attachments as a seat must take them, by the type and name the page sent (the bytes are read later, when the first leg stores them).
 * A text file is left out: it goes inside the prompt, so every seat takes it.
 */
export function attachedFacts(list: Array<{ name?: unknown; type?: unknown; size?: unknown }>): FileFacts[] {
  return list.flatMap((a): FileFacts[] => {
    const name = typeof a.name === 'string' ? a.name : ''
    const mime = (typeof a.type === 'string' ? a.type : '').toLowerCase().split(';')[0]!.trim()
    const bytes = Number(a.size) || 0
    if (mime.startsWith('text/') || mime === 'image/svg+xml' || mime === 'application/json' || TEXT_NAME.test(name)) return []
    if (mime === 'application/pdf') return [{ kind: 'pdf', mime, bytes }]
    const kind = /^(image|video|audio)\//.exec(mime)?.[1]
    if (kind) return [{ kind, mime, bytes }]
    const by = KIND_BY_NAME.find(([re]) => re.test(name))
    return [by ? { kind: by[1], mime: by[2], bytes } : { kind: 'binary', mime: mime || 'application/octet-stream', bytes }]
  })
}
/** Why this candidate does not take every one of these files, in words, or undefined (takesAllFiles decides; the rest names the first reason). */
export function filesNotTaken(cat: SiteCatalog, seat: Pick<Peer, 'root' | 'route' | 'model' | 'effort' | 'tools'>, files: FileFacts[]): string | undefined {
  if (takesAllFiles(cat, seat, files)) return undefined
  const name = surfaceName(cat.site, cat.label)
  const r = resolveSeat(seat, cat)
  const t = r.ok ? bridgeTakes(cat, r.mode, 'respond', seat) : undefined
  if (!t) return `${name} takes no files`
  if (files.length > t.count) return `${name} takes ${t.count} files a message, not ${files.length}`
  const words: Record<string, string> = { pdf: 'PDFs', image: 'pictures', video: 'videos', audio: 'audio files', binary: 'files of this type' }
  const kind = files.find((f) => !t.kinds.includes(f.kind as never) || (f.kind === 'binary' && !binaryTaken(t.mimes, f.mime)))
  if (kind) return `${name} cannot open ${words[kind.kind] ?? kind.kind} yet`
  if (files.some((f) => f.bytes > t.bytes)) return `${name} takes files of at most ${Math.floor(t.bytes / 1024 / 1024)} MB`
  const mimes: readonly string[] = t.mimes ?? DEFAULT_TAKEN_MIMES
  const type = files.find((f) => f.kind === 'image' && !mimes.includes(f.mime))
  return type ? `${name} takes no ${type.mime} pictures` : `${name}'s model at this level cannot see pictures`
}

/** §15.19 D the refusal when no plan on the channel takes the images, with why each was left out. */
export const noPlanTakesLine = (channel: string, n: number, why: string[]) => `no plan on the ${channel} channel takes ${n} image${n === 1 ? '' : 's'}${why.length ? `: ${why.join('; ')}` : ''}`
