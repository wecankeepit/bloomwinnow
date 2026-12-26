/**
 * Prompt attachments, the client half (run contract §13.9): the user's files as seat input.
 * Limits checked before uploading (§13.1), upload ids, the kind a file will be read as, which
 * seats cannot see which file (their chip before sending, their card after), and how an
 * audit card's `prompt-<tid>` part resolves. Pure, so it is tested without React or Firebase.
 */
import { TRANSFER, bridgeTakes, graderSeat, countWhy, isBridgeRoot, kindWhy, mimeWhy, sizeWhy, takesNotThisChat } from './bridge'
import { PDF_PAGES, pdfAsPages, perceives } from './artifacts'
import type { ModelEntry } from './catalog'
import type { Peer } from './council'
import type { Artifact, ArtifactKind, AttachmentMeta, ChatMessage, MessagePart, RunEvent, Turn } from './run-types'

const MB = 1024 * 1024
/** §13.1: 20 files, 50 MB each, 200 MB a turn (storage.rules enforce the 50 MB too). */
export const ATTACH_LIMITS = { files: 20, fileBytes: 50 * MB, turnBytes: 200 * MB } as const

/** Said on the attach control, and on sending, to an anonymous user while ANON_ATTACH is off (§13.9: the rules and runTurn refuse them too). */
export const SIGN_IN_TO_ATTACH = 'sign in with Google to attach files'

export const ANON_ATTACH = false
let anonAttachForced: boolean | undefined
/** Tests only: ANON_ATTACH as this test wants it (undefined: the constant). */
export const setAnonAttach = (on: boolean | undefined): void => {
  anonAttachForced = on
}
export const anonAttachOn = (): boolean => anonAttachForced ?? ANON_ATTACH
/** §13.9 "Anonymous attachments": what a user who is not signed in may attach (the rules and runTurn enforce the same). */
export const ANON_ATTACH_LIMITS = { files: 5, fileBytes: 10 * MB } as const

const mb = (b: number) => `${Math.round((b / MB) * 10) / 10} MB`

/** The first limit the files break, as one plain line naming the file; undefined when within. */
export function overLimit(files: Array<{ name: string; size: number }>, anonymous = false): string | undefined {
  if (anonymous) {
    if (files.length > ANON_ATTACH_LIMITS.files) return `at most ${ANON_ATTACH_LIMITS.files} files a turn without signing in: this one has ${files.length}`
    const bigOne = files.find((f) => f.size > ANON_ATTACH_LIMITS.fileBytes)
    return bigOne ? `${bigOne.name} is ${mb(bigOne.size)}, over the 10 MB a file without signing in` : undefined
  }
  if (files.length > ATTACH_LIMITS.files) return `at most ${ATTACH_LIMITS.files} files a turn: this one has ${files.length}`
  const big = files.find((f) => f.size > ATTACH_LIMITS.fileBytes)
  if (big) return `${big.name} is ${mb(big.size)}, over the 50 MB a file`
  const total = files.reduce((s, f) => s + f.size, 0)
  if (total > ATTACH_LIMITS.turnBytes) return `these files come to ${mb(total)}, over the 200 MB a turn`
  return undefined
}

const ID = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
/** A fresh uploadId (24 characters; the rules want 20 or more). A retry always takes a new one: uploads are create-only. */
export function newUploadId(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  return Array.from(random(24), (b) => ID[b % ID.length]).join('')
}

/** The Storage path of an upload: an anonymous user's are under uploads-anon/ (one-day lifecycle, 10 MB a file). */
export const uploadPath = (uid: string, uploadId: string, anonymous = false) => `${anonymous ? 'uploads-anon' : 'uploads'}/${uid}/${uploadId}`

/** `details.kind` values of a refusal that is about attached bytes (functions/src/anonattach.ts ATTACH_REFUSAL_KINDS). */
const ATTACH_KINDS: ReadonlySet<string> = new Set(['anon_attach_uid', 'anon_attach_all', 'site_attach'])
/**
 * The words of a runTurn refusal about attachments (a day's bytes used), or undefined for any other error. The server's message already says what was used,
 * when it resets and that nothing was counted; the page shows it as is, under the files, which stay in the draft.
 */
