/**
 * §15.28 B `keep: false`: the deletion. The pass reads the markers (keepruns.ts) whose `deleteAt` has come, and removes what a marker names, under its own ids, and nothing else.
 *
 *  - Delete only when both agree: the marker and the turn's own `api.ask.keep: false` (the conversation's `keepFalse` and its uid too), in the first sweep. A neighbouring normal run
 *    has no marker and is never read; another account's is never named by one.
 *  - A finished run is deleted only after its usage was counted (recordUsage is tried first, it is idempotent) and with no leg holding its claim; a run still going is cancelled at
 *    its outer limit (or at once on DELETE) and waited for; 48 hours after its start it is deleted anyway, with a log of ids only.
 *  - The order: the requestId record is flagged, the bridge requests (with `items` and their outbox files), the stored files the run's own documents name, the events and every
 *    other sub-collection, the conversation, the held ask's document, and the TURN last (it carries the flag), so a pass that fails halfway leaves the turn and the next pass
 *    starts again; every step is safe to repeat.
 *  - Late writers: the marker stays as a tombstone for an hour (phase `swept`), a second sweep repeats the same steps (it deletes what is at the marker's own ids, flag or not),
 *    and only then the marker goes.
 *  - A conversation with another turn in it is left alone (`blocked`), its ids logged.
 *  - Nothing here reads a prompt or an answer into a log: the logs are ids, a step's name and an error's code.
 */
import { FieldPath, FieldValue, Timestamp, type DocumentReference, type Firestore } from 'firebase-admin/firestore'
import { HttpsError } from 'firebase-functions/v2/https'
import { logger } from 'firebase-functions'
import { storageBlobs, type Blobs } from './artifacts.js'
import { clearOutbox, inboxPrefix } from './bridgefiles.js'
import { KEEP_AFTER_MS, KEEP_BACKSTOP_MS, REQUEST_ID_TTL_MS, KEEP_OUTER_MS, KEEP_PER_PASS, KEEP_RETRY_MS, KEEP_SWEEP_AGAIN_MS } from './frontdoor.js'
import { recordUsage } from './frontstore.js'
import { KEEP_RUNS, heldMarkerPath, keepMarkerPath, type KeepMarker } from './keepruns.js'
import { stopTurn } from './run.js'

export interface KeepDeps {
  blobs: Pick<Blobs, 'remove'>
  /** Cancel a running turn (stopTurn). */
  stop: (uid: string, cid: string, tid: string) => Promise<unknown>
  /** Ids and step names only, never text. `error` for what nothing will fix by itself (a marker that could not be confirmed) or what failed. */
  log: (what: string, ids: Record<string, unknown>, level?: 'info' | 'error') => void
}

/** The real parts: Cloud Storage, the cancel of a turn, the logger (ids only). */
export const keepDeps = (): KeepDeps => ({ blobs: storageBlobs(), stop: (uid, cid, tid) => stopTurn(uid, cid, tid), log: (what, ids, level) => (level === 'error' ? logger.error(what, ids) : logger.info(what, ids)) })

export type KeepResult = 'swept' | 'removed' | 'waiting' | 'blocked' | 'failed'

const ID = /^[A-Za-z0-9_-]{1,64}$/
const BRIDGE = 'users/{uid}/bridge/v1/requests'
const at = (n: number) => Timestamp.fromMillis(n)

/** Every string in a document that is a path under this run's own storage prefix (artifacts/{uid}/{cid}/{tid}/…). Pure. */
export function filesOf(data: unknown, prefix: string, into = new Set<string>()): Set<string> {
  if (typeof data === 'string') {
    if (data.startsWith(prefix) && !data.includes('..')) into.add(data)
  } else if (Array.isArray(data)) for (const x of data) filesOf(x, prefix, into)
  else if (data && typeof data === 'object') for (const x of Object.values(data)) filesOf(x, prefix, into)
  return into
}

/** Every sub-collection of `ref` but `except`, each document of it with whatever is under it. `listDocuments` also names a document that is gone but still has a sub-collection (a delete that stopped halfway), which a query would not. */
async function dropCollections(db: Firestore, ref: DocumentReference, except?: string) {
  for (const c of await ref.listCollections()) if (c.id !== except) for (const d of await c.listDocuments()) await db.recursiveDelete(d)
}

