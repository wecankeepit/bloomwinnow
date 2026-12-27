import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { IMAGE_BYTES_MAX, IMAGES_MAX } from './askimages.js'
import { bridgeAway } from './videoweb.js'
import { bridgeTakes, refusingLine, type SiteCatalog } from './bridgeseats.js'
import { isProgram, withModes } from './programseats.js'
import { providerOf, type Sub } from './subseats.js'
import { safeText, timeTight, type TranscriptLine } from './video.js'
import type { GeneralMark } from './generalask.js'

// ---------------------------------------------------------------- the constants

/** The sampling rate asked for, frames a second; lowered only when the sheets cannot hold that many legibly. */
export const FRAMES_FPS = 1
export const FRAMES_FPS_TIGHT = 2
/** §15.22 the rate asked of the sheets for this `need.time`. */
export const framesFpsOf = (t: GeneralMark['time'] | undefined): number => (timeTight(t) ? FRAMES_FPS_TIGHT : FRAMES_FPS)
/** A tile is never narrower than this many pixels (about, once a sheet is laid out in whole columns). */
export const TILE_MIN_W = 240
/** A sheet is at most this many pixels on its long side. */
export const SHEET_PX = 2048
/** The channels a frames ask goes to, IN ORDER (one constant): a program seat first (no browser to drive), then a chat site. */
export const FRAMES_CHANNELS = ['cli', 'web'] as const
export type FramesChannel = (typeof FRAMES_CHANNELS)[number]

/** One ordinary ask of the frames way: a channel, and (when set) the plans it may use, in this order. */
export interface FramesStep {
  channel: FramesChannel
  /** Only these plans, in this order. */
  subs?: Sub[]
  avoid?: Sub[]
}

export const FRAMES_NON_GOOGLE_STEPS: ReadonlyArray<{ channel: FramesChannel; subs: Sub[] }> = [
  { channel: 'cli', subs: ['openai', 'nous', 'opencode'] },
  { channel: 'web', subs: ['openai'] },
  { channel: 'cli', subs: ['anthropic'] },
]
/** How long ffmpeg may read frames, and how long the probe may take (`FRAMES_EXTRACT_MS` fits the 540 s trigger beside the 150 s hold). */
export const FRAMES_EXTRACT_MS = 240_000
export const FRAMES_PROBE_MS = 60_000
/** JPEG qualities tried in turn when a sheet is over the size a seat takes. */
const JPEG_QUALITIES = [80, 60, 45] as const
/** At most this many seconds of video are made into sheets (the video ask's own cap is VIDEO_MAX_S). */
export const FRAMES_MAX_SECONDS = 10_800

/** Said in words when the sheets cannot be made; nothing was sent. */
export class FramesRefused extends Error {}

/** ffmpeg's own words with every link taken out (an input link is signed). */
const scrub = (s: string) => safeText(s.replace(/https?:\/\/\S+/g, '[link]'), 200)

// ---------------------------------------------------------------- the plan

export interface SheetPlan {
  /** The rate actually used, frames a second (at most FRAMES_FPS). */
  fps: number
  /** How many frames: tile k is at `start + k / fps`. */
  frames: number
  cols: number
  rows: number
  tileW: number
  tileH: number
  /** Tiles on a full sheet. */
  perSheet: number
  sheets: number
  /** True when the rate had to be lowered below the one asked for. */
  reduced: boolean
}

const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2)

/**
 * The grid for `seconds` of video of this shape (`aspect` is height over width), in at most `maxSheets` sheets. Columns from the
 * fewest (the biggest tiles) up to the most that keep a tile TILE_MIN_W wide: the first layout whose sheets hold every frame at
 * the asked rate is used; when none does, the widest is used and the RATE is lowered to what it holds. Pure.
 */