export function attachRefusal(err: unknown): string | undefined {
  const e = err as { details?: { kind?: unknown }; message?: unknown } | null
  return typeof e?.details?.kind === 'string' && ATTACH_KINDS.has(e.details.kind) && typeof e.message === 'string' ? e.message : undefined
}

const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|xml|ya?ml|toml|ini|log|html?|css|jsx?|tsx?|mjs|cjs|py|rb|go|rs|java|kt|swift|c|h|cc|cpp|hpp|cs|php|sh|zsh|sql|r|tex|svg)$/i
/**
 * The kind a file will most likely be read as, from its type and name, before the backend
 * sniffs its bytes (the stored artifact's kind wins once it arrives).
 */
export function guessKind(type: string, name: string): ArtifactKind {
  const t = type.toLowerCase()
  if (t === 'application/pdf' || /\.pdf$/i.test(name)) return 'pdf'
  if (t === 'image/svg+xml') return 'text'
  if (t.startsWith('image/')) return 'image'
  if (t.startsWith('audio/')) return 'audio'
  if (t.startsWith('video/')) return 'video'
  if (t.startsWith('text/') || /(json|xml|javascript|yaml|csv|x-sh|sql)/.test(t) || TEXT_EXT.test(name)) return 'text'
  return 'binary'
}

/** A prompt file as the seats see it: its 1-based number, its kind, whether it was kept. */
export interface PromptFile {
  n: number
  kind: ArtifactKind
  /** The stored artifact's id, once ingested. */
  id?: string
  lost?: boolean
  /** A PDF's page count, when known (the stored artifact's meta, or read from the draft's bytes). */
  pages?: number
  /** §14.9: its type and size (the stored artifact's once ingested), for what a bridge seat is sent. */
  mime?: string
  bytes?: number
  /** §14.9: why a seat is not sent it ("only 4 images are sent"), on an unseen file. */
  why?: string
}

/** The draft's files (before sending) as numbered kinds. */
export const draftFiles = (files: Array<{ name: string; type: string; size?: number; pages?: number }>): PromptFile[] =>
  files.map((f, i) => ({ n: i + 1, kind: guessKind(f.type, f.name), ...(f.type ? { mime: f.type.toLowerCase() } : {}), ...(typeof f.size === 'number' ? { bytes: f.size } : {}), ...(f.pages ? { pages: f.pages } : {}) }))

/** A PDF's page count from its page tree (/Type /Pages … /Count n) in its first 4 MB, as the backend reads it. */
export function pdfPages(b: Uint8Array): number | undefined {
  const s = new TextDecoder('latin1').decode(b.subarray(0, 4 * MB))
  let best: number | undefined
  for (const m of s.matchAll(/\/Type\s*\/Pages\b[^>]*?\/Count\s+(\d+)/g)) best = Math.max(best ?? 0, Number(m[1]))
  for (const m of s.matchAll(/\/Count\s+(\d+)[^>]*?\/Type\s*\/Pages\b/g)) best = Math.max(best ?? 0, Number(m[1]))
  return best
}

/** A turn's files: the stored kind once ingested, else the guess. */
export const turnFiles = (attachments: AttachmentMeta[] | undefined): PromptFile[] =>
  (attachments ?? []).map((a, i) => ({
    n: i + 1,
    kind: a.artifact?.kind ?? guessKind(a.type, a.name),
    ...(a.artifact ? { id: a.artifact.id } : {}),
    ...(a.artifact?.lost ? { lost: true } : {}),
    ...(a.artifact?.meta?.pages ? { pages: a.artifact.meta.pages } : {}),
    ...((a.artifact?.mime ?? a.type) ? { mime: (a.artifact?.mime ?? a.type).toLowerCase() } : {}),
    bytes: a.artifact?.bytes ?? a.size,
  }))

