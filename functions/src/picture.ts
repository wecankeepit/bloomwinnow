import { imagesOf, modeOf, type SiteCatalog } from './bridgeseats.js'
import type { Artifact } from './run-types.js'
import { FIRST_NAMES, REQUEST_ID, REQUEST_ID_LINE } from './frontdoor.js'
import { HARNESS_DEFAULT } from './harnessdefault.js'
import { isProgram } from './programseats.js'
import { agenticModes, eligibleModes, providerOf, type Sub } from './subseats.js'
import { safeText } from './video.js'

export const PICTURE_PROMPT_MAX = 8_000
export const PICTURE_FIELDS = ['need', 'prompt', 'first', 'requestId', 'wait'] as const
export const PICTURE_SUBS: readonly Sub[] = ['openai', 'google']

export interface PictureAsk {
  prompt: string
  first?: Sub
  requestId?: string
}

const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined)
const given = (v: unknown) => v !== undefined && v !== null

/** The raw body asks for a picture: `need` is an object whose output is an image. */
export const isPictureBody = (raw: unknown): boolean => obj(obj(raw)?.need)?.out === 'image'

export function pictureAskOf(raw: unknown, where: string): PictureAsk | { refuse: string } {
  const a = obj(raw)
  if (!a) return { refuse: `${where} takes a JSON object` }
  const extra = Object.keys(a).filter((k) => !(PICTURE_FIELDS as readonly string[]).includes(k))
  if (extra.length) return { refuse: `${where} with need.out image takes ${PICTURE_FIELDS.join(', ')}; not ${safeText(extra.slice(0, 5).join(', '), 100)}${extra.includes('spend') ? ' (a picture is drawn on a subscription and never costs money per ask)' : ''}` }
  const extraNeed = Object.keys(obj(a.need) ?? {}).filter((k) => k !== 'out')
  if (extraNeed.length) return { refuse: `need takes only out ("image") for a picture; not ${safeText(extraNeed.slice(0, 5).join(', '), 60)}` }
  if (typeof a.prompt !== 'string' || !a.prompt.trim() || a.prompt.length > PICTURE_PROMPT_MAX) return { refuse: `prompt is required: what to draw, 1 to ${PICTURE_PROMPT_MAX} characters` }
  const first = typeof a.first === 'string' && Object.hasOwn(FIRST_NAMES, a.first) ? FIRST_NAMES[a.first] : undefined
  if (given(a.first) && (!first || !PICTURE_SUBS.includes(first))) return { refuse: 'first is openai or google: the subscriptions whose sites draw pictures' }
  if (given(a.requestId) && (typeof a.requestId !== 'string' || !REQUEST_ID.test(a.requestId))) return { refuse: REQUEST_ID_LINE }
  return { prompt: a.prompt, ...(first ? { first } : {}), ...(given(a.requestId) ? { requestId: a.requestId as string } : {}) }
}

export function pictureOrder(first: Sub | undefined, plans?: readonly Sub[]): Sub[] {
  const order = plans ? plans.filter((x) => PICTURE_SUBS.includes(x)) : PICTURE_SUBS
  return [...new Set([...(first ? [first] : []), ...order])]
}

export interface PictureSeat {
  id: 'picture'
  root: string
  route: string
  model: string
  /** The image tool named; absent where the site draws when asked in words (`PICTURE_WORDS` goes before the prompt). */
  tools?: string[]
}

/** What goes before the prompt on a seat that names no image tool, so that a bare description is drawn and not answered in words. */
export const PICTURE_WORDS = 'Draw this as one picture, and answer with the picture alone:\n\n'

/**
 * The seat a site would draw with, at the site's own default model, its ordinary chat before its agentic mode: a mode with an image tool whose pictures the bridge can bring back; else
 * one whose catalog says pictures drawn with no tool named come back from an ordinary chat (the mode's own `images`, §14.7), which is the chat a first answer runs in.
 */
