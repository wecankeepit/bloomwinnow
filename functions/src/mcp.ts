import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { logger } from 'firebase-functions'
import { HttpsError } from 'firebase-functions/v2/https'
import { API_ACTING } from './acting.js'
import { frontStart, generalScheme, generalWorld, ownerPlans, readRun, readShape, startAsk, startRun, waitFor, waitOfError } from './api.js'
import { ASK_AUDIO, ASK_IMAGES, ASK_KEEP, ASK_NO_TOOLS, ASK_VIDEO, FRONT_DOOR, GENERAL_ASK, MAKE, VIDEO_SUB } from './frontdoor.js'
import { isMakeBody, makeAskOf } from './makeask.js'
import { makeDeps, readMake, startMake, viewOf, type MakeDeps } from './makejob.js'
import { heldView } from './frontstore.js'
import { callerOf, shortId, withKeyActing, withKeyRun, type ApiCaller } from './apikeys.js'
import { READ_MARGIN_MS } from './apiview.js'
import {
  API_MCP,
  MCP_DEFAULT_WAIT_S,
  MCP_INSTRUCTIONS,
  MCP_OFF_LINE,
  MCP_POST_ONLY,
  MCP_PROTOCOL_VERSIONS,
  MCP_SERVER_INFO,
  RPC,
  TOOL_NAMES,
  askBody,
  askResult,
  heldReadResult,
  audioResult,
  generalResult,
  makeResult,
  measureResult,
  videoResult,
  heldResult,
  simpleAskResult,
  councilBody,
  councilResult,
  deadlineOf,
  getRunResult,
  holdCapOf,
  negotiate,
  rpcError,
  rpcResult,
  runIdOf,
  toolError,
  toolList,
  waitOf,
  type JsonRpcId,
  type McpBase,
  type ToolName,
  type ToolResult,
} from './mcpwire.js'
import { startTurn } from './run.js'
import { videoAskOf } from './video.js'
import { audioAskOf, audioView } from './audio.js'
import { measureAudioAsk, readAudio, startAudio } from './audiojob.js'
import { readVideo, startVideo, videoDeps, videoView, type VideoDeps } from './videojob.js'
import { frontAskOf, simpleView, type FrontAsk } from './simpleask.js'
import { applyPlans, applyScheme, audioGeneral, generalMeasure, generalOf, textGeneral, videoGeneral, type GeneralAsk, type GeneralWorld } from './generalask.js'
import { PAYMENTS_PROFILE, type ResolvedScheme } from './payg.js'
import { schemeFields, type OwnerPlans } from './ownerplans.js'
import { API_FALLBACK } from './subseats.js'

/** What the server reads and calls; tests pass their own. */
export interface McpDeps {
  /** API_MCP. */
  on: boolean
  /** API_FALLBACK (§15.16): what `ask` sends and says. */
  fallback: boolean
  db: () => Firestore
  callerOf: typeof callerOf
  /** POST /v1/runs' start (startRun with the API's own parts); `starting` hears startTurn about to be called. */
  start: (db: Firestore, who: ApiCaller, body: Record<string, unknown>, starting: () => void, scheme?: McpDeps['scheme']) => Promise<{ cid: string; tid: string }>
  /** §15.18 POST /v1/ask's start (startAsk with the API's own parts), for `ask` with panel, level or channel. */
  startAsk: (db: Firestore, who: ApiCaller, ask: FrontAsk, starting: () => void) => Promise<{ cid: string; tid: string }>
  /** §15.19 FRONT_DOOR (tests pass their own): `ask` takes the front door's fields. */
  front?: boolean
  /** §15.19 D ASK_IMAGES (tests pass their own): `ask` lists and takes `images` (only with the front door on). */
  images?: boolean
  /** §15.28 A ASK_NO_TOOLS (tests pass their own): `ask` lists and takes `tools: "none"` (only with the front door on). */
  noTools?: boolean
  /** §15.28 B ASK_KEEP (tests pass their own): `ask` lists and takes `keep` (only with the front door on). */
  keep?: boolean
  /** §15.20 ASK_VIDEO (tests pass their own): `ask` takes kind video, `get_run` video_id. */
  video?: boolean
  /** §15.20 VIDEO_SUB (tests pass their own): a video ask's `channel` may be a list. */
  videoSub?: boolean
  /** §15.21 ASK_AUDIO (tests pass their own): `ask` takes kind audio, `get_run` audio_id. */
  audio?: boolean
  /** §15.20 the video job's parts (tests pass stubs). */
  videoDeps?: (db: Firestore) => VideoDeps
  /** §15.22 GENERAL_ASK (tests pass their own): `ask` takes `need`. */
  general?: boolean
  /** §15.25 MAKE (tests pass their own): `ask` takes need.out video with a maker, `get_run` make_id. */
  make?: boolean
  /** §15.25 the make job's parts (tests pass stubs). */
  makeDeps?: (db: Firestore) => MakeDeps
  /** §15.22 what the free measure reads and how it prices a paid step (tests pass stubs). */
  generalWorld?: (db: Firestore, who: ApiCaller, g: GeneralAsk) => GeneralWorld
  /** §15.22 slice 3: the operator's scheme (tests); absent: read from the payments profile. */
  scheme?: (db: Firestore, uid: string) => Promise<ResolvedScheme>
  readRun: typeof readRun
  waitFor: typeof waitFor
  /** Each base's deadline (from the request's arrival), and what a hold leaves to read the run. */
  deadlineMs: (b: McpBase) => number
  readMarginMs: number
  warn: (message: string, data: Record<string, unknown>) => void
}

