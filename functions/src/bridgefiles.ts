import { createHash } from 'node:crypto'
import { LIMITS, MB, type Blobs, type Incoming, type Limits } from './artifacts.js'
import type { Artifact, ArtifactKind, ChatMessage, MessagePart } from './run-types.js'
import { manifestLine, type ArtifactResolver, type Perceive } from './outputs.js'

export const TRANSFER: Limits = LIMITS.user
/** §13's kinds a site's upload may take (`takes.kinds`). */
export const SEND_KINDS: ReadonlySet<ArtifactKind> = new Set(['image', 'pdf', 'text', 'audio', 'video', 'binary'])
/** At most this many claims an answer are read and recorded (each as a file or a lost record). */
const CLAIMS_MAX = 100

export const inboxPrefix = (ownerUid: string, requestId: string) => `bridge-inbox/${ownerUid}/${requestId}/`

export interface BridgeFileClaim {
  kind?: unknown
  mime?: unknown
  bytes?: unknown
  sha256?: unknown
  name?: unknown
  path?: unknown
}

/** The sink's part this needs (ArtifactSink). */
export interface FileSink {
  add(x: Incoming): Promise<Artifact>
  readonly limits?: Limits
}

/**
 * Store the files a done request names. Returns the artifacts in claim order, the inbox objects
 * read (delete them once the event holds the result), and a line per refusal for the trace.
 */
export async function ingestBridgeFiles(
  blobs: Pick<Blobs, 'load' | 'stat'>,
  sink: FileSink,
  o: { ownerUid: string; requestId: string; site: string },
  claims: unknown,
): Promise<{ artifacts: Artifact[]; read: string[]; lines: string[] }> {
  const all = Array.isArray(claims) ? claims : []
  // Every claim is recorded, as a file or as a lost record (§14.9a: never dropped silently); a
  // reply naming more than CLAIMS_MAX gets one line for the rest.
  const list = all.slice(0, CLAIMS_MAX)
  const limits = sink.limits ?? TRANSFER
  const prefix = inboxPrefix(o.ownerUid, o.requestId)
  const source: Artifact['source'] = { how: 'bridge', site: o.site }
  const artifacts: Artifact[] = []
  const read: string[] = []
  const lines: string[] = []
  let kept = 0
  for (let i = 0; i < list.length; i++) {
    const c = (list[i] && typeof list[i] === 'object' ? list[i] : {}) as BridgeFileClaim
    const name = (typeof c.name === 'string' && c.name.trim() ? c.name : `file-${i + 1}`).replace(/[\n\r]/g, ' ').slice(0, 200)
    const claimedMime = typeof c.mime === 'string' ? c.mime.slice(0, 100) : undefined
    const claimedBytes = typeof c.bytes === 'number' && Number.isFinite(c.bytes) && c.bytes >= 0 ? c.bytes : undefined
    const path = typeof c.path === 'string' ? c.path : ''
    const inInbox = path.startsWith(prefix) && path.length > prefix.length && !path.slice(prefix.length).includes('/') && !path.includes('..')
    const refuse = async (lost: NonNullable<Artifact['lost']>, why: string, bytes?: Buffer) => {
      lines.push(`file ${i + 1} (${name}): ${why}`)
      artifacts.push(await sink.add({ name, source, lost, ...(bytes ? { bytes } : {}), ...(claimedMime ? { claimedMime } : {}), ...(claimedBytes !== undefined ? { claimedBytes } : {}) }))
    }
    if (!inInbox) {
      await refuse('fetch-failed', `refused: its path is not under this request's inbox (${prefix})`)
      continue
    }
    read.push(path)
    // §13.1's limits, checked on the claim before anything is read (the sink checks the bytes again).
    if (kept >= limits.count) {
      await refuse('quota', `refused: at most ${limits.count} files an answer`)
      continue
    }
    if (claimedBytes !== undefined && claimedBytes > limits.perArtifact) {
      await refuse('too-large', `refused: claimed ${claimedBytes} bytes, over ${limits.perArtifact}`)
      continue
    }
    const st = await blobs.stat(path).catch(() => undefined)
    if (!st) {
      await refuse('fetch-failed', 'not found in the inbox')
      continue
    }
    if (st.size > limits.perArtifact) {
      await refuse('too-large', `the inbox object is ${st.size} bytes, over ${limits.perArtifact}`)
      continue
    }
    let bytes: Buffer
    try {
      bytes = await blobs.load(path)
    } catch (e) {
      await refuse('fetch-failed', `could not be read: ${(e as Error).message}`)
      continue
    }
    const sha = createHash('sha256').update(bytes).digest('hex')
    const mismatch = [
      ...(claimedBytes !== undefined && claimedBytes !== bytes.length ? [`${bytes.length} bytes, claimed ${claimedBytes}`] : []),
      ...(typeof c.sha256 !== 'string' || c.sha256.toLowerCase() !== sha ? [`sha256 ${sha.slice(0, 12)}…, claimed ${typeof c.sha256 === 'string' ? `${c.sha256.slice(0, 12)}…` : 'none'}`] : []),
    ]
    if (mismatch.length) {
      await refuse('fetch-failed', `does not match the bridge's claim (${mismatch.join('; ')})`, bytes)
      continue
    }
    // Any kind: sniffed, checked for validity (an image that does not decode is stored `invalid`)
    // and stored by the sink, which records `too-large` or `quota` when §13.1's limits say so.
    const a = await sink.add({ name, source, bytes })
    if (a.lost) lines.push(`file ${i + 1} (${name}): not kept (${a.lost})`)
    else kept++
    artifacts.push(a)
  }
  if (all.length > list.length) {
    lines.push(`${all.length - list.length} more files named; not read (at most ${list.length} a reply)`)
    // Their inbox objects go too (the one-day lifecycle would take them anyway).
    for (const c of all.slice(list.length)) {
      const path = c && typeof c === 'object' && typeof (c as BridgeFileClaim).path === 'string' ? ((c as BridgeFileClaim).path as string) : ''
      if (path.startsWith(prefix) && path.length > prefix.length && !path.slice(prefix.length).includes('/') && !path.includes('..')) read.push(path)
    }
  }
  return { artifacts, read, lines }
}