export function sheetPlan(o: { seconds: number; aspect: number; maxSheets: number; fps?: number }): SheetPlan {
  const target = o.fps ?? FRAMES_FPS
  const want = Math.max(1, Math.floor(o.seconds * target + 1e-9))
  const maxSheets = Math.max(1, Math.floor(o.maxSheets))
  const colsMax = Math.max(1, Math.floor(SHEET_PX / TILE_MIN_W))
  let last: SheetPlan | undefined
  for (let cols = Math.min(3, colsMax); cols <= colsMax; cols++) {
    const tileW = even(SHEET_PX / cols)
    const tileH = Math.min(SHEET_PX, even(tileW * o.aspect))
    const rows = Math.max(1, Math.floor(SHEET_PX / tileH))
    const perSheet = cols * rows
    const sheets = Math.ceil(want / perSheet)
    if (sheets <= maxSheets) return { fps: target, frames: want, cols, rows, tileW, tileH, perSheet, sheets, reduced: false }
    const frames = Math.min(want, maxSheets * perSheet)
    last = { fps: Math.min(target, frames / o.seconds), frames, cols, rows, tileW, tileH, perSheet, sheets: Math.ceil(frames / perSheet), reduced: true }
  }
  return last!
}

/** The time of a tile as it is written on it and in the prompt: h:mm:ss.s (tenths of a second, rounded). */
export function tileTime(s: number): string {
  const tenths = Math.round(Math.max(0, s) * 10)
  const h = Math.floor(tenths / 36_000)
  const m = Math.floor((tenths % 36_000) / 600)
  const sec = Math.floor((tenths % 600) / 10)
  return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${tenths % 10}`
}

// ---------------------------------------------------------------- the seats that take images

export interface ImageSeat {
  site: string
  name: string
  channel: FramesChannel
  /** The plan the catalog says the site belongs to (providerOf); absent when it does not say. */
  sub?: Sub
  mode: string
  /** How many images a message takes, and the most bytes each may be. */
  count: number
  bytes: number
  refusing?: string
}

/**
 * The sites whose catalog says they take images on a respond (bridgeTakes: the chat the step runs in, `takes.kinds`, `count`,
 * `bytes`, and JPEG among `mimes` when it lists them), in site order. A site's best mode (most images) stands for it. A program
 * is a `cli` seat, a chat site a `web` one. Read, never invented: a catalog that gives no count has §13's.
 */
export function imageSeats(catalogs: ReadonlyArray<SiteCatalog>): ImageSeat[] {
  const out: ImageSeat[] = []
  for (const cat of catalogs.map(withModes).sort((a, b) => a.site.localeCompare(b.site))) {
    let best: ImageSeat | undefined
    for (const m of cat.modes) {
      const t = bridgeTakes(cat, m.id, 'respond', { root: `${cat.site}@bridge`, tools: [] })
      if (!t || !t.kinds.includes('image') || (t.mimes && !t.mimes.includes('image/jpeg'))) continue
      const seat: ImageSeat = { site: cat.site, name: typeof cat.label === 'string' && cat.label.trim() ? cat.label.trim().slice(0, 60) : cat.site, channel: isProgram(cat) ? 'cli' : 'web', ...(providerOf(cat) ? { sub: providerOf(cat)!.sub } : {}), mode: m.id, count: Math.min(IMAGES_MAX, t.count), bytes: Math.min(IMAGE_BYTES_MAX, t.bytes), ...(refusingLine(cat, m.id) ? { refusing: refusingLine(cat, m.id)! } : {}) }
      if (!best || seat.count > best.count) best = seat
    }
    if (best) out.push(best)
  }
  return out
}

export type FramesPlan =
  | {
      ok: true
      /** The channels with a seat that can take sheets now, in FRAMES_CHANNELS order; with `steps`, the steps' channels (one may repeat). */
      channels: FramesChannel[]
      /** The asks to make, in order, when they are not just one per channel (an avoided plan, or after a Google content refusal); absent: one ask per channel. */
      steps?: FramesStep[]
      /** The most sheets (the fewest images any of the seats that may be asked takes) and the most bytes a sheet may be. */
      maxSheets: number
      maxBytes: number
      seats: ImageSeat[]
      /** The seats left out because the ask avoids their plan, in words (for passedOver). */
      avoided: string[]
    }
  | { ok: false; why: string; waits?: true }

/**
 * Whether sheets can go anywhere now: some site takes images (the catalog says so) and the bridge accepts a request for it now
 * (`problem`, as every bridge seat is checked). The sheets are made once for every channel that will be tried, so the most is
 * the fewest images any of those seats takes ("the minimum across the candidates": which seat is placed is the placement's
 * answer, later). Which of them is placed is decided by the ordinary ask (placement passes over a seat that cannot take all).
 */
export async function framesPlan(w: { catalogs(uid: string): Promise<SiteCatalog[]>; problem(uid: string, site: string): Promise<string | undefined> }, uid: string, o: { programsOnly?: boolean; avoid?: readonly Sub[]; /** §15.20 after a Google content refusal: the steps are FRAMES_NON_GOOGLE_STEPS. */ afterGoogleRefusal?: boolean } = {}): Promise<FramesPlan> {
  const shown = imageSeats(await w.catalogs(uid)).filter((s) => !o.programsOnly || s.channel === 'cli')
  // §15.20 avoid: the plans left out (a seat whose plan is not known is never avoided: it cannot be told to be that plan's).
  const avoids = (s: ImageSeat) => !!s.sub && !!o.avoid?.includes(s.sub)
  const seats = shown.filter((s) => !avoids(s))
  const avoided = shown.filter(avoids).map((s) => `${s.name}: avoided (${s.sub})`)
  if (!seats.length && avoided.length) return { ok: false, why: `every seat that takes images is one the ask avoids (${avoided.join('; ')})` }
  if (!seats.length) return { ok: false, why: o.programsOnly ? "no program on your bridge takes images (its catalog's `takes` lists no image)" : "no site or program on your bridge takes images (its catalog's `takes` lists no image)" }
  const why: string[] = []
  let waits = false
  const up: ImageSeat[] = []
  for (const s of seats) {
    if (s.refusing) {
      why.push(`${s.name}: ${s.refusing}`)
      continue
    }
    const problem = await w.problem(uid, s.site)
    if (problem) {
      why.push(`${s.name}: ${problem}`)
      if (bridgeAway(problem)) waits = true
      continue
    }
    up.push(s)
  }
  if (!up.length) return { ok: false, why: why.join('; '), ...(waits ? { waits: true as const } : {}) }
  let steps: FramesStep[] | undefined
  if (o.afterGoogleRefusal) {
    steps = FRAMES_NON_GOOGLE_STEPS.flatMap((st) => {
      const subs = st.subs.filter((x) => !o.avoid?.includes(x) && up.some((s) => s.channel === st.channel && s.sub === x))
      return subs.length ? [{ channel: st.channel, subs }] : []
    })
    if (!steps.length) return { ok: false, why: `after Google's content refusal no non-Google seat can take the contact sheets now (${why.length ? why.join('; ') : 'Codex, OpenCode, ChatGPT and Claude Code are not on your bridge with images'})`, ...(waits ? { waits: true as const } : {}) }
  }
  const channels = steps ? steps.map((st) => st.channel) : FRAMES_CHANNELS.filter((c) => up.some((s) => s.channel === c))
  if (!steps && o.avoid?.length) steps = channels.map((channel) => ({ channel, avoid: [...o.avoid!] }))
  const usable = steps ? up.filter((s) => steps!.some((st) => st.channel === s.channel && (!st.subs || (!!s.sub && st.subs.includes(s.sub))))) : up
  return { ok: true, channels, ...(steps ? { steps } : {}), maxSheets: Math.min(...usable.map((s) => s.count)), maxBytes: Math.min(...usable.map((s) => s.bytes)), seats: usable, avoided }
}

