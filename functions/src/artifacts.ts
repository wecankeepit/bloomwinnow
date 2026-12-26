/**
 * The artifact store (docs/run-contract.md §13.1): what a seat produced besides text.
 *
 *   sniff        kind, mime and extension from the leading bytes, never from the name alone
 *   ArtifactSink one event's artifacts: limits, sha256, the Storage write, `lost` on any refusal
 *   Blobs        Cloud Storage through the Admin SDK (the default bucket); a test double in tests
 *
 * A seat's output never fails because of an artifact: over a limit, or when the write fails,
 * the artifact is recorded with `lost` and the seat's output still counts.
 *
 * Firestore's 1 MiB document limit: a `text` artifact carries its content inline (`text`) only
 * while it is at most 200k characters (the contract's cap) AND the inline text on the event
 * stays at or under INLINE_TEXT_BYTES (400 KB, UTF-8). Past that the text lives in Storage only.
 */
import { createHash, randomUUID } from 'node:crypto'
import { Writable } from 'node:stream'
import sharp from 'sharp'
import type { Artifact, ArtifactKind } from './run-types.js'

export const MB = 1024 * 1024
export interface Limits {
  perArtifact: number
  perEvent: number
  count: number
}
/** §13.1 limits; anonymous accounts get the smaller ones. */
export const LIMITS: Record<'user' | 'anonymous', Limits> = {
  user: { perArtifact: 50 * MB, perEvent: 200 * MB, count: 20 },
  anonymous: { perArtifact: 10 * MB, perEvent: 40 * MB, count: 20 },
}
/** Inline `text` on one event, at most (UTF-8 bytes), so the event stays well under 1 MiB. */
export const INLINE_TEXT_BYTES = 400_000
/** The contract's per-artifact inline cap, in characters. */
export const INLINE_TEXT_CHARS = 200_000

export type LostReason = NonNullable<Artifact['lost']>

// ---------------------------------------------------------------- sniffing

export interface Sniffed {
  mime: string
  kind: ArtifactKind
  ext: string
}

const at = (b: Uint8Array, off: number, sig: number[]) => sig.every((x, i) => b[off + i] === x)
const ascii = (b: Uint8Array, off: number, s: string) => at(b, off, [...s].map((c) => c.charCodeAt(0)))