/** Built at the first request, not at load: api.ts imports this module, and this one api.ts. */
const defaults = (): McpDeps => ({
  on: API_MCP,
  fallback: API_FALLBACK,
  db: getFirestore,
  callerOf,
  start: (db, who, body, starting, scheme) => startRun(db, who, body, { startTurn, keyRun: withKeyRun, acting: API_ACTING, keyActing: withKeyActing, ...(scheme ? { scheme } : {}) }, starting),
  startAsk: (db, who, ask, starting) => startAsk(db, who, ask, { startTurn, keyRun: withKeyRun, acting: API_ACTING, keyActing: withKeyActing }, starting),
  front: FRONT_DOOR,
  images: ASK_IMAGES,
  noTools: ASK_NO_TOOLS,
  keep: ASK_KEEP,
  video: ASK_VIDEO,
  videoSub: VIDEO_SUB,
  audio: ASK_AUDIO,
  general: GENERAL_ASK,
  make: MAKE,
  readRun,
  waitFor,
  deadlineMs: deadlineOf,
  readMarginMs: READ_MARGIN_MS,
  warn: (m, d) => logger.warn(m, d),
})

/** What one tool call has got to, for the deadline's answer. */
interface Progress {
  arrival: number
  deadline: number
  base: McpBase
  who?: ApiCaller
  starting?: boolean
  run?: { uid: string; cid: string; tid: string; status?: string }
  late?: boolean
  /** §15.18 an `ask` that is a simple ask (its late answer is in that shape). */
  simple?: boolean
}

/** Seconds a hold may take now: what was asked (at most the base's cap), shortened to end before the deadline with room to read. */
const holdFor = (asked: number, p: Progress, d: McpDeps) => Math.max(0, Math.min(asked, (p.deadline - Date.now() - d.readMarginMs) / 1000))

/** The cap a hosted call was cut to, when the caller asked for more (said in the result). */
const cutTo = (p: Progress, asked: unknown, dflt: number) => {
  const want = typeof asked === 'number' && Number.isFinite(asked) ? asked : dflt
  return p.base === 'hosted' && want > holdCapOf('hosted') ? holdCapOf('hosted') : undefined
}

