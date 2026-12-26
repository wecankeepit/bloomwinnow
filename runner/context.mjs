/**
 * Site context (run contract §17, SITE_HARNESSES): files an approved client site's server-side entry names, placed in a run's work dir
 * before the CLI starts. The request carries `workspace: { sources: [...] }` (Functions' clientsites.ts chooses them; a visitor never
 * does). Two kinds:
 *
 *   { kind: 'url', url, path }                    one file over https, written at `path`
 *   { kind: 'github', repo, ref, paths? }         a public repo's archive (codeload) at `ref`, written under `<name>/`;
 *                                                 `paths` keeps only those files or folders
 *
 * A failure of one source (a bad entry, a fetch error, a size over the cap) never stops the run: a status line says why and the run goes on
 * without that source. Fetched bodies are kept per url+ref for a short time (CACHE_MS), and revalidated by ETag after it.
 *
 * A third kind, a site's document library:
 *
 *   { kind: 'library', index, into }              an index.json `{ hash, docs: [{ path, sha256, chars, … }] }` and every document it lists, from the
 *                                                 index's own origin, each path taken relative to the index's folder; written under `into/`
 *
 * A fourth kind, a visitor's attached file (§13.9 "Anonymous attachments"):
 *
 *   { kind: 'upload', url, path }                 one file of OUR OWN bucket read through Firebase's download-token address
 *                                                 https://firebasestorage.googleapis.com/v0/b/<bucket>/o/<object>?alt=media&token=<uuid>, placed at `path`,
 *                                                 which must be attachments/<name>. Nothing else is accepted: another host, bucket, scheme, port or
 *                                                 credentials; no redirect is followed. The address is a secret for the run's length: never cached, never shown
 *                                                 (the label is `path`; a token in an error message is masked). Same size caps as a url source.
 *
 * Each listed file is checked against its sha256 and skipped, with a status line, when it does not match. The whole set is kept in the runner's memory keyed on
 * the index's `hash`, so an unchanged library is not fetched again and a rebuilt one (a new hash) is. The index itself is asked again (If-None-Match) at
 * most every LIBRARY_INDEX_MS, so a rebuild is seen within about half a minute. Why memory and not Cloud Storage: the runner never touches Storage (workspace.mjs),
 * giving it a bucket would be an IAM change, and a cold start refetching a library from Hosting costs a few seconds and nothing else.
 *
 * Limits: at most MAX_SOURCES sources; MAX_FETCH_BYTES a download; MAX_UNPACKED_BYTES an archive's tar after gunzip (a zip bomb stops there);
 * MAX_PLACED_BYTES (64 MB) of files placed for one run, all sources together; a library of at most LIBRARY_MAX_DOCS documents, fetched LIBRARY_CONCURRENCY at a time.
 */
