/**
 * §15.19 the front door's stored parts (admin SDK only; no client reads or writes any of them):
 *
 *   apiKeys/{keyId}/asks/{hash}      a requestId's run for 24 h (idempotency per key); under apiKeys, no rule matches
 *   heldAsks/{askId}                 a batch ask held for a reset or spare headroom (firestore.rules: no client access)
 *   frontDoor/{uid}                  when the account last started an interactive ask ("interactive work always goes first")
 *   users/{uid}/bridge/v1/usage/{d}  §9.3 the per-day usage summary (live, no switch: attribution only); owner and bridge read
 *
 * The held asks are started by checkLongRuns' five-minute pass (startHeldAsks), through the same
 * startAsk as POST /v1/ask, so every check and the key's daily ceiling apply when one actually starts.
 */
import { createHash } from 'node:crypto'
import { Timestamp, type Firestore } from 'firebase-admin/firestore'
import { logger } from 'firebase-functions'
import { HttpsError } from 'firebase-functions/v2/https'
import { callerOfId, type ApiCaller } from './apikeys.js'
import { HELD_MAX_MS, INTERACTIVE_FIRST_MS, REQUEST_ID_TTL_MS, spareWindow, windowsOf } from './frontdoor.js'
import { asCatalog, isProgram } from './programseats.js'
import { providerOf, type Sub } from './subseats.js'
import type { SiteCatalog } from './bridgeseats.js'
import { dbReader, readCatalogs, readHeartbeat } from './bridgemerge.js'
import type { FrontAsk } from './simpleask.js'

// ---------------------------------------------------------------- requestId: the same run for 24 h

const requestRef = (db: Firestore, keyId: string, requestId: string) => db.doc(`apiKeys/${keyId}/asks/${createHash('sha256').update(requestId).digest('hex').slice(0, 40)}`)
/** A claim still starting is not taken over before this long (a start that died leaves its claim). */
export const CLAIM_STALE_MS = 120_000
export const STILL_STARTING = 'a request with this requestId is still starting; read it again in a moment with the same requestId'

/**
 * A requestId's earlier answer for this key within 24 h (its run, or its held ask), or `claimed`: this
 * request is now the one starting it. Two requests with one requestId at once: the second is refused
 * (`aborted`, 409) while the first is starting.
 */
export async function claimRequestId(db: Firestore, keyId: string, requestId: string, now = Date.now()): Promise<{ run: { cid: string; tid: string } } | { held: string } | 'claimed'> {
  const ref = requestRef(db, keyId, requestId)
  return db.runTransaction(async (tx) => {
    const x = (await tx.get(ref)).data() as { at?: number; status?: string; run?: { cid: string; tid: string }; askId?: string } | undefined
    if (x && typeof x.at === 'number' && now - x.at < REQUEST_ID_TTL_MS) {
      if (x.status === 'run' && x.run) return { run: x.run }
      if (x.status === 'held' && x.askId) return { held: x.askId }
      if (x.status === 'starting' && now - x.at < CLAIM_STALE_MS) throw new HttpsError('aborted', STILL_STARTING)
    }
    tx.set(ref, { requestId, at: now, status: 'starting', expireAt: Timestamp.fromMillis(now + REQUEST_ID_TTL_MS + 3600_000) })
    return 'claimed' as const
  })
}

/** The requestId's run or held ask, once known (its 24 h count from the claim). */
export async function recordRequestId(db: Firestore, keyId: string, requestId: string, what: { run: { cid: string; tid: string } } | { held: string }): Promise<void> {
  await requestRef(db, keyId, requestId).set('run' in what ? { status: 'run', run: what.run } : { status: 'held', askId: what.held }, { merge: true })
}

/** A start that was refused gives its claim back, so the caller may try again with the same requestId. */
export async function releaseRequestId(db: Firestore, keyId: string, requestId: string): Promise<void> {
  await requestRef(db, keyId, requestId).delete()
}

// ---------------------------------------------------------------- interactive first

export async function markInteractive(db: Firestore, uid: string, now = Date.now()): Promise<void> {
  await db.doc(`frontDoor/${uid}`).set({ interactiveAt: now }, { merge: true })
}

// ---------------------------------------------------------------- held batch asks

export interface HeldAsk {
  uid: string
  keyId: string
  label: string
  askJson: string
  channel: string
  order: Sub[]
  status: 'held' | 'started' | 'failed'
  reason: 'allowance' | 'down'
  until?: string
  message: string
  heldAt: number
  tries: number
  triedAt?: number
  run?: { cid: string; tid: string }
  error?: string
  startedAt?: number
  /** Why the last pass did not start it, when it tried and was refused for a while (its plans still out, or the key's ceiling). */
  note?: string
}