/** Start a run as POST /v1/runs does (or, §15.18, as POST /v1/ask does), hold up to `wait` seconds, and read it. */
async function runAndRead(db: Firestore, who: ApiCaller, body: Record<string, unknown> | { simple: FrontAsk }, wait: number, p: Progress, d: McpDeps): Promise<{ view: Record<string, unknown>; waited: number } | { held: Record<string, unknown> }> {
  const starting = () => (p.starting = true)
  let run: { cid: string; tid: string }
  if ('simple' in body) {
    // §15.19 through the front door (requestId, a held batch ask) when it is on; else the simple ask's start as before.
    const got = await frontStart(db, who, body.simple as FrontAsk, (a) => d.startAsk(db, who, a, starting), !!d.front, d.warn)
    if ('held' in got) return got
    run = got.run
  } else run = await d.start(db, who, body, starting, d.scheme)
  const { cid, tid } = run
  p.starting = false
  p.run = { uid: who.uid, cid, tid, status: 'queued' }
  if (p.late) d.warn('mcp: a run started after the call had been answered at its deadline', { key: shortId(who.id), cid, tid })
  const t0 = Date.now()
  const hold = holdFor(wait, p, d)
  if (hold) await d.waitFor(db, cid, tid, hold, (s) => (p.run!.status = s))
  // §15.18 a simple ask reads its events too, for the usage its answer carries.
  return { view: await d.readRun(db, who.uid, cid, tid, 'simple' in body), waited: (Date.now() - t0) / 1000 }
}

async function callTool(name: ToolName, args: unknown, who: ApiCaller, p: Progress, d: McpDeps): Promise<ToolResult> {
  const db = d.db()
  const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
  // §15.20 video asks and their jobs: a direct paid Google call, not a run.
  // §15.22 the general ask: `need` is the whole ask. While GENERAL_ASK is off, `need` falls to askBody below and is refused by name.
  // §15.25 a make: need.out video with a maker. While MAKE is off it falls through to the general ask, which refuses it as it always did.
  if (d.front && d.make && name === 'ask' && isMakeBody(a)) return makeAskTool(db, a, who, d)
  if (d.front && d.make && name === 'get_run' && a.make_id !== undefined) return makeReadTool(db, a, who, d)
  if (d.front && d.general && name === 'ask' && Object.hasOwn(a, 'need')) return generalAskTool(db, a, who, p, d)
  if (d.front && d.video && name === 'ask' && a.kind === 'video') return videoAskTool(db, a, who, p, d)
  if (d.front && d.video && name === 'get_run' && a.video_id !== undefined) return videoReadTool(db, a, who, p, d)
  if (name === 'ask' && a.kind === 'audio') return d.front && d.audio ? audioAskTool(db, a, who, p, d) : toolError('kind audio is not built yet; only text', 'invalid-argument')
  if (d.front && d.audio && name === 'get_run' && a.audio_id !== undefined) return audioReadTool(db, a, who, p, d)
  if (name === 'ask') {
    const asked = askBody(args, d.fallback, !!d.front, !!d.images, !!d.noTools, !!d.keep)
    if ('refuse' in asked) return toolError(asked.refuse, 'invalid-argument')
    // The wait is read before anything is started, so a bad one spends nothing.
    const wait = waitOf(a.wait_seconds, MCP_DEFAULT_WAIT_S, p.base)
    if (typeof wait !== 'number') return toolError(wait.refuse, 'invalid-argument')
    // §15.18 the simple ask: panel, level, channel.
    if ('simple' in asked) {
      p.simple = true
      const op = await ownerPlans(db, d, who.uid)
      if (op?.listed) applyPlans('text', op.plans, asked.simple)
      const got = await runAndRead(db, who, asked, wait, p, d)
      if ('held' in got) return heldResult(got.held)
      return withScheme(simpleAskResult(got.view, { waited: got.waited, cutTo: cutTo(p, a.wait_seconds, MCP_DEFAULT_WAIT_S) }), op)
    }
    const { view, waited } = (await runAndRead(db, who, asked.body, wait, p, d)) as { view: Record<string, unknown>; waited: number }
    return askResult(view, { waited, cutTo: cutTo(p, a.wait_seconds, MCP_DEFAULT_WAIT_S), ...(asked.note ? { note: asked.note } : {}) })
  }
  if (name === 'council') {
    const asked = councilBody(args)
    if ('refuse' in asked) return toolError(asked.refuse, 'invalid-argument')
    const wait = waitOf(a.wait_seconds, MCP_DEFAULT_WAIT_S, p.base)
    if (typeof wait !== 'number') return toolError(wait.refuse, 'invalid-argument')
    const { view, waited } = (await runAndRead(db, who, asked.body, wait, p, d)) as { view: Record<string, unknown>; waited: number }
    return councilResult(view, { waited, cutTo: cutTo(p, a.wait_seconds, MCP_DEFAULT_WAIT_S) })
  }
  const given = runIdOf(args, !!d.front)
  if ('refuse' in given) return toolError(given.refuse, 'invalid-argument')
  const wait = waitOf(a.wait_seconds, 0, p.base)
  if (typeof wait !== 'number') return toolError(wait.refuse, 'invalid-argument')
  let id: { cid: string; tid: string }
  let askId: string | undefined
  if ('askId' in given) {
    // §15.19 a held batch ask, read as GET /v1/ask/held/{id} reads it (another key's, or none, is "no such held ask").
    askId = given.askId
    const h = await heldView(db, who.uid, askId)
    const at = typeof h.run_id === 'string' ? h.run_id.split('/') : []
    if (h.status !== 'started' || at.length !== 2) return heldReadResult(h)
    id = { cid: at[0]!, tid: at[1]! }
  } else id = given
  // Another account's run, or none, is "no such run" before any hold.
  let view = await d.readRun(db, who.uid, id.cid, id.tid, false)
  p.run = { uid: who.uid, cid: id.cid, tid: id.tid, status: String(view.status ?? '') || undefined }
  const t0 = Date.now()
  const hold = view.finished === true ? 0 : holdFor(wait, p, d)
  if (hold) {
    await d.waitFor(db, id.cid, id.tid, hold, (s) => (p.run!.status = s))
    view = await d.readRun(db, who.uid, id.cid, id.tid, false)
  }
  // §15.22 a run made with `need` is read in the general shape.
  if ((view.api as { ask?: { need?: unknown } } | undefined)?.ask?.need) return generalResult(readShape(await d.readRun(db, who.uid, id.cid, id.tid, true)))
  const res = getRunResult(view, { waited: (Date.now() - t0) / 1000, cutTo: cutTo(p, a.wait_seconds, 0) })
  // A held ask that has started: the run's result, beside the ask it came from.
  return askId && res.structuredContent ? { ...res, structuredContent: { ask_id: askId, ...res.structuredContent } } : res
}

