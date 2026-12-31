/**
 * Outputs as text plus artifacts (run contract §13): what the transcript and the selector need
 * to read them. Pure, so it is tested without React or Storage.
 */
import { bridgeTakes, graderSeat, isBridgeRoot, isPictureSeat } from './bridge'
import { findModel, wireCarriesMedia, type ModelEntry } from './catalog'
import { chatWire, isMediaModel } from './media'
import type { Peer } from './council'
import type { Artifact, ArtifactKind, ChatMessage, MessagePart, RunEvent } from './run-types'

/** "12 KB", "3.4 MB". */
export function fmtBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '?'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`
  return `${(n / 1024 ** 3).toFixed(1)} GB`
}

/** The first 12 hex digits of a sha256, for a line; the whole hash goes in the title. */
export const shortHash = (h: string) => (h ? h.slice(0, 12) : '?')

/** "workspace · charts/out.svg", "url · cdn.example.com", "inline"; "from manus.im" for an agent's files, "from chatgpt.com" for a site's. */
export const sourceText = (s: Artifact['source'] | undefined) =>
  !s
    ? '?'
    : s.how === 'bridge'
      ? `from ${s.site || s.from || 'the site'}`
      : s.how === 'file-api'
        ? `from ${s.from || "the vendor's files"}`
        : [s.how, s.from].filter(Boolean).join(' · ')

/** One plain line naming an artifact (copy buttons, the "could not load" fallback). */
export function artifactLine(a: Artifact): string {
  return `[artifact ${a.id} · ${a.name || 'unnamed'} · ${a.mime} · ${fmtBytes(a.bytes)}${a.lost ? ` · not kept: ${a.lost}` : ''}]`
}

/** What a copy button copies for an output: the text, then one line per artifact. */
export function outputCopy(text: string, artifacts: Artifact[] | undefined): string {
  const lines = (artifacts ?? []).map(artifactLine)
  return [text, ...lines].filter(Boolean).join('\n')
}

/** A message's content as parts: a plain string is one text part. */
export const partsOf = (content: ChatMessage['content']): MessagePart[] =>
  typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : []

/** One line naming an artifact part as the judge saw it. */
export const partLine = (p: Extract<MessagePart, { type: 'artifact' }>) =>
  `[${p.label} · sent as ${p.as}${p.altered ? ` · altered: ${p.altered}` : ''} · sha256 ${shortHash(p.sha256)}]`

/** What a copy button copies for a request message: its text parts, with each artifact named in place. */
export const contentCopy = (content: ChatMessage['content']): string =>
  partsOf(content)
    .map((p) => (p.type === 'text' ? p.text : partLine(p)))
    .join('\n\n')

/** The stored artifact an `artifact` part refers to, found on its event's response. */
export function resolvePart(p: Extract<MessagePart, { type: 'artifact' }>, events: Pick<RunEvent & { id: string }, 'id' | 'response'>[]): Artifact | undefined {
  return events.find((e) => e.id === p.eventId)?.response.artifacts?.find((a) => a.id === p.id)
}

/** An output with no text and no stored artifact is empty (§13.3 gate). */
export const hasOutput = (text: string | undefined, artifacts: Artifact[] | undefined) => !!text?.trim() || (artifacts ?? []).some((a) => !a.lost)

/** The non-text media a model outputs, from the catalog's `out` ('image', 'audio', 'video'). */
export const mediaOut = (x: ModelEntry | undefined): string[] => (x?.out ?? []).filter((m) => m !== 'text')

/**
 * A model that cannot take a grading prompt answers only (§13.3): it outputs media and no
 * text, or it is one of AA's media models on a media wire (§13.6; speech-to-text returns text
 * but reads audio). A media model on the chat wire (an image chat model) can judge.
 */
export const answersOnlyModel = (x: ModelEntry | undefined) => (isMediaModel(x) && !chatWire(x)) || (!!x?.out?.length && !x.out.includes('text'))

/** The picker section a media model goes in: "image out" (answers only) or "text+image out". */
export const mediaSection = (x: ModelEntry) => `${answersOnlyModel(x) ? '' : 'text+'}${mediaOut(x).join('+')} out`

/**
 * Media-output models in picker order (§13): one section per output, generators before
 * text+media models, each by AA score, then usage, then newest. Not an untested tail.
 */
export function mediaSections(models: ModelEntry[]): { section: string; x: ModelEntry }[] {
  // AA media models (with a category) have their own sections (media.ts mediaRows).
  const media = models.filter((x) => mediaOut(x).length && !isMediaModel(x))
  const sections = [...new Set(media.map(mediaSection))].sort((a, b) => Number(a.startsWith('text+')) - Number(b.startsWith('text+')) || a.localeCompare(b))
  return sections.flatMap((section) =>
    media
      .filter((x) => mediaSection(x) === section)
      .sort((a, b) => (b.iq ?? -1) - (a.iq ?? -1) || (b.usage ?? 0) - (a.usage ?? 0) || (b.released ?? '').localeCompare(a.released ?? '') || a.id.localeCompare(b.id))
      .map((x) => ({ section, x })),
  )
}

/** Which ArtifactKind a modality names (out/in use 'image', 'audio', 'video', 'file'). */
const KIND_OF: Record<string, ArtifactKind> = { image: 'image', audio: 'audio', speech: 'audio', video: 'video', file: 'pdf' }

/**
 * §13.3 perception: the seat's model accepts the kind (`in`) and its wire can carry it.
 * `text` artifacts go as fenced text, so every seat perceives them. A bridge seat (§14.9a)
 * perceives the kinds its mode's `takes` lists on a step whose chat its upload takes (bridgeTakes:
 * respond and synthesize in the making chat, grade in a temporary one); the per-file limits (type,
 * count, size) are prompt-files' bridgeSends. With no step it reads text only (a caller that
 * counts judges passes 'grade').
 */
export function perceives(peer: Pick<Peer, 'root' | 'route' | 'model' | 'tools'> & { asJudge?: true }, kind: ArtifactKind, catalog: ModelEntry[], step?: 'respond' | 'grade' | 'synthesize'): boolean {
  if (kind === 'text') return true
  if (isBridgeRoot(peer.root)) return !!step && !!bridgeTakes(peer, step)?.kinds.includes(kind)
  if (kind === 'binary') return false
  if (!wireCarriesMedia(peer.root)) return false
  const x = peer.model ? findModel(catalog, peer.model) : undefined
  // §13.3: a model that takes images but not files sees a PDF as its page images (backend pdfpages).
  return !!x?.in?.some((m) => KIND_OF[m] === kind) || (kind === 'pdf' && !!x?.in?.includes('image'))
}

/** §13.3: at most this many of a PDF's pages go as images (backend PDF_PAGES). */
export const PDF_PAGES = 8

/** §13.3: the seat sees a PDF only as its page images: its model takes images but not files, on a wire that carries them. */
export function pdfAsPages(peer: Pick<Peer, 'root' | 'model'>, catalog: ModelEntry[]): boolean {
  if (!wireCarriesMedia(peer.root)) return false
  const x = peer.model ? findModel(catalog, peer.model) : undefined
  return !!x?.in?.includes('image') && !x.in.some((m) => KIND_OF[m] === 'pdf')
}

/** A seat that can take a grading prompt: its model reads text. */
const canGrade = (peer: Pick<Peer, 'model'>, catalog: ModelEntry[]) => !answersOnlyModel(peer.model ? findModel(catalog, peer.model) : undefined)

const NOUN: Record<string, string> = { image: 'images', audio: 'audio', video: 'video' }

/**
 * Before sending (§13.3 enough judges): for each medium a seat's model outputs, fewer than
 * two seats that can grade and perceive it means the turn would stop after respond. One line
 * per medium, worded like the transcript's stop line. Silent while no catalog model carries `in`.
 * A seat with a judging surrogate (§13.8) counts through its surrogate.
 */
export function judgeShortfall(peers: Pick<Peer, 'root' | 'model' | 'judge'>[], catalog: ModelEntry[]): string[] {
  // Until the catalog carries `in` on any model, perception cannot be judged: say nothing rather than warn wrongly.
  if (!catalog.some((x) => x.in?.length)) return []
  const seated = peers.filter((p) => p.model)
  // Speech output is audio to a judge: one line per kind, not per name.
  const kinds = [...new Set(seated.flatMap((p) => mediaOut(p.model ? findModel(catalog, p.model) : undefined)).map((m) => KIND_OF[m]).filter((k): k is ArtifactKind => !!k && k !== 'pdf'))]
  return kinds.flatMap((m) => {
    // §13.8: a generator seat's surrogate is that seat's grader.
    const judges = seated.map(graderSeat).filter((p) => canGrade(p, catalog) && perceives(p, m, catalog, 'grade')).length
    if (judges >= 2) return []
    const noun = NOUN[m] ?? m
    return [`${judges ? 'only one seat here' : 'no seat here'} can judge ${noun}: add seats whose models accept ${noun}`]
  })
}

/** §14.7: what a bridge picture seat's council is told when fewer than two seats can judge a picture. */
export const NO_PICTURE_JUDGE = 'no seat here can judge a picture: add a seat whose model takes images'
export const ONE_PICTURE_JUDGE = 'only one seat here can judge a picture'

/**
 * Before sending (§14.7, §14.9a): a bridge picture seat (a tool on whose `does` is 'image') answers
 * with a picture. Fewer than two other seats that can grade and see an image (through a seat's
 * judge or surrogate; a bridge seat when its mode takes images in the grading chat) means no
 * majority can judge it. Silent with no picture seat, with two or more judges, or while no catalog
 * model carries `in` (as judgeShortfall).
 */
export function pictureJudgeShortfall(peers: Pick<Peer, 'root' | 'route' | 'model' | 'judge' | 'tools'>[], catalog: ModelEntry[]): string | undefined {
  if (!peers.some(isPictureSeat) || !catalog.some((x) => x.in?.length)) return undefined
  // §14.9a: a bridge seat (or its judge) whose mode takes images in a temporary chat sees a picture.
  // Each picture seat needs two other seats that can; the fewest decides the line.
  const sees = (p: (typeof peers)[number]) => !!p.model && canGrade(graderSeat(p), catalog) && perceives(graderSeat(p), 'image', catalog, 'grade')
  const judges = Math.min(...peers.filter(isPictureSeat).map((pic) => peers.filter((p) => p !== pic && sees(p)).length))
  return judges >= 2 ? undefined : judges ? ONE_PICTURE_JUDGE : NO_PICTURE_JUDGE
}

/** Ext from a mime, for download names when the seat gave none. */
export const downloadName = (a: Artifact) => a.name || `${a.id}.${a.mime.split('/')[1]?.split(/[+;]/)[0] ?? 'bin'}`

/**
 * Text artifacts that can be rendered (§13.5). An SVG is a picture: it opens rendered, as an
 * image (an <img> runs no scripts), its source one click away. HTML opens as source.
 */
export const renderable = (a: Artifact): 'svg' | 'html' | undefined =>
  a.kind !== 'text' ? undefined : /svg/.test(a.mime) ? 'svg' : /html/.test(a.mime) ? 'html' : undefined

/** What an artifact's header calls it: an SVG is stored as text but is a picture, "image (svg)". */
export const kindLabel = (a: Artifact): string => (renderable(a) === 'svg' ? 'image (svg)' : a.kind)

/** SVGs up to this size load by themselves so they can open rendered; larger ones wait for a click. */
export const SVG_AUTOLOAD_BYTES = 2 * 1024 * 1024

/**
 * §14.7: the files a site made that could not be brought back (`lost: 'not-carried'`), as one
 * line: "the site also made 1 image that could not be brought back" (images, then files).
 */
export function notCarriedText(artifacts: Pick<Artifact, 'lost' | 'kind'>[] | undefined): string | undefined {
  const lost = (artifacts ?? []).filter((a) => a.lost === 'not-carried')
  if (!lost.length) return undefined
  const count = (kind: string, one: string, many: string) => {
    const n = lost.filter((a) => (kind === 'binary' ? a.kind === 'binary' : a.kind === kind)).length
    return n ? `${n} ${n === 1 ? one : many}` : ''
  }
  const other = lost.filter((a) => a.kind !== 'image' && a.kind !== 'binary').length
  const parts = [count('image', 'image', 'images'), count('binary', 'file', 'files'), other ? `${other} other file${other === 1 ? '' : 's'}` : ''].filter(Boolean)
  return `the site also made ${parts.join(' and ')} that could not be brought back`
}

/** Shown in place under an answer: a picture, a sound or a film (an SVG that is small enough to load by itself is a picture). */
export const inPlace = (a: Artifact) => !a.lost && !a.invalid && (a.kind === 'image' || a.kind === 'audio' || a.kind === 'video' || (renderable(a) === 'svg' && (a.text != null || a.bytes <= SVG_AUTOLOAD_BYTES)))
