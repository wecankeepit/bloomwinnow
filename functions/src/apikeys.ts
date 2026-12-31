import { createHash, randomBytes } from 'node:crypto'
import { FieldPath, FieldValue, Timestamp, getFirestore, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { refuseBridge } from './bridge.js'
import { API_ACTING } from './acting.js'
import { grantsOf } from './paidself.js'
import { today } from './quota.js'

export const KEY_PREFIX = 'bw_'
/** Keys one account may hold at a time. */
export const MAX_KEYS = 20
const KEY_SHAPE = /^bw_[A-Za-z0-9_-]{43}$/
/** lastUsedAt is rewritten at most this often, so a busy key costs no write per request. */
const USED_EVERY_MS = 10 * 60_000
/** A key's daily run ceiling when its owner has not set one. */
export const DEFAULT_DAILY_LIMIT = 40
/** The highest ceiling an owner may set on one key. */
export const MAX_DAILY_LIMIT = 10_000

/** The ceiling a key document carries (the default when it has none or a malformed one). */
export const dailyLimitOf = (v: unknown): number => (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= MAX_DAILY_LIMIT ? (v as number) : DEFAULT_DAILY_LIMIT)
/** Runs a key document has started on `day` (0 once the day has turned). */
export const usedOn = (usage: unknown, day: string): number => {
  const u = (usage && typeof usage === 'object' ? usage : {}) as { day?: unknown; runs?: unknown }
  return u.day === day && Number.isInteger(u.runs) && (u.runs as number) > 0 ? (u.runs as number) : 0
}
/** The plain over-ceiling line. */
export const overKeyLimit = (limit: number): string =>
  `this API key has started its ${limit} runs for today, its daily ceiling; it resets at 00:00 UTC (the account's owner can change the ceiling in the app, under keys)`

export const mintKey = (bytes: Buffer = randomBytes(32)): string => KEY_PREFIX + bytes.toString('base64url')
export const keyId = (key: string): string => createHash('sha256').update(key).digest('hex')
export const keyHint = (key: string): string => `…${key.slice(-4)}`
/** The id as turns and logs carry it. */
export const shortId = (id: string): string => id.slice(0, 12)

/** The key in an `Authorization: Bearer bw_…` header (or `x-api-key`), when it has a key's shape. */
export function keyFromHeaders(h: { authorization?: string | string[]; 'x-api-key'?: string | string[] }): string | undefined {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? ''
  const m = /^Bearer\s+(\S+)\s*$/i.exec(one(h.authorization))
  const key = m ? m[1]! : one(h['x-api-key']).trim()
  return KEY_SHAPE.test(key) ? key : undefined
}

/** §15.15 the kinds of acting tool (§14.7d, the catalog's `does`) a key may be allowed to switch on. */
export const ACTING_KINDS = ['browser', 'connector'] as const
/** §15.15 a key's acting turns a UTC day when its owner has set no other number; and the most they may set. */
export const DEFAULT_ACTING_LIMIT = 10
export const MAX_ACTING_LIMIT = 100
/** §15.15 setApiKeyActing's refusal (failed-precondition) while acting through the API is switched off; nothing is written. */
export const ACTING_SETTING_OFF = 'acting through the API is not switched on yet'

/** The kinds a key document allows (absent, malformed or empty: none). */
export const actingKindsOf = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && (ACTING_KINDS as readonly string[]).includes(x)))] : [])
/** The acting ceiling a key document carries (the default when it has none or a malformed one). */
export const actingLimitOf = (v: unknown): number => (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= MAX_ACTING_LIMIT ? (v as number) : DEFAULT_ACTING_LIMIT)
/** The plain over-ceiling line for acting turns. */
export const overActingLimit = (limit: number): string =>
  `this API key has started its ${limit} acting turns for today, its daily ceiling for acting; it resets at 00:00 UTC (the account's owner can change it in the app, under keys)`