/** The turn's bridge requests (ids brq_{tid}_…), each with its `items`, and the outbox files each names. */
async function dropRequests(db: Firestore, deps: KeepDeps, uid: string, tid: string) {
  const col = db.collection(BRIDGE.replace('{uid}', uid))
  const lo = `brq_${tid}_`
  const snap = await col.where(FieldPath.documentId(), '>=', lo).where(FieldPath.documentId(), '<', `${lo}\uf8ff`).get()
  for (const d of snap.docs) {
    const files = (d.get('body') as Record<string, unknown> | undefined)?.files
    await clearOutbox(deps.blobs as Blobs, uid, d.id, files)
    // The files the program wrote for it that no leg read (a cancel, a late close): the result names them, under this request's inbox only.
    const claims = (d.get('response') as { artifacts?: unknown } | undefined)?.artifacts
    const prefix = inboxPrefix(uid, d.id)
    for (const c of Array.isArray(claims) ? claims : []) {
      const path = c && typeof c === 'object' ? (c as { path?: unknown }).path : undefined
      if (typeof path === 'string' && path.startsWith(prefix) && path.length > prefix.length && !path.slice(prefix.length).includes('/') && !path.includes('..')) await deps.blobs.remove(path)
    }
    // Its items first, then the request: a pass that stops between still finds the request (an items document under a request that is gone would not be found again).
    await dropCollections(db, d.ref)
    await d.ref.delete()
  }
}

async function flagRequest(db: Firestore, path: string | undefined, now: number) {
  if (!path || !/^apiKeys\/[A-Za-z0-9_-]+\/asks\/[0-9a-f]{40}$/.test(path)) return
  const ref = db.doc(path)
  // The record keeps its own claim time (its 24 hours count from the claim); one that is gone (expired and cleaned) is made again, so the id stays refused for 24 hours from now.
  await db.runTransaction(async (tx) => {
    const was = await tx.get(ref)
    if (was.exists) tx.update(ref, { deleted: true, deletedAt: now })
    else tx.set(ref, { at: now, status: 'run', deleted: true, deletedAt: now, expireAt: Timestamp.fromMillis(now + REQUEST_ID_TTL_MS + 3600_000) })
  })
}

const block = async (db: Firestore, deps: KeepDeps, id: string, m: Partial<KeepMarker>, why: string): Promise<KeepResult> => {
  deps.log(`keep: left alone (${why})`, { marker: id, cid: m.cid, tid: m.tid, heldId: m.heldId }, 'error')
  await db.doc(`${KEEP_RUNS}/${id}`).update({ phase: 'blocked', deleteAt: FieldValue.delete() }).catch(() => {})
  return 'blocked'
}

const later = async (db: Firestore, id: string, now: number): Promise<KeepResult> => {
  await db.doc(`${KEEP_RUNS}/${id}`).update({ deleteAt: at(now + KEEP_RETRY_MS) }).catch(() => {})
  return 'waiting'
}

/** One marker that is due. Throws when a step fails (the caller backs off; the next pass repeats). */
export async function sweepMarker(db: Firestore, deps: KeepDeps, id: string, m: KeepMarker, now = Date.now()): Promise<KeepResult> {
  if (m.kind === 'run') {
    if (!ID.test(m.cid ?? '') || !ID.test(m.tid ?? '') || typeof m.uid !== 'string' || !m.uid || m.uid.includes('/') || id !== keepMarkerPath(m.cid!, m.tid!).slice(KEEP_RUNS.length + 1)) return block(db, deps, id, m, 'a marker that does not name its own run')
    return sweepRun(db, deps, id, m, now)
  }
  if (m.kind === 'held') {
    if (!ID.test(m.heldId ?? '') || typeof m.uid !== 'string' || !m.uid || id !== heldMarkerPath(m.heldId!).slice(KEEP_RUNS.length + 1)) return block(db, deps, id, m, 'a marker that does not name its own held ask')
    return sweepHeld(db, deps, id, m, now)
  }
  return block(db, deps, id, m, 'a marker of no known kind')
}