/**
 * §15.22 `ask` with `need`: read and translated (generalOf), then sent down its kind's own path as POST /v1/ask sends it (text: a simple ask; video; audio),
 * and answered in the general shape. `spend.measure` answers the walk and starts nothing.
 */
async function generalAskTool(db: Firestore, a: Record<string, unknown>, who: ApiCaller, p: Progress, d: McpDeps): Promise<ToolResult> {
  const { wait_seconds: _w, ...body } = a
  const g = generalOf(body, 'ask', await generalScheme(db, d, who.uid))
  if ('refuse' in g) return toolError(g.refuse, 'invalid-argument')
  if (g.kind === 'video' && !d.video) return toolError('a video ask is not built yet; need takes text, or images', 'invalid-argument')
  if (g.kind === 'audio' && !d.audio) return toolError('an audio ask is not built yet; need takes text, or images', 'invalid-argument')
  const wait = waitOf(a.wait_seconds, MCP_DEFAULT_WAIT_S, p.base)
  if (typeof wait !== 'number') return toolError(wait.refuse, 'invalid-argument')
  const caller = { uid: who.uid, id: who.id, label: who.label }
  const world = () => generalWorld(db, d, who, g)
  const notes = g.notes.length ? { notes: g.notes } : {}
  if (g.kind === 'video') {
    const ask = videoAskOf(g.body, 'ask', d.videoSub !== undefined ? { sub: d.videoSub } : {})
    if ('refuse' in ask) return toolError(ask.refuse, 'invalid-argument')
    ask.general = g.mark
    applyScheme(g, ask)
    if (g.measure) return measureGeneralResult(await generalMeasure(world(), who.uid, g, { video: ask }))
    const vd = (d.videoDeps ?? videoDeps)(db)
    const got = await startVideo(vd, caller, ask)
    if ('measure' in got) return measureResult(got.measure)
    const hold = holdFor(wait, p, d)
    const view = hold && !got.again ? await readVideo(vd, who.uid, got.job.id, hold) : videoView(got.job.id, got.job.job)
    return generalResult({ ...videoGeneral(view), ...notes })
  }
  if (g.kind === 'audio') {
    const ask = audioAskOf(g.body, 'ask')
    if ('refuse' in ask) return toolError(ask.refuse, 'invalid-argument')
    ask.general = g.mark
    applyScheme(g, ask)
    if (g.measure) return measureGeneralResult(await generalMeasure(world(), who.uid, g, { audio: ask }))
    const vd = (d.videoDeps ?? videoDeps)(db)
    const got = await startAudio(vd, caller, ask)
    const hold = holdFor(wait, p, d)
    const view = hold && !got.again ? await readAudio(vd, who.uid, got.job.id, hold) : audioView(got.job.id, got.job.job)
    return generalResult({ ...audioGeneral(view), ...notes })
  }
  const ask = frontAskOf(g.body, ['prompt', 'panel', 'level', 'channel'], 'ask', { on: !!d.front, payments: PAYMENTS_PROFILE, images: !!d.front && !!d.images, noTools: !!d.front && !!d.noTools, keep: !!d.front && !!d.keep })
  if ('refuse' in ask) return toolError(ask.refuse, 'invalid-argument')
  ask.general = g.mark
  applyScheme(g, ask)
  if (g.crowdMax !== undefined) ask.crowdMax = g.crowdMax
  if (g.measure) return measureGeneralResult(await generalMeasure(world(), who.uid, g, { text: ask }))
  p.simple = true
  const got = await runAndRead(db, who, { simple: ask }, wait, p, d)
  if ('held' in got) return heldResult(got.held)
  return generalResult({ ...textGeneral(simpleView(got.view) as unknown as Record<string, unknown>), ...notes })
}