export interface ApiCaller {
  uid: string
  /** The key's full id (its hash). */
  id: string
  label: string
  /** The key's daily ceiling and the runs it has started today (UTC), as read with the key. */
  dailyLimit: number
  usedToday: number
  /** §15.15 the acting kinds this key may switch on (empty: none), its acting ceiling and today's acting turns. */
  acting: string[]
  actingLimit: number
  actingUsedToday: number
  /** §15.24 the key's document says `decide: true`: it may make decision asks. Present only when true. */
  decide?: true
  /** §15.23 the key document's `paid` field as stored, unread: paidcalls.ts `parseGrant` decides whether it is a permission. Present only when the document has one. */
  paid?: unknown
  /** §15.25 the key's document says `make: true`: it may make videos (a paid job on the account's own key). Present only when true. */
  make?: true
  /** §15.26 the key's document says `speak: true`: it may use the voice services (paid calls on the account's own keys). Present only when true. */
  speak?: true
}

/** Who a request's key acts as; `unauthenticated` when there is none or it was revoked. */
export async function callerOf(db: Firestore, headers: Parameters<typeof keyFromHeaders>[0], now = Date.now()): Promise<ApiCaller> {
  const key = keyFromHeaders(headers)
  if (!key) throw new HttpsError('unauthenticated', 'send your bloomwinnow API key as "Authorization: Bearer bw_…" (make one in the app, under keys)')
  const id = keyId(key)
  const ref = db.doc(`apiKeys/${id}`)
  const snap = await ref.get()
  const uid = snap.get('uid') as string | undefined
  if (!snap.exists || !uid) throw new HttpsError('unauthenticated', 'this API key is not valid (it may have been revoked)')
  const used = snap.get('lastUsedAt') as Timestamp | undefined
  if (!used || now - used.toMillis() > USED_EVERY_MS) await ref.update({ lastUsedAt: Timestamp.fromMillis(now) }).catch(() => {})
  return callerOfSnap(snap, id, uid, now)
}

/** §15.19 who a key acts as, by its id (a held ask started later, with no request in hand); `unauthenticated` when it was revoked meanwhile. */
export async function callerOfId(db: Firestore, id: string, now = Date.now()): Promise<ApiCaller> {
  const snap = await db.doc(`apiKeys/${id}`).get()
  const uid = snap.get('uid') as string | undefined
  if (!snap.exists || !uid) throw new HttpsError('unauthenticated', 'this API key is not valid (it may have been revoked)')
  return callerOfSnap(snap, id, uid, now)
}

function callerOfSnap(snap: FirebaseFirestore.DocumentSnapshot, id: string, uid: string, now: number): ApiCaller {
  const day = today(new Date(now))
  const may = grantsOf((f) => snap.get(f) as unknown)
  return {
    uid,
    id,
    label: (snap.get('label') as string | undefined) ?? '',
    dailyLimit: dailyLimitOf(snap.get('dailyLimit')),
    usedToday: usedOn(snap.get('usage'), day),
    acting: actingKindsOf(snap.get('acting')),
    actingLimit: actingLimitOf(snap.get('actingLimit')),
    actingUsedToday: usedOn(snap.get('actingUsage'), day),
    ...(may.decide ? { decide: true as const } : {}),
    ...(snap.get('paid') !== undefined ? { paid: snap.get('paid') as unknown } : {}),
    ...(may.make ? { make: true as const } : {}),
    ...(may.speak ? { speak: true as const } : {}),
  }
}

/** One of a key's daily counts: where it is kept, its ceiling, and the line when it is reached. */
interface Count {
  field: 'usage' | 'actingUsage'
  limitOf: (snap: FirebaseFirestore.DocumentSnapshot) => number
  over: (limit: number) => string
}
const RUNS: Count = { field: 'usage', limitOf: (s) => dailyLimitOf(s.get('dailyLimit')), over: overKeyLimit }
const ACTING_TURNS: Count = { field: 'actingUsage', limitOf: (s) => actingLimitOf(s.get('actingLimit')), over: overActingLimit }

/** Reserve one of a key's daily count in a transaction, run `start`, give it back if `start` throws. */
async function withKeyCount<T>(db: Firestore, id: string, c: Count, start: () => Promise<T>, now: number): Promise<T> {
  const ref = db.doc(`apiKeys/${id}`)
  const day = today(new Date(now))
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    if (!snap.exists) throw new HttpsError('unauthenticated', 'this API key is not valid (it may have been revoked)')
    const limit = c.limitOf(snap)
    const used = usedOn(snap.get(c.field), day)
    if (used >= limit) throw new HttpsError('resource-exhausted', c.over(limit))
    tx.update(ref, { [c.field]: { day, runs: used + 1 } })
  })
  try {
    return await start()
  } catch (err) {
    // Given back on the day it was taken; a key revoked meanwhile has nothing to give back to.
    await db
      .runTransaction(async (tx) => {
        const snap = await tx.get(ref)
        const used = usedOn(snap.get(c.field), day)
        if (snap.exists && used > 0) tx.update(ref, { [c.field]: { day, runs: used - 1 } })
      })
      .catch(() => {})
    throw err
  }
}

