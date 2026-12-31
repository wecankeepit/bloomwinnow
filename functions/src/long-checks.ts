import { FieldValue, Timestamp, getFirestore, type Firestore } from 'firebase-admin/firestore'
import { logger } from 'firebase-functions'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { CHECK, NODE_LOST, enqueue, requestIdOf } from './bridgeseats.js'
import { NODE_NAME } from './bridgenodes.js'
import { publishSeals } from './sealed.js'
import { ASK_AUDIO, ASK_VIDEO, FRONT_DOOR, MAKE, SPEAK } from './frontdoor.js'
import { keepDeps, keepPass } from './keepdelete.js'
import { sealSecretOpt } from './paidkey.js'
import { startHeldAsks } from './frontstore.js'
import type { Event, ParkedWait } from './run-types.js'

/** The request id of a run's n-th check: stable, so a check written twice is the same request. */
export const checkRequestId = (tid: string, eventId: string, n: number) => requestIdOf(tid, `${eventId}:check:${n}`)

export async function checkDueLongRuns(db: Firestore, now = Date.now(), enq: typeof enqueue = enqueue): Promise<{ written: number; skipped: number }> {
  const out = { written: 0, skipped: 0 }
  const due = await db.collection('parkedTurns').where('checkAt', '<=', now).limit(20).get()
  for (const d of due.docs) {
    const { cid, tid } = d.data() as { cid: string; tid: string }
    const tref = db.doc(`conversations/${cid}/turns/${tid}`)
    const t = await tref.get()
    const status = String(t.get('status') ?? '')
    const waits = ((t.get('parked.waitingOn') as ParkedWait[] | undefined) ?? []).filter((w) => w.long)
    // An ended or cancelled turn gets no more checks.
    if (!t.exists || status === 'done' || status === 'error' || t.get('cancelRequested') === true) {
      await d.ref.update({ checkAt: FieldValue.delete() }).catch(() => {})
      out.skipped++
      continue
    }
    const uid = (await db.doc(`conversations/${cid}`).get()).get('uid') as string | undefined
    for (const w of waits.filter((x) => x.long!.checkAt <= now)) {
      const eref = tref.collection('events').doc(w.eventId)
      const ev = (await eref.get()).data() as Event | undefined
      const long = ev?.bridge?.long
      // Only an event still waiting on this run, with no check outstanding (its request is the one answered running).
      if (!uid || !ev || ev.status !== 'awaiting' || long?.run !== w.long!.run || ev.bridge?.requestId !== long.runningRequestId) {
        out.skipped++
        continue
      }
      const n = (long.checks ?? 0) + 1
      const rid = checkRequestId(tid, w.eventId, n)
      // The request first (idempotent by id), then the event: a woken leg never finds an event pointing at a request that does not exist.
      // §14.12 (multi-node §10.7, §4.4) a run that was answered `running` by a node is resumed on that node: the check names it. No node on the answer: as before.
      const turn = { cid, tid, eventId: w.eventId, peerId: w.peerId }
      if (typeof long.node === 'string' && NODE_NAME.test(long.node)) await enq(db, uid, rid, { [CHECK]: { run: w.long!.run }, deadline_ms: null }, turn, now, undefined, 'seat', long.node)
      else await enq(db, uid, rid, { [CHECK]: { run: w.long!.run }, deadline_ms: null }, turn, now)
      await eref.update({
        'bridge.requestId': rid,
        'bridge.long.checks': n,
        trace: FieldValue.arrayUnion({ kind: 'status', at: Timestamp.fromMillis(now), text: `bloomwinnow: check ${n} on the research run sent` }),
      })
      out.written++
    }
    const later = waits.map((w) => w.long!.checkAt).filter((x) => x > now)
    await d.ref.update({ checkAt: later.length ? Math.min(...later) : FieldValue.delete() }).catch(() => {})
  }
  return out
}