// ---------------------------------------------------------------- reading the video

export interface VideoInfo {
  durationS?: number
  width?: number
  height?: number
}

/** The length and picture size out of ffmpeg's banner text (`Duration: 00:10:00.04`, `Video: h264 …, 1920x1080 …`). Pure. */
export function parseBanner(text: string): VideoInfo {
  const d = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(text)
  const v = /Video:[^\n]*?,\s*(\d{2,5})x(\d{2,5})/.exec(text)
  const durationS = d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : undefined
  return { ...(durationS !== undefined && Number.isFinite(durationS) && durationS > 0 ? { durationS } : {}), ...(v ? { width: Number(v[1]), height: Number(v[2]) } : {}) }
}

const PROTOCOLS = 'https,tcp,tls,crypto'

/** Runs ffmpeg and gives its stderr (its banner and, on a failure, its words); a run past `timeoutMs` is killed. */
function run(bin: string, args: string[], timeoutMs: number): Promise<{ code: number | null; err: string; timedOut: boolean; signal?: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'], env: { PATH: process.env.PATH ?? '' } })
    let err = ''
    let timedOut = false
    p.stderr.on('data', (b: Buffer) => {
      if (err.length < 40_000) err += b.toString('utf8')
    })
    const timer = setTimeout(() => {
      timedOut = true
      p.kill('SIGKILL')
    }, timeoutMs)
    p.on('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
    p.on('close', (code, signal) => {
      clearTimeout(timer)
      resolve({ code, err, timedOut, ...(signal ? { signal } : {}) })
    })
  })
}