import { createHash } from 'node:crypto'
import { chownSync, mkdirSync, existsSync, writeFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { join } from 'node:path'

export const MAX_SOURCES = 8
export const MAX_FETCH_BYTES = 40 * 1024 * 1024
export const MAX_UNPACKED_BYTES = 120 * 1024 * 1024
export const MAX_PLACED_BYTES = 64 * 1024 * 1024
export const LIBRARY_MAX_DOCS = 5000
export const LIBRARY_CONCURRENCY = 4
export const LIBRARY_INDEX_MS = 30_000
export const CACHE_MS = 10 * 60_000
const CACHE_ENTRIES = 16
/** What the runner's in-memory context caches may hold in all, per cache: Cloud Run's memory is shared by every concurrent run (4 GiB, 8 at once), and its file system is memory too. */
export const CACHE_BYTES = 128 * 1024 * 1024
const FETCH_MS = 20_000
/** The one bucket an `upload` source may be read from: our own, through Firebase's download-token address (§13.9 anonymous attachments). */
export const UPLOAD_BUCKET = process.env.RUNNER_UPLOAD_BUCKET || 'your-project-id.firebasestorage.app'
const UPLOAD_HOST = 'firebasestorage.googleapis.com'
const UPLOAD_TOKEN = /^[0-9a-f-]{32,40}$/i

const REPO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\/[A-Za-z0-9._-]{1,100}$/
const REF = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/

/** A relative path of plain segments, or undefined. */
export function cleanRel(p) {
  if (typeof p !== 'string' || !p || p.length > 200 || p.includes('\\') || p.includes('\0') || p.startsWith('/')) return undefined
  const parts = p.split('/')
  return parts.every((x) => x && x !== '.' && x !== '..') ? parts.join('/') : undefined
}

const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`

/** Why a URL may not be fetched (https, no credentials, a public host name), or undefined. */
function publicHttps(u) {
  if (u.protocol !== 'https:') return 'a url source must be https'
  if (u.username || u.password) return 'a url source carries no credentials'
  const h = u.hostname.toLowerCase()
  if (!h.includes('.') || /^[\d.]+$/.test(h) || h.includes(':') || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.localhost')) return 'a url source must be a public host name'
  return undefined
}

/** One source's label for status lines, or why the entry itself is bad. */
function describe(src) {
  if (!src || typeof src !== 'object') return { error: 'not an object' }
  if (src.kind === 'url') {
    let u
    try {
      u = new URL(src.url)
    } catch {
      return { error: 'not a URL' }
    }
    const bad = publicHttps(u)
    if (bad) return { error: bad }
    if (!cleanRel(src.path)) return { error: 'path must be relative, with no .. or empty part' }
    return { label: `${u.host}${u.pathname}`, url: u.href, path: cleanRel(src.path) }
  }
  if (src.kind === 'github') {
    if (!REPO.test(src.repo ?? '')) return { error: 'repo must be owner/name' }
    if (!REF.test(src.ref ?? '') || src.ref.includes('..')) return { error: 'ref is not a plain branch, tag or commit' }
    const paths = []
    for (const p of src.paths ?? []) {
      const c = cleanRel(p)
      if (!c) return { error: `path ${JSON.stringify(p)} must be relative, with no .. or empty part` }
      paths.push(c)
    }
    return { label: `${src.repo}@${src.ref}`, url: `https://codeload.github.com/${src.repo}/tar.gz/${src.ref}`, repo: src.repo, paths }
  }
  if (src.kind === 'upload') {
    // A visitor's attached file: the address carries a one-use token, so it is never shown, cached or logged; the label is the placed name.
    let u
    try {
      u = new URL(src.url)
    } catch {
      return { error: 'not a URL' }
    }
    if (u.protocol !== 'https:' || u.hostname !== UPLOAD_HOST || u.port || u.username || u.password) return { error: `an upload source must be on https://${UPLOAD_HOST}` }
    if (!u.pathname.startsWith(`/v0/b/${UPLOAD_BUCKET}/o/`) || u.pathname.length <= `/v0/b/${UPLOAD_BUCKET}/o/`.length) return { error: 'an upload source must be an object of our own bucket' }
    if (u.searchParams.get('alt') !== 'media' || !UPLOAD_TOKEN.test(u.searchParams.get('token') ?? '')) return { error: 'an upload source needs alt=media and its token' }
    const path = cleanRel(src.path)
    if (!path || !path.startsWith('attachments/') || path.split('/').length !== 2) return { error: 'an upload is placed as attachments/<name>' }
    return { label: path, url: u.href, path, upload: true }
  }
  if (src.kind === 'library') {
    let u
    try {
      u = new URL(src.index)
    } catch {
      return { error: 'index is not a URL' }
    }
    const bad = publicHttps(u)
    if (bad) return { error: bad.replace('a url source', 'a library index') }
    const into = typeof src.into === 'string' ? src.into.replace(/\/+$/, '') : ''
    if (!cleanRel(into)) return { error: 'into must be a relative folder, with no .. or empty part' }
    return { label: `library ${u.host}${u.pathname}`, url: u.href, library: true, into }
  }
  return { error: 'unknown kind' }
}

/** A body read up to `max` bytes; throws when it is longer. */
async function readLimited(res, max) {
  const len = Number(res.headers?.get?.('content-length'))
  if (Number.isFinite(len) && len > max) throw new Error(`the download is ${mb(len)}, over the ${mb(max)} limit`)
  if (!res.body?.getReader) {
    const b = Buffer.from(await res.arrayBuffer())
    if (b.length > max) throw new Error(`the download is over the ${mb(max)} limit`)
    return b
  }
  const reader = res.body.getReader()
  const chunks = []
  let n = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    n += value.length
    if (n > max) {
      await reader.cancel().catch(() => {})
      throw new Error(`the download is over the ${mb(max)} limit`)
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks)
}