/** SCHEME_EVERYWHERE: which order ran, in the structured result of an ask made without `need` (`scheme`, and `notes` when there are any). */
const withScheme = (r: ToolResult, op: OwnerPlans | undefined): ToolResult => (op && r.structuredContent ? { ...r, structuredContent: { ...r.structuredContent, ...schemeFields(op) } } : r)

/** §15.22 the free measure of a general ask as a tool result: the walk in one line each, and the whole as structuredContent. */
function measureGeneralResult(m: Record<string, unknown>): ToolResult {
  const walk = (Array.isArray(m.walk) ? m.walk : []) as Array<{ step: number; tier: string; plan?: string; surface: string; channel: string; way: string; fps: number | null; budgetUsd?: number | null }>
  const lines = walk.map((s) => `${s.step}. ${s.tier === 'paid' ? 'paid' : 'subscription'} ${s.surface}${s.plan ? ` (${s.plan})` : ''} by ${s.channel}, ${s.way}${s.fps !== null ? ` at ${s.fps} fps` : ''}${s.tier === 'paid' ? (typeof s.budgetUsd === 'number' ? `, budget $${s.budgetUsd.toFixed(4)}` : ', no price yet') : ''}`)
  return { content: [{ type: 'text', text: `${lines.length ? `The walk this ask would make:\n${lines.join('\n')}` : 'No seat on your bridge takes this ask now.'}\nNothing ran and nothing was counted.` }], structuredContent: m }
}

/** §15.20 `ask` with kind video: refused in words, measured in the call, or started as a job and held up to wait_seconds. */
async function videoAskTool(db: Firestore, a: Record<string, unknown>, who: ApiCaller, p: Progress, d: McpDeps): Promise<ToolResult> {
  const { wait_seconds: _w, ...body } = a
  const ask = videoAskOf(body, 'ask', d.videoSub !== undefined ? { sub: d.videoSub } : {})
  if ('refuse' in ask) return toolError(ask.refuse, 'invalid-argument')
  if (ask.measure && ask.video.source === 'file') return toolError('measure is for a YouTube link; a file needs an upload before it can be counted: send the ask with spend.capUsd and read `measured` from the job', 'invalid-argument')
  const wait = waitOf(a.wait_seconds, MCP_DEFAULT_WAIT_S, p.base)
  if (typeof wait !== 'number') return toolError(wait.refuse, 'invalid-argument')
  const op = await ownerPlans(db, d, who.uid)
  if (op?.listed) applyPlans('video', op.plans, ask)
  const vd = (d.videoDeps ?? videoDeps)(db)
  const got = await startVideo(vd, { uid: who.uid, id: who.id, label: who.label }, ask)
  if ('measure' in got) return withScheme(measureResult(got.measure), op)
  const hold = holdFor(wait, p, d)
  const view = hold && !got.again ? await readVideo(vd, who.uid, got.job.id, hold) : videoView(got.job.id, got.job.job)
  return withScheme(videoResult(view), op)
}

