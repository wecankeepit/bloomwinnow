import type { Firestore } from 'firebase-admin/firestore'
import { HttpsError } from 'firebase-functions/v2/https'
import { today } from './quota.js'

export const ANON_ATTACH = false

let forced: boolean | undefined
/** Tests only: ANON_ATTACH as this test wants it (undefined: the constant). */
export const forceAnonAttach = (on: boolean | undefined): void => {
  forced = on
}
export const anonAttachOn = (): boolean => forced ?? ANON_ATTACH

const MB = 1024 * 1024
/** Files a turn of an anonymous visitor may attach, and the size of each. */
export const ATTACH_MAX_FILES = 5
export const ATTACH_MAX_FILE_BYTES = 10 * MB
/** Bytes an anonymous uid may attach a day on bloomwinnow's own page, and all of them together. */
export const ATTACH_UID_DAY_BYTES = 50 * MB
export const ATTACH_GLOBAL_DAY_BYTES = 500 * MB
/** Bytes an approved site's visitors may attach a day, all together, unless the site's entry says another figure. */
export const SITE_ATTACH_DAY_BYTES = 50 * MB

/** An anonymous visitor's upload, and the id a client makes for it (uploads.ts UPLOAD_ID). */
export const anonUploadPath = (uid: string, id: string) => `uploads-anon/${uid}/${id}`

const human = (n: number) => (n >= MB ? `${Math.round((n / MB) * 10) / 10} MB` : `${Math.round(n / 1024)} KB`)

/** What a refusal's `error.details.kind` says (the same field clientsites.ts REFUSAL_KINDS names for runs). */
export const ATTACH_REFUSAL_KINDS = ['site_attach', 'anon_attach_uid', 'anon_attach_all'] as const

export type AttachScope = { kind: 'site'; site: string; cap: number } | { kind: 'anon'; uid: string }

const siteRef = (db: Firestore, site: string, day: string) => db.doc(`clientSites/${site}/days/${day}`)
const dayRef = (db: Firestore, day: string) => db.doc(`attachDays/${day}`)
const uidRef = (db: Firestore, day: string, uid: string) => db.doc(`attachDays/${day}/uids/${uid}`)

/**
 * Reserve `bytes` of today's attachments for `scope` in a transaction, or refuse in words ("Nothing was counted."): resource-exhausted (HTTP 429) with
 * `details.kind`. Returns the function that gives them back (a turn refused after this).
 */
export async function reserveAttach(db: Firestore, scope: AttachScope, bytes: number, now = Date.now()): Promise<() => Promise<void>> {
  const day = today(new Date(now))
  if (bytes <= 0) return async () => {}
  await db.runTransaction(async (tx) => {
    if (scope.kind === 'site') {
      const ref = siteRef(db, scope.site, day)
      const used = Number((await tx.get(ref)).get('attachBytes') ?? 0)
      if (used + bytes > scope.cap) throw new HttpsError('resource-exhausted', `this site's ${human(scope.cap)} of attachments for today are used; it resets at 00:00 UTC. Nothing was counted.`, { kind: 'site_attach' })
      tx.set(ref, { attachBytes: used + bytes }, { merge: true })
      return
    }
    const mine = uidRef(db, day, scope.uid)
    const all = dayRef(db, day)
    const usedMine = Number((await tx.get(mine)).get('bytes') ?? 0)
    const usedAll = Number((await tx.get(all)).get('bytes') ?? 0)
    if (usedMine + bytes > ATTACH_UID_DAY_BYTES) throw new HttpsError('resource-exhausted', `without signing in you can attach ${human(ATTACH_UID_DAY_BYTES)} a day, and ${human(usedMine)} are used; sign in with Google to attach more. Nothing was counted.`, { kind: 'anon_attach_uid' })
    if (usedAll + bytes > ATTACH_GLOBAL_DAY_BYTES) throw new HttpsError('resource-exhausted', `the day's ${human(ATTACH_GLOBAL_DAY_BYTES)} of attachments from visitors who are not signed in are used; sign in with Google, or try again after 00:00 UTC. Nothing was counted.`, { kind: 'anon_attach_all' })
    tx.set(mine, { bytes: usedMine + bytes }, { merge: true })
    tx.set(all, { bytes: usedAll + bytes }, { merge: true })
  })
  return async () => {
    await db
      .runTransaction(async (tx) => {
        if (scope.kind === 'site') {
          const ref = siteRef(db, scope.site, day)
          const used = Number((await tx.get(ref)).get('attachBytes') ?? 0)
          tx.set(ref, { attachBytes: Math.max(0, used - bytes) }, { merge: true })
          return
        }
        const mine = uidRef(db, day, scope.uid)
        const all = dayRef(db, day)
        const usedMine = Number((await tx.get(mine)).get('bytes') ?? 0)
        const usedAll = Number((await tx.get(all)).get('bytes') ?? 0)
        tx.set(mine, { bytes: Math.max(0, usedMine - bytes) }, { merge: true })
        tx.set(all, { bytes: Math.max(0, usedAll - bytes) }, { merge: true })
      })
      .catch(() => {})
  }
}