async function sweepRun(db: Firestore, deps: KeepDeps, id: string, m: KeepMarker, now: number): Promise<KeepResult> {
  const cid = m.cid!
  const tid = m.tid!
  const ids = { cid, tid }
  const cref = db.doc(`conversations/${cid}`)
  const tref = cref.collection('turns').doc(tid)
  const second = m.phase === 'swept'
  const [c, t] = await Promise.all([cref.get(), tref.get()])
  // Both agree (the first sweep): the marker, the conversation's flag and owner, and the turn's own flag and key.
  if (!second) {
    if (c.exists && (c.get('uid') !== m.uid || c.get('keepFalse') !== true)) return block(db, deps, id, m, 'the conversation is not marked as the marker says')
    if (t.exists && (t.get('api.ask.keep') !== false || t.get('api.key') !== m.keyId)) return block(db, deps, id, m, 'the turn is not marked as the marker says')
  }
  if (c.exists && (await cref.collection('turns').get()).docs.some((x) => x.id !== tid)) return block(db, deps, id, m, 'another turn is in the conversation')

  if (!second && t.exists) {
    const status = t.get('status') as string | undefined
    const ended = status === 'done' || status === 'error'
    const running = (await db.doc(`runningTurns/${tid}`).get()).exists
    let counted = t.get('usageCounted') === true
    if (ended && !counted) {
      await recordUsage(db, cid, tid, now).catch(() => {})
      counted = (await tref.get()).get('usageCounted') === true
    }
    // An hour after the finish, whatever brought the marker due (the outer limit, a count that came late); a DELETE does not wait for it.
    const fin = (t.get('finishedAt') as { toMillis?: () => number } | undefined)?.toMillis?.()
    const ripe = m.cancel === true || fin === undefined || now >= fin + KEEP_AFTER_MS
    const ready = ended && counted && !running && ripe
    if (!ready && now < m.startedAt + KEEP_BACKSTOP_MS) {
      if (!ended && (m.cancel === true || now >= m.startedAt + KEEP_OUTER_MS)) await deps.stop(m.uid, cid, tid).catch(() => {})
      if (ended && counted && !running && fin !== undefined) await db.doc(`${KEEP_RUNS}/${id}`).update({ deleteAt: at(fin + KEEP_AFTER_MS) }).catch(() => {})
      else await later(db, id, now)
      return 'waiting'
    }
    if (!ready) deps.log('keep: deleted at the backstop, not ended or not counted', ids)
  }

  await flagRequest(db, m.requestPath, now)
  await dropRequests(db, deps, m.uid, tid)
  // The files the run's own documents name (its prefix only), before the events that name them go.
  const prefix = `artifacts/${m.uid}/${cid}/${tid}/`
  const files = new Set<string>()
  if (t.exists) filesOf(t.data(), prefix, files)
  for (const e of (await tref.collection('events').get()).docs) filesOf(e.data(), prefix, files)
  for (const f of files) await deps.blobs.remove(f)
  await dropCollections(db, tref)
  await dropCollections(db, cref, 'turns') // (also what a late writer brought back under a conversation that was gone)
  await cref.delete()
  if (m.heldId && ID.test(m.heldId)) {
    await db.doc(`heldAsks/${m.heldId}`).delete()
    await db.doc(heldMarkerPath(m.heldId)).delete()
  }
  await tref.delete()

  if (second) {
    await db.doc(`${KEEP_RUNS}/${id}`).delete()
    return 'removed'
  }
  await db.doc(`${KEEP_RUNS}/${id}`).update({ phase: 'swept', deleteAt: at(now + KEEP_SWEEP_AGAIN_MS) })
  return 'swept'
}

async function sweepHeld(db: Firestore, deps: KeepDeps, id: string, m: KeepMarker, now: number): Promise<KeepResult> {
  const href = db.doc(`heldAsks/${m.heldId}`)
  const second = m.phase === 'swept'
  const h = await href.get()
  if (!second && h.exists && (h.get('uid') !== m.uid || h.get('keep') !== false)) return block(db, deps, id, m, 'the held ask is not marked as the marker says')
  // A pass is starting it: wait (its run then has a marker of its own, and goes with it).
  if (!second && h.exists && h.get('status') === 'starting' && now < m.startedAt + KEEP_BACKSTOP_MS) return later(db, id, now)
  await flagRequest(db, m.requestPath, now)
  await dropCollections(db, href)
  await href.delete()
  if (second) {
    await db.doc(`${KEEP_RUNS}/${id}`).delete()
    return 'removed'
  }
  await db.doc(`${KEEP_RUNS}/${id}`).update({ phase: 'swept', deleteAt: at(now + KEEP_SWEEP_AGAIN_MS) })
  return 'swept'
}

/** The pass (checkLongRuns, only while FRONT_DOOR and ASK_KEEP are on): the due markers, a bounded number, each one on its own: a failure backs that marker off and the others go on. */
export async function keepPass(db: Firestore, deps: KeepDeps, now = Date.now(), limit = KEEP_PER_PASS) {
  const out = { swept: 0, removed: 0, waiting: 0, blocked: 0, failed: 0 }
  const due = await db.collection(KEEP_RUNS).where('deleteAt', '<=', at(now)).orderBy('deleteAt').limit(limit).get()
  for (const d of due.docs) {
    try {
      out[await sweepMarker(db, deps, d.id, d.data() as KeepMarker, now)]++
    } catch (e) {
      out.failed++
      deps.log('keep: a step failed; the next pass repeats it', { marker: d.id, code: (e as { code?: unknown }).code ?? (e as Error).name }, 'error')
      await d.ref.update({ deleteAt: at(now + KEEP_RETRY_MS) }).catch(() => {})
    }
  }
  return out
}