type SeatLike = Pick<Peer, 'root' | 'model'> & Partial<Pick<Peer, 'route' | 'tools'>> & { asJudge?: true }
type Step = 'respond' | 'grade' | 'synthesize'

/**
 * Whether a seat gets a prompt file's kind natively (§13.9), as §13.3 perception (text always;
 * image, audio, video, pdf by the model's `in` on a wire that carries media; binary never). A
 * bridge seat: images on respond under its mode's `takes` (§14.9 step 1), each file within
 * bridgeSends' limits; nothing on grade and synthesize yet. The notes count only image, audio,
 * video and pdf (`counts`): text is seen by everybody for the sight rule, lost and binary by nobody.
 */
export const seesFile = (peer: SeatLike, kind: ArtifactKind, catalog: ModelEntry[], step: Step = 'respond') => perceives(peer, kind, catalog, step)

/**
 * §14.9/§14.9a: the prompt's files a bridge seat is sent on a step, as the backend lays them
 * (bridgeAttachments): in order, every file of a kind and type its mode's `takes` lists, of at
 * most its size, while fewer than its count are attached and §13's 200 MB a call is not passed
 * (a file another rule refuses takes no place). Text stays inline (seen by everybody); a binary
 * goes as a file only where `takes` lists binary. Every other counted file with why. Undefined
 * when the seat is sent no file on that step.
 */
export function bridgeSends(peer: SeatLike, files: PromptFile[], step: Step = 'respond'): { sent: Set<number>; why: Map<number, string> } | undefined {
  const t = bridgeTakes(peer, step)
  if (!t) return undefined
  const sent = new Set<number>()
  const why = new Map<number, string>()
  const own = (f: PromptFile) =>
    !t.kinds.includes(f.kind as never) ? kindWhy(t, f.kind) : f.kind === 'image' && t.mimes && !(f.mime && t.mimes.includes(f.mime)) ? mimeWhy(t) : f.kind === 'binary' && t.mimes?.some((m) => !m.startsWith('image/')) && !(f.mime && t.mimes.includes(f.mime)) ? 'files of this type cannot be opened there' : f.bytes != null && f.bytes > t.bytes ? sizeWhy(t) : undefined
  const asFiles = files.filter((f) => !f.lost && f.kind !== 'text' && (f.kind !== 'binary' || t.kinds.includes('binary')))
  if (step !== 'respond') {
    // §14.9 step 2 (the backend's stepTake / seenWhole): on grade and synthesize the prompt's files
    // come first and go together: every one fits (kind, type, size, then the count and 200 MB a
    // call), or none goes and the seat reads them as lines.
    const bad = asFiles.find((f) => own(f))
    const total = asFiles.reduce((n, f) => n + (f.bytes ?? 0), 0)
    const over = asFiles.length > t.count || total > TRANSFER.perEvent
    for (const f of asFiles) {
      const r = own(f) ?? (bad ? `goes only with the prompt's other files, and attachment ${bad.n} cannot` : over ? countWhy(t) : undefined)
      if (r) why.set(f.n, r)
      else sent.add(f.n)
    }
    return { sent, why }
  }
  let total = 0
  for (const f of asFiles) {
    const no = own(f) ?? (sent.size >= t.count || total + (f.bytes ?? 0) > TRANSFER.perEvent ? countWhy(t) : undefined)
    if (no) why.set(f.n, no)
    else {
      sent.add(f.n)
      total += f.bytes ?? 0
    }
  }
  return { sent, why }
}

/** "cannot see attachment 2 (video)", or several: "cannot see attachment 1 (image), attachment 3 (pdf: only images are sent to this seat)". */
export function unseenText(files: PromptFile[]): string | undefined {
  if (!files.length) return undefined
  return `cannot see ${files.map((f) => `attachment ${f.n} (${f.kind}${f.why ? `: ${f.why}` : ''})`).join(', ')}`
}

/**
 * Before sending: the files a seat with a model cannot see on a step (kept ones only; respond
 * unless said). A bridge seat sent files on respond (§14.9) says why for each one it is not.
 */