export function pictureSeatAt(cat: SiteCatalog): { seat: PictureSeat } | { refuse: string } {
  const agentic = agenticModes(cat)
  const modes = [...eligibleModes(cat)].sort((a, b) => Number(agentic.includes(a)) - Number(agentic.includes(b)))
  for (const m of modes) {
    const tool = modeOf(cat, m.id)?.tools?.find((t) => t.does === 'image' && t.long !== true && imagesOf(cat, m.id, [t.label]).length)
    if (tool) return { seat: { id: 'picture', root: `${cat.site}@bridge`, route: m.id, model: HARNESS_DEFAULT, tools: [tool.label] } }
  }
  const plain = modes.find((m) => imagesOf(cat, m.id, []).includes('ordinary'))
  if (plain) return { seat: { id: 'picture', root: `${cat.site}@bridge`, route: plain.id, model: HARNESS_DEFAULT } }
  return { refuse: 'its catalog names no way to draw a picture that can be brought back' }
}

/** The web sites of `sub` the bridge publishes, by name. */
export const pictureSites = (catalogs: readonly SiteCatalog[], sub: Sub): SiteCatalog[] =>
  catalogs.filter((c) => !isProgram(c) && providerOf(c)?.sub === sub).sort((a, b) => a.site.localeCompare(b.site))

/** The run was asked as a picture (`api.ask.kind`, set only by the server). */
export const isPictureRun = (v: Record<string, unknown>): boolean => obj(obj(v.api)?.ask)?.kind === 'image'

/** The picture of a finished run: the first image it stored whole. */
export function pictureOf(v: Record<string, unknown>): Artifact | undefined {
  const files = [obj(v.output), ...(Array.isArray(v.responses) ? v.responses : []).map(obj)].flatMap((r) => (Array.isArray(r?.artifacts) ? (r.artifacts as Artifact[]) : []))
  return files.find((f) => f.kind === 'image' && !f.lost && !f.invalid)
}

/** The run as a caller reads it. A turn that ended well with words and no picture is a failure here, and the site's words are given. */
export function pictureView(v: Record<string, unknown>, link: { url: string } | 'gone' | undefined): Record<string, unknown> {
  const finished = v.finished === true
  const pic = finished ? pictureOf(v) : undefined
  const r = obj((Array.isArray(v.responses) ? v.responses : [])[0])
  const seat = obj((obj(v.council)?.peers as unknown[] | undefined)?.[0])
  const ask = obj(obj(v.api)?.ask) ?? {}
  const status = !finished ? 'running' : pic ? 'done' : 'failed'
  const lost = (Array.isArray(r?.artifacts) ? (r.artifacts as Artifact[]) : []).find((f) => f.kind === 'image')
  const said = typeof r?.text === 'string' && r.text.trim() ? r.text.trim().slice(0, 500) : undefined
  const why = typeof r?.error === 'string' ? r.error : typeof v.error === 'string' ? v.error : lost ? `the picture was made but could not be kept (${lost.lost ?? 'the file does not open'})` : 'the site answered with no picture'
  return {
    id: v.id,
    cid: v.cid,
    tid: v.tid,
    read: `/v1/ask/${String(v.cid)}/${String(v.tid)}`,
    kind: 'image',
    status,
    finished,
    ...(typeof ask.requestId === 'string' ? { requestId: ask.requestId } : {}),
    answeredBy: { tier: 'sub', ...(typeof ask.sub === 'string' ? { plan: ask.sub } : {}), ...(typeof seat?.root === 'string' ? { surface: seat.root.replace(/@bridge$/, '') } : {}), channel: 'web' },
    ...(pic ? { image: { ...(link && link !== 'gone' ? { url: link.url } : {}), mime: pic.mime, bytes: pic.bytes, sha256: pic.sha256, ...(pic.meta?.width ? { width: pic.meta.width, height: pic.meta.height } : {}) } } : {}),
    ...(link === 'gone' ? { fileGone: { note: 'the picture is no longer stored (files are kept 30 days)' } } : {}),
    ...(status === 'failed' ? { error: { message: why.slice(0, 500) }, ...(said ? { said } : {}) } : {}),
    ...(Array.isArray(ask.passedOver) && ask.passedOver.length ? { passedOver: ask.passedOver } : {}),
    costUsd: 0,
    startedAt: v.startedAt,
    ...(v.finishedAt ? { finishedAt: v.finishedAt } : {}),
  }
}