/** §15.19 a batch ask that would have had the 503: held, to start at its plans' reset or in spare headroom. */
export async function holdAsk(db: Firestore, who: ApiCaller, ask: FrontAsk, order: Sub[], wait: { reason: 'allowance' | 'down'; until?: string }, message: string, now = Date.now()): Promise<string> {
  const ref = db.collection('heldAsks').doc()
  const doc: HeldAsk & { expireAt: Timestamp } = {
    uid: who.uid,
    keyId: who.id,
    label: who.label,
    askJson: JSON.stringify(ask),
    channel: ask.channel,
    order,
    status: 'held',
    reason: wait.reason,
    ...(wait.until ? { until: wait.until } : {}),
    message,
    heldAt: now,
    tries: 0,
    expireAt: Timestamp.fromMillis(now + HELD_MAX_MS + 7 * 24 * 3600_000),
  }
  await ref.set(doc)
  return ref.id
}

/** GET /v1/ask/held/{ask_id}: the held ask as its caller may see it; another account's (or none) is not found. */
export async function heldView(db: Firestore, uid: string, askId: string): Promise<Record<string, unknown>> {
  const x = /^[A-Za-z0-9]{1,64}$/.test(askId) ? ((await db.doc(`heldAsks/${askId}`).get()).data() as HeldAsk | undefined) : undefined
  if (!x || x.uid !== uid) throw new HttpsError('not-found', 'no such held ask')
  return held(askId, x)
}

/** The held ask's answer shape (POST /v1/ask's 202 and GET /v1/ask/held/{id}). */
export function held(askId: string, x: Pick<HeldAsk, 'status' | 'reason' | 'until' | 'message' | 'heldAt' | 'run' | 'error' | 'note'>) {
  return {
    held: x.status === 'held',
    ask_id: askId,
    status: x.status,
    reason: x.reason,
    ...(x.until ? { until: x.until } : {}),
    message: x.message,
    heldAt: new Date(x.heldAt).toISOString(),
    ...(x.run ? { run_id: `${x.run.cid}/${x.run.tid}` } : {}),
    ...(x.error ? { error: x.error } : {}),
    ...(x.note ? { note: x.note } : {}),
  }
}

/** Whether one of the held ask's plans has headroom that would otherwise expire (§9.2), from its bridge's heartbeat and catalog. */
async function spareFor(db: Firestore, x: HeldAsk, now: number): Promise<boolean> {
  const [cats, hb] = await Promise.all([
    readCatalogs(dbReader(db), x.uid, now).then((s) => s.map((d) => asCatalog(d.data, d.id)).filter((c): c is SiteCatalog => !!c)),
    readHeartbeat(dbReader(db), x.uid, now),
  ])
  return cats.some((c) => isProgram(c) === (x.channel === 'cli') && x.order.includes(providerOf(c)?.sub as Sub) && !!spareWindow(windowsOf(hb, c.site), now))
}

/** What starting a held ask calls: POST /v1/ask's start (startAsk with the API's own parts). */
export type StartHeld = (db: Firestore, who: ApiCaller, ask: FrontAsk) => Promise<{ cid: string; tid: string }>

export async function startHeldAsks(db: Firestore, start: StartHeld, now = Date.now()): Promise<{ started: number; held: number; failed: number }> {
  const out = { started: 0, held: 0, failed: 0 }
  const due = await db.collection('heldAsks').where('status', '==', 'held').limit(20).get()
  for (const d of due.docs) {
    const x = d.data() as HeldAsk
    const fail = async (error: string) => {
      await d.ref.update({ status: 'failed', error, triedAt: now })
      out.failed++
    }
    if (now - x.heldAt > HELD_MAX_MS) {
      await fail(`held for ${Math.round(HELD_MAX_MS / 86_400_000)} days without a plan coming back`)
      continue
    }
    const last = (await db.doc(`frontDoor/${x.uid}`).get()).get('interactiveAt') as number | undefined
    const reset = !!x.until && Date.parse(x.until) <= now
    const go = (typeof last !== 'number' || now - last >= INTERACTIVE_FIRST_MS) && (!x.until || reset || (await spareFor(db, x, now)))
    if (!go) {
      out.held++
      continue
    }
    let who: ApiCaller
    try {
      who = await callerOfId(db, x.keyId, now)
    } catch {
      await fail('the API key was revoked while the ask was held')
      continue
    }
    const ask = { ...(JSON.parse(x.askJson) as FrontAsk), urgency: 'batch' as const }
    try {
      const run = await start(db, who, ask)
      await d.ref.update({ status: 'started', run, startedAt: now, triedAt: now, tries: x.tries + 1 })
      if (ask.requestId) await recordRequestId(db, x.keyId, ask.requestId, { run }).catch(() => {})
      out.started++
    } catch (e) {
      const err = e instanceof HttpsError ? e : undefined
      const w = err?.code === 'unavailable' ? (err.details as { reason?: 'allowance' | 'down'; until?: string } | undefined) : undefined
      if (w?.reason) {
        await d.ref.update({ reason: w.reason, ...(w.until ? { until: w.until } : { until: null }), message: err!.message, tries: x.tries + 1, triedAt: now, note: 'its plans are still out' })
        out.held++
      } else if (err?.code === 'resource-exhausted') {
        await d.ref.update({ tries: x.tries + 1, triedAt: now, note: err.message })
        out.held++
      } else {
        if (!err) logger.error('held ask start failed', { askId: d.id, error: String((e as Error)?.stack ?? e) })
        await fail(err ? err.message : 'something went wrong on our side')
      }
    }
  }
  return out
}