/** A source's bytes: fresh in the cache, else fetched (with If-None-Match when a stale entry has an ETag). `cached` says it was not downloaded again. */
async function bytesOf(url, o, ttl = CACHE_MS, keep = true) {
  const now = o.now()
  const hit = keep ? o.cache.get(url) : undefined
  if (hit && now - hit.at < ttl) return { buf: hit.buf, cached: true }
  const res = await o.fetch(url, {
    redirect: 'manual',
    signal: AbortSignal.timeout(FETCH_MS),
    headers: { 'User-Agent': 'bloomwinnow-runner', ...(hit?.etag ? { 'If-None-Match': hit.etag } : {}) },
  })
  if (res.status === 304 && hit) {
    hit.at = now
    return { buf: hit.buf, cached: true }
  }
  if (res.status >= 300 && res.status < 400) throw new Error(`redirected (HTTP ${res.status}); a context source is not followed to another address`)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const buf = await readLimited(res, MAX_FETCH_BYTES)
  if (!keep) return { buf, cached: false }
  o.cache.delete(url)
  o.cache.set(url, { buf, etag: res.headers?.get?.('etag') ?? undefined, at: now })
  const held = () => [...o.cache.values()].reduce((n, e) => n + e.buf.length, 0)
  while (o.cache.size > CACHE_ENTRIES || (o.cache.size > 1 && held() > CACHE_BYTES)) o.cache.delete(o.cache.keys().next().value)
  return { buf, cached: false }
}

const octal = (b, from, to) => {
  if (b[from] & 0x80) throw new Error('a file in the archive is too large')
  const t = b.toString('latin1', from, to).replace(/\0.*$/s, '').trim()
  return t ? parseInt(t, 8) : 0
}
const cstr = (b, from, to) => b.toString('utf8', from, to).replace(/\0.*$/s, '')

/** The regular files of a tar (ustar, with pax and GNU long names): [{ path, data, exec }]. Links, devices and folders are skipped. */
export function untar(tar) {
  const out = []
  let pos = 0
  let longName
  let pax = {}
  while (pos + 512 <= tar.length) {
    const h = tar.subarray(pos, pos + 512)
    if (h.every((x) => x === 0)) break
    const size = octal(h, 124, 136)
    const type = String.fromCharCode(h[156] || 48)
    const body = tar.subarray(pos + 512, pos + 512 + size)
    if (body.length < size) throw new Error('the archive ends inside a file')
    pos += 512 + Math.ceil(size / 512) * 512
    if (type === 'x') {
      // pax extended header: "<len> key=value\n" records.
      const text = body.toString('utf8')
      pax = {}
      for (let i = 0; i < text.length; ) {
        const sp = text.indexOf(' ', i)
        const len = Number(text.slice(i, sp))
        if (!(len > 0) || sp < 0) break
        const rec = text.slice(sp + 1, i + len - 1)
        const eq = rec.indexOf('=')
        if (eq > 0) pax[rec.slice(0, eq)] = rec.slice(eq + 1)
        i += len
      }
      continue
    }
    if (type === 'g') continue
    if (type === 'L') {
      longName = cstr(body, 0, body.length)
      continue
    }
    const prefix = cstr(h, 345, 500)
    const name = pax.path ?? longName ?? (prefix ? `${prefix}/${cstr(h, 0, 100)}` : cstr(h, 0, 100))
    pax = {}
    longName = undefined
    if (type === '0' || type === '7') out.push({ path: name, data: Buffer.from(body), exec: (octal(h, 100, 108) & 0o111) !== 0 })
  }
  return out
}

const sha256 = (b) => createHash('sha256').update(b).digest('hex')

/**
 * A library's files: [{ rel, data }] under `into/` (the index itself included), and the lines to say. The set is kept per index url under its `hash`
 * (`env.libraries`, a Map kept by the caller); a set with a failed fetch is not kept, so the next run tries again.
 */