// ---------------------------------------------------------------- delivery to a runner seat

/** One placed file of a visitor's prompt: its object, the name it is placed under, what it is. */
export interface PlacedFile {
  path: string
  /** `attachments/<n>-<name>` in the run's work dir. */
  place: string
  /** The prompt artifact's id (a1, a2, …), to find its part in the messages. */
  id: string
  mime: string
  /** `artifact:<eventId>/<id>`-style reference for the audit (request.raw), never the address. */
  ref: string
}

/** A name safe to place: no folders, no leading dot, plain characters, at most 80. */
export const placedName = (n: number, name: string): string => {
  const base = (name.split(/[\\/]/).pop() ?? '').normalize('NFKD').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '').slice(-80)
  return `attachments/${n}-${base || 'file'}`
}

/** The prompt files of a turn that a runner seat can be given: stored, under the anonymous prefix, with bytes. */
export function placedFilesOf(attachments: ReadonlyArray<{ name?: string; artifact?: { path: string; mime: string; lost?: string; id: string } }> | undefined, tid: string): PlacedFile[] {
  const out: PlacedFile[] = []
  for (const [i, a] of (attachments ?? []).entries()) {
    const art = a.artifact
    if (!art || art.lost || !art.path.startsWith('artifacts-anon/')) continue
    out.push({ path: art.path, id: art.id, place: placedName(i + 1, a.name ?? ''), mime: art.mime, ref: `artifact:prompt-${tid}/${art.id}` })
  }
  return out
}

/** The line a runner seat's prompt gets, naming the files placed for it. */
export const placedLine = (files: PlacedFile[]): string =>
  files.length ? `\n\n[The visitor attached ${files.length === 1 ? 'a file' : `${files.length} files`}, placed in your work folder: ${files.map((f) => `${f.place} (${f.mime})`).join(', ')}.]` : ''

/**
 * Secret read addresses for the objects of a run's runner calls. One address per object while any call uses it (several seats of one turn run at once):
 * `use` takes them just before the request and gives them back in a `finally`, and the last user clears the object's token. A grant that cannot be made is a
 * file the seat goes without (`failed`). An address is never written to an event, a log or the audit.
 */
export class ReadGrants {
  private held = new Map<string, { grant: Promise<{ url: string; revoke(): Promise<void> }>; n: number }>()
  private revoking = new Map<string, Promise<void>>()
  constructor(private blobs: { grantRead?: (path: string) => Promise<{ url: string; revoke(): Promise<void> }> }) {}

  async use<T>(files: PlacedFile[], fn: (sources: Array<{ kind: 'upload'; url: string; path: string }>, failed: string[]) => Promise<T>): Promise<T> {
    const taken: string[] = []
    const sources: Array<{ kind: 'upload'; url: string; path: string }> = []
    const failed: string[] = []
    try {
      for (const f of files) {
        try {
          if (!this.blobs.grantRead) throw new Error('this store cannot grant a read')
          await this.revoking.get(f.path)
          let h = this.held.get(f.path)
          if (!h) {
            h = { grant: this.blobs.grantRead(f.path), n: 0 }
            this.held.set(f.path, h)
          }
          h.n++
          taken.push(f.path)
          const g = await h.grant
          sources.push({ kind: 'upload', url: g.url, path: f.place })
        } catch {
          failed.push(f.place)
        }
      }
      return await fn(sources, failed)
    } finally {
      for (const p of taken) await this.give(p)
    }
  }

  private async give(path: string): Promise<void> {
    const h = this.held.get(path)
    if (!h) return
    if (--h.n > 0) return
    this.held.delete(path)
    const done = (async () => {
      try {
        await (await h.grant).revoke()
      } catch {
        /* the object itself goes within a day (storage-lifecycle.json) */
      }
    })()
    this.revoking.set(path, done)
    await done
    if (this.revoking.get(path) === done) this.revoking.delete(path)
  }
}