/** The video's length and picture size: ffmpeg opens the object (a few ranged reads) and prints them; it is given no output, so it stops. */
export async function probeInfo(bin: string, url: string, o: { protocols?: string; timeoutMs?: number } = {}): Promise<VideoInfo> {
  try {
    const r = await run(bin, ['-nostdin', '-hide_banner', '-protocol_whitelist', o.protocols ?? PROTOCOLS, '-i', url], o.timeoutMs ?? FRAMES_PROBE_MS)
    return r.timedOut ? {} : parseBanner(r.err)
  } catch {
    return {}
  }
}

export interface Extracted {
  dir: string
  /** The frame files, in order (frame k is at `start + k / fps`). */
  files: string[]
  cleanup(): Promise<void>
}

/**
 * ffmpeg reads `frames` frames at `fps` from `startS` (an accurate seek: the frames really are at start + k / fps, to within a
 * source frame), scaled to a tile, one JPEG each in a new folder under /tmp (memory on Cloud Functions: a tile is some tens of
 * kilobytes). No sound, no subtitles. A run past `timeoutMs` is stopped and refused in words; fewer frames than planned (a
 * window past the end of the video) is not an error: the files that exist are the frames.
 */
export async function extractFrames(o: { bin: string; url: string; startS: number; seconds: number; fps: number; frames: number; tileW: number; tileH: number; protocols?: string; dir?: string; timeoutMs?: number }): Promise<Extracted> {
  const dir = await mkdtemp(join(o.dir ?? tmpdir(), 'vidframes-'))
  const cleanup = () => rm(dir, { recursive: true, force: true })
  const args = [
    '-nostdin', '-hide_banner', '-loglevel', 'error',
    '-protocol_whitelist', o.protocols ?? PROTOCOLS,
    ...(o.startS > 0 ? ['-ss', String(o.startS)] : []),
    '-i', o.url,
    '-t', String(Math.max(0.1, o.seconds)),
    '-an', '-sn', '-dn',
    '-vf', `fps=${Number(o.fps.toFixed(6))},scale=${o.tileW}:${o.tileH}:flags=bilinear`,
    '-frames:v', String(o.frames),
    '-q:v', '4',
    '-f', 'image2', join(dir, 'f%05d.jpg'),
  ]
  try {
    const r = await run(o.bin, args, o.timeoutMs ?? FRAMES_EXTRACT_MS)
    if (r.timedOut) throw new FramesRefused('reading frames from this window took longer than a request has: ask for a shorter window')
    const files = (await readdir(dir)).filter((f) => /^f\d{5}\.jpg$/.test(f)).sort()
    if (r.code !== 0 && !files.length) throw new FramesRefused(`frames could not be read from the file (${scrub(r.err.trim().split('\n').slice(-1)[0] || (r.signal ? `ffmpeg was stopped by ${r.signal}` : `ffmpeg stopped with ${r.code}`))})`)
    if (!files.length) throw new FramesRefused('frames could not be read from the file (ffmpeg wrote none: is the window inside the video?)')
    return { dir, files: files.map((f) => join(dir, f)), cleanup }
  } catch (e) {
    await cleanup().catch(() => {})
    throw e
  }
}

// ---------------------------------------------------------------- the sheets

/** 5x7 glyphs of the characters a time is written with. */
const GLYPHS: Readonly<Record<string, readonly string[]>> = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  ':': ['00000', '00100', '00100', '00000', '00100', '00100', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
}

/** A drawing surface, as much of @napi-rs/canvas's 2D context as is used (tests count its calls). */
export interface Ctx {
  fillStyle: string
  fillRect(x: number, y: number, w: number, h: number): void
  drawImage(img: unknown, x: number, y: number, w: number, h: number): void
}

/** The pixel size of the label box a time of `text` gets at this glyph scale. */
export const labelSize = (text: string, scale: number) => ({ w: text.length * 6 * scale + 2 * scale, h: 7 * scale + 2 * scale })