// ---------------------------------------------------------------- §9.3 the usage summary (live: attribution only)

/** Per surface, one key's day: requests sent there, answered, found out of allowance, and the programs' own usage summed field by field. */
export interface SurfaceUsage {
  requests: number
  answered: number
  allowance: number
  usage?: Record<string, number>
}
export interface UsageDay {
  day: string
  updatedAt: unknown
  byKey: Record<string, { label: string; runs: number; bySurface: Record<string, SurfaceUsage> }>
}

type UsageEvent = { status?: string; bridge?: { site?: string; kind?: string; usage?: unknown; passedOver?: Array<{ site?: string; reason?: string }> } }

export function addRun(day: UsageDay | undefined, dayId: string, key: string, label: string, events: UsageEvent[]): Omit<UsageDay, 'updatedAt'> {
  const u: Omit<UsageDay, 'updatedAt'> = { day: dayId, byKey: JSON.parse(JSON.stringify(day?.byKey ?? {})) }
  const k = (u.byKey[key] ??= { label, runs: 0, bySurface: {} })
  k.label = label
  k.runs += 1
  const at = (site: string) => (k.bySurface[site] ??= { requests: 0, answered: 0, allowance: 0 })
  for (const e of events) {
    const site = e.bridge?.site
    if (!site) continue
    const s = at(site)
    s.requests += 1
    if (e.status === 'ok') s.answered += 1
    if (e.bridge?.kind === 'allowance') s.allowance += 1
    for (const p of e.bridge?.passedOver ?? []) if (p?.reason === 'allowance' && typeof p.site === 'string' && p.site) at(p.site).allowance += 1
    const use = e.bridge?.usage
    if (use && typeof use === 'object' && !Array.isArray(use))
      for (const [f, v] of Object.entries(use as Record<string, unknown>))
        if (typeof v === 'number' && Number.isFinite(v)) (s.usage ??= {})[f] = (s.usage[f] ?? 0) + v
  }
  return u
}

/**
 * §9.3 a finished API run (POST /v1/ask, /v1/runs and the other /v1 routes: any turn with `api`) counted
 * once into users/{uid}/bridge/v1/usage/{YYYY-MM-DD}, in one transaction with the turn's `usageCounted`
 * mark (a later leg, or a second call, adds nothing). Called when a leg ends (runLeg); the caller catches:
 * it never fails a run.
 */
export async function recordUsage(db: Firestore, cid: string, tid: string, now = Date.now()): Promise<boolean> {
  const tref = db.doc(`conversations/${cid}/turns/${tid}`)
  return db.runTransaction(async (tx) => {
    const t = await tx.get(tref)
    const status = t.get('status') as string | undefined
    const api = t.get('api') as { key?: string; label?: string } | undefined
    if (!t.exists || (status !== 'done' && status !== 'error') || !api?.key || t.get('usageCounted') === true) return false
    const uid = (await tx.get(db.doc(`conversations/${cid}`))).get('uid') as string | undefined
    if (!uid) return false
    const events = (await tx.get(tref.collection('events'))).docs.map((d) => d.data() as UsageEvent)
    const fin = t.get('finishedAt') as { toMillis?: () => number } | undefined
    const dayId = new Date(fin?.toMillis?.() ?? now).toISOString().slice(0, 10)
    const uref = db.doc(`users/${uid}/bridge/v1/usage/${dayId}`)
    const was = (await tx.get(uref)).data() as UsageDay | undefined
    tx.set(uref, { ...addRun(was, dayId, api.key, api.label ?? '', events), updatedAt: Timestamp.fromMillis(now) })
    tx.update(tref, { usageCounted: true })
    return true
  })
}