/**
 * §14.7 (26c0662) what the site made and we could not hold: when `response.media` counts more
 * images (or downloads) than were stored, each missing one is recorded as a lost artifact
 * (`not-carried`: kind image for images, binary for downloads), so judges get the lost-file line
 * and grades of that answer are partial.
 */
export async function notCarried(sink: FileSink, site: string, media: { images?: number; downloads?: number } | undefined, kept: Artifact[]): Promise<Artifact[]> {
  const byDownload = (a: Artifact) => /^file-/.test(a.name ?? '') || a.kind !== 'image'
  const storedImages = kept.filter((a) => !a.lost && !byDownload(a)).length
  const storedOther = kept.filter((a) => !a.lost && byDownload(a)).length
  const missing = [
    ...Array.from({ length: Math.max(0, Math.min(media?.images ?? 0, 20) - storedImages) }, (_, i) => ({ name: `image-${i + 1}`, claimedMime: 'image/*' })),
    ...Array.from({ length: Math.max(0, Math.min(media?.downloads ?? 0, 20) - storedOther) }, (_, i) => ({ name: `download-${i + 1}`, claimedMime: 'application/octet-stream' })),
  ]
  const out: Artifact[] = []
  for (const m of missing) out.push(await sink.add({ ...m, source: { how: 'bridge', site }, lost: 'not-carried' }))
  return out
}

// ---------------------------------------------------------------- §14.9 files into a bridge seat

export const OUTBOX = 'bridge-outbox'
export const outboxPrefix = (ownerUid: string, requestId: string) => `${OUTBOX}/${ownerUid}/${requestId}/`
export const outboxPath = (ownerUid: string, requestId: string, n: number) => `${outboxPrefix(ownerUid, requestId)}${n}`


/** §14.9 the reason a grader's own picture is not sent: its grade of itself never counts. */
export const OWN_ANSWER_LINE = 'your own answer; not graded by you'

/**
 * What a bridge seat takes on one call (bridgeTakes): the kinds of `takes.kinds`, at most `count`
 * files of at most `bytes` each (as published, within §13's limits), of `mimes` when listed.
 */
export interface BridgeTake {
  kinds: ArtifactKind[]
  count: number
  bytes: number
  mimes?: string[]
  ordinaryGrade?: true
}

