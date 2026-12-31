/**
 * §13.9 prompt attachments (frozen at main 5c87f80): the files a user attached to a prompt,
 * uploaded by the client to uploads/{uid}/{uploadId}. runTurn checks them by metadata only;
 * the first act of each leg stores any not yet stored as the turn's artifacts under
 * artifacts/{uid}/{cid}/{tid}/prompt/ (the §13.1 sink: sniffed, hashed, `lost` on refusal), one
 * file at a time, and deletes the upload. Seats get them after the prompt's text (prompts.ts).
 */
import { ArtifactSink, LIMITS, humanBytes, stored, type Blobs } from './artifacts.js'
import { sendLimit, type Perceive } from './outputs.js'
import type { Artifact, Attachment, Ranking } from './run-types.js'
import { ATTACH_MAX_FILES, ATTACH_MAX_FILE_BYTES, anonUploadPath } from './anonattach.js'

/** A client-made upload id: random, URL-safe, 20 to 64 characters. */
export const UPLOAD_ID = /^[A-Za-z0-9_-]{20,64}$/
export const uploadPath = (uid: string, id: string) => `uploads/${uid}/${id}`
/** Where an upload is: an anonymous visitor's files are under `uploads-anon/` (anonattach.ts), a signed-in user's under `uploads/`. */
export const uploadPathFor = (uid: string, id: string, anonymous: boolean) => (anonymous ? anonUploadPath(uid, id) : uploadPath(uid, id))
/** The reference prompt parts carry for the turn's attached files (an event id elsewhere). */
export const promptRefOf = (tid: string) => `prompt-${tid}`

/**
 * runTurn's check (§13.9), by metadata only: signed in, each attachment uploaded under the
 * caller's uid, and the §13.1 limits (20 files, 50 MB each, 200 MB a turn). The plain line
 * refusing the call, or undefined.
 */
export async function uploadsProblem(blobs: Pick<Blobs, 'stat'>, uid: string, anonymous: boolean, list: Array<Pick<Attachment, 'name' | 'upload'>>, o: { anonAllowed?: boolean } = {}): Promise<string | undefined> {
  return (await checkUploads(blobs, uid, anonymous, list, o)).problem
}

/**
 * `uploadsProblem` and the bytes it saw. An anonymous visitor attaches only where `anonAllowed` says so (an approved site's visitor with SITE_HARNESSES on,
 * bloomwinnow's own page with ANON_ATTACH on: run.ts decides), at most ATTACH_MAX_FILES files of ATTACH_MAX_FILE_BYTES each, found under `uploads-anon/{uid}/`.
 */
export async function checkUploads(blobs: Pick<Blobs, 'stat'>, uid: string, anonymous: boolean, list: Array<Pick<Attachment, 'name' | 'upload'>>, o: { anonAllowed?: boolean } = {}): Promise<{ problem?: string; bytes: number }> {
  if (!list.length) return { bytes: 0 }
  if (anonymous && !o.anonAllowed) return { problem: 'attaching files needs you signed in with Google', bytes: 0 }
  const lim = anonymous ? { count: ATTACH_MAX_FILES, perArtifact: ATTACH_MAX_FILE_BYTES, perEvent: ATTACH_MAX_FILES * ATTACH_MAX_FILE_BYTES } : LIMITS.user
  if (list.length > lim.count) return { problem: `at most ${lim.count} files can be attached to one prompt${anonymous ? ' without signing in' : ''} (this one has ${list.length})`, bytes: 0 }
  let total = 0
  for (const [i, a] of list.entries()) {
    const what = `attachment ${i + 1}${a.name ? ` (${a.name})` : ''}`
    if (!a.upload || !UPLOAD_ID.test(a.upload)) return { problem: `${what} was not uploaded; attach it again`, bytes: 0 }
    const st = await blobs.stat(uploadPathFor(uid, a.upload, anonymous))
    if (!st) return { problem: `${what} was not found in your uploads; attach it again`, bytes: 0 }
    if (st.size > lim.perArtifact) return { problem: `${what} is ${humanBytes(st.size)}; a file can be at most ${humanBytes(lim.perArtifact)}`, bytes: 0 }
    total += st.size
  }
  if (total > lim.perEvent) return { problem: `the attached files come to ${humanBytes(total)}; a prompt can carry at most ${humanBytes(lim.perEvent)}`, bytes: 0 }
  return { bytes: total }
}