/** The glyph scale for a tile this wide: the label stays about a third of the tile's width. */
export const labelScale = (tileW: number) => Math.max(2, Math.round(tileW / 110))

/** A time drawn at (x, y) as white digits on a dark box: rectangles only, so no font is needed. */
export function drawLabel(ctx: Ctx, text: string, x: number, y: number, scale: number): void {
  const { w, h } = labelSize(text, scale)
  ctx.fillStyle = 'rgba(0,0,0,0.78)'
  ctx.fillRect(x, y, w, h)
  ctx.fillStyle = '#ffffff'
  let cx = x + scale
  for (const ch of text) {
    const g = GLYPHS[ch]
    if (g) for (let r = 0; r < 7; r++) for (let c = 0; c < 5; c++) if (g[r]![c] === '1') ctx.fillRect(cx + c * scale, y + scale + r * scale, scale, scale)
    cx += 6 * scale
  }
}

export interface Sheet {
  n: number
  mime: 'image/jpeg'
  bytes: Buffer
  sha256: string
  /** The first and last tile's time on it, in the original video's timeline, and how many tiles. */
  from: number
  to: number
  tiles: number
}

type CanvasMod = typeof import('@napi-rs/canvas')
let canvasMod: Promise<CanvasMod> | undefined
const canvas = () => (canvasMod ??= import('@napi-rs/canvas'))

/**
 * The frames tiled into sheets, in order, each tile labelled with its ABSOLUTE time (`startS + k / fps`, h:mm:ss.s). A sheet is
 * only as tall as its rows. `read(k)` gives frame k's JPEG (one is held at a time, so memory is a sheet, not all the frames).
 * A sheet over `maxBytes` is encoded again at a lower quality; one that still is is refused in words.
 */
export async function composeSheets(o: { plan: SheetPlan; count: number; startS: number; read: (k: number) => Promise<Buffer>; maxBytes: number }): Promise<Sheet[]> {
  const { createCanvas, loadImage } = await canvas()
  const { plan } = o
  const scale = labelScale(plan.tileW)
  const out: Sheet[] = []
  for (let s = 0; s * plan.perSheet < o.count; s++) {
    const first = s * plan.perSheet
    const n = Math.min(plan.perSheet, o.count - first)
    const rows = Math.ceil(n / plan.cols)
    const cv = createCanvas(plan.cols * plan.tileW, rows * plan.tileH)
    const ctx = cv.getContext('2d')
    ctx.fillStyle = '#000000'
    ctx.fillRect(0, 0, cv.width, cv.height)
    for (let i = 0; i < n; i++) {
      const k = first + i
      const x = (i % plan.cols) * plan.tileW
      const y = Math.floor(i / plan.cols) * plan.tileH
      const img = await loadImage(await o.read(k))
      ctx.drawImage(img, x, y, plan.tileW, plan.tileH)
      // The label sits at the tile's lower left, inside it.
      const text = tileTime(o.startS + k / plan.fps)
      const { h } = labelSize(text, scale)
      drawLabel(ctx as unknown as Ctx, text, x + 2, y + plan.tileH - h - 2, scale)
      // A one-pixel edge so tiles are told apart.
      ctx.fillStyle = '#000000'
      ctx.fillRect(x + plan.tileW - 1, y, 1, plan.tileH)
      ctx.fillRect(x, y + plan.tileH - 1, plan.tileW, 1)
    }
    let bytes: Buffer | undefined
    for (const q of JPEG_QUALITIES) {
      bytes = await cv.encode('jpeg', q)
      if (bytes.length <= o.maxBytes) break
    }
    if (!bytes || bytes.length > o.maxBytes) throw new FramesRefused(`a contact sheet came to more than ${Math.floor(o.maxBytes / 1024 / 1024)} MB, the most a seat takes in one image: ask for a shorter window`)
    out.push({ n: s + 1, mime: 'image/jpeg', bytes, sha256: createHash('sha256').update(bytes).digest('hex'), from: o.startS + first / plan.fps, to: o.startS + (first + n - 1) / plan.fps, tiles: n })
  }
  return out
}

// ---------------------------------------------------------------- the transcript and the prompt