/** §15.21 `ask` with kind audio: refused in words, or started as a job and held up to wait_seconds. */
async function audioAskTool(db: Firestore, a: Record<string, unknown>, who: ApiCaller, p: Progress, d: McpDeps): Promise<ToolResult> {
  const { wait_seconds: _w, ...body } = a
  const ask = audioAskOf(body, 'ask')
  if ('refuse' in ask) return toolError(ask.refuse, 'invalid-argument')
  const wait = waitOf(a.wait_seconds, MCP_DEFAULT_WAIT_S, p.base)
  if (typeof wait !== 'number') return toolError(wait.refuse, 'invalid-argument')
  const vd = (d.videoDeps ?? videoDeps)(db)
  const op = await ownerPlans(db, d, who.uid)
  if (op?.listed) applyPlans('audio', op.plans, ask)
  // §15.21 `measure: true` with api: the paid call counted and priced, free; no job.
  if (ask.measure) return withScheme(measureResult(await measureAudioAsk(vd, { uid: who.uid, id: who.id, label: who.label }, ask)), op)
  const got = await startAudio(vd, { uid: who.uid, id: who.id, label: who.label }, ask)
  const hold = holdFor(wait, p, d)
  const view = hold && !got.again ? await readAudio(vd, who.uid, got.job.id, hold) : audioView(got.job.id, got.job.job)
  return withScheme(audioResult(view), op)
}

/** §15.25 `ask` with need.out video and a maker: refused in words, measured in the call, or a job (a video takes minutes: it is never held). */
async function makeAskTool(db: Firestore, a: Record<string, unknown>, who: ApiCaller, d: McpDeps): Promise<ToolResult> {
  const ask = makeAskOf(a, 'ask')
  if ('refuse' in ask) return toolError(ask.refuse, 'invalid-argument')
  const got = await startMake((d.makeDeps ?? makeDeps)(db), who, ask)
  if ('measure' in got) return makeResult(got.measure)
  const view = viewOf(got.id, got.job)
  return makeResult(got.again ? { ...view, again: true } : view)
}

/** §15.25 `get_run` with make_id: the job, as GET /v1/ask/make/{id} reads it (another account's, or none, is "no such make"). */
async function makeReadTool(db: Firestore, a: Record<string, unknown>, who: ApiCaller, d: McpDeps): Promise<ToolResult> {
  const extra = Object.keys(a).filter((k) => k !== 'make_id')
  if (extra.length) return toolError(`get_run takes make_id alone, not ${extra.slice(0, 5).join(', ')}`, 'invalid-argument')
  if (typeof a.make_id !== 'string' || !a.make_id) return toolError('make_id is the make_id that ask returned', 'invalid-argument')
  return makeResult(await readMake((d.makeDeps ?? makeDeps)(db), who.uid, a.make_id))
}

/** §15.21 `get_run` with audio_id: the job, as GET /v1/ask/audio/{id} reads it (another account's, or none, is "no such audio ask"). */
async function audioReadTool(db: Firestore, a: Record<string, unknown>, who: ApiCaller, p: Progress, d: McpDeps): Promise<ToolResult> {
  if (a.run_id !== undefined || a.ask_id !== undefined || a.video_id !== undefined) return toolError('get_run takes audio_id alone', 'invalid-argument')
  const extra = Object.keys(a).filter((k) => !['audio_id', 'wait_seconds'].includes(k))
  if (extra.length) return toolError(`get_run takes audio_id and wait_seconds, not ${extra.slice(0, 5).join(', ')}`, 'invalid-argument')
  if (typeof a.audio_id !== 'string' || !a.audio_id) return toolError('audio_id is the audio_id that ask returned', 'invalid-argument')
  const wait = waitOf(a.wait_seconds, 0, p.base)
  if (typeof wait !== 'number') return toolError(wait.refuse, 'invalid-argument')
  const v = await readAudio((d.videoDeps ?? videoDeps)(db), who.uid, a.audio_id, holdFor(wait, p, d))
  return v.need ? generalResult(audioGeneral(v)) : audioResult(v)
}