async function libraryFiles(d, env) {
  const { buf: indexBuf } = await bytesOf(d.url, env, LIBRARY_INDEX_MS)
  let index
  try {
    index = JSON.parse(indexBuf.toString('utf8'))
  } catch {
    throw new Error('the index is not JSON')
  }
  const hash = typeof index?.hash === 'string' ? index.hash : ''
  if (!hash || !Array.isArray(index?.docs)) throw new Error('the index has no hash or no docs list')
  if (index.docs.length > LIBRARY_MAX_DOCS) throw new Error(`the index lists ${index.docs.length} documents; at most ${LIBRARY_MAX_DOCS} are fetched`)
  const held = env.libraries.get(d.url)
  if (held?.hash === hash) return { files: held.files, notes: held.notes, hash, cached: true }
  const base = new URL('.', d.url)
  const wanted = []
  const notes = []
  let chars = 0
  for (const e of index.docs) {
    const rel = cleanRel(e?.path)
    let url
    try {
      url = rel ? new URL(rel, base) : undefined
    } catch {
      url = undefined
    }
    if (!rel || !url || url.origin !== base.origin || typeof e.sha256 !== 'string') {
      notes.push(`${typeof e?.path === 'string' ? e.path : '(no path)'} skipped: not a file of the index's own folder with a sha256`)
      continue
    }
    chars += Number(e.chars) || 0
    wanted.push({ rel, url: url.href, sha256: e.sha256.toLowerCase() })
  }
  if (chars > MAX_PLACED_BYTES) throw new Error(`the library lists about ${mb(chars)}, over the run's ${mb(MAX_PLACED_BYTES)} limit`)
  const files = [{ rel: 'index.json', data: indexBuf }]
  let failed = 0
  let total = indexBuf.length
  let next = 0
  const worker = async () => {
    for (;;) {
      const w = wanted[next++]
      if (!w) return
      try {
        const res = await env.fetch(w.url, { redirect: 'manual', signal: AbortSignal.timeout(FETCH_MS), headers: { 'User-Agent': 'bloomwinnow-runner' } })
        if (res.status >= 300 && res.status < 400) throw new Error('redirected')
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const data = await readLimited(res, MAX_FETCH_BYTES)
        if (sha256(data) !== w.sha256) {
          notes.push(`${w.rel} skipped: its sha256 does not match the index`)
          continue
        }
        total += data.length
        if (total > MAX_PLACED_BYTES) throw new Error(`the library is over the run's ${mb(MAX_PLACED_BYTES)} limit`)
        files.push({ rel: w.rel, data })
      } catch (e) {
        failed++
        notes.push(`${w.rel} not fetched: ${e instanceof Error ? e.message : String(e)}`)
        if (total > MAX_PLACED_BYTES) next = wanted.length
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(LIBRARY_CONCURRENCY, wanted.length) }, worker))
  if (total > MAX_PLACED_BYTES) throw new Error(`the library is over the run's ${mb(MAX_PLACED_BYTES)} limit`)
  files.sort((a, b) => (a.rel < b.rel ? -1 : 1))
  if (!failed) {
    env.libraries.delete(d.url)
    env.libraries.set(d.url, { hash, files, notes })
    const bytes = () => [...env.libraries.values()].reduce((n, l) => n + l.files.reduce((m, f) => m + f.data.length, 0), 0)
    while (env.libraries.size > 4 || (env.libraries.size > 1 && bytes() > CACHE_BYTES)) env.libraries.delete(env.libraries.keys().next().value)
  }
  return { files, notes, hash, cached: false }
}

/** `rel` is kept by `paths` (none: everything): the same file or inside a listed folder. */
const kept = (rel, paths) => !paths.length || paths.some((p) => rel === p || rel.startsWith(`${p}/`))

/** The files of one source: [{ rel, data, exec }], `rel` relative to where they are written. */
function filesOf(d, buf) {
  if (d.repo) {
    let tar
    try {
      tar = gunzipSync(buf, { maxOutputLength: MAX_UNPACKED_BYTES })
    } catch (e) {
      throw new Error(e instanceof RangeError ? `the archive unpacks to over ${mb(MAX_UNPACKED_BYTES)}` : `the archive does not unpack: ${e.message}`)
    }
    const name = d.repo.split('/')[1]
    const files = []
    for (const f of untar(tar)) {
      // The archive's one top folder (`name-ref/`) is dropped.
      const slash = f.path.indexOf('/')
      const rel = slash < 0 ? undefined : cleanRel(f.path.slice(slash + 1))
      if (rel && kept(rel, d.paths)) files.push({ rel: `${name}/${rel}`, data: f.data, exec: f.exec })
    }
    return files
  }
  return [{ rel: d.path, data: buf, exec: false }]
}