export function unseenBy(peer: SeatLike, files: PromptFile[], catalog: ModelEntry[], step: Step = 'respond'): PromptFile[] {
  if (!peer.model) return []
  const counted = files.filter(counts)
  if (isBridgeRoot(peer.root)) {
    const sends = bridgeSends(peer, files, step)
    if (sends) return counted.filter((f) => !sends.sent.has(f.n)).map((f) => ({ ...f, ...(sends.why.get(f.n) ? { why: sends.why.get(f.n)! } : {}) }))
    // §14.9: a mode whose upload takes files, but not in the chat this step runs in, says so.
    const why = takesNotThisChat(peer, step)
    return counted.map((f) => (why ? { ...f, why } : f))
  }
  return counted.filter((f) => !seesFile(peer, f.kind, catalog, step))
}

/**
 * §13.9: a file that counts for sight. Lost files and binaries count for nobody (no model gets
 * them), text files are seen by everybody; only image, audio, video and pdf can be unseen.
 */
const counts = (f: PromptFile) => !f.lost && f.kind !== 'binary' && f.kind !== 'text'

/** The seat that grades for a chip: its judging surrogate when it has one (§13.8). */
/** §13.8, §14.9: the seat that grades for a chip; a bridge judge carries no file. */
const graderOf = graderSeat

/**
 * The chip's note before sending (§13.9 "who answers, who judges, who writes"): what the seat
 * cannot see, and, when another seat sees every file, that it will answer but not judge (its
 * grader is blind) or write the synthesis. Council seats only; the secretary keeps the plain note.
 */
export function chipNote(peer: Peer, council: Peer[], files: PromptFile[], catalog: ModelEntry[]): string | undefined {
  // §14.9a: a bridge seat sent every file on respond may not be on another step (its chat not in `takes.chats`).
  const judging = peer.role === 'council' ? unseenBy(graderOf(peer), files, catalog, 'grade') : []
  const writing = peer.role === 'council' ? unseenBy(peer, files, catalog, 'synthesize') : []
  const later = judging.length ? judging : writing
  const when = judging.length && writing.length ? 'judging or writing' : judging.length ? 'judging' : 'writing'
  const text = unseenText(unseenBy(peer, files, catalog)) ?? (later.length ? `${unseenText(later)} when ${when}` : undefined)
  if (!text || peer.role !== 'council') return text
  const others = council.filter((q) => q.id !== peer.id && q.model)
  // Judging and writing are other steps: a bridge seat is sent the prompt's images on respond only (§14.9 step 1).
  const judgeSees = others.some((q) => !unseenBy(graderOf(q), files, catalog, 'grade').length)
  const writerSees = others.some((q) => !unseenBy(q, files, catalog, 'synthesize').length)
  const blindJudge = unseenBy(graderOf(peer), files, catalog, 'grade').length > 0
  if (blindJudge && judgeSees) return `${text}: will answer, will not judge${writerSees ? ' or write' : ''}`
  if (writerSees) return `${text}: will answer, will not write`
  return text
}

/** The eventId a prompt file's part carries (§13.9). */
export const promptEventId = (tid: string) => `prompt-${tid}`

type ArtifactPart = Extract<MessagePart, { type: 'artifact' }>
const artifactParts = (messages: ChatMessage[] | undefined): ArtifactPart[] =>
  (messages ?? []).flatMap((m) => (typeof m.content === 'string' ? [] : m.content.filter((p): p is ArtifactPart => p.type === 'artifact')))

/** The turn id a `prompt-<tid>` part names, else undefined. */
export const promptTid = (eventId: string) => /^prompt-(.+)$/.exec(eventId)?.[1]

/**
 * A `prompt-<tid>` part's artifact, from that turn's attachments: the card's own turn, or an
 * earlier one whose prompt went along in the history (§13.9). `files` looks a turn's
 * attachments up by id. undefined for any other part, or while that file is not ingested.
 */
