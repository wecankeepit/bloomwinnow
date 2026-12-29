import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { constants as fsConstants, createReadStream } from 'node:fs'
import { access, mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { Blobs } from './artifacts.js'
import { TRANSFER, type OutboxFile } from './bridgefiles.js'
import { NODE_LOST, REQUEST_FILES, bridgeTakes, chatFor, outcomeOf, FILE_ALONE, refusingLine, siteSearchOf, surfaceName, takesOf, takesStep, type Lane, type RequestBody, type SiteCatalog } from './bridgeseats.js'
import { NONE_TOOL, isProgram, programBody, withModes } from './programseats.js'
import { schemaCheck, schemaPrompt } from './frontdoor.js'
import { DEFAULT_SURFACES, insteadBlindLine, insteadLine, seatModelOf } from './harnessdefault.js'
import { insteadLevel, providerOf, type Sub } from './subseats.js'
import { outboxPath } from './bridgefiles.js'
import type { FramesDeps } from './videoframes.js'
import type { YtDeps } from './videoyt.js'
import { transcriptIn, transcriptText } from './videoframes.js'
import { fetchSource, FileRefused, type SourceFile, type VideoDeps } from './videojob.js'
import { safeText, type Refusal, type VideoAsk, type VideoSpec } from './video.js'

// ---------------------------------------------------------------- the seats

/** A web site that takes a video file on a respond, with what its catalog says it takes. */
export interface VideoSeat {
  site: string
  /** The catalog's label for the site, for words. */
  name: string
  mode: string
  /** The most bytes one video file may be (`takes.bytesByKind.video`, else `takes.bytes`, never past §13's limit for the kind it names). */
  maxBytes: number
  /** The most video seconds a request may carry (`takes.videoSeconds`); undefined when the catalog gives none. */
  maxSeconds?: number
  /** A program surface (claude-code, codex, antigravity, opencode): its request is a program's, and it is tried before a web site. */
  program?: true
  /** Whether the site hears the sound of the video: the catalog's flag (`takes.hears` and its tolerant names), else VIDEO_HEARING_SITES. */
  hears: boolean
  refusing?: string
  /**
   * §15.20 a program surface that has no default model of its own to run on (hermes: a request must name one) is asked at its level
   * DEFAULT_INSTEAD_PRIORITY, as the page and the API ask it at "default" there (subfallback.ts): the seat model as a seat names it
   * (`label:<its label>`), the level's effort when it sets one, the model's name for words, and insteadLine. Never set on a surface of
   * VIDEO_OWN_DEFAULT (they run on their own default, as before).
   */
  model?: string
  effort?: string
  modelName?: string
  instead?: string
}

export const VIDEO_OWN_DEFAULT: ReadonlySet<string> = new Set([...DEFAULT_SURFACES, 'antigravity'])

/**
 * §15.20 the model a program surface outside VIDEO_OWN_DEFAULT is asked at: resolveIn's own answer for that surface at level
 * DEFAULT_INSTEAD_PRIORITY (its levels table; a catalog with no table falls to our ranking, which a video ask does not read, so it is
 * passed over in words), or the words why it cannot be asked. Pure.
 */
export function namedModelOf(cat: SiteCatalog): Pick<VideoSeat, 'model' | 'effort' | 'modelName' | 'instead'> | { refusing: string } | undefined {
  if (!isProgram(cat) || VIDEO_OWN_DEFAULT.has(cat.site)) return undefined
  const by = providerOf(cat)
  if (!by) return undefined
  // A video is seen: a level whose model cannot see images (`images: false`) is passed by for the nearest that can (insteadLevel).
  const x = insteadLevel(cat, { sub: by.sub, site: cat.site, ...(by.inferred ? { inferred: true as const } : {}) }, {}, [], { sees: true })
  const name = surfaceName(cat.site, cat.label)
  if ('refuse' in x) return { refusing: x.refuse.startsWith(insteadBlindLine(name)) ? x.refuse : `${insteadLine(name)}, and it cannot be asked at that level now: ${x.refuse}` }
  const model = String(x.seat.model ?? '')
  return { model, ...(typeof x.seat.effort === 'string' && x.seat.effort ? { effort: x.seat.effort } : {}), modelName: model.replace(/^label:/, ''), instead: x.line }
}

export const VIDEO_HEARING_SITES: readonly string[] = ['gemini.google.com']

export function videoSeats(catalogs0: ReadonlyArray<SiteCatalog>): VideoSeat[] {
  const catalogs = catalogs0.map(withModes)
  const out: VideoSeat[] = []
  const published = catalogs.some((cat) => cat.modes.some((m) => takesOf(cat, m.id)?.hearsVideo !== undefined))
  for (const cat of catalogs) {
    for (const m of cat.modes) {
      const t = takesOf(cat, m.id)
      if (!t || !t.kinds.includes('video') || !t.chats.includes('ordinary') || !takesStep(cat, m.id, 'respond')) continue
      if (!bridgeTakes(cat, m.id, 'respond', { root: `${cat.site}@bridge`, tools: [] })?.kinds.includes('video')) continue
      const maxBytes = t.bytesByKind?.video ?? t.bytes ?? TRANSFER.perArtifact
      const named = namedModelOf(cat)
      out.push({ site: cat.site, ...(isProgram(cat) ? { program: true as const } : {}), name: typeof cat.label === 'string' && cat.label.trim() ? cat.label.trim().slice(0, 60) : cat.site, mode: m.id, maxBytes, ...(t.videoSeconds ? { maxSeconds: t.videoSeconds } : {}), hears: t.hearsVideo ?? (published ? false : VIDEO_HEARING_SITES.includes(cat.site)), ...(refusingLine(cat, m.id) ? { refusing: refusingLine(cat, m.id)! } : {}), ...(named && !('refusing' in named) ? named : {}), ...(named && 'refusing' in named && !refusingLine(cat, m.id) ? { refusing: named.refusing } : {}) })
      break
    }
  }
  return out.sort(seatOrder)
}

export const seatOrder = (a: Pick<VideoSeat, 'site' | 'program' | 'hears'>, b: Pick<VideoSeat, 'site' | 'program' | 'hears'>): number =>
  Number(!!b.program) - Number(!!a.program) || Number(b.hears) - Number(a.hears) || a.site.localeCompare(b.site)

const mb = (n: number) => `${Math.round(n / 1024 / 1024)} MB`
export const clock = (s: number): string => {
  const t = Math.max(0, Math.round(s))
  const h = Math.floor(t / 3600)
  const m = Math.floor((t % 3600) / 60)
  const sec = t % 60
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`
}

/** The seconds of video the ask names, when it names both ends (a window): else unknown here. */
export const windowSeconds = (v: Pick<VideoSpec, 'startS' | 'endS'>): number | undefined => (v.endS !== undefined ? v.endS - (v.startS ?? 0) : undefined)

/** What the web leg needs from the world (Firestore and Storage in production; a test passes its own). */
export interface VideoWebDeps {
  /** The account's bridge catalogs (`users/{uid}/bridge/v1/catalog`). */
  catalogs(uid: string): Promise<SiteCatalog[]>
  /** bridgeProblem for this one web site, as every bridge seat is checked: paired, seen, taking, the site drivable. */
  problem(uid: string, site: string): Promise<string | undefined>
  blobs: Blobs
  /** bridgeseats.enqueue: the request, in the one queue. `lane` (§14.11): a program seat's own (laneOfSeat), none for a web site. */
  enqueue(uid: string, rid: string, body: RequestBody, turn: { cid: string; tid: string; eventId: string; peerId: string }, lane?: Lane): Promise<'open' | 'queued' | 'exists' | 'expired' | 'cancelled'>
  /** The request's document as stored, or undefined. */
  request(uid: string, rid: string): Promise<Record<string, unknown> | undefined>
  close(uid: string, rid: string, why: string): Promise<boolean>
  cut: Cutter
  /** §15.20 the frames way (contact sheets as an ordinary ask); absent: only the file way. */
  frames?: FramesDeps
  yt?: YtDeps
}

export const bridgeAway = (problem: string): boolean => /has not been seen for|not taking requests|cannot drive|no machine that can use this/.test(problem)

/** `waits`: the bridge is only away for a while (not seen, not taking, signed out, out of allowance), so an ask that can wait may wait; absent: the catalog or the window says never. */
/** A seat the plan passed over on its way to the one it chose (words), so the job can say so; `program` for the channel it was on. */
export interface PlanPass {
  site: string
  program?: true
  why: string
}
export type WebPlan = { ok: true; seat: VideoSeat; cat: SiteCatalog; /** The seats before it that were passed over, each with its words. */ passed: PlanPass[] } | { ok: false; why: string; waits?: true; /** The walk: every file seat there is was already tried. */ exhausted?: true }

/**
 * Whether the web leg can take this ask now, in words: some site takes video (the catalog says so), the bridge accepts a
 * request for it now, and the window (when both ends are given) is not longer than the site's `videoSeconds`. The file's
 * own size is checked when it is found (stageVideo), since only its link says.
 */
export async function webPlan(w: Pick<VideoWebDeps, 'catalogs' | 'problem'>, uid: string, v: Pick<VideoSpec, 'startS' | 'endS'>, o: { programsOnly?: boolean; skip?: readonly string[]; /** §15.20 avoid (or Google skipped after its content refusal): the plans whose seats are left out. */ avoid?: readonly Sub[] } = {}): Promise<WebPlan> {
  const cats = (await w.catalogs(uid)).map(withModes)
  const every = videoSeats(cats).filter((s) => !o.programsOnly || s.program)
  // §15.20 avoid: a seat's plan is its catalog's own (providerOf); a seat whose plan is not known is never avoided.
  const subOf = (site: string): Sub | undefined => {
    const c = cats.find((x) => x.site === site)
    return c ? providerOf(c)?.sub : undefined
  }
  const avoidedSeat = (s: VideoSeat) => { const p = subOf(s.site); return !!p && !!o.avoid?.includes(p) }
  const all = every.filter((s) => !avoidedSeat(s))
  const avoided = every.filter(avoidedSeat)
  // §15.20 the walk: the file seats this job already tried (and whose words are in `passedOver`) are not planned again.
  const seats = all.filter((s) => !(o.skip ?? []).includes(s.site))
  if (all.length && !seats.length) return { ok: false, why: `no other file seat is left (${all.map((s) => s.name).join(', ')} already tried)`, exhausted: true }
  const why: string[] = []
  const passed: PlanPass[] = []
  const pass = (seat: VideoSeat, words: string) => {
    why.push(words)
    passed.push({ site: seat.site, ...(seat.program ? { program: true as const } : {}), why: words })
  }
  for (const s of avoided) pass(s, `${s.name}: avoided (${subOf(s.site)})`)
  if (!seats.length && avoided.length) return { ok: false, why: `every site that takes a video file is one the ask avoids (${avoided.map((s) => s.name).join(', ')})` }
  if (!seats.length) return { ok: false, why: o.programsOnly ? "no program on your bridge takes a video file (its catalog's `takes` lists no video)" : "no site on your bridge takes a video file (its catalog's `takes` lists no video)" }
  let waits = false
  for (const seat of seats) {
    const secs = windowSeconds(v)
    if (seat.maxSeconds && secs !== undefined && secs > seat.maxSeconds) {
      pass(seat, `${seat.name}: takes at most ${seat.maxSeconds / 60} minutes of video a request; the window is ${clock(secs)}`)
      continue
    }
    if (seat.refusing) {
      pass(seat, `${seat.name}: ${seat.refusing}`)
      continue
    }
    const problem = await w.problem(uid, seat.site)
    if (problem) {
      pass(seat, `${seat.name}: ${problem}`)
      if (bridgeAway(problem)) waits = true
      continue
    }
    return { ok: true, seat, cat: cats.find((c) => c.site === seat.site)!, passed }
  }
  return { ok: false, why: why.join('; '), ...(waits ? { waits: true as const } : {}) }
}

// ---------------------------------------------------------------- the cut

/** A window cut out of a file by stream copy: a file on this machine's disk, and its removal. */
export interface Cut {
  path: string
  bytes: number
  /**
   * Where the clip really starts in the original video, in seconds: a stream copy starts at the keyframe at or before the asked
   * start, so this can be earlier than asked. Measured by ffmpeg itself (probeStart); absent when it could not be (then the
   * prompt says the clip may begin a few seconds early). 0 for a window that starts at the beginning.
   */
  startS?: number
  cleanup(): Promise<void>
}

/** `cut` throws a CutRefused to say why in words (nothing was sent); any other error is ours. */
export class CutRefused extends Error {}

export type Cutter = (src: { url: string; mime: string; startS?: number; endS?: number; maxBytes: number }) => Promise<Cut>

/** How long the cut may run, and the types a stream copy keeps as they are (the container is the input's). */
export const CUT_MS = 240_000
const CUT_EXT: Readonly<Record<string, string>> = { 'video/mp4': 'mp4', 'video/mov': 'mov', 'video/webm': 'webm' }

/** ffmpeg's own words with every link taken out (an input link is signed). */
const scrub = (s: string) => safeText(s.replace(/https?:\/\/\S+/g, '[link]'), 200)

/**
 * The window cut with ffmpeg: `-ss` before `-i` (a seek, not a read: over https ffmpeg asks for byte ranges, so the whole
 * object is not downloaded) and `-c copy` (no re-encoding, so seconds, not minutes). A stream copy starts at the keyframe at
 * or before `start`: the file may begin a keyframe interval (usually 2 to 10 seconds) early, and the prompt says so.
 * The output is a file in /tmp (on Cloud Functions /tmp is memory: the window's bytes count against the function's memory;
 * `-fs` stops it at `maxBytes` and a file that reaches it is refused, never sent cut short).
 * Only `protocols` are opened (https, as the caller's link is); the input's own redirects are not followed past a vetted host
 * by us (videojob fetchSource resolved them), and ffmpeg's stderr is never returned unscrubbed.
 */
export function ffmpegCutter(o: { bin: string; protocols?: string; dir?: string; timeoutMs?: number }): Cutter {
  const probe = (url: string, at: number) => probeStart(o.bin, url, at, o.protocols ?? 'https,tcp,tls,crypto', o.timeoutMs ?? CUT_MS)
  return async (src) => {
    const ext = CUT_EXT[src.mime]
    if (!ext) throw new CutRefused(`a window can be cut from ${Object.values(CUT_EXT).join(', ')} files here, not ${src.mime.replace('video/', '')}; send the whole file, or a cut of your own`)
    const dir = await mkdtemp(join(o.dir ?? tmpdir(), 'vidcut-'))
    const out = join(dir, `cut.${ext}`)
    const cleanup = () => rm(dir, { recursive: true, force: true })
    // The keyframe a copy will really start at (the first packet at or after a seek to `start`, read with the original's own
    // timestamps), so the prompt can say where the clip is exactly and the cut then ends where the caller asked (`end`).
    const wanted = src.startS ?? 0
    const real = wanted > 0 ? await probe(src.url, wanted) : 0
    const from = real ?? wanted
    const dur = src.endS !== undefined ? Math.max(0.1, src.endS - from) : undefined
    const args = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', o.protocols ?? 'https,tcp,tls,crypto', ...(from > 0 ? ['-ss', String(from)] : []), '-i', src.url, ...(dur !== undefined ? ['-t', String(dur)] : []), '-c', 'copy', '-avoid_negative_ts', 'make_zero', '-fs', String(src.maxBytes), '-y', out]
    try {
      const err = await new Promise<string | undefined>((resolve, reject) => {
        const p = spawn(o.bin, args, { stdio: ['ignore', 'ignore', 'pipe'], env: { PATH: process.env.PATH ?? '' } })
        let said = ''
        p.stderr.on('data', (b: Buffer) => {
          if (said.length < 4000) said += b.toString('utf8')
        })
        const timer = setTimeout(() => {
          p.kill('SIGKILL')
          resolve('ffmpeg took too long')
        }, o.timeoutMs ?? CUT_MS)
        p.on('error', (e) => {
          clearTimeout(timer)
          reject(e)
        })
        p.on('close', (code, signal) => {
          clearTimeout(timer)
          resolve(code === 0 ? undefined : scrub(said.trim().split('\n').slice(-1)[0] || (signal ? `ffmpeg was stopped by ${signal}` : `ffmpeg stopped with ${code}`)))
        })
      })
      if (err) throw new CutRefused(`the window could not be cut from the file (${err})`)
      const size = (await stat(out).catch(() => undefined))?.size ?? 0
      if (!size) throw new CutRefused('the window could not be cut from the file (ffmpeg wrote nothing)')
      if (size >= src.maxBytes) throw new CutRefused(`the window is over ${mb(src.maxBytes)} cut out of this file: ask for a shorter one`)
      return { path: out, bytes: size, cleanup, ...(real !== undefined ? { startS: real } : {}) }
    } catch (e) {
      await cleanup().catch(() => {})
      throw e
    }
  }
}

/**
 * The original-timeline time of the keyframe a stream copy will start at when it seeks to `at`: ffmpeg is asked to read one
 * video packet after the seek, with `-copyts` (the original's timestamps kept), written as `framecrc` text on stdout, whose first
 * line is `stream, dts, pts, ...` in the time base given on a `#tb` line. Rounded UP to a millisecond, so seeking to it again lands on
 * that same keyframe. undefined when it cannot be read (any failure: the caller then says the clip may start early). Reads a few
 * bytes of the object (ranges); never returns the link.
 */
export function probeStart(bin: string, url: string, at: number, protocols: string, timeoutMs: number): Promise<number | undefined> {
  return new Promise((resolve) => {
    const args = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', protocols, '-ss', String(at), '-i', url, '-map', '0:v:0', '-c', 'copy', '-frames:v', '1', '-copyts', '-f', 'framecrc', '-']
    let p
    try {
      p = spawn(bin, args, { stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: process.env.PATH ?? '' } })
    } catch {
      return resolve(undefined)
    }
    let said = ''
    p.stdout.on('data', (b: Buffer) => {
      if (said.length < 8000) said += b.toString('utf8')
    })
    const timer = setTimeout(() => {
      p.kill('SIGKILL')
      resolve(undefined)
    }, Math.min(timeoutMs, 60_000))
    p.on('error', () => {
      clearTimeout(timer)
      resolve(undefined)
    })
    p.on('close', (code) => {
      clearTimeout(timer)
      resolve(code === 0 ? parseFramecrc(said, at) : undefined)
    })
  })
}

/** The first packet's pts, in seconds, from `framecrc` text; undefined when it is not there, or it is not at or before `at` + a millisecond. */
export function parseFramecrc(text: string, at: number): number | undefined {
  const tb = /^#tb 0: (\d+)\/(\d+)/m.exec(text)
  const line = /^0,\s*(-?\d+),\s*(-?\d+),/m.exec(text)
  if (!tb || !line) return undefined
  const sec = (Number(line[2]) * Number(tb[1])) / Number(tb[2])
  if (!Number.isFinite(sec) || sec < 0 || sec > at + 0.001) return undefined
  return Math.ceil(sec * 1000) / 1000
}

export const SYSTEM_FFMPEG = '/usr/bin/ffmpeg'

const runnable = async (path: string): Promise<boolean> => {
  try {
    await access(path, fsConstants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * The ffmpeg this server has: `FFMPEG_PATH`, else the base image's (`SYSTEM_FFMPEG`, when it can be run), else the
 * `ffmpeg-static` package (a dependency of functions, for a machine without one: its binary crashes in the deployed
 * sandbox, so production never reaches it while the base image has ffmpeg), else none. With none a window is refused in
 * words and a whole file still goes.
 */
export async function ffmpegBin(env: Record<string, string | undefined> = process.env, canRun: (path: string) => Promise<boolean> = runnable): Promise<string | undefined> {
  if (env.FFMPEG_PATH) return env.FFMPEG_PATH
  if (await canRun(SYSTEM_FFMPEG)) return SYSTEM_FFMPEG
  try {
    const name = 'ffmpeg-static'
    const m = (await import(name)) as { default?: unknown }
    return typeof m.default === 'string' && m.default ? m.default : undefined
  } catch {
    return undefined
  }
}

/** The cutter production uses: ffmpeg when there is one, else a refusal in words (only asked when a window is). */
export const defaultCutter: Cutter = async (src) => {
  const bin = await ffmpegBin()
  if (!bin) throw new CutRefused('cutting a window out of a file is not available on this server yet: send the whole file, or a cut of your own')
  return ffmpegCutter({ bin })(src)
}

// ---------------------------------------------------------------- the outbox

/** Counts and hashes what passes, and stops it past `max` bytes. */
export function meter(max: number) {
  const hash = createHash('sha256')
  let bytes = 0
  const t = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      bytes += chunk.length
      if (bytes > max) return cb(new FileRefused(`the video file is over the ${mb(max)} the site takes`))
      hash.update(chunk)
      cb(null, chunk)
    },
  })
  return { t, done: () => ({ bytes, sha256: hash.digest('hex') }) }
}

export type Staged = { file: OutboxFile; cut: boolean; /** where a cut clip really starts in the original, in seconds (measured), when it is known */ startS?: number }

/**
 * The caller's file written to the bridge outbox as file 1 of request `rid`: found (fetchSource: https and Google Cloud
 * Storage hosts at every hop, a type from the list, a length), its size checked against the site's cap before a byte is read,
 * then either streamed whole to the outbox, or, when the ask has a window, cut first (the object is not downloaded whole:
 * ffmpeg seeks into it) and the cut streamed. Never held whole in memory. Throws FileRefused / CutRefused in words.
 */
export async function stageVideo(d: Pick<VideoDeps, 'source'>, w: Pick<VideoWebDeps, 'blobs' | 'cut'>, o: { uid: string; rid: string; spec: VideoSpec; seat: VideoSeat }): Promise<Staged> {
  const { spec, seat } = o
  const windowed = spec.startS !== undefined || spec.endS !== undefined
  const src: SourceFile = await fetchSource(d, spec)
  // A whole file goes as it is: its size must fit before anything is read. A window is cut out of it, so its own size is checked after.
  if (!windowed && src.size > seat.maxBytes) {
    await src.res.body?.cancel().catch(() => {})
    throw new FileRefused(`the video file is ${mb(src.size)}; ${seat.name} takes video files of at most ${mb(seat.maxBytes)}${spec.startS === undefined ? ' (send start and end to have a window cut out of it)' : ''}`)
  }
  const mime = src.mime
  const path = outboxPath(o.uid, o.rid, 1)
  const writer = w.blobs.writer
  if (!writer) throw new Error('the blob store cannot write a stream')
  let from: Readable
  let cleanup = async () => {}
  let cap = seat.maxBytes
  let startS: number | undefined
  if (windowed) {
    // The object's body is not needed: ffmpeg reads the ranges it wants from the vetted link.
    await src.res.body?.cancel().catch(() => {})
    const cut = await w.cut({ url: src.url, mime, ...(spec.startS !== undefined ? { startS: spec.startS } : {}), ...(spec.endS !== undefined ? { endS: spec.endS } : {}), maxBytes: seat.maxBytes })
    from = createReadStream(cut.path)
    cleanup = cut.cleanup
    cap = Math.min(cap, cut.bytes)
    startS = cut.startS
  } else {
    from = Readable.fromWeb(src.res.body as never)
  }
  try {
    const m = meter(cap)
    await pipeline(from, m.t, await writer(path, mime))
    const got = m.done()
    if (!got.bytes) throw new FileRefused('the video file was empty')
    const ext = mime === 'video/mp4' ? 'mp4' : mime.slice(mime.indexOf('/') + 1)
    return { file: { n: 1, kind: 'video', mime, bytes: got.bytes, sha256: got.sha256, name: `video.${ext}`, path }, cut: windowed, ...(startS !== undefined ? { startS } : {}) }
  } catch (e) {
    await w.blobs.remove(path).catch(() => {})
    throw e
  } finally {
    await cleanup().catch(() => {})
  }
}

// ---------------------------------------------------------------- the request

/** Seconds as the caller would write them: whole, or to the hundredth. */
const secs = (n: number) => String(Number(n.toFixed(2)))

export function windowLine(v: Pick<VideoSpec, 'startS' | 'endS'>, real?: number): string | undefined {
  if (v.startS === undefined && v.endS === undefined) return undefined
  const from = real ?? v.startS ?? 0
  const where = v.endS !== undefined ? `${secs(from)}\u2013${secs(v.endS)} s` : `${secs(from)} s to its end`
  const hedge = real === undefined && from > 0 ? ` The clip may begin a few seconds before ${secs(from)} s.` : ''
  return `This clip is ${where} of the original video; give every time in the original video's timeline (0 is the start of the original video, not of this clip).${hedge} `
}

/**
 * §15.20 what a file seat that does NOT hear the sound is told about it: the caller's transcript lines inside the clip, with their times
 * (in the original video's timeline), or that there is no sound to go by and not to guess. A seat that hears is told nothing. Pure.
 */
export function soundLine(v: Pick<VideoSpec, 'startS' | 'endS' | 'transcript'>, seat: Pick<VideoSeat, 'hears'>, realStartS?: number): string {
  if (seat.hears) return ''
  const lines = transcriptIn(v.transcript, realStartS ?? v.startS ?? 0, v.endS ?? Number.POSITIVE_INFINITY)
  if (lines.length) return `You cannot hear the sound of this video here. What was said, from a transcript the caller sent (the part inside this clip; times in the original video's timeline):\n${transcriptText(lines)}\n\n`
  return v.transcript?.length ? 'You cannot hear the sound of this video here, and the caller\'s transcript has nothing inside this clip: do not guess what was said.\n\n' : 'You cannot hear the sound of this video here and there is no transcript: do not guess what was said.\n\n'
}

/** Whether the answer is one that heard what was said: the seat hears the sound, or a transcript line was inside the clip. */
export const heardOf = (v: Pick<VideoSpec, 'startS' | 'endS' | 'transcript'>, seat: Pick<VideoSeat, 'hears'>, realStartS?: number): boolean =>
  seat.hears || transcriptIn(v.transcript, realStartS ?? v.startS ?? 0, v.endS ?? Number.POSITIVE_INFINITY).length > 0

/** The one bridge request: respond, an ordinary chat as by hand, no tools, the site's own default model, the file. */
export function webBody(ask: Pick<VideoAsk, 'prompt' | 'outputSchema' | 'video'>, seat: VideoSeat, cat: SiteCatalog | undefined, file: OutboxFile, realStartS?: number): RequestBody {
  // A site whose web search cannot be turned off is asked for its acceptance (acceptSiteSearch, below) and still told to answer from the file alone.
  const alone = siteSearchOf(cat, seat.mode).acceptSiteSearch ? `${FILE_ALONE}\n\n` : ''
  const said = `${alone}${windowLine(ask.video, realStartS) ?? ''}${soundLine(ask.video, seat, realStartS)}${ask.prompt}`
  const content = ask.outputSchema ? schemaPrompt(said, ask.outputSchema) : said
  // A program's request is a program's (programBody: its tools open the file, no `chat`); a site's is the web seat's.
  if (seat.program) return programBody({ site: seat.site, catalog: cat, mode: seat.mode, step: 'respond', seat: { route: seat.mode, tools: undefined, model: seat.model, permissions: undefined }, ...(seat.effort ? { effort: seat.effort } : {}), input: [{ role: 'user', content }], files: [file], grounding: false, images: true })
  const chat = chatFor('respond', cat, seat.mode, { root: `${seat.site}@bridge`, tools: [] })
  return { site: seat.site, mode: seat.mode, tools: [], ...(chat ? { chat } : {}), input: [{ role: 'user', content }], step: 'respond', deadline_ms: null, ...siteSearchOf(cat, seat.mode), [REQUEST_FILES]: [file] }
}

/** The request's id: the job's, so a step that runs twice writes (and finds) the one request. */
/**
 * The file request's id: the job's; the n-th file seat of a walk (n seats already passed over) has its own, so a step that runs twice
 * finds the request of the seat it is on and never the one before it.
 */
export const webRequestId = (jobId: string, n = 0) => (n > 0 ? `brq_video_${jobId}_s${n}` : `brq_video_${jobId}`)

// ---------------------------------------------------------------- the answer

export interface WebAnswer {
  /** The job's end: done with an answer, refused (the file was refused before anything was read: our 400's kind), or failed. */
  status: 'done' | 'refused' | 'failed'
  answer?: string
  seat: { surface: string; mode: string; model?: string; /** §15.20 the program had no default model and was asked at its level 3 (insteadLine). */ instead?: string; level?: string; /** The program picked its own model and effort (`by.default`). */ default?: true;  defaultModel?: string; defaultEffort?: string; tools?: unknown[]; searched?: boolean | null }
  cut?: unknown
  usage?: Record<string, unknown>
  error?: string
  fileRefused?: true
  refusal?: Refusal
  retryable?: boolean
  /** A content refusal (prohibited, recitation): final, never passed to another channel (it would refuse on the API too, and cost money). */
  final?: true
}

export type WebFailure = { class: 'seat' } | { class: 'content'; refusal: 'prohibited' | 'recitation' }
export const classifyWebFailure = (f: { code?: string; kind?: string; message?: string }): WebFailure => {
  // Multi-node phase 0 (multi-node.md §10.5): a lost node is a seat error, never content, whatever kind it carries.
  if (f.code === NODE_LOST) return { class: 'seat' }
  if (f.kind === 'refused_policy') return { class: 'content', refusal: 'prohibited' }
  if (f.kind === 'recitation') return { class: 'content', refusal: 'recitation' }
  return { class: 'seat' }
}

export function toolsUsed(raw: unknown): { tools: unknown[]; searched: boolean } | undefined {
  if (!Array.isArray(raw)) return undefined
  const tools = raw.slice(0, 20).flatMap((t): unknown[] => (typeof t === 'string' ? [t.slice(0, 120)] : t && typeof t === 'object' && !Array.isArray(t) && JSON.stringify(t).length <= 300 ? [t] : []))
  const isSearch = (t: unknown): boolean => {
    if (typeof t === 'string') return /web.?search|^search$/i.test(t.trim())
    const o = t as Record<string, unknown>
    return o.does === 'search' || [o.label, o.name].some((x) => typeof x === 'string' && /web.?search|^search$/i.test(x.trim()))
  }
  return { tools, searched: tools.some(isSearch) }
}

const str = (v: unknown, n = 120): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : undefined)

