import type { SiteCatalog } from './bridgeseats.js'
import { REQUEST_ID, REQUEST_ID_LINE } from './frontdoor.js'
import { HARNESS_DEFAULT } from './harnessdefault.js'
import { shapeOf, type Shape } from './make.js'
import { MAKE_PROMPT_MAX, isMakeBody } from './makeask.js'
import type { Artifact } from './run-types.js'
import { agenticModes, defaultModeOf, eligibleModes, type Sub } from './subseats.js'
import { safeText } from './video.js'

export const PLAN_MAKE_FIELDS = ['need', 'maker', 'shape', 'prompt', 'requestId', 'wait'] as const

export interface PlanMaker {
  id: string
  sub: Sub
  site: string
  /** `tool`: a web site's own video tool. `code`: a program that animates in code. */
  how: 'tool' | 'code'
  /** The longest video it makes in one go, in seconds, where one is known. */
  maxSeconds?: number
  /**
   * The program's own permission level a video needs, where its default cannot save a file (nobody is there to answer a prompt, so a prompt is a denial): the narrowest one that writes in
   * the turn's folder and runs the commands that render. Absent: the default is enough.
   */
  permissions?: string
}

export const PLAN_MAKERS: readonly PlanMaker[] = [
  { id: 'plan/gemini', sub: 'google', site: 'gemini.google.com', how: 'tool', maxSeconds: 10 },
  { id: 'plan/codex', sub: 'openai', site: 'codex', how: 'code', permissions: 'workspace-write' },
  { id: 'plan/claude-code', sub: 'anthropic', site: 'claude-code', how: 'code', permissions: 'auto' },
  { id: 'plan/opencode', sub: 'opencode', site: 'opencode', how: 'code' },
]
export const PLAN_MAKER_LINE = `maker on a subscription is ${PLAN_MAKERS.map((m) => m.id).join(', ')}`

/** The most a program's file may be to come back (onebrowser's ARTIFACT_MAX_BYTES, 20 MB): said in the brief, so that it is made to fit. */
export const CODE_FILE_MB = 20

export interface PlanMakeAsk {
  maker: PlanMaker
  shape: Shape
  prompt: string
  requestId: string
}

const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined)
const given = (v: unknown) => v !== undefined && v !== null

/** The raw body asks for a video on a subscription: a make whose maker begins with `plan/`. */
export const isPlanMakeBody = (raw: unknown): boolean => {
  const maker = obj(raw)?.maker
  return isMakeBody(raw) && typeof maker === 'string' && maker.startsWith('plan/')
}

export function planMakeAskOf(raw: unknown, where: string): PlanMakeAsk | { refuse: string } {
  const a = obj(raw)
  if (!a) return { refuse: `${where} takes a JSON object` }
  const extra = Object.keys(a).filter((k) => !(PLAN_MAKE_FIELDS as readonly string[]).includes(k))
  if (extra.length) {
    const note = extra.includes('spend') ? ' (a video on a subscription costs no money per ask, and never moves to a paid maker)' : extra.includes('video') ? ' (`video` is an attachment to read; need.out "video" is the output)' : ''
    return { refuse: `${where} with a plan/ maker takes ${PLAN_MAKE_FIELDS.join(', ')}; not ${safeText(extra.slice(0, 5).join(', '), 100)}${note}` }
  }
  const extraNeed = Object.keys(obj(a.need) ?? {}).filter((k) => k !== 'out')
  if (extraNeed.length) return { refuse: `need takes only out ("video") with a maker; not ${safeText(extraNeed.slice(0, 5).join(', '), 60)}` }
  const maker = PLAN_MAKERS.find((m) => m.id === a.maker)
  if (!maker) return { refuse: `maker ${safeText(String(a.maker), 60)} is not offered: ${PLAN_MAKER_LINE}` }
  if (typeof a.prompt !== 'string' || !a.prompt.trim() || a.prompt.length > MAKE_PROMPT_MAX) return { refuse: `prompt is required: the brief for the video, 1 to ${MAKE_PROMPT_MAX} characters` }
  const shape = given(a.shape) ? shapeOf(a.shape) : { shape: {} as Shape }
  if ('refuse' in shape) return shape
  if (maker.maxSeconds !== undefined && (shape.shape.seconds ?? 0) > maker.maxSeconds) return { refuse: `${maker.id} makes at most ${maker.maxSeconds} seconds in one video; ask for less, or name another maker` }
  if (typeof a.requestId !== 'string') return { refuse: 'requestId is required: the same requestId returns the same video and starts no second one' }
  if (!REQUEST_ID.test(a.requestId)) return { refuse: REQUEST_ID_LINE }
  return { maker, shape: shape.shape, prompt: a.prompt, requestId: a.requestId }
}

/** The shape as words: no plan has a field for it, so it is a wish, and the answer never says it was met. */
export function shapeWords(s: Shape): string {
  const parts = [
    ...(s.seconds !== undefined ? [`about ${s.seconds} seconds long`] : []),
    ...(s.aspect !== undefined ? [`in ${s.aspect}`] : []),
    ...(s.resolution !== undefined ? [`at ${s.resolution}`] : []),
    ...(s.sound !== undefined ? [s.sound ? 'with sound' : 'without sound'] : []),
  ]
  return parts.length ? `The video is ${parts.join(', ')}.` : ''
}