/**
 * Start a run with key `id`: one run of its daily ceiling is reserved (in a transaction), then
 * `start` runs; if `start` throws, the run is given back and the error passes on. Over the
 * ceiling: resource-exhausted (HTTP 429) and `start` is never called.
 */
export const withKeyRun = <T>(db: Firestore, id: string, start: () => Promise<T>, now = Date.now()): Promise<T> => withKeyCount(db, id, RUNS, start, now)

/**
 * §15.15 the same for a turn in which a seat acts: one acting turn of the key's acting ceiling
 * (however many of its seats act), reserved and given back as withKeyRun does for runs.
 */
export const withKeyActing = <T>(db: Firestore, id: string, start: () => Promise<T>, now = Date.now()): Promise<T> => withKeyCount(db, id, ACTING_TURNS, start, now)


function requireAccount(auth: { uid: string; token: { bridge?: unknown; firebase?: { sign_in_provider?: string } } } | undefined): string {
  if (!auth) throw new HttpsError('unauthenticated', 'sign in first')
  if (auth.token.firebase?.sign_in_provider === 'anonymous') throw new HttpsError('permission-denied', 'sign in with Google to make an API key')
  return auth.uid
}

/** Make a key for `uid`. The returned `key` exists nowhere else. */
export async function createKey(db: Firestore, uid: string, rawLabel: unknown, now = Date.now()): Promise<{ id: string; key: string; label: string; hint: string; dailyLimit: number }> {
  const label = typeof rawLabel === 'string' ? rawLabel.trim().slice(0, 80) : ''
  const key = mintKey()
  const id = keyId(key)
  const hint = keyHint(key)
  const createdAt = Timestamp.fromMillis(now)
  const user = db.doc(`users/${uid}`)
  await db.runTransaction(async (tx) => {
    const held = ((await tx.get(user)).get('apiKeys') as Record<string, unknown> | undefined) ?? {}
    if (Object.keys(held).length >= MAX_KEYS) throw new HttpsError('resource-exhausted', `an account holds at most ${MAX_KEYS} API keys; revoke one first`)
    tx.set(db.doc(`apiKeys/${id}`), { uid, label, hint, createdAt, dailyLimit: DEFAULT_DAILY_LIMIT })
    tx.set(user, { apiKeys: { [id]: { label, hint, createdAt, dailyLimit: DEFAULT_DAILY_LIMIT } }, updatedAt: FieldValue.serverTimestamp() }, { mergeFields: [new FieldPath('apiKeys', id), 'updatedAt'] })
  })
  return { id, key, label, hint, dailyLimit: DEFAULT_DAILY_LIMIT }
}

/** Set one of `uid`'s keys' daily ceiling: an integer from 1 to MAX_DAILY_LIMIT. Takes effect on the key's next run. */
export async function setKeyLimit(db: Firestore, uid: string, id: unknown, raw: unknown): Promise<{ id: string; dailyLimit: number }> {
  if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id)) throw new HttpsError('invalid-argument', 'which key?')
  if (!Number.isInteger(raw) || (raw as number) < 1 || (raw as number) > MAX_DAILY_LIMIT)
    throw new HttpsError('invalid-argument', `a key's daily ceiling is a whole number of runs from 1 to ${MAX_DAILY_LIMIT}`)
  const dailyLimit = raw as number
  const ref = db.doc(`apiKeys/${id}`)
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    if (!snap.exists || snap.get('uid') !== uid) throw new HttpsError('not-found', 'no such key')
    tx.update(ref, { dailyLimit })
    tx.set(db.doc(`users/${uid}`), { apiKeys: { [id]: { dailyLimit } }, updatedAt: FieldValue.serverTimestamp() }, { mergeFields: [new FieldPath('apiKeys', id, 'dailyLimit'), 'updatedAt'] })
  })
  return { id, dailyLimit }
}