/** What the job keeps of the request it wrote (`web`): where it went, and the model it named where the seat had no default of its own. */
export const webRefOf = (rid: string, seat: Pick<VideoSeat, 'site' | 'mode' | 'modelName' | 'instead'>): { requestId: string; site: string; mode: string; model?: string; instead?: string } => ({
  requestId: rid,
  site: seat.site,
  mode: seat.mode,
  ...(seat.modelName ? { model: seat.modelName } : {}),
  ...(seat.instead ? { instead: seat.instead } : {}),
})

export function withAsked(a: WebAnswer, ref: { model?: string; instead?: string } | undefined): WebAnswer {
  if (!ref || (!ref.model && !ref.instead)) return a
  return { ...a, seat: { ...a.seat, ...(a.seat.model === undefined && ref.model ? { model: ref.model } : {}), ...(ref.instead ? { instead: ref.instead } : {}) } }
}

export function webOutcome(rec: Record<string, unknown>, site: string, mode: string, classify: typeof classifyWebFailure = classifyWebFailure): WebAnswer {
  const out = outcomeOf(rec)
  const by = out.record.by && typeof out.record.by === 'object' ? (out.record.by as Record<string, unknown>) : {}
  const surface = str(rec.surface, 100) ?? site
  const used = toolsUsed(by.tools)
  const seat: WebAnswer['seat'] = { surface, mode, ...(seatModelOf(by) ? { model: seatModelOf(by)! } : {}), ...(str(by.effort, 40) ? { level: str(by.effort, 40)! } : {}), ...(by.default === true ? { default: true as const } : {}), ...(str(by.defaultModel) ? { defaultModel: str(by.defaultModel)! } : {}), ...(str(by.defaultEffort, 40) ? { defaultEffort: str(by.defaultEffort, 40)! } : {}), ...(used ? { tools: used.tools } : {}), searched: used ? used.searched : null }
  const cut = Array.isArray(by.cut) && by.cut.length ? { cut: by.cut } : {}
  const usage = out.record.usage ? { usage: out.record.usage } : {}
  if (out.ok) return { status: 'done', answer: out.text, seat, ...cut, ...usage }
  const words = (out.error ?? out.record.status).replace(/^bridge: /, '')
  if (out.record.code === 'file_refused' && ['size', 'type', 'count'].includes(out.record.kind ?? '')) return { status: 'refused', fileRefused: true, error: safeText(words, 400), seat, ...cut }
  const c = classify({ ...(out.record.code ? { code: out.record.code } : {}), ...(out.record.kind ? { kind: out.record.kind } : {}), message: words })
  if (c.class === 'content') return { status: 'failed', error: safeText(words, 400), refusal: { kind: c.refusal, detail: safeText(words, 300) }, retryable: false, final: true, seat, ...cut, ...usage }
  const retryable = out.record.retry === true || out.record.status === 'expired'
  return { status: 'failed', error: safeText(words, 400), refusal: { kind: 'seat_error', detail: safeText(words, 300) }, retryable, seat, ...cut, ...usage }
}