export const NODE_LOST_GRACE_MS = 60_000
/** At most this many lost requests are marked in one sweep (the query is bounded; the next pass takes the rest). */
export const NODE_LOST_PER_PASS = 100
/** Our plain words on the request (the turn's own line is nodeLostLine, bridgeseats.ts). */
export const NODE_LOST_MESSAGE = 'The machine that took this request stopped renewing its lease and has not answered for more than a minute past it, so nobody knows whether the turn ran. It was marked lost by bloomwinnow and is not sent again.'

/**
 * Mark each lost request `status: "error"`, `error: { code: "node_lost", message }`, `finishedAt`. A query (collection group `requests`,
 * `status == working`, `leaseUntil` before now less the grace; the composite index is in firestore.indexes.json) finds the candidates; each is
 * then read again INSIDE a transaction and written only if it is still `working` with a `leaseUntil` still more than the grace past, so a node's
 * answer that lands first wins (the transaction retries on its write and sees it done) and a renewal that lands first keeps the request alive.
 * A request with no `leaseUntil` (one taken before the lease was live), or in any other status, is never touched, and neither is one whose
 * `leaseUntil` is not a timestamp. The caller's turn is woken by onBridgeRequest as for any closed request.
 */
export async function markLostRequests(db: Firestore, now = Date.now(), limit = NODE_LOST_PER_PASS): Promise<{ marked: number; skipped: number }> {
  const out = { marked: 0, skipped: 0 }
  const cutoff = Timestamp.fromMillis(now - NODE_LOST_GRACE_MS)
  const found = await db.collectionGroup('requests').where('status', '==', 'working').where('leaseUntil', '<', cutoff).limit(limit).get()
  for (const d of found.docs) {
    // Only users/{uid}/bridge/v1/requests/{rid}: no other collection of that name is ours to close.
    if (!/^users\/[^/]+\/bridge\/v1\/requests\/[^/]+$/.test(d.ref.path)) {
      out.skipped++
      continue
    }
    const done = await db.runTransaction(async (tx) => {
      const cur = await tx.get(d.ref)
      const lease = cur.get('leaseUntil')
      if (!cur.exists || cur.get('status') !== 'working' || !(lease instanceof Timestamp) || lease.toMillis() >= now - NODE_LOST_GRACE_MS) return false
      const at = Timestamp.fromMillis(now)
      tx.update(d.ref, { status: 'error', error: { code: NODE_LOST, message: NODE_LOST_MESSAGE }, finishedAt: at, updatedAt: at })
      return true
    })
    if (done) out.marked++
    else out.skipped++
  }
  return out
}