/**
 * Place a request's context sources in `cwd`. `o`: { fetch, cache (a Map kept by the caller), own(path) (chown to the run's uid),
 * libraries (a Map kept by the caller, like `cache`), status(text), now }. Never throws: returns { placed: [{ label, files, bytes, cached }], failed: [{ label, why }] }.
 */
export async function placeContext(sources, cwd, o = {}) {
  const env = { fetch: o.fetch ?? fetch, cache: o.cache ?? new Map(), libraries: o.libraries ?? new Map(), own: o.own ?? ((p) => p), status: o.status ?? (() => {}), now: o.now ?? Date.now }
  const placed = []
  const failed = []
  if (sources === undefined || sources === null) return { placed, failed }
  if (!Array.isArray(sources)) {
    failed.push({ label: 'workspace', why: 'sources is not a list' })
    env.status('context: the workspace sources are not a list; the run goes on without them')
    return { placed, failed }
  }
  let total = 0
  const dirs = new Set()
  const ensureDir = (rel) => {
    let cur = cwd
    for (const part of rel.split('/')) {
      cur = join(cur, part)
      if (dirs.has(cur)) continue
      if (!existsSync(cur)) {
        mkdirSync(cur, { mode: 0o700 })
        env.own(cur)
      }
      dirs.add(cur)
    }
  }
  for (const [i, src] of sources.entries()) {
    let label = `source ${i + 1}`
    try {
      if (i >= MAX_SOURCES) throw new Error(`only the first ${MAX_SOURCES} sources are placed`)
      const d = describe(src)
      if (d.error) throw new Error(d.error)
      label = d.label
      let files
      let cached
      let hash
      if (d.library) {
        const lib = await libraryFiles(d, env)
        files = lib.files.map((f) => ({ rel: `${d.into}/${f.rel}`, data: f.data, exec: false }))
        cached = lib.cached
        hash = lib.hash
        for (const n of lib.notes.slice(0, 5)) env.status(`context: ${label}: ${n}`)
        if (lib.notes.length > 5) env.status(`context: ${label}: and ${lib.notes.length - 5} more files not placed`)
      } else {
        // An upload is private to this run: never read from or kept in the shared cache.
        const got = await bytesOf(d.url, env, CACHE_MS, !d.upload)
        cached = got.cached
        files = filesOf(d, got.buf)
      }
      const bytes = files.reduce((n, f) => n + f.data.length, 0)
      if (!files.length) throw new Error('no file matched')
      if (total + bytes > MAX_PLACED_BYTES) throw new Error(`${mb(bytes)} would put the run's context over its ${mb(MAX_PLACED_BYTES)} limit`)
      for (const f of files) {
        const at = f.rel.split('/')
        if (at.length > 1) ensureDir(at.slice(0, -1).join('/'))
        const p = join(cwd, f.rel)
        writeFileSync(p, f.data, { mode: f.exec ? 0o700 : 0o600 })
        env.own(p)
      }
      total += bytes
      placed.push({ label, files: files.length, bytes, cached })
      env.status(`context: ${label}: ${files.length} file${files.length === 1 ? '' : 's'}, ${mb(bytes)} placed in the work dir${hash ? ` (library ${hash})` : ''}${cached ? ' (kept from an earlier run)' : ''}`)
    } catch (e) {
      // A download-token address never reaches a status line, even inside an error message.
      const why = (e instanceof Error ? e.message : String(e)).replace(/token=[^&\s"')]+/gi, 'token=…').replace(/https:\/\/firebasestorage\.googleapis\.com\S*/g, '[upload address]')
      failed.push({ label, why })
      env.status(`context: ${label} not placed: ${why}; the run goes on without it`)
    }
  }
  return { placed, failed }
}

/** The chown the server passes (a run's uid), or none where the runner is not root. */
export const ownerFor = (uid) => (uid === undefined ? undefined : (p) => chownSync(p, uid, uid))