/**
 * §15.15 set what one of `uid`'s keys may switch on when a seat acts: `acting`, kinds from
 * ACTING_KINDS (an empty list allows none), and optionally `actingLimit`, its acting turns a
 * day (1 to MAX_ACTING_LIMIT). Takes effect on the key's next run. createApiKey never sets it.
 * While acting through the API is switched off (`on`, default API_ACTING) it refuses before
 * anything is read or written: settings made now would take effect the instant the switch goes on.
 */
export async function setKeyActing(db: Firestore, uid: string, id: unknown, rawActing: unknown, rawLimit?: unknown, on: boolean = API_ACTING): Promise<{ id: string; acting: string[]; actingLimit: number }> {
  if (!on) throw new HttpsError('failed-precondition', ACTING_SETTING_OFF)
  if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id)) throw new HttpsError('invalid-argument', 'which key?')
  if (!Array.isArray(rawActing) || rawActing.some((k) => typeof k !== 'string' || !(ACTING_KINDS as readonly string[]).includes(k)))
    throw new HttpsError('invalid-argument', `acting is a list of the kinds of acting tool this key may switch on: ${ACTING_KINDS.join(', ')} (an empty list allows none)`)
  if (rawLimit !== undefined && rawLimit !== null && (!Number.isInteger(rawLimit) || (rawLimit as number) < 1 || (rawLimit as number) > MAX_ACTING_LIMIT))
    throw new HttpsError('invalid-argument', `a key's daily ceiling for acting is a whole number of turns from 1 to ${MAX_ACTING_LIMIT}`)
  const acting = [...new Set(rawActing as string[])]
  const ref = db.doc(`apiKeys/${id}`)
  let actingLimit = DEFAULT_ACTING_LIMIT
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    if (!snap.exists || snap.get('uid') !== uid) throw new HttpsError('not-found', 'no such key')
    actingLimit = rawLimit === undefined || rawLimit === null ? actingLimitOf(snap.get('actingLimit')) : (rawLimit as number)
    tx.update(ref, { acting, actingLimit })
    tx.set(db.doc(`users/${uid}`), { apiKeys: { [id]: { acting, actingLimit } }, updatedAt: FieldValue.serverTimestamp() }, { mergeFields: [new FieldPath('apiKeys', id, 'acting'), new FieldPath('apiKeys', id, 'actingLimit'), 'updatedAt'] })
  })
  return { id, acting, actingLimit }
}

/** Revoke one of `uid`'s keys. A key that is not theirs is left alone and reported as not found. */
export async function revokeKey(db: Firestore, uid: string, id: unknown): Promise<{ ok: true }> {
  if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id)) throw new HttpsError('invalid-argument', 'which key?')
  const ref = db.doc(`apiKeys/${id}`)
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    if (snap.exists && snap.get('uid') !== uid) throw new HttpsError('not-found', 'no such key')
    tx.delete(ref)
    tx.set(db.doc(`users/${uid}`), { apiKeys: { [id]: FieldValue.delete() }, updatedAt: FieldValue.serverTimestamp() }, { mergeFields: [new FieldPath('apiKeys', id), 'updatedAt'] })
  })
  return { ok: true }
}

export const createApiKey = onCall({ cors: true }, async (request) => {
  const uid = requireAccount(request.auth)
  await refuseBridge(request)
  return createKey(getFirestore(), uid, (request.data as { label?: unknown } | undefined)?.label)
})

export const setApiKeyLimit = onCall({ cors: true }, async (request) => {
  const uid = requireAccount(request.auth)
  await refuseBridge(request)
  const d = (request.data ?? {}) as { id?: unknown; dailyLimit?: unknown }
  return setKeyLimit(getFirestore(), uid, d.id, d.dailyLimit)
})

export const setApiKeyActing = onCall({ cors: true }, async (request) => {
  const uid = requireAccount(request.auth)
  await refuseBridge(request)
  const d = (request.data ?? {}) as { id?: unknown; acting?: unknown; actingLimit?: unknown }
  return setKeyActing(getFirestore(), uid, d.id, d.acting, d.actingLimit)
})

export const revokeApiKey = onCall({ cors: true }, async (request) => {
  const uid = requireAccount(request.auth)
  await refuseBridge(request)
  return revokeKey(getFirestore(), uid, (request.data as { id?: unknown } | undefined)?.id)
})