// ---------------------------------------------------------------- DELETE

export type TakeBack = { deleted: true; run_id?: string } | { deleting: true; run_id?: string }

const unconfirmed = () => new HttpsError('failed-precondition', 'bloomwinnow could not confirm that this is a keep: false run, so nothing was deleted')
const refuseKept = () => new HttpsError('failed-precondition', 'this was not asked with keep: false, so it is kept as usual and DELETE does nothing')

/** DELETE /v1/ask/{cid}/{tid}: the same account's keep: false run, any state. Another account's, or none, is the ordinary not found. */
export async function deleteRun(db: Firestore, deps: KeepDeps, uid: string, cid: string, tid: string, now = Date.now()): Promise<TakeBack> {
  const mref = db.doc(keepMarkerPath(cid, tid))
  const [c, m] = await Promise.all([db.doc(`conversations/${cid}`).get(), mref.get()])
  const mine = m.exists && m.get('uid') === uid
  if (!c.exists || c.get('uid') !== uid) {
    if (mine) return { deleted: true, run_id: `${cid}/${tid}` } // already gone: the same words again
    throw new HttpsError('not-found', 'no such run')
  }
  const t = await db.doc(`conversations/${cid}/turns/${tid}`).get()
  if (!t.exists) {
    if (mine) return { deleted: true, run_id: `${cid}/${tid}` }
    throw new HttpsError('not-found', 'no such run')
  }
  // Nothing is deleted unless the turn and the marker both say keep: false.
  if (t.get('api.ask.keep') !== false || !mine || m.get('kind') !== 'run') throw refuseKept()
  const body = { run_id: `${cid}/${tid}` }
  if (m.get('phase') === 'swept') return { deleted: true, ...body }
  await mref.update({ deleteAt: at(now), cancel: true })
  const r = await sweepMarker(db, deps, mref.id, { ...(m.data() as KeepMarker), deleteAt: at(now), cancel: true }, now).catch(() => 'failed' as const)
  if (r === 'blocked') throw unconfirmed()
  return r === 'swept' || r === 'removed' ? { deleted: true, ...body } : { deleting: true, ...body }
}

/** DELETE /v1/ask/held/{id}: a held ask taken back. One not started never starts (also when a pass is taking it this moment); one started is its run's delete. */
export async function deleteHeld(db: Firestore, deps: KeepDeps, uid: string, askId: string, now = Date.now()): Promise<TakeBack> {
  const href = db.doc(`heldAsks/${askId}`)
  const mref = db.doc(heldMarkerPath(askId))
  if (!/^[A-Za-z0-9]{1,64}$/.test(askId)) throw new HttpsError('not-found', 'no such held ask')
  const [h, m] = await Promise.all([href.get(), mref.get()])
  const mine = m.exists && m.get('uid') === uid
  if (!h.exists || h.get('uid') !== uid) {
    if (mine) return { deleted: true }
    throw new HttpsError('not-found', 'no such held ask')
  }
  if (h.get('keep') !== false || !mine) throw refuseKept()
  const was = await db.runTransaction(async (tx) => {
    const s = await tx.get(href)
    const status = s.get('status') as string | undefined
    if (status === 'held') tx.update(href, { status: 'withdrawn', taken: true, askJson: JSON.stringify({ keep: false }) })
    else if (status === 'starting') {
      // Marked taken, and its marker due now: the sweep waits while the pass is starting it, and deletes it when the start ends in any way (it started, it went back to held, it failed).
      tx.update(href, { taken: true })
      tx.update(mref, { deleteAt: at(now) })
    }
    return { status, run: s.get('run') as { cid: string; tid: string } | undefined }
  })
  if (was.status === 'started' && was.run) return deleteRun(db, deps, uid, was.run.cid, was.run.tid, now)
  if (was.status === 'starting') return { deleting: true } // the pass that has it cancels the run it started, and its documents go with it
  await mref.update({ deleteAt: at(now) })
  const r = await sweepMarker(db, deps, mref.id, { ...(m.data() as KeepMarker), deleteAt: at(now) }, now).catch(() => 'failed' as const)
  if (r === 'blocked') throw unconfirmed()
  return r === 'swept' || r === 'removed' ? { deleted: true } : { deleting: true }
}