/** The lines of the transcript that overlap the window [from, to] (seconds, original timeline). */
export function transcriptIn(lines: ReadonlyArray<TranscriptLine> | undefined, from: number, to: number): TranscriptLine[] {
  return (lines ?? []).filter((l) => l.end >= from && l.start <= to)
}

/** The transcript part as the prompt gives it: one line each, with its times. */
export const transcriptText = (lines: ReadonlyArray<TranscriptLine>): string => lines.map((l) => `[${tileTime(l.start)} - ${tileTime(l.end)}] ${l.text}`).join('\n')

export interface FramesInfo {
  fps: number
  frames: number
  sheets: number
  cols: number
  rows: number
  tileW: number
  tileH: number
  perSheet: number
  /** The window the frames were sampled from, in the original video (startS the first tile, endS the end asked, or the video's end). */
  startS: number
  endS: number
}

const num = (n: number) => String(Number(n.toFixed(3)))

/**
 * The words said in front of the caller's prompt. They say what the images are and how to read them, the window and the rate,
 * the transcript (when there is one: the part inside the window, with its times), that there is no sound otherwise, and that every
 * time in the answer is in the ORIGINAL video's timeline (0 is the start of the original video). Pure.
 */
export function framesPrompt(f: FramesInfo, prompt: string, transcript: ReadonlyArray<TranscriptLine> | undefined): string {
  const every = f.fps >= 0.999 ? 'one frame every second' : `one frame every ${num(1 / f.fps)} seconds (${num(f.fps)} a second)`
  const lines = transcriptIn(transcript, f.startS, f.endS)
  const grid = `${f.cols} column${f.cols === 1 ? '' : 's'} by up to ${f.rows} row${f.rows === 1 ? '' : 's'}`
  const head = [
    `You are given ${f.sheets} image${f.sheets === 1 ? '' : 's'}: contact sheets of a video, in time order (the first image is the earliest). You cannot see the video itself, only these frames from it.`,
    `Each sheet is a grid of ${grid}; read it left to right, then top to bottom. Each tile is one frame, and the time of that frame in the ORIGINAL video is written on it at its lower left corner as h:mm:ss.s (hours, minutes, seconds, tenths).`,
    `The frames are sampled from the part of the original video between ${tileTime(f.startS)} and ${tileTime(f.endS)}, ${every}: ${f.frames} frame${f.frames === 1 ? '' : 's'} in all. Anything between two tiles is not shown.`,
    lines.length
      ? `There is no sound here. What was said, from a transcript the caller sent (the part inside this window; times in the original video's timeline):\n${transcriptText(lines)}`
      : transcript?.length
        ? 'The caller sent a transcript, but nothing in it falls inside this window. There is no sound here: do not guess what was said.'
        : 'There is no sound here and no transcript: do not guess what was said.',
    "Give every time in your answer in the original video's timeline (0 is the start of the original video, not of this window), not as a number of the tile or the sheet.",
    'Answer only from these images and what is written here. Do not search the web or use any other source.',
  ]
  return `${head.join('\n\n')}\n\n${prompt}`
}

// ---------------------------------------------------------------- the ordinary ask the sheets go in

/** One ordinary front-door ask with the sheets attached (§15.19 D): started once per channel, claimed by `requestId` so a step that restarts finds the run. */
export interface FramesAskArgs {
  channel: FramesChannel
  prompt: string
  outputSchema?: string
  /** A repair names the plan that answered (`first`), so the same seat sets its reply right. */
  first?: string
  requestId: string
  /** Sheets only on the first ask; a repair carries none. */
  images?: Sheet[]
  subs?: Sub[]
  /** §15.20 the plans this ask leaves out (avoid). */
  avoid?: Sub[]
  backup?: true
}

/** What the job reads of a run: the simple ask's view (simpleask.ts simpleView), reduced to what the job uses. */
export interface AskRead {
  finished: boolean
  status: string
  answer?: string
  errors: string[]
  seat?: { sub?: string; site?: string; harness?: string; surface?: 'program' | 'web'; model?: string; /** The plan's program had no default model and was asked at its level 3 (insteadLine). */ instead?: string; fellBack?: boolean; /** The run asked the program for its own default model and effort. */ default?: true; passedOver?: Array<{ site: string; reason: string }> }
}