/**
 * Store one attachment as the turn's artifact a{index+1} (its place kept across legs), then
 * delete its upload. An upload that cannot be read is recorded lost ('fetch-failed').
 */
export async function ingestOne(blobs: Blobs, o: { uid: string; cid: string; tid: string; anonymous: boolean }, a: Pick<Attachment, 'name' | 'upload'>, index: number): Promise<Artifact> {
  const sink = new ArtifactSink({ uid: o.uid, cid: o.cid, tid: o.tid, eid: 'prompt', anonymous: o.anonymous, blobs, idOffset: index })
  const path = a.upload && UPLOAD_ID.test(a.upload) ? uploadPathFor(o.uid, a.upload, o.anonymous) : undefined
  const bytes = path ? await blobs.load(path).catch(() => undefined) : undefined
  const art = await sink.add({ name: a.name || 'attachment', source: { how: 'upload' }, ...(bytes ? { bytes } : { lost: 'fetch-failed' }) })
  await sink.settle()
  // Our copy is the record; the one-day lifecycle rule catches an upload left behind.
  if (bytes && path) await blobs.remove(path).catch(() => {})
  return art
}

/**
 * §13.9 sight rule: the prompt's files that count, as [attachment number, artifact]: kept files
 * a model could perceive at all. Lost, invalid and binary files count for nobody, text for
 * everybody, and a file over what a judge is sent for nobody.
 */
export function sightFiles(attachments: Array<Pick<Attachment, 'artifact'>> | undefined): Array<[number, Artifact]> {
  return (attachments ?? [])
    .map((a, i) => [i + 1, a.artifact] as const)
    .filter((x): x is [number, Artifact] => !!x[1] && stored([x[1]]).length === 1 && !x[1].invalid && x[1].kind !== 'binary' && x[1].kind !== 'text' && !sendLimit(x[1]))
}

/** The counted files a seat with this perception cannot see, as "attachment N (kind)"; empty: it sees them all. */
export const unseenOf = (files: Array<[number, Artifact]>, p: Perceive): string[] => files.filter(([, a]) => !p.has(a.kind)).map(([n, a]) => `attachment ${n} (${a.kind})`)

/**
 * §13.9 after respond, from each arrived seat's grader sight (`unseen` empty: it sees every
 * counted file). A sighted grader arrived: blind graders step aside ('sighted'); none did:
 * everyone grades on the manifest lines and the turn is partial ('none'). With exactly one
 * sighted seat it is the only judge, of its own answer too: `sole`, and a partial line.
 */
export function sightAfterRespond(seats: Array<{ id: string; model: string; unseen: string[] }>): { rule: 'sighted' | 'none'; lines: string[]; sole?: string } {
  const unseen = [...new Set(seats.flatMap((s) => s.unseen))]
  const sighted = seats.filter((s) => !s.unseen.length)
  if (!sighted.length) return { rule: 'none', lines: unseen.length ? [`no judge could see ${unseen.join(', ')}`] : [] }
  if (sighted.length === 1 && unseen.length) return { rule: 'sighted', lines: [`only ${sighted[0]!.model} could see ${unseen.join(', ')}; it alone graded, its own answer included`], sole: sighted[0]!.id }
  return { rule: 'sighted', lines: [] }
}

/**
 * §13.9 the writer must see the prompt's files when a ranked writer does: the first sighted one,
 * `instead` of the writer that would have written (a `prompt` substitution). None does: the
 * writers stand as they are and the turn is partial (`line`).
 */
export function sightedWriters<W>(writers: W[], unseen: (w: W) => string[]): { writers: W[]; instead?: W; line?: string } {
  if (!writers.length) return { writers }
  const sighted = writers.filter((w) => !unseen(w).length)
  if (!sighted.length) return { writers, line: `the writer could not see ${unseen(writers[0]!).join(', ')}` }
  return { writers: sighted, ...(sighted[0] !== writers[0] ? { instead: writers[0] } : {}) }
}

/** §13.9 the one sighted seat, when its own answer got no grade (its reply left it out): ranked without grades after every graded seat. */
export function withSole(ranked: Ranking[], sole: { peerId: string; model: string } | undefined): Ranking[] {
  if (!sole || ranked.some((r) => r.peerId === sole.peerId)) return ranked
  const rank = ranked.length ? Math.max(...ranked.map((r) => r.rank)) + 1 : 1
  return [...ranked, { peerId: sole.peerId, model: sole.model, rank, grades: {} }]
}