/** §14.7c the chat a grade (or a temporary synthesize) asks for: absent (temporary) unless its take says ordinary and the call carries a file. */
export const gradeChat = (take: Pick<BridgeTake, 'ordinaryGrade'> | undefined, files: number): 'ordinary' | undefined => (take?.ordinaryGrade && files > 0 ? 'ordinary' : undefined)

/**
 * §14.9a what a bridge seat perceives on a call its upload takes: those kinds, each as a file (a
 * PDF whole, never as page images; `binary` laid as a file part), and text and binary lines.
 */
export function bridgePerceive(kinds: readonly ArtifactKind[]): Perceive {
  return new Set<ArtifactKind | 'pdf-pages' | 'binary-file'>(['text', 'binary', ...kinds.filter((k) => k !== 'text' && k !== 'binary'), ...(kinds.includes('binary') ? (['binary-file'] as const) : [])])
}

/** Whether an artifact goes to a bridge seat as a file it counts (text goes inline unless sent as a file). */
const sentAsFile = (a: Pick<Artifact, 'kind'>, take: Pick<BridgeTake, 'kinds'>) => a.kind !== 'text' && (a.kind !== 'binary' || take.kinds.includes('binary'))
/** Whether a `binary` file's type is taken: a list naming pictures only narrows pictures (contract §5.8, the sites); one that names other types is the whole list for `binary` (program-seats §31). */
export const binaryTaken = (mimes: readonly string[] | undefined, mime: string): boolean => !mimes?.some((m) => !m.startsWith('image/')) || mimes.includes(mime)
/** Why an artifact of a kind a bridge seat counts cannot go to it as a file, or undefined. */
function fileProblem(a: Pick<Artifact, 'kind' | 'mime' | 'bytes'>, take: Pick<BridgeTake, 'kinds' | 'bytes' | 'mimes'>): string | undefined {
  if (!take.kinds.includes(a.kind)) return `the site takes ${take.kinds.join(', ')}, not ${a.kind}`
  if (a.kind === 'image' && take.mimes && !take.mimes.includes(a.mime)) return `the site takes ${take.mimes.join(', ')}`
  if (a.kind === 'binary' && !binaryTaken(take.mimes, a.mime)) return 'files of this type cannot be opened there'
  const max = Math.min(take.bytes, TRANSFER.perArtifact)
  if (a.bytes > max) return `over the ${Math.round(max / MB)} MB the site takes`
  return undefined
}
const filesLine = (n: number, promptUsed = 0) => `the site takes ${n + promptUsed} file${n + promptUsed === 1 ? '' : 's'} a message${promptUsed ? " and the prompt's come first" : ''}`

/**
 * §14.9/§14.9a sight per artifact, not per kind: which of these lists (outputs, or the prompt's
 * files, in the order they appear in the seat's input) a bridge seat is sent whole under its take.
 * Each file of a kind it counts must be of a kind and type it takes and within its bytes, and the
 * files of the lists it sees count against `count` (and §13's 200 MB) in order; a list that does
 * not fit is seen not at all and uses none of the count (its cell is skipped). Text goes inline
 * (or as a file when the input is too long for the site: never a skip); a binary file the seat
 * does not take is a line for every seat. Returns, per list, undefined (seen whole) or why not.
 */
export function seenWhole(lists: Array<Artifact[] | undefined>, take: Pick<BridgeTake, 'kinds' | 'count' | 'bytes' | 'mimes'> & { promptUsed?: number }): Array<{ reason: string; kind: Artifact['kind'] } | undefined> {
  let used = 0
  let total = 0
  return lists.map((list) => {
    const live = (list ?? []).filter((a) => !a.lost && !a.invalid && a.path)
    let n = 0
    let size = 0
    for (const a of live) {
      if (!sentAsFile(a, take)) continue
      const why = fileProblem(a, take)
      if (why) return { reason: why, kind: a.kind }
      n++
      size += a.bytes
    }
    if (used + n > take.count || total + size > TRANSFER.perEvent) return { reason: filesLine(take.count, take.promptUsed), kind: live.find((a) => sentAsFile(a, take))?.kind ?? 'binary' }
    used += n
    total += size
    return undefined
  })
}