export type AttachmentLookup = (tid: string) => AttachmentMeta[] | undefined
export function promptPart(p: ArtifactPart, files: AttachmentLookup): Artifact | undefined {
  const tid = promptTid(p.eventId)
  if (!tid) return undefined
  return files(tid)?.find((a) => a.artifact?.id === p.id)?.artifact
}

/** A lookup over turns, for promptPart. */
export const filesOfTurns = (turns: Array<Pick<Turn, 'attachments'> & { id: string }>): AttachmentLookup => {
  const m = new Map(turns.map((t) => [t.id, t.attachments]))
  return (tid: string) => m.get(tid)
}

/**
 * What a prompt file not (yet) ingested says beside its name: "reading…" while the turn runs,
 * else why it was never read. A cancel stops the turn before its first leg reads the files.
 */
export function unreadText(turn: Pick<Turn, 'status' | 'error' | 'cancelRequested'> | 'pending'): { spin: boolean; text: string } {
  if (turn === 'pending') return { spin: true, text: 'reading…' }
  const ended = turn.status === 'done' || turn.status === 'error'
  if (turn.cancelRequested || (ended && turn.error === 'cancelled')) return { spin: false, text: 'not read: the turn was cancelled first' }
  if (!ended) return { spin: true, text: 'reading…' }
  return { spin: false, text: 'not read' }
}

/**
 * After sending: the turn's kept files this call's request did not carry as a part (it got a
 * manifest line in their place). Only for the steps that carry the prompt (§13.9), and only
 * once the files are ingested.
 */
export function unseenOnCall(e: Pick<RunEvent, 'step' | 'request'>, turn: Pick<Turn, 'attachments'> & { id?: string }): PromptFile[] {
  if (!turn.id || !(e.step === 'respond' || e.step === 'grade' || e.step === 'synthesize')) return []
  const files = turnFiles(turn.attachments).filter((f) => f.id && counts(f))
  if (!files.length || !e.request?.messages?.length) return []
  // §14.9: a bridge call carries every image it perceives as a part, but the request's `files`
  // (body.files, by sha256) are the ones attached; the rest got a line, as before.
  const bridgeFiles = requestFiles(e.request)
  if (bridgeFiles) {
    const sha = new Map((turn.attachments ?? []).map((a) => [a.artifact?.id, a.artifact?.sha256]))
    return files.filter((f) => !bridgeFiles.has(sha.get(f.id) ?? ''))
  }
  const sent = new Set(artifactParts(e.request.messages).filter((p) => p.eventId === promptEventId(turn.id!)).map((p) => p.id))
  return files.filter((f) => !sent.has(f.id!))
}

/** §14.9: the sha256s of a bridge request's `files` (its `{ route, body }` as queued); undefined for a call not to the bridge. */
export function requestFiles(r: Pick<RunEvent['request'], 'endpoint' | 'raw'> | undefined): Set<string> | undefined {
  if (!r?.endpoint?.startsWith('bridge:')) return undefined
  let body: unknown
  try {
    const x = JSON.parse(r.raw ?? '') as { body?: unknown }
    body = x && typeof x === 'object' && x.body && typeof x.body === 'object' ? x.body : x
  } catch {
    return new Set()
  }
  const files = body && typeof body === 'object' ? (body as { files?: unknown }).files : undefined
  return new Set(Array.isArray(files) ? files.map((f) => (f && typeof f === 'object' ? (f as { sha256?: unknown }).sha256 : undefined)).filter((h): h is string => typeof h === 'string' && !!h) : [])
}

type Ev = Pick<RunEvent, 'step' | 'request'> & { from?: { peerId?: string }; to?: { peerId?: string } }
const respondOf = (events: Ev[], peerId: string) => events.find((e) => e.step === 'respond' && e.to?.peerId === peerId)

/** "could not see attachment 1 (image)"; the plain form when the record does not say which. */
export function couldNotSee(files: PromptFile[]): string {
  return files.length ? `could not see ${files.map((f) => `attachment ${f.n} (${f.kind})`).join(', ')}` : "could not see the prompt's files"
}