// ---------------------------------------------------------------- the reply that does not fit the schema

export function replyShapeOf(reply: string, schemaJson: string): 'json-invalid' | 'prose' | undefined {
  if (schemaCheck(reply, schemaJson).schemaOk) return undefined
  const t = reply.trim()
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n?```$/i.exec(t)
  const body = (fenced ? fenced[1]! : t).trim()
  if (/^[{[]/.test(body)) return 'json-invalid'
  if (/\{\s*"[^"\n]*"\s*:/.test(t)) return 'json-invalid'
  return 'prose'
}

/** How much of a reply the repair request quotes back. */
export const REPAIR_QUOTE_MAX = 30_000

/**
 * The repair step's request: ONE more respond, in a new chat and with no file (the site's chat is not ours to continue, and the
 * video is not sent twice): the earlier question, the reply, the errors, and the instruction to answer again in the format. It
 * can set a reply right; it cannot watch the video again.
 */
export function repairBody(ask: Pick<VideoAsk, 'prompt' | 'outputSchema' | 'video'>, seat: VideoSeat, cat: SiteCatalog | undefined, reply: string, errors: string[], realStartS?: number): RequestBody {
  const said = `${windowLine(ask.video, realStartS) ?? ''}${ask.prompt}`
  const content = schemaPrompt(`You were asked this about a video (you watched it; it is not attached again):\n\n${said}\n\nYour reply was:\n\n${reply.slice(0, REPAIR_QUOTE_MAX)}\n\nThat reply does not fit the format asked for (${errors.slice(0, 5).join('; ') || 'it is not the JSON asked for'}). Give the same answer again, corrected.`, ask.outputSchema!)
  if (seat.program) return programBody({ site: seat.site, catalog: cat, mode: seat.mode, step: 'respond', seat: { route: seat.mode, tools: [NONE_TOOL], model: seat.model, permissions: undefined }, ...(seat.effort ? { effort: seat.effort } : {}), input: [{ role: 'user', content }], grounding: false })
  const chat = chatFor('respond', cat, seat.mode, { root: `${seat.site}@bridge`, tools: [] })
  return { site: seat.site, mode: seat.mode, tools: [], ...(chat ? { chat } : {}), input: [{ role: 'user', content }], step: 'respond', deadline_ms: null, ...siteSearchOf(cat, seat.mode) }
}

/** The repair request's id: the job's, so a step that runs twice finds it. */
export const repairRequestId = (jobId: string) => `brq_video_${jobId}_repair`