/** One file a request names: the same six facts as an answer's artifact, and where to get it. */
export interface OutboxFile {
  n: number
  kind: ArtifactKind
  mime: string
  bytes: number
  sha256: string
  name: string
  path: string
}

/**
 * §14.9/§14.9a a bridge seat's attachments: each artifact part in the call's messages (only the
 * kinds the seat takes were laid as parts) becomes file n, in order, while it fits the take and
 * §13's limits; its part becomes a short line saying it is attached (the "not shown" line is
 * dropped, as for a chat-wire seat sent the file). A file it cannot take keeps the line a seat
 * that cannot be shown it gets, with the reason. Text parts stay inline (fenced, as for a chat
 * seat) unless `textAsFile` (the input is too long for the site and its upload takes text).
 * `from` is the stored copy to copy.
 */
export function bridgeAttachments(
  messages: ChatMessage[],
  r: Pick<ArtifactResolver, 'record'>,
  take: Pick<BridgeTake, 'count' | 'bytes' | 'mimes'> & { kinds?: ArtifactKind[] },
  ownerUid: string,
  requestId: string,
  /**
   * §14.9 step 2: whether a part's file may be sent. false: never, a plain line (an earlier
   * turn's file); a string: never, a line with that reason (a grader's own answer).
   */
  sendable: (eventId: string) => boolean | string = () => true,
  textAsFile = false,
): { messages: ChatMessage[]; files: Array<OutboxFile & { from: string }> } {
  const files: Array<OutboxFile & { from: string }> = []
  const kinds = take.kinds ?? ['image']
  const count = Math.min(TRANSFER.count, take.count)
  let total = 0
  const out = messages.map((m) => {
    if (typeof m.content === 'string') return m
    let changed = false
    const parts: MessagePart[] = m.content.map((p) => {
      if (p.type !== 'artifact') return p
      // Text stays inline unless it must go as a file.
      if (p.as === 'text' && !(textAsFile && kinds.includes('text'))) return p
      changed = true
      const a = r.record(p.eventId, p.id)
      if (!a) return { type: 'text', text: `[${p.label}: unavailable]` }
      // §14.9: the reason a file of this turn is not sent, beside its not-shown line.
      const may = sendable(p.eventId)
      const problem = fileProblem(a, { kinds, bytes: take.bytes, ...(take.mimes ? { mimes: take.mimes } : {}) })
      const why =
        p.page !== undefined || may === false || a.lost || a.invalid
          ? undefined
          : typeof may === 'string'
            ? may
            : problem
              ? problem
              : files.length >= count || total + a.bytes > TRANSFER.perEvent
                ? filesLine(count)
                : 'ok'
      if (why !== 'ok') {
        const line = manifestLine(p.label, a)
        return { type: 'text', text: why && !a.lost ? `${line.slice(0, -1)}; ${why}]` : line }
      }
      const n = files.length + 1
      total += a.bytes
      files.push({ n, kind: a.kind, mime: a.mime, bytes: a.bytes, sha256: a.sha256, name: a.name ?? `${p.id}`, path: outboxPath(ownerUid, requestId, n), from: a.path })
      return { type: 'text', text: `[attached to this message as file ${n}]` }
    })
    return changed ? { ...m, content: parts } : m
  })
  return { messages: out, files }
}

/** Copy each file to the outbox before the request opens (the stored copy stays where it is). */
export async function fillOutbox(blobs: Blobs, files: Array<OutboxFile & { from: string }>): Promise<void> {
  for (const f of files) await blobs.save(f.path, await blobs.load(f.from), f.mime)
}

/** Delete a request's outbox objects (its `files` paths, only under its own prefix); never throws. */
export async function clearOutbox(blobs: Blobs, ownerUid: string, requestId: string, files: unknown): Promise<number> {
  const prefix = outboxPrefix(ownerUid, requestId)
  let n = 0
  for (const f of Array.isArray(files) ? files : []) {
    const path = f && typeof f === 'object' ? (f as { path?: unknown }).path : undefined
    if (typeof path !== 'string' || !path.startsWith(prefix) || path.slice(prefix.length).includes('/')) continue
    await blobs.remove(path).then(() => n++, () => {})
  }
  return n
}