/**
 * Graders that stepped aside for the prompt (§13.9): every one of their cells is in
 * `Turn.skipped` with reason `prompt`. Each with why, from what its own answer was not sent.
 */
export function promptAsides(turn: Pick<Turn, 'attachments' | 'skipped'> & { id?: string }, events: Ev[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const g of new Set((turn.skipped ?? []).filter((c) => c.reason === 'prompt').map((c) => c.graderPeerId))) {
    const r = respondOf(events, g)
    out.set(g, couldNotSee(r ? unseenOnCall(r, turn) : []))
  }
  return out
}

/**
 * §13.9: the prompt's files no grade call carried (every judge graded from a line naming
 * them). Empty while nothing was graded, or when any grade call carried each file.
 */
export function noJudgeSaw(turn: Pick<Turn, 'attachments'> & { id?: string }, events: Ev[]): PromptFile[] {
  const grades = events.filter((e) => e.step === 'grade')
  if (!grades.length) return []
  const unseenPer = grades.map((e) => new Set(unseenOnCall(e, turn).map((f) => f.n)))
  return turnFiles(turn.attachments).filter((f) => f.id && counts(f) && unseenPer.every((u) => u.has(f.n)))
}

/** "no judge could see attachment 1 (image): every grade was given from a line naming it". */
export const noJudgeText = (files: PromptFile[]) =>
  files.length ? `no judge could see ${files.map((f) => `attachment ${f.n} (${f.kind})`).join(', ')}: every grade was given from a line naming ${files.length === 1 ? 'it' : 'them'}` : undefined

/**
 * §13.9: the synthesis was written by another seat because the winner could not see the
 * prompt's files (`Turn.substitutions` reason `prompt`): the winner and what it could not see.
 */
export function writerStoodIn(turn: Pick<Turn, 'attachments' | 'substitutions' | 'ranking'> & { id?: string }, events: Ev[]): { winner: string; why: string } | undefined {
  if (!(turn.substitutions ?? []).some((s) => s.reason === 'prompt')) return undefined
  const winner = [...(turn.ranking ?? [])].sort((a, b) => a.rank - b.rank)[0]?.peerId
  if (!winner) return undefined
  const r = respondOf(events, winner)
  return { winner, why: couldNotSee(r ? unseenOnCall(r, turn) : []) }
}

/**
 * A writer whose call failed, so the next ranked seat wrote (`Turn.substitutions` reason
 * `error`, recorded like reason `prompt`: `seat` is the seat that would have written). The
 * failed seats in order, never the one that wrote.
 */
export function writersFailed(turn: Pick<Turn, 'substitutions' | 'synthesis'>): string[] {
  const out: string[] = []
  for (const s of turn.substitutions ?? []) {
    if (s.reason !== 'error' || s.surrogate || s.seat === turn.synthesis?.writerPeerId || out.includes(s.seat)) continue
    out.push(s.seat)
  }
  return out
}

/** Substitution reasons that move the writer, not a seat's model: shown on the synthesis card. */
export const WRITER_REASONS: ReadonlySet<string> = new Set(['prompt', 'error', 'outputs'])

/**
 * §13.4: the rank-1 seat was passed over as writer because it cannot see every ranked answer
 * (`Turn.substitutions` reason `outputs`: `seat` is the rank-1 seat, `detail` what it could not
 * see). The first such record, never the seat that wrote.
 */
export function writerPassedOver(turn: Pick<Turn, 'substitutions' | 'synthesis'>): { seat: string; detail?: string } | undefined {
  const s = (turn.substitutions ?? []).find((x) => x.reason === 'outputs' && !x.surrogate && x.seat !== turn.synthesis?.writerPeerId)
  return s ? { seat: s.seat, ...(s.detail ? { detail: s.detail } : {}) } : undefined
}