/** What a program is told before the brief: what to hand back, and that nothing outside the plan may be used for it. */
export const CODE_WORDS =
  `Make the video described below and save it as one finished MP4 file (H.264, AAC if it has sound), smaller than ${CODE_FILE_MB} MB, in your working folder. ` +
  'Draw and animate it yourself in code and render it here (ffmpeg, node and python3 are installed; where a browser cannot run, pipe the frames you draw into ffmpeg); check the finished file before you end. Use no paid service and no API key, and publish nothing. If you cannot finish it, say why.'

export function planMakePrompt(ask: PlanMakeAsk): string {
  return [...(ask.maker.how === 'code' ? [CODE_WORDS] : []), shapeWords(ask.shape), ask.prompt].filter(Boolean).join('\n\n')
}

export interface PlanMakeSeat {
  id: 'video'
  root: string
  route: string
  model: string
  tools?: string[]
  permissions?: string
}

/** The seat the maker's surface makes it on, at its own default model: the site's video tool in an ordinary mode, or the program with its own tools, at the level it can save a file with. */
export function planMakeSeatAt(cat: SiteCatalog, maker: PlanMaker): { seat: PlanMakeSeat } | { refuse: string } {
  const seat = { id: 'video' as const, root: `${cat.site}@bridge`, model: HARNESS_DEFAULT }
  if (maker.how === 'code') {
    const m = defaultModeOf(cat)
    if ('refuse' in m) return m
    if (maker.permissions === undefined) return { seat: { ...seat, route: m.mode.id } }
    if (!cat.permissions?.includes(maker.permissions)) return { refuse: `your bridge does not let ${cat.site} save files (it needs the permission level ${maker.permissions})` }
    return { seat: { ...seat, route: m.mode.id, permissions: maker.permissions } }
  }
  const agentic = agenticModes(cat)
  for (const m of eligibleModes(cat).filter((x) => !agentic.includes(x))) {
    const tool = m.tools?.find((t) => t.does === 'video' && t.long !== true)
    if (tool) return { seat: { ...seat, route: m.id, tools: [tool.label] } }
  }
  return { refuse: `the catalog of ${cat.site} lists no tool that makes a video` }
}

/** The run was asked as a video on a subscription (`api.ask.kind`, set only by the server). */
export const isPlanMakeRun = (v: Record<string, unknown>): boolean => obj(obj(v.api)?.ask)?.kind === 'make'

const filesOf = (v: Record<string, unknown>): Artifact[] =>
  [obj(v.output), ...(Array.isArray(v.responses) ? v.responses : []).map(obj)].flatMap((r) => (Array.isArray(r?.artifacts) ? (r.artifacts as Artifact[]) : []))

/** The video of a finished run. A program may leave drafts beside it, so the last one it stored whole is taken, and the answer says how many there were. */
export function planVideosOf(v: Record<string, unknown>): Artifact[] {
  const seen = new Set<string>()
  return filesOf(v).filter((f) => f.kind === 'video' && !f.lost && !f.invalid && !seen.has(f.path) && !!seen.add(f.path))
}
export const planVideoOf = (v: Record<string, unknown>): Artifact | undefined => {
  const all = planVideosOf(v)
  return all.find((f) => /(^|\/)(final|video|output)\.(mp4|webm|mov)$/i.test(f.name ?? '')) ?? all.at(-1)
}

/** The run as a caller reads it. A turn that ended well with words and no video is a failure here, and its words are given. */
export function planMakeView(v: Record<string, unknown>, link: { url: string } | 'gone' | undefined): Record<string, unknown> {
  const finished = v.finished === true
  const film = finished ? planVideoOf(v) : undefined
  const r = obj((Array.isArray(v.responses) ? v.responses : [])[0])
  const ask = obj(obj(v.api)?.ask) ?? {}
  const maker = PLAN_MAKERS.find((m) => m.id === ask.maker)
  const status = !finished ? 'running' : film ? 'done' : 'failed'
  const lost = filesOf(v).find((f) => f.kind === 'video' && (f.lost || f.invalid))
  const said = typeof r?.text === 'string' && r.text.trim() ? r.text.trim().slice(0, 500) : undefined
  const why = typeof r?.error === 'string' ? r.error : typeof v.error === 'string' ? v.error : lost ? `the video was made but could not be kept (${lost.lost ?? 'the file does not open'})` : 'the answer came with no video'
  const count = film ? planVideosOf(v).length : 0
  return {
    id: v.id,
    cid: v.cid,
    tid: v.tid,
    read: `/v1/ask/${String(v.cid)}/${String(v.tid)}`,
    kind: 'video',
    status,
    finished,
    ...(typeof ask.requestId === 'string' ? { requestId: ask.requestId } : {}),
    ...(maker ? { maker: maker.id, answeredBy: { tier: 'sub', plan: maker.sub, surface: maker.site, channel: maker.how === 'tool' ? 'web' : 'cli' } } : {}),
    ...(film ? { file: { ...(link && link !== 'gone' ? { url: link.url } : {}), mime: film.mime, bytes: film.bytes, sha256: film.sha256 } } : {}),
    ...(count > 1 ? { videosFound: count } : {}),
    ...(link === 'gone' ? { fileGone: { note: 'the video is no longer stored (files are kept 30 days)' } } : {}),
    ...(status === 'failed' ? { error: { message: why.slice(0, 500) } } : {}),
    ...(said ? { said } : {}),
    costUsd: 0,
    startedAt: v.startedAt,
    ...(v.finishedAt ? { finishedAt: v.finishedAt } : {}),
  }
}