/** Magic numbers, most specific first. Executables and archives are 'binary' (never rendered). */
function magic(b: Uint8Array): Sniffed | undefined {
  if (at(b, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { mime: 'image/png', kind: 'image', ext: 'png' }
  if (at(b, 0, [0xff, 0xd8, 0xff])) return { mime: 'image/jpeg', kind: 'image', ext: 'jpg' }
  if (ascii(b, 0, 'GIF87a') || ascii(b, 0, 'GIF89a')) return { mime: 'image/gif', kind: 'image', ext: 'gif' }
  if (ascii(b, 0, 'RIFF') && ascii(b, 8, 'WEBP')) return { mime: 'image/webp', kind: 'image', ext: 'webp' }
  if (ascii(b, 0, 'RIFF') && ascii(b, 8, 'WAVE')) return { mime: 'audio/wav', kind: 'audio', ext: 'wav' }
  if (ascii(b, 0, 'RIFF') && ascii(b, 8, 'AVI ')) return { mime: 'video/x-msvideo', kind: 'video', ext: 'avi' }
  if (ascii(b, 0, 'BM') && b.length > 14) return { mime: 'image/bmp', kind: 'image', ext: 'bmp' }
  if (at(b, 0, [0x49, 0x49, 0x2a, 0x00]) || at(b, 0, [0x4d, 0x4d, 0x00, 0x2a])) return { mime: 'image/tiff', kind: 'image', ext: 'tiff' }
  if (ascii(b, 4, 'ftyp')) {
    const brand = String.fromCharCode(...b.slice(8, 12))
    if (/^(avif|avis)$/.test(brand)) return { mime: 'image/avif', kind: 'image', ext: 'avif' }
    if (/^(heic|heix|mif1|msf1|hevc)$/.test(brand)) return { mime: 'image/heic', kind: 'image', ext: 'heic' }
    if (/^(M4A |M4B )$/.test(brand)) return { mime: 'audio/mp4', kind: 'audio', ext: 'm4a' }
    if (brand === 'qt  ') return { mime: 'video/quicktime', kind: 'video', ext: 'mov' }
    if (/^3g/.test(brand)) return { mime: 'video/3gpp', kind: 'video', ext: '3gp' }
    return { mime: 'video/mp4', kind: 'video', ext: 'mp4' }
  }
  if (at(b, 0, [0x1a, 0x45, 0xdf, 0xa3])) {
    const head = String.fromCharCode(...b.slice(0, 64))
    return head.includes('webm') ? { mime: 'video/webm', kind: 'video', ext: 'webm' } : { mime: 'video/x-matroska', kind: 'video', ext: 'mkv' }
  }
  if (ascii(b, 0, 'OggS')) {
    const head = String.fromCharCode(...b.slice(0, 64))
    if (head.includes('theora')) return { mime: 'video/ogg', kind: 'video', ext: 'ogv' }
    if (head.includes('OpusHead')) return { mime: 'audio/ogg', kind: 'audio', ext: 'opus' }
    return { mime: 'audio/ogg', kind: 'audio', ext: 'ogg' }
  }
  if (ascii(b, 0, 'fLaC')) return { mime: 'audio/flac', kind: 'audio', ext: 'flac' }
  if (ascii(b, 0, 'ID3') || (b[0] === 0xff && b[1] !== undefined && (b[1] & 0xe6) === 0xe2)) return { mime: 'audio/mpeg', kind: 'audio', ext: 'mp3' }
  if (b[0] === 0xff && b[1] !== undefined && (b[1] & 0xf6) === 0xf0) return { mime: 'audio/aac', kind: 'audio', ext: 'aac' }
  if (ascii(b, 0, '%PDF-')) return { mime: 'application/pdf', kind: 'pdf', ext: 'pdf' }
  if (at(b, 0, [0x50, 0x4b, 0x03, 0x04])) {
    const office = officeOf(b)
    if (office) return office
  }
  if (at(b, 0, [0x50, 0x4b, 0x03, 0x04]) || at(b, 0, [0x50, 0x4b, 0x05, 0x06])) return { mime: 'application/zip', kind: 'binary', ext: 'zip' }
  if (at(b, 0, [0x1f, 0x8b])) return { mime: 'application/gzip', kind: 'binary', ext: 'gz' }
  if (at(b, 0, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return { mime: 'application/x-7z-compressed', kind: 'binary', ext: '7z' }
  if (ascii(b, 0, 'Rar!')) return { mime: 'application/vnd.rar', kind: 'binary', ext: 'rar' }
  if (at(b, 0, [0x42, 0x5a, 0x68])) return { mime: 'application/x-bzip2', kind: 'binary', ext: 'bz2' }
  if (at(b, 0, [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00])) return { mime: 'application/x-xz', kind: 'binary', ext: 'xz' }
  if (b.length > 262 && ascii(b, 257, 'ustar')) return { mime: 'application/x-tar', kind: 'binary', ext: 'tar' }
  if (at(b, 0, [0x7f, 0x45, 0x4c, 0x46])) return { mime: 'application/x-executable', kind: 'binary', ext: 'bin' }
  if (at(b, 0, [0xcf, 0xfa, 0xed, 0xfe]) || at(b, 0, [0xce, 0xfa, 0xed, 0xfe]) || at(b, 0, [0xca, 0xfe, 0xba, 0xbe])) return { mime: 'application/x-mach-binary', kind: 'binary', ext: 'bin' }
  if (ascii(b, 0, 'MZ')) return { mime: 'application/vnd.microsoft.portable-executable', kind: 'binary', ext: 'exe' }
  if (at(b, 0, [0x00, 0x61, 0x73, 0x6d])) return { mime: 'application/wasm', kind: 'binary', ext: 'wasm' }
  if (ascii(b, 0, 'SQLite format 3')) return { mime: 'application/vnd.sqlite3', kind: 'binary', ext: 'sqlite' }
  return undefined
}

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
function officeOf(b: Uint8Array): { mime: string; kind: 'binary'; ext: string } | undefined {
  const tail = Buffer.from(b.buffer, b.byteOffset, b.byteLength).subarray(-256 * 1024).toString('latin1')
  if (!tail.includes('[Content_Types].xml')) return undefined
  if (tail.includes('word/document.xml')) return { mime: DOCX_MIME, kind: 'binary', ext: 'docx' }
  if (tail.includes('xl/workbook.xml')) return { mime: XLSX_MIME, kind: 'binary', ext: 'xlsx' }
  return undefined
}

/** UTF-8 that decodes cleanly and has no NUL or other C0 control bytes besides tab/newline/CR/FF/ESC. */
function asText(b: Uint8Array): string | undefined {
  let s: string
  try {
    s = new TextDecoder('utf-8', { fatal: true }).decode(b)
  } catch {
    return undefined
  }
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x08\x0b\x0e-\x1a\x1c-\x1f]/.test(s)) return undefined
  return s
}

/** A text file's mime: from its content when it says (SVG, HTML, JSON), else its extension, else text/plain. */
const TEXT_EXT: Record<string, [string, string]> = {
  csv: ['text/csv', 'csv'],
  tsv: ['text/tab-separated-values', 'tsv'],
  md: ['text/markdown', 'md'],
  markdown: ['text/markdown', 'md'],
  json: ['application/json', 'json'],
  html: ['text/html', 'html'],
  htm: ['text/html', 'html'],
  xml: ['application/xml', 'xml'],
  yaml: ['application/yaml', 'yaml'],
  yml: ['application/yaml', 'yaml'],
  toml: ['application/toml', 'toml'],
  py: ['text/x-python', 'py'],
  js: ['text/javascript', 'js'],
  mjs: ['text/javascript', 'mjs'],
  ts: ['text/x-typescript', 'ts'],
  tsx: ['text/x-typescript', 'tsx'],
  jsx: ['text/javascript', 'jsx'],
  css: ['text/css', 'css'],
  sh: ['text/x-shellscript', 'sh'],
  sql: ['application/sql', 'sql'],
  c: ['text/x-c', 'c'],
  h: ['text/x-c', 'h'],
  cpp: ['text/x-c++', 'cpp'],
  rs: ['text/x-rust', 'rs'],
  go: ['text/x-go', 'go'],
  java: ['text/x-java', 'java'],
  rb: ['text/x-ruby', 'rb'],
  tex: ['application/x-tex', 'tex'],
  txt: ['text/plain', 'txt'],
  log: ['text/plain', 'log'],
}
function textMime(s: string, name: string): { mime: string; ext: string } {
  const head = s.slice(0, 4096).replace(/^﻿/, '').trimStart()
  const body = head.replace(/^<\?xml[^>]*\?>\s*/i, '').replace(/^(<!--[\s\S]*?-->\s*)+/, '').replace(/^<!DOCTYPE svg[^>]*>\s*/i, '')
  if (/^<svg[\s>]/i.test(body)) return { mime: 'image/svg+xml', ext: 'svg' }
  if (/^<!doctype html|^<html[\s>]/i.test(head)) return { mime: 'text/html', ext: 'html' }
  const ext = /\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase() ?? ''
  if (ext === 'json' || ((head.startsWith('{') || head.startsWith('[')) && !ext)) {
    try {
      JSON.parse(s)
      return { mime: 'application/json', ext: 'json' }
    } catch {
      /* not JSON after all */
    }
  }
  const hit = TEXT_EXT[ext]
  if (hit && hit[0] !== 'application/json') return { mime: hit[0], ext: hit[1] }
  return { mime: 'text/plain', ext: ext && /^[a-z0-9]{1,8}$/.test(ext) ? ext : 'txt' }
}

/** kind, mime and extension from the bytes; the name only refines a text file's subtype. */
export function sniff(bytes: Uint8Array, name = ''): Sniffed & { text?: string } {
  const m = magic(bytes)
  if (m) return m
  const s = asText(bytes)
  if (s !== undefined) return { ...textMime(s, name), kind: 'text', text: s }
  return { mime: 'application/octet-stream', kind: 'binary', ext: 'bin' }
}

/** PNG/GIF/JPEG/WebP pixel size from the header, when it is cheap to read. */
export function imageSize(b: Uint8Array, mime: string): { width: number; height: number } | undefined {
  const be32 = (o: number) => ((b[o]! << 24) | (b[o + 1]! << 16) | (b[o + 2]! << 8) | b[o + 3]!) >>> 0
  const be16 = (o: number) => (b[o]! << 8) | b[o + 1]!
  const le16 = (o: number) => b[o]! | (b[o + 1]! << 8)
  try {
    if (mime === 'image/png' && b.length >= 24) return { width: be32(16), height: be32(20) }
    if (mime === 'image/gif' && b.length >= 10) return { width: le16(6), height: le16(8) }
    if (mime === 'image/webp' && b.length >= 30) {
      const chunk = String.fromCharCode(...b.slice(12, 16))
      if (chunk === 'VP8X') return { width: 1 + (b[24]! | (b[25]! << 8) | (b[26]! << 16)), height: 1 + (b[27]! | (b[28]! << 8) | (b[29]! << 16)) }
      if (chunk === 'VP8 ') return { width: le16(26) & 0x3fff, height: le16(28) & 0x3fff }
      if (chunk === 'VP8L') {
        const v = b[21]! | (b[22]! << 8) | (b[23]! << 16) | (b[24]! << 24)
        return { width: (v & 0x3fff) + 1, height: ((v >> 14) & 0x3fff) + 1 }
      }
    }
    if (mime === 'image/jpeg') {
      let o = 2
      while (o + 9 < b.length) {
        if (b[o] !== 0xff) return undefined
        const marker = b[o + 1]!
        const len = be16(o + 2)
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: be16(o + 7), height: be16(o + 5) }
        o += 2 + len
      }
    }
  } catch {
    /* header too short */
  }
  return undefined
}

// ---------------------------------------------------------------- validity

/** The image formats chat wires take as image parts (OpenRouter: png, jpeg, webp, gif). */
export const WEB_IMAGES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

/**
 * Why the bytes are not a valid file of their sniffed kind, or undefined when they are (as
 * far as a cheap check can tell). Images are decoded by libvips (sharp), whole, at a small
 * output size; a format libvips cannot read (BMP) is reported as such. PDFs need their
 * end-of-file marker; WAV its fmt and data chunks; MP3 a valid first frame; MP4 a moov box.
 * Other audio and video formats (Ogg, FLAC, WebM, MKV, AAC) are not checked beyond their
 * signature.
 */
export async function validity(bytes: Buffer, s: Pick<Sniffed, 'kind' | 'mime'>): Promise<string | undefined> {
  if (s.kind === 'image') {
    try {
      await sharp(bytes, { failOn: 'error', limitInputPixels: 268_402_689 })
        .timeout({ seconds: 20 })
        .resize(64, 64, { fit: 'inside' })
        .raw()
        .toBuffer()
      return undefined
    } catch (e) {
      const m = (e as Error).message
      return /unsupported image format|Input buffer contains unsupported/i.test(m) ? `is an image format that cannot be decoded here (${s.mime})` : 'is not a decodable image'
    }
  }
  if (s.kind === 'pdf') {
    const tail = bytes.subarray(Math.max(0, bytes.length - 2048)).toString('latin1')
    return tail.includes('%%EOF') ? undefined : 'is not a complete PDF (no end-of-file marker)'
  }
  if (s.mime === 'audio/wav') {
    const str = bytes.toString('latin1', 0, Math.min(bytes.length, 4096))
    return bytes.length > 44 && str.includes('fmt ') && str.includes('data') ? undefined : 'is not a playable WAV (missing fmt or data chunk)'
  }
  if (s.mime === 'audio/mpeg') {
    let o = 0
    if (bytes.toString('latin1', 0, 3) === 'ID3' && bytes.length > 10) o = 10 + ((bytes[6]! << 21) | (bytes[7]! << 14) | (bytes[8]! << 7) | bytes[9]!)
    const b1 = bytes[o + 1]
    const b2 = bytes[o + 2]
    const ok = bytes[o] === 0xff && b1 !== undefined && (b1 & 0xe0) === 0xe0 && b2 !== undefined && b2 >> 4 !== 0xf && (b2 & 0x0c) !== 0x0c
    return ok ? undefined : 'is not a playable MP3 (no valid first frame)'
  }
  if (s.mime === 'video/mp4' || s.mime === 'video/quicktime' || s.mime === 'audio/mp4') {
    for (let o = 0; o + 8 <= bytes.length; ) {
      const size = bytes.readUInt32BE(o)
      const type = bytes.toString('latin1', o + 4, o + 8)
      if (type === 'moov') return undefined
      const step = size === 1 && o + 16 <= bytes.length ? Number(bytes.readBigUInt64BE(o + 8)) : size
      if (step < 8) break
      o += step
    }
    return 'is not a playable MP4 (no moov box)'
  }
  return undefined
}

/** A web image format chat wires take; others are converted to PNG when sent (an exact rendering). */
/** A converted image's longest side: at most RENDER_MAX; an SVG is drawn at least RENDER_MIN wide or tall. */
export const RENDER_MIN = 1024
export const RENDER_MAX = 2048

export async function toWebImage(bytes: Buffer, mime: string): Promise<{ bytes: Buffer; mime: string; altered?: string }> {
  if (WEB_IMAGES.has(mime)) return { bytes, mime }
  let density: number | undefined
  if (mime === 'image/svg+xml') {
    const m = await sharp(bytes, { failOn: 'error' }).metadata()
    const long = Math.max(m.width ?? 0, m.height ?? 0) || RENDER_MIN
    density = Math.max(1, Math.min(10_000, (72 * Math.min(RENDER_MAX, Math.max(RENDER_MIN, long))) / long))
  }
  const png = await sharp(bytes, { failOn: 'error', ...(density ? { density } : {}) })
    .resize({ width: RENDER_MAX, height: RENDER_MAX, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .png()
    .toBuffer()
  return { bytes: png, mime: 'image/png', altered: `converted from ${mime} to image/png` }
}

// ---------------------------------------------------------------- storage

export interface Blobs {
  save(path: string, bytes: Buffer, mime: string): Promise<void>
  load(path: string): Promise<Buffer>
  /** Delete an object; a missing one is not an error. */
  remove(path: string): Promise<void>
  /** An object's size, without reading it; undefined when there is none. */
  stat(path: string): Promise<{ size: number } | undefined>
  /**
   * §15.20 a stream written as the object, for a file too large to hold whole (a video of up to 400 MB). The returned
   * stream's `finish` means the object is stored; an error leaves none.
   */
  writer?(path: string, mime: string): Promise<import('node:stream').Writable>
  /**
   * §13.9 "Anonymous attachments": a secret read address for one of our own objects, for a runner to download it (a Firebase download token set in the object's
   * metadata, so no IAM grant is needed); `revoke` clears it. The address is never logged or stored by callers (ReadGrants, anonattach.ts).
   */
  grantRead?(path: string): Promise<ReadGrant>
  /** §15.25 the read address the object already has (the first of its download tokens), or undefined when it has none: nothing is granted or changed. */
  readUrl?(path: string): Promise<string | undefined>
}
export interface ReadGrant {
  url: string
  revoke(): Promise<void>
}

/** The project's default Firebase Storage bucket ({project}.firebasestorage.app). */
export function defaultBucketName(): string {
  if (process.env.ARTIFACT_BUCKET) return process.env.ARTIFACT_BUCKET
  let project = process.env.GCLOUD_PROJECT ?? process.env.GOOGLE_CLOUD_PROJECT
  if (!project && process.env.FIREBASE_CONFIG) {
    try {
      const c = JSON.parse(process.env.FIREBASE_CONFIG) as { storageBucket?: string; projectId?: string }
      if (c.storageBucket) return c.storageBucket
      project = c.projectId
    } catch {
      /* not JSON */
    }
  }
  return `${project ?? 'your-project-id'}.firebasestorage.app`
}

/** Cloud Storage through the Admin SDK (loaded lazily so tests never touch it). */
export function storageBlobs(bucket = defaultBucketName()): Blobs {
  const file = async (path: string) => {
    const { getStorage } = await import('firebase-admin/storage')
    return getStorage().bucket(bucket).file(path)
  }
  return {
    save: async (path, bytes, mime) => (await file(path)).save(bytes, { contentType: mime, resumable: false, metadata: { cacheControl: 'private, max-age=3600' } }),
    load: async (path) => (await (await file(path)).download())[0],
    remove: async (path) => void (await (await file(path)).delete({ ignoreNotFound: true })),
    writer: async (path, mime) => (await file(path)).createWriteStream({ contentType: mime, resumable: true, metadata: { cacheControl: 'private, max-age=3600' } }),
    grantRead: async (path) => {
      const f = await file(path)
      const token = randomUUID()
      await f.setMetadata({ metadata: { firebaseStorageDownloadTokens: token } })
      return {
        url: `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodeURIComponent(path)}?alt=media&token=${token}`,
        // A null value deletes the key.
        revoke: async () => void (await f.setMetadata({ metadata: { firebaseStorageDownloadTokens: null as unknown as string } })),
      }
    },
    readUrl: async (path) => {
      const f = await file(path)
      if (!(await f.exists())[0]) return undefined
      const token = String((await f.getMetadata())[0].metadata?.firebaseStorageDownloadTokens ?? '').split(',')[0]
      return token ? `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodeURIComponent(path)}?alt=media&token=${token}` : undefined
    },
    stat: async (path) => {
      const f = await file(path)
      const [exists] = await f.exists()
      if (!exists) return undefined
      const [m] = await f.getMetadata()
      return { size: Number(m.size) || 0 }
    },
  }
}

/** In-memory Blobs for tests and dry runs. */
export function memoryBlobs(fail?: (path: string) => boolean): Blobs & { files: Map<string, { bytes: Buffer; mime: string }>; grants: Array<{ path: string; token: string; live: boolean }> } {
  const files = new Map<string, { bytes: Buffer; mime: string }>()
  const grants: Array<{ path: string; token: string; live: boolean }> = []
  return {
    files,
    grants,
    save: async (path, bytes, mime) => {
      if (fail?.(path)) throw new Error('storage write refused')
      files.set(path, { bytes, mime })
    },
    load: async (path) => {
      const f = files.get(path)
      if (!f) throw new Error(`no such object: ${path}`)
      return f.bytes
    },
    remove: async (path) => void files.delete(path),
    stat: async (path) => {
      const f = files.get(path)
      return f ? { size: f.bytes.length } : undefined
    },
    grantRead: async (path) => {
      if (!files.has(path)) throw new Error(`no such object: ${path}`)
      const token = randomUUID()
      // As in Storage, a new token replaces the object's old one.
      for (const o of grants) if (o.path === path) o.live = false
      grants.push({ path, token, live: true })
      const g = grants.at(-1)!
      return { url: `https://firebasestorage.googleapis.com/v0/b/test-bucket/o/${encodeURIComponent(path)}?alt=media&token=${token}`, revoke: async () => void (g.live = false) }
    },
    readUrl: async (path) => {
      const g = [...grants].reverse().find((x) => x.path === path && x.live)
      return g ? `https://firebasestorage.googleapis.com/v0/b/test-bucket/o/${encodeURIComponent(path)}?alt=media&token=${g.token}` : undefined
    },
    writer: async (path, mime) => {
      if (fail?.(path)) throw new Error('storage write refused')
      const parts: Buffer[] = []
      return new Writable({
        write(chunk, _enc, cb) {
          parts.push(Buffer.from(chunk))
          cb()
        },
        final(cb) {
          files.set(path, { bytes: Buffer.concat(parts), mime })
          cb()
        },
      })
    },
  }
}

// ---------------------------------------------------------------- one event's artifacts

export interface Incoming {
  /** The name the seat gave it (a workspace path, a vendor file name) or a generated one. */
  name: string
  source: Artifact['source']
  /** The bytes; absent when they never reached us (then `lost` says why). */
  bytes?: Buffer
  /** Size claimed by the producer when the bytes were not sent (runner over its cap). */
  claimedBytes?: number
  /** A mime the producer claimed; used only when the bytes are absent. */
  claimedMime?: string
  lost?: LostReason
}

/** Where an anonymous visitor's prompt files are stored once a turn takes them (one-day lifecycle; storage.rules: the visitor's uid may read). */
export const ANON_PROMPT_PREFIX = 'artifacts-anon'

export interface SinkOptions {
  uid: string
  cid: string
  tid: string
  eid: string
  anonymous: boolean
  blobs: Blobs
  /** Bytes of every stored artifact, for this run's own later calls (graders, writers). */
  cache?: ArtifactCache
  /** Ids start after this many (a1 + offset): a prompt file keeps its attachment's place across legs (§13.9). */
  idOffset?: number
}

const kindOfMime = (mime: string): ArtifactKind =>
  mime === 'application/pdf' ? 'pdf' : mime.startsWith('image/') && mime !== 'image/svg+xml' ? 'image' : mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'audio' : mime.startsWith('text/') || mime === 'image/svg+xml' ? 'text' : 'binary'

/** One event's artifacts, in arrival order: ids a1, a2, …, limits, the write, `lost` on refusal. */
export class ArtifactSink {
  readonly list: Artifact[] = []
  private total = 0
  private inline = 0
  readonly limits: Limits
  constructor(private o: SinkOptions) {
    this.limits = LIMITS[o.anonymous ? 'anonymous' : 'user']
  }

  /** The Storage path an artifact gets. */
  path(id: string, ext: string): string {
    const o = this.o
    // An anonymous visitor's prompt files live a day (storage-lifecycle.json), not thirty: their own prefix (§13.9 "Anonymous attachments"). Their outputs stay under artifacts/.
    return `${o.anonymous && o.eid === 'prompt' ? ANON_PROMPT_PREFIX : 'artifacts'}/${o.uid}/${o.cid}/${o.tid}/${o.eid}/${id}.${ext}`
  }

  /** How many more bytes this event may store (for producers that stream, like the runner). */
  room(): { perArtifact: number; left: number; count: number } {
    return { perArtifact: this.limits.perArtifact, left: Math.max(0, this.limits.perEvent - this.total), count: Math.max(0, this.limits.count - this.kept) }
  }

  private pending = new Set<Promise<Artifact>>()
  /** Add in arrival order; `settle()` waits for every add still writing. */
  add(x: Incoming): Promise<Artifact> {
    const p = this.addNow(x)
    this.pending.add(p)
    void p.finally(() => this.pending.delete(p)).catch(() => {})
    return p
  }
  async settle(): Promise<Artifact[]> {
    while (this.pending.size) await Promise.allSettled([...this.pending])
    return this.list
  }

  /** Stored (or being stored) artifacts; reserved before the write so concurrent adds keep the limits. */
  private kept = 0

  /** Everything up to the Storage write runs synchronously: ids, order and limits follow call order. */
  private async addNow(x: Incoming): Promise<Artifact> {
    const slot = this.list.length
    const id = `a${slot + 1 + (this.o.idOffset ?? 0)}`
    const name = x.name.slice(0, 300)
    const bytes = x.bytes
    const size = bytes?.length ?? x.claimedBytes ?? 0
    const lostRecord = (lost: LostReason, mime = x.claimedMime ?? 'application/octet-stream', sha = ''): Artifact => {
      const a: Artifact = { id, kind: kindOfMime(mime), mime, name, bytes: size, sha256: sha, path: '', source: x.source, lost }
      this.list[slot] = a
      return a
    }
    if (!bytes) return lostRecord(x.lost ?? 'fetch-failed')
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    if (x.lost) return lostRecord(x.lost, x.claimedMime, sha256)
    const s = sniff(bytes, name)
    if (bytes.length > this.limits.perArtifact) return lostRecord('too-large', s.mime, sha256)
    if (this.kept >= this.limits.count || this.total + bytes.length > this.limits.perEvent) return lostRecord('quota', s.mime, sha256)
    const a: Artifact = { id, kind: s.kind, mime: s.mime, name, bytes: bytes.length, sha256, path: this.path(id, s.ext), source: x.source }
    this.list[slot] = a
    this.kept++
    this.total += bytes.length
    if (s.kind === 'image') {
      const dim = imageSize(bytes, s.mime)
      if (dim) a.meta = dim
    }
    if (s.kind === 'pdf') {
      const pages = pdfPages(bytes)
      if (pages) a.meta = { pages }
    }
    if (s.kind === 'text' && s.text !== undefined && s.text.length <= INLINE_TEXT_CHARS) {
      const b = Buffer.byteLength(s.text)
      if (this.inline + b <= INLINE_TEXT_BYTES) {
        a.text = s.text
        this.inline += b
      }
    }
    // Validity (a decodable image, a complete PDF…): an invalid artifact keeps its record and
    // bytes and is sent to models as a plain line.
    const bad = await validity(bytes, s)
    if (bad) a.invalid = bad
    try {
      await this.o.blobs.save(a.path, bytes, s.mime)
    } catch {
      if (a.text !== undefined) this.inline -= Buffer.byteLength(a.text)
      delete a.text
      a.path = ''
      a.lost = 'store-failed'
      this.kept--
      this.total -= bytes.length
      return a
    }
    this.o.cache?.put(this.o.eid, a.id, bytes)
    return a
  }
}

/** A PDF's page count from its page tree (/Type /Pages … /Count n), when it is plain to read. */
export function pdfPages(b: Uint8Array): number | undefined {
  const s = Buffer.from(b.buffer, b.byteOffset, Math.min(b.length, 4 * MB)).toString('latin1')
  let best: number | undefined
  for (const m of s.matchAll(/\/Type\s*\/Pages\b[^>]*?\/Count\s+(\d+)/g)) best = Math.max(best ?? 0, Number(m[1]))
  for (const m of s.matchAll(/\/Count\s+(\d+)[^>]*?\/Type\s*\/Pages\b/g)) best = Math.max(best ?? 0, Number(m[1]))
  return best
}

// ---------------------------------------------------------------- bytes for later calls

/**
 * The run's own artifacts' bytes, so a grader or writer in the same run is sent them without
 * a Storage read. Bounded: past `maxBytes` the oldest are dropped and read back from Storage.
 */
export class ArtifactCache {
  private map = new Map<string, Buffer>()
  private size = 0
  constructor(private maxBytes = 256 * MB) {}
  put(eid: string, id: string, bytes: Buffer) {
    const k = `${eid}/${id}`
    if (this.map.has(k)) return
    this.map.set(k, bytes)
    this.size += bytes.length
    for (const [key, b] of this.map) {
      if (this.size <= this.maxBytes) break
      this.map.delete(key)
      this.size -= b.length
    }
  }
  get(eid: string, id: string): Buffer | undefined {
    return this.map.get(`${eid}/${id}`)
  }
}

/** "[artifact a2 (video/mp4, 310 MB) was not kept: too-large]" — the plain line in a lost artifact's place. */
export function lostLine(a: Artifact): string {
  // §14.7: what a bridge site made but could not send: no bytes, size or format to state.
  if (a.lost === 'not-carried') return `[artifact ${a.id} (${a.kind === 'image' ? 'an image' : 'a file'} the site made) could not be brought back: not shown]`
  return `[artifact ${a.id} (${a.mime}, ${humanBytes(a.bytes)}) was not kept: ${a.lost}]`
}

export function humanBytes(n: number): string {
  if (n >= MB) return `${Math.round((n / MB) * 10) / 10} MB`
  if (n >= 1024) return `${Math.round(n / 1024)} KB`
  return `${n} B`
}

/** Stored (not lost) artifacts. */
export const stored = (list: Artifact[] | undefined): Artifact[] => (list ?? []).filter((a) => !a.lost)