/** Every five minutes, as sweepMedia: a check comes up to five minutes after it is due, never before. */
// §16 B3: the seal secret only while PAYMENTS_PROFILE is on (a video ask's sealed key is opened here, §15.20; {} while off).
export const checkLongRuns = onSchedule({ schedule: 'every 5 minutes', timeZone: 'UTC', timeoutSeconds: 300, memory: '512MiB', retryCount: 0, ...sealSecretOpt() }, async () => {
  // A report not read within the run's 120 minutes is not read (onebrowser §5.13): no due check
  // waits for the next pass. Each pass takes 20 turns; passes go on while any were due (each
  // clears or moves its turns' due times), within the function's time.
  const db = getFirestore()
  const until = Date.now() + 90_000
  const total = { written: 0, skipped: 0, passes: 0 }
  for (;;) {
    const out = await checkDueLongRuns(db)
    total.written += out.written
    total.skipped += out.skipped
    total.passes++
    if (out.written + out.skipped < 20 || Date.now() > until) break
  }
  if (total.written || total.skipped) logger.info('checkLongRuns', total)
  // Multi-node phase 0: the same pass marks a request whose node stopped renewing its lease (no lease, no mark; inert until a node sends one).
  for (let i = 0; i < 5; i++) {
    const lost = await markLostRequests(db).catch((e) => (logger.warn('node_lost sweep failed', { error: (e as Error).message }), undefined))
    if (lost && (lost.marked || lost.skipped)) logger.info('node_lost', lost)
    if (!lost || lost.marked + lost.skipped < NODE_LOST_PER_PASS || Date.now() > until) break
  }
  // §16.2 the same pass keeps every paired account's seal/current equal to seal-public.json (a
  // rotation reaches it within five minutes of its deploy), without a schedule of its own.
  const seals = await publishSeals(db).catch((e) => (logger.warn('seal/current sweep failed', { error: (e as Error).message }), undefined))
  if (seals?.published) logger.info('seal/current published', seals)
  // §15.19 the same pass starts the front door's held batch asks that are due (only while FRONT_DOOR is on).
  if (FRONT_DOOR) {
    const held = await heldPass(db).catch((e) => (logger.warn('held asks pass failed', { error: (e as Error).message }), undefined))
    if (held && (held.started || held.failed)) logger.info('held asks', held)
  }
  // §15.28 B the same pass deletes keep: false runs that are due. Not tied to ASK_KEEP or FRONT_DOOR: a run asked with keep: false was promised its deletion, and
  // that stands when a switch goes off later. With no markers it is one empty indexed read.
  const kept = await keepPass(db, keepDeps()).catch((e) => (logger.warn('keep pass failed', { code: (e as { code?: unknown }).code ?? (e as Error).name }), undefined))
  if (kept && (kept.swept || kept.removed || kept.failed || kept.blocked)) logger.info('keep pass', kept)
  // §15.20 the same pass polls video asks a trigger could not finish in its time (only while ASK_VIDEO is on).
  // §15.21 audio asks are the same documents and the same pass.
  if (FRONT_DOOR && (ASK_VIDEO || ASK_AUDIO)) {
    const video = await videoPass(db).catch((e) => (logger.warn('video asks pass failed', { error: (e as Error).message }), undefined))
    if (video?.stepped) logger.info('video asks', video)
  }
  // §15.25 the same pass looks at the videos tools are making, and fetches the files that are done (only while MAKE is on; jobs already open are looked at while it is on).
  if (FRONT_DOOR && MAKE) {
    const made = await makePassOf(db).catch((e) => (logger.warn('make pass failed', { error: (e as Error).message }), undefined))
    if (made && made.looked) logger.info('make pass', made)
  }
  // §15.26 the same pass ends speech whose start was lost and takes expired links back (only while SPEAK is on).
  if (FRONT_DOOR && SPEAK) {
    const spoke = await speakPassOf(db).catch((e) => (logger.warn('speech pass failed', { error: (e as Error).message }), undefined))
    if (spoke && spoke.looked) logger.info('speech pass', spoke)
  }
})

/** §15.25 the open makes' pass (makejob.ts is loaded only here, when the pass runs). */
export async function makePassOf(db: Firestore) {
  const { makeDeps, makePass } = await import('./makejob.js')
  return makePass(makeDeps(db))
}

/** §15.26 the speech pass (speakjob.ts is loaded only here, when the pass runs). */
export async function speakPassOf(db: Firestore) {
  const { speakDeps, speakPass } = await import('./speakjob.js')
  return speakPass(speakDeps(db))
}

/** §15.20 the open video asks' pass (videojob.ts is loaded only here, when the pass runs). */
export async function videoPass(db: Firestore) {
  const { pollDue, videoDeps } = await import('./videojob.js')
  return pollDue(videoDeps(db))
}

/** §15.19 the held asks' pass, with POST /v1/ask's own start (api.ts is loaded only here, when the pass runs). */
export async function heldPass(db: Firestore, now = Date.now()) {
  const { startAsk } = await import('./api.js')
  const { startTurn } = await import('./run.js')
  const { withKeyActing, withKeyRun } = await import('./apikeys.js')
  return startHeldAsks(db, (db2, who, ask) => startAsk(db2, who, ask, { startTurn, keyRun: withKeyRun, acting: false, keyActing: withKeyActing }, () => {}, { front: true }), now)
}