/** The world the frames leg needs besides the bridge's: the sheets, the ordinary ask, reading it, stopping it. */
export interface FramesDeps {
  sheeter: Sheeter
  /** Starts the ordinary ask; throws an HttpsError (in words) when no plan can take it. */
  ask(who: { uid: string; keyId: string; label: string }, a: FramesAskArgs): Promise<{ cid: string; tid: string }>
  read(uid: string, cid: string, tid: string): Promise<AskRead>
  stop?(uid: string, cid: string, tid: string): Promise<void>
}

/** Where a job keeps its sheets while it needs them (the next channel's ask re-sends them): removed when the job ends. */
export const sheetPath = (uid: string, jobId: string, n: number) => `video-frames/${uid}/${jobId}/${n}.jpg`

/** The repair's question: the earlier one with the reply and its errors; the schema's own instruction is added by the ask. */
export function repairQuestion(said: string, reply: string, errors: string[], quote: number): string {
  return `You were asked this about a video (you saw contact sheets of its frames; they are not attached again):\n\n${said}\n\nYour reply was:\n\n${reply.slice(0, quote)}\n\nThat reply does not fit the format asked for (${errors.slice(0, 5).join('; ') || 'it is not the JSON asked for'}). Give the same answer again, corrected.`
}

// ---------------------------------------------------------------- the whole job, for production

export interface SheetSet {
  sheets: Sheet[]
  info: FramesInfo
  /** Whether the transcript had a line inside the window (the answer's `heard`). */
  heard: boolean
}

/** What the job asks for: a vetted link, the window, and what the seats can take. */
export interface SheetRequest {
  url: string
  startS?: number
  endS?: number
  maxSheets: number
  maxBytes: number
  /** The rate asked for (the sheets lower it when they cannot hold that many frames); absent is FRAMES_FPS. */
  fps?: number
  transcript?: ReadonlyArray<TranscriptLine>
}

export type Sheeter = (r: SheetRequest) => Promise<SheetSet>

/** What the sheets need: ffmpeg and a temp folder. `bin` is `ffmpegBin()`'s answer. */
export function defaultSheeter(o: { bin: () => Promise<string | undefined>; protocols?: string; dir?: string }): Sheeter {
  return async (r) => {
    const bin = await o.bin()
    if (!bin) throw new FramesRefused('making contact sheets from a file is not available on this server yet: no ffmpeg')
    const startS = r.startS ?? 0
    const info = await probeInfo(bin, r.url, { ...(o.protocols ? { protocols: o.protocols } : {}) })
    // The window's end: asked, else the video's own length (and never past it).
    const endS = r.endS !== undefined ? (info.durationS !== undefined ? Math.min(r.endS, info.durationS) : r.endS) : info.durationS
    if (endS === undefined) throw new FramesRefused('the length of the video could not be read, so frames cannot be planned: give start and end, the window you ask about')
    const seconds = endS - startS
    if (!(seconds > 0)) throw new FramesRefused(`the window starts at ${tileTime(startS)}, at or after the video's end (${tileTime(endS)})`)
    if (seconds > FRAMES_MAX_SECONDS) throw new FramesRefused(`the window is over ${FRAMES_MAX_SECONDS / 3600} hours`)
    const aspect = info.width && info.height ? info.height / info.width : 9 / 16
    const plan = sheetPlan({ seconds, aspect, maxSheets: r.maxSheets, ...(r.fps !== undefined ? { fps: r.fps } : {}) })
    const got = await extractFrames({ bin, url: r.url, startS, seconds, fps: plan.fps, frames: plan.frames, tileW: plan.tileW, tileH: plan.tileH, ...(o.protocols ? { protocols: o.protocols } : {}), ...(o.dir ? { dir: o.dir } : {}) })
    try {
      const sheets = await composeSheets({ plan, count: got.files.length, startS, read: (k) => readFile(got.files[k]!), maxBytes: r.maxBytes })
      const heard = transcriptIn(r.transcript, startS, endS).length > 0
      return { sheets, heard, info: { fps: plan.fps, frames: got.files.length, sheets: sheets.length, cols: plan.cols, rows: plan.rows, tileW: plan.tileW, tileH: plan.tileH, perSheet: plan.perSheet, startS, endS } }
    } finally {
      await got.cleanup().catch(() => {})
    }
  }
}