/** "<rank-1> ranked first but cannot see every answer (image), so <writer> wrote", by chip names. */
export const passedOverText = (rank1: string, writer: string, detail?: string) =>
  `${rank1} ranked first but cannot see every answer${detail ? ` (${detail})` : ''}, so ${writer} wrote`

/**
 * §13.9 exactly one sighted seat: its answer had no judge (its own grade never counts, the
 * others stepped aside), so it is ranked without grades after the graded seats. Per such seat,
 * "not judged: no other seat could see attachment 1 (image)": the files its answer carried and
 * no other ranked seat's did. Only on a turn where graders stepped aside for the prompt.
 */
export function notJudged(turn: Pick<Turn, 'attachments' | 'skipped' | 'ranking'> & { id?: string }, events: Ev[]): Map<string, string> {
  const out = new Map<string, string>()
  const ranking = turn.ranking ?? []
  if (ranking.length < 2 || !(turn.skipped ?? []).some((c) => c.reason === 'prompt')) return out
  const files = turnFiles(turn.attachments).filter((f) => f.id && counts(f))
  const unseen = (peerId: string) => {
    const r = respondOf(events, peerId)
    return r ? new Set(unseenOnCall(r, turn).map((f) => f.n)) : undefined
  }
  for (const e of ranking) {
    if (e.majorityGrade || Object.keys(e.grades ?? {}).length) continue
    const mine = unseen(e.peerId)
    const others = ranking.filter((x) => x.peerId !== e.peerId).map((x) => unseen(x.peerId))
    const only = mine && others.every(Boolean) ? files.filter((f) => !mine.has(f.n) && others.every((o) => o!.has(f.n))) : []
    out.set(e.peerId, `not judged: no other seat could see ${only.length ? only.map((f) => `attachment ${f.n} (${f.kind})`).join(', ') : "the prompt's files"}`)
  }
  return out
}

/**
 * The lines above the ranking saying why the turn is partial (§13.9): the backend's
 * `Turn.partial` as written; without it, the derived "no judge could see …" line.
 */
export function partialLines(turn: Pick<Turn, 'attachments' | 'partial'> & { id?: string }, events: Ev[]): string[] {
  if (turn.partial?.length) return turn.partial
  const t = noJudgeText(noJudgeSaw(turn, events))
  return t ? [t] : []
}

/** "attachment 2 (pdf): sees pages 1–8 of 12". */
const pagesText = (f: PromptFile, sent: number) => `attachment ${f.n} (pdf): sees pages 1–${sent} of ${f.pages}`

/**
 * §13.3 before sending: a seat whose model takes images but not files sees a PDF as its pages,
 * at most 8; said when the PDF is longer. Bridge seats get no file at all (their own note).
 */
export function pagesNote(peer: Pick<Peer, 'root' | 'model'>, files: PromptFile[], catalog: ModelEntry[]): string | undefined {
  if (!peer.model || isBridgeRoot(peer.root) || !pdfAsPages(peer, catalog)) return undefined
  const cut = files.filter((f) => f.kind === 'pdf' && !f.lost && (f.pages ?? 0) > PDF_PAGES)
  return cut.length ? cut.map((f) => pagesText(f, PDF_PAGES)).join('; ') : undefined
}

/** After: a call that was sent a prompt PDF as page images, fewer than it has. */
export function pagesOnCall(e: Pick<RunEvent, 'step' | 'request'>, turn: Pick<Turn, 'attachments'> & { id?: string }): string | undefined {
  if (!turn.id || !e.request?.messages?.length) return undefined
  const parts = artifactParts(e.request.messages).filter((p) => p.eventId === promptEventId(turn.id!) && p.page != null)
  const cut = turnFiles(turn.attachments)
    .filter((f) => f.kind === 'pdf' && f.id && f.pages)
    .map((f) => ({ f, sent: new Set(parts.filter((p) => p.id === f.id).map((p) => p.page)).size }))
    .filter(({ f, sent }) => sent > 0 && sent < f.pages!)
  return cut.length ? cut.map(({ f, sent }) => pagesText(f, sent)).join('; ') : undefined
}