/** §15.20 `get_run` with video_id: the job, as GET /v1/ask/video/{id} reads it (another account's, or none, is "no such video ask"). */
async function videoReadTool(db: Firestore, a: Record<string, unknown>, who: ApiCaller, p: Progress, d: McpDeps): Promise<ToolResult> {
  if (a.run_id !== undefined || a.ask_id !== undefined) return toolError('get_run takes video_id alone', 'invalid-argument')
  const extra = Object.keys(a).filter((k) => !['video_id', 'wait_seconds'].includes(k))
  if (extra.length) return toolError(`get_run takes video_id and wait_seconds, not ${extra.slice(0, 5).join(', ')}`, 'invalid-argument')
  if (typeof a.video_id !== 'string' || !a.video_id) return toolError('video_id is the video_id that ask returned', 'invalid-argument')
  const wait = waitOf(a.wait_seconds, 0, p.base)
  if (typeof wait !== 'number') return toolError(wait.refuse, 'invalid-argument')
  const v = await readVideo((d.videoDeps ?? videoDeps)(db), who.uid, a.video_id, holdFor(wait, p, d))
  return v.need ? generalResult(videoGeneral(v)) : videoResult(v)
}

/** A thrown refusal as a tool result: the API's own line; anything else is logged and said plainly. */
function failedTool(err: unknown, p: Progress): ToolResult {
  // §15.18 a simple ask refused only for a while: its reason and reset beside the code.
  if (err instanceof HttpsError) return toolError(err.message, err.code, waitOfError(err))
  logger.error('mcp tool failed', { key: p.who ? shortId(p.who.id) : undefined, error: String((err as Error)?.stack ?? err) })
  return toolError('something went wrong on our side', 'internal')
}

/** The deadline came first: the run's state when one started (read within the margin), else what was (not) started. */
async function lateTool(name: ToolName, p: Progress, d: McpDeps): Promise<ToolResult> {
  const seconds = Math.round((p.deadline - p.arrival) / 1000)
  const run = p.run
  if (run) {
    const view = await Promise.race([d.readRun(d.db(), run.uid, run.cid, run.tid, name === 'ask' && !!p.simple).catch(() => undefined), new Promise<undefined>((r) => setTimeout(r, d.readMarginMs))])
    const v = view ?? { id: `${run.cid}/${run.tid}`, cid: run.cid, tid: run.tid, status: run.status ?? 'queued', finished: false }
    const o = { waited: seconds }
    return name === 'council' ? councilResult(v, o) : name === 'ask' ? (p.simple ? simpleAskResult(v, o) : askResult(v, o)) : getRunResult(v, o)
  }
  return toolError(
    p.starting
      ? `the call took longer than ${seconds} s and no run had been started when it was answered; if one starts after this answer it is in the owner's history in the app, marked with this key`
      : `the call took longer than ${seconds} s; nothing was started`,
    'deadline-exceeded',
  )
}

/** One tool call, always answered within the base's deadline. */
async function toolCall(name: ToolName, args: unknown, who: ApiCaller, p: Progress, d: McpDeps): Promise<ToolResult> {
  const work = callTool(name, args, who, p, d).catch((err) => failedTool(err, p))
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<'late'>((r) => (timer = setTimeout(() => r('late'), Math.max(0, p.deadline - Date.now()))))
  const first = await Promise.race([work, late])
  clearTimeout(timer)
  return first === 'late' ? ((p.late = true), lateTool(name, p, d)) : first
}

interface Res {
  set(k: string, v: string): unknown
  status(n: number): { json(b: unknown): unknown; send(b: string): unknown; end(): unknown }
}

const plainLine = (res: Res, status: number, line: string) => {
  res.set('Content-Type', 'text/plain; charset=utf-8')
  res.status(status).send(`${line}\n`)
}

