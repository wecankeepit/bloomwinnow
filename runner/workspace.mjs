/**
 * Workspace capture (run contract §13.2): the files the agent created or changed in its
 * workspace during the run, returned on the stream as `response.artifact` events.
 *
 *   snapshot(dir)            what the workspace held before the agent started
 *   changedFiles(dir, before, limits)
 *                            files created or changed since, oldest change first, each with
 *                            its bytes or the reason they are not sent ('too-large', 'quota')
 *   streamArtifacts(write, files, opts)
 *                            the files as `response.artifact` events, base64 in chunks
 *
 * Skipped: dotfiles and dot directories, dependency and cache folders, symlinks and anything
 * that is not a regular file. The runner never touches Storage; Functions store what it sends.
 */
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, existsSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

/** Folders that hold installed dependencies or caches, never outputs. */
export const SKIP_DIRS = new Set(['node_modules', '__pycache__', 'site-packages', 'bower_components', 'venv', '.venv', 'dist-packages', '.git'])
/** Defaults when the request names no limits (Functions' §13.1 limits for a signed-in user). */
export const DEFAULT_LIMITS = { max_file_bytes: 50 * 1024 * 1024, max_total_bytes: 200 * 1024 * 1024, max_files: 20 }
/** Walk at most this many entries; records past max_files + this many are not listed. */
const MAX_ENTRIES = 20_000
const EXTRA_RECORDS = 20
export const CHUNK_BYTES = 256 * 1024

const hashOf = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')

/** Regular files under dir (relative path → {size, mtimeMs}), skipping what capture skips. */
export function walk(dir) {
  const out = new Map()
  let seen = 0
  const visit = (d) => {
    let names
    try {
      names = readdirSync(d)
    } catch {
      return
    }
    for (const name of names.sort()) {
      if (++seen > MAX_ENTRIES) return
      if (name.startsWith('.') || SKIP_DIRS.has(name)) continue
      const p = join(d, name)
      let st
      try {
        st = lstatSync(p)
      } catch {
        continue
      }
      if (st.isSymbolicLink()) continue
      if (st.isDirectory()) {
        // A Python virtualenv under any name.
        if (existsSync(join(p, 'pyvenv.cfg'))) continue
        visit(p)
      } else if (st.isFile()) out.set(relative(dir, p).split(sep).join('/'), { size: st.size, mtimeMs: st.mtimeMs })
    }
  }
  visit(dir)
  return out
}

/** The workspace before the run: relative path → {size, mtimeMs, sha256}. */
export function snapshot(dir) {
  const out = new Map()
  for (const [rel, st] of walk(dir)) {
    let sha = ''
    try {
      sha = hashOf(join(dir, rel))
    } catch {
      /* unreadable */
    }
    out.set(rel, { ...st, sha256: sha })
  }
  return out
}

/** Clamp a request's `artifacts` limits to the defaults (never above them). */
export function captureLimits(body) {
  const a = body?.artifacts ?? {}
  const pick = (k) => {
    const n = Number(a[k])
    return Number.isFinite(n) && n >= 0 ? Math.min(n, DEFAULT_LIMITS[k]) : DEFAULT_LIMITS[k]
  }
  return { max_file_bytes: pick('max_file_bytes'), max_total_bytes: pick('max_total_bytes'), max_files: pick('max_files') }
}

/**
 * Files created or changed since `before`, oldest change first. Each: {name, size, bytes}
 * or {name, size, lost}. Unchanged files (same size and hash) are not returned.
 */
export function changedFiles(dir, before, limits = DEFAULT_LIMITS, ignore = []) {
  const now = walk(dir)
  const changed = []
  // An adapter's own state in its workspace (an exact path, or a folder ending in '/').
  const ignored = (rel) => ignore.some((p) => (p.endsWith('/') ? rel.startsWith(p) : rel === p))
  for (const [rel, st] of now) {
    if (ignored(rel)) continue
    const was = before.get(rel)
    if (was && was.size === st.size && was.mtimeMs === st.mtimeMs) continue
    if (was && was.size === st.size) {
      try {
        if (hashOf(join(dir, rel)) === was.sha256) continue
      } catch {
        continue
      }
    }
    changed.push({ rel, ...st })
  }
  changed.sort((a, b) => a.mtimeMs - b.mtimeMs || (a.rel < b.rel ? -1 : 1))
  const out = []
  let total = 0
  let kept = 0
  for (const f of changed) {
    if (out.length >= limits.max_files + EXTRA_RECORDS) break
    if (f.size > limits.max_file_bytes) {
      out.push({ name: f.rel, size: f.size, lost: 'too-large' })
      continue
    }
    if (kept >= limits.max_files || total + f.size > limits.max_total_bytes) {
      out.push({ name: f.rel, size: f.size, lost: 'quota' })
      continue
    }
    let bytes
    try {
      bytes = readFileSync(join(dir, f.rel))
    } catch {
      continue
    }
    kept++
    total += bytes.length
    out.push({ name: f.rel, size: bytes.length, bytes })
  }
  return { files: out, unlisted: Math.max(0, changed.length - out.length) }
}

/**
 * Send files as `response.artifact` events: {index, name, bytes, data, last} per chunk, or one
 * {index, name, bytes, lost} for a file whose bytes are not sent. `write(s)` returns a promise
 * that resolves when the socket can take more (backpressure).
 */
export async function streamArtifacts(send, files) {
  let index = 0
  for (const f of files) {
    if (f.lost) {
      await send('response.artifact', { index, name: f.name, bytes: f.size, lost: f.lost })
      index++
      continue
    }
    const b = f.bytes
    if (!b.length) {
      await send('response.artifact', { index, name: f.name, bytes: 0, data: '', last: true })
      index++
      continue
    }
    for (let off = 0; off < b.length; off += CHUNK_BYTES) {
      const last = off + CHUNK_BYTES >= b.length
      await send('response.artifact', { index, name: f.name, bytes: b.length, data: b.subarray(off, off + CHUNK_BYTES).toString('base64'), ...(last ? { last: true } : {}) })
    }
    index++
  }
  return index
}