/** The MCP endpoint: one JSON-RPC message in, one JSON answer (or 202 for a notification) out. */
export async function serveMcp(req: { method: string; headers: Record<string, string | string[] | undefined>; body: unknown }, res: Res, base: McpBase, d: McpDeps = defaults()): Promise<void> {
  const arrival = Date.now()
  // Switched off: one plain line, before anything is read.
  if (!d.on) return void plainLine(res, 404, MCP_OFF_LINE)
  res.set('Cache-Control', 'no-store')
  if (req.method.toUpperCase() !== 'POST') {
    res.set('Allow', 'POST')
    return void plainLine(res, 405, MCP_POST_ONLY)
  }
  const msg = req.body
  const id: JsonRpcId = msg && typeof msg === 'object' && !Array.isArray(msg) && (typeof (msg as { id?: unknown }).id === 'string' || typeof (msg as { id?: unknown }).id === 'number') ? (msg as { id: string | number }).id : null
  const version = req.headers['mcp-protocol-version']
  if (typeof version === 'string' && !(MCP_PROTOCOL_VERSIONS as readonly string[]).includes(version))
    return void res.status(400).json(rpcError(id, RPC.invalidRequest, `unsupported MCP-Protocol-Version ${version}; this server speaks ${MCP_PROTOCOL_VERSIONS.join(', ')}`))
  // The key on every message, as on every /v1 request (§15.1): none, or a revoked one, is 401.
  let who: ApiCaller
  try {
    who = await d.callerOf(d.db(), req.headers as Parameters<typeof callerOf>[1])
  } catch (err) {
    if (err instanceof HttpsError && err.code === 'unauthenticated') {
      res.set('WWW-Authenticate', 'Bearer realm="bloomwinnow"')
      return void res.status(401).json(rpcError(id, RPC.unauthenticated, err.message))
    }
    logger.error('mcp key read failed', { error: String((err as Error)?.stack ?? err) })
    return void res.status(500).json(rpcError(id, -32603, 'something went wrong on our side'))
  }
  if (Array.isArray(msg)) return void res.status(400).json(rpcError(null, RPC.invalidRequest, 'send one JSON-RPC message per request (batches are not taken)'))
  if (!msg || typeof msg !== 'object' || (msg as { jsonrpc?: unknown }).jsonrpc !== '2.0') return void res.status(400).json(rpcError(id, RPC.invalidRequest, 'not a JSON-RPC 2.0 message'))
  const m = msg as { id?: unknown; method?: unknown; params?: unknown }
  // A notification (no id) or a response from the client: accepted, nothing to answer.
  if (typeof m.method !== 'string' || !('id' in m)) return void res.status(202).end()
  const params = (m.params && typeof m.params === 'object' ? m.params : {}) as Record<string, unknown>
  switch (m.method) {
    case 'initialize':
      return void res.status(200).json(
        rpcResult(id, { protocolVersion: negotiate(params.protocolVersion), capabilities: { tools: { listChanged: false } }, serverInfo: MCP_SERVER_INFO, instructions: MCP_INSTRUCTIONS }),
      )
    case 'ping':
      return void res.status(200).json(rpcResult(id, {}))
    case 'tools/list':
      return void res.status(200).json(rpcResult(id, { tools: toolList({ fallback: d.fallback, base, front: !!d.front, images: !!d.images, noTools: !!d.noTools, keep: !!d.keep, video: !!d.video, videoSub: !!d.videoSub, audio: !!d.audio, general: !!d.general, make: !!d.make }) }))
    case 'tools/call': {
      const name = params.name
      if (typeof name !== 'string' || !(TOOL_NAMES as readonly string[]).includes(name)) return void res.status(200).json(rpcError(id, RPC.invalidParams, `no such tool: ${String(name)}; the tools are ${TOOL_NAMES.join(', ')}`))
      const deadlineMs = d.deadlineMs(base)
      const p: Progress = { arrival, deadline: arrival + deadlineMs, base, who }
      return void res.status(200).json(rpcResult(id, await toolCall(name as ToolName, params.arguments, who, p, d)))
    }
    default:
      return void res.status(200).json(rpcError(id, RPC.methodNotFound, `method not found: ${m.method}`))
  }
}
