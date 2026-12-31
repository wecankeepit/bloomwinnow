/**
 * §16 B3 and B4: a seat's key at call time (a direct chat seat, a runner seat on a provider route, an agent seat, a fal media seat), and the spend row after a paid call.
 * Everything here runs only while PAYMENTS_PROFILE (payg.ts) is on; while it is off no caller
 * reaches this file and no function declares SEAL_PRIVATE_KEY.
 *
 *   paidKeyForCall  the key for one call. An offered profile entry for the seat's provider (payg.ts
 *                   paygFor) comes first (§16.6 step 3): the cap is checked (§16.2), then
 *                   users/{uid}/bridge/v1/sealed/{accountId} is read with the admin SDK and opened
 *                   in memory (sealed.ts openSealed). If opening fails, the account's own stored key
 *                   is used only when it still has one for that provider, and the result says so
 *                   (`fellBack`, recorded on the event); otherwise the seat fails with openSealed's
 *                   plain reason. The cap refusal never falls back.
 *   paymentRecord   what the event records of it: where the key came from, never the key.
 *   spendRow        users/{uid}/bridge/v1/spend/{id} as §16.3 agrees it.
 *   recordSpend     appends one row per call made with a sealed key that the provider answered.
 *
 * The plain key is returned to the caller for that one call and is never written, logged, put on an
 * event or a trace, or cached across calls: nothing in this file logs it or keeps it.
 */
import { Timestamp, type Firestore } from 'firebase-admin/firestore'
import { defineSecret } from 'firebase-functions/params'
import { logger } from 'firebase-functions/v2'
import { PAYMENTS_PROFILE, SEALED_PROVIDERS, capRefusal, keyMissing, offered, ownSpendOf, paygFor, periodStarts, periodsOf, resolveScheme, twoKeys, unusableWords, type OwnSpend, type PaygEntry, type Profile } from './payg.js'
import { paidSelfOn } from './paidself.js'
import { SEAL_SECRET, openSealed, readProfile, sealedPath, type SealPublic, type SealedDoc } from './sealed.js'

export const SEAL_PRIVATE_KEY = defineSecret(SEAL_SECRET)

export const sealSecrets = (on: boolean = PAYMENTS_PROFILE) => (on ? [SEAL_PRIVATE_KEY] : [])
/** The same, as options to spread into onCall / onRequest: `{}` while off. */
export const sealSecretOpt = (on: boolean = PAYMENTS_PROFILE): { secrets?: (typeof SEAL_PRIVATE_KEY)[] } => (on ? { secrets: [SEAL_PRIVATE_KEY] } : {})
/** The private half, read only at the moment a box is opened. */
export function sealSecretValue(): string | undefined {
  try {
    return SEAL_PRIVATE_KEY.value() || undefined
  } catch {
    return undefined
  }
}

export const spendCollection = (uid: string) => `users/${uid}/bridge/v1/spend`

export async function readOwnSpend(db: Firestore, uid: string, entry: Pick<PaygEntry, 'id' | 'cap'>, now: number = Date.now()): Promise<OwnSpend | undefined> {
  const need = periodsOf(entry.cap)
  if (!need.day && !need.month) return undefined
  const start = periodStarts(now)
  const from = need.month ? start.month : start.day
  const snap = await db.collection(spendCollection(uid)).where('accountId', '==', entry.id).where('at', '>=', Timestamp.fromMillis(from)).select('at', 'costUsd').get()
  return ownSpendOf(
    snap.docs.map((d) => {
      const at = d.get('at') as Timestamp | undefined
      const cost = d.get('costUsd')
      return { at: at?.toMillis?.() ?? Number.NaN, costUsd: typeof cost === 'number' ? cost : null }
    }).filter((r) => Number.isFinite(r.at)),
    now,
    need,
  )
}

export type PaidKey =
  | { ok: true; key: string; from: 'sealed'; accountId: string; provider: string }
  /** `fellBack`: why the sealed copy was not used, when there was an offered entry. */
  | { ok: true; key: string; from: 'store'; fellBack?: string }
  | { ok: false; why: string }

export interface PaidKeyDeps {
  db: Firestore
  /** The private half; called only when a box is to be opened. */
  secret: () => string | undefined
  now?: number
  /** The profile already read (tests, or a caller that has it); undefined reads it now. */
  profile?: Profile | null
  /** The published public half (tests); absent: the committed seal-public.json (sealed.ts sealPublic). */
  current?: SealPublic
}

/**
 * The key for one call on a provider (`provider`: a SEALED_PROVIDERS id or a LONE_KINDS kind, payg.ts). `stored`: the account's own stored default key for that
 * provider, if it still has one. `purpose: 'list'` (a model list, not a paid call) skips the cap.
 */
export async function paidKeyForCall(
  deps: PaidKeyDeps,
  o: { uid: string; provider: string; stored: string | undefined; label: string; estimateUsd?: number; purpose?: 'call' | 'list'; accountId?: string; /** §15.22 slice 3: a general ask: the operator's scheme, when it names a paid tier, picks the entry (in its order) in place of `accountId`. */ scheme?: boolean },
): Promise<PaidKey> {
  try {
    return await paidKeyInner(deps, o)
  } catch {
    // A read that failed (Firestore, the secret): said in words of our own, never the error's text.
    const why = 'the onebrowser profile or sealed copy could not be read just now'
    return o.stored && !o.accountId ? { ok: true, key: o.stored, from: 'store', fellBack: why } : { ok: false, why }
  }
}

async function paidKeyInner(deps: PaidKeyDeps, o: Parameters<typeof paidKeyForCall>[1]): Promise<PaidKey> {
  const profile = deps.profile === undefined ? await readProfile(deps.db, o.uid, deps.now ?? Date.now()) : (deps.profile ?? undefined)
  if (o.scheme && profile) {
    const r = resolveScheme(profile)
    if (r.paidNamed) return paidFromScheme(deps, o, r.paid.filter((e) => e.provider === o.provider && SEALED_PROVIDERS.has(e.provider)), r.notes)
  }
  const any = paygFor(profile?.payg, o.provider)
  // `accountId`: when the profile offers this provider at all, only that entry pays, and nothing else stands in for it
  // (no other offered entry, no stored key). An account whose profile offers none goes on its stored key as before.
  // §15.30 the named entry is one account's own: a profile that does not list it at all pays with its first offered key.
  const pinned = o.accountId !== undefined && (!paidSelfOn() || profile?.payg.some((e) => e.id === o.accountId) === true)
  const entry = pinned && any ? profile?.payg?.find((e) => e.id === o.accountId && e.provider === o.provider && offered(e)) : any
  if (pinned && any && !entry) return { ok: false, why: `this call pays only with one ${o.label} shared from onebrowser, and the profile does not offer it now${profile?.payg.find((e) => e.id === o.accountId)?.why === 'not_checked' ? ` (${unusableWords({ why: 'not_checked' })})` : ''}` }
  if (!entry) return o.stored ? { ok: true, key: o.stored, from: 'store' } : { ok: false, why: twoKeys(profile?.payg, o.provider, o.label) ?? keyMissing(o.provider, o.label) }
  if (o.purpose !== 'list') {
    const cap = capRefusal(entry, o.estimateUsd, await readOwnSpend(deps.db, o.uid, entry, deps.now ?? Date.now()))
    if (cap) return { ok: false, why: cap }
  }
  const doc = (await deps.db.doc(sealedPath(o.uid, entry.id)).get()).data() as SealedDoc | undefined
  const opened = await openSealed(doc, { uid: o.uid, accountId: entry.id, profileEntry: entry, secret: deps.secret(), ...('current' in deps ? { current: deps.current } : {}) })
  if (opened.ok) return { ok: true, key: opened.key, from: 'sealed', accountId: entry.id, provider: entry.provider }
  return o.stored && !o.accountId ? { ok: true, key: o.stored, from: 'store', fellBack: opened.why } : { ok: false, why: opened.why }
}

/** §15.22 slice 3: the first of the scheme's paid entries that is not over a cap and whose sealed key opens. */
async function paidFromScheme(deps: PaidKeyDeps, o: Parameters<typeof paidKeyForCall>[1], entries: readonly PaygEntry[], notes: readonly string[]): Promise<PaidKey> {
  if (!entries.length) return { ok: false, why: `no paid tier in your scheme can pay for ${o.label}${notes.length ? ` (${notes.join('; ')})` : ''}: share one in onebrowser and put it in your scheme` }
  let why: string | undefined
  for (const entry of entries) {
    if (o.purpose !== 'list') {
      const cap = capRefusal(entry, o.estimateUsd, await readOwnSpend(deps.db, o.uid, entry, deps.now ?? Date.now()))
      if (cap) {
        why ??= cap
        continue
      }
    }
    const doc = (await deps.db.doc(sealedPath(o.uid, entry.id)).get()).data() as SealedDoc | undefined
    const opened = await openSealed(doc, { uid: o.uid, accountId: entry.id, profileEntry: entry, secret: deps.secret(), ...('current' in deps ? { current: deps.current } : {}) })
    if (opened.ok) return { ok: true, key: opened.key, from: 'sealed', accountId: entry.id, provider: entry.provider }
    why ??= opened.why
  }
  return { ok: false, why: why ?? 'no paid tier in your scheme could pay' }
}

/** Event.payment: where a direct chat seat's key came from (never the key). */
export interface PaymentRecord {
  from: 'sealed' | 'store'
  accountId?: string
  fellBack?: string
}

export function paymentRecord(p: PaidKey): PaymentRecord | undefined {
  if (!p.ok) return undefined
  if (p.from === 'sealed') return { from: 'sealed', accountId: p.accountId }
  return { from: 'store', ...(p.fellBack ? { fellBack: p.fellBack } : {}) }
}

/** The trace line when the sealed copy could not be used and the stored key was. */
export const fellBackLine = (why: string) => `the key shared from onebrowser was not used (${why}); this call ran on your key stored in bloomwinnow`

/** users/{uid}/bridge/v1/spend/{id} (§16.3). No key, no part of one. */
export interface SpendRow {
  at: Timestamp
  accountId: string
  provider: string
  model: string
  inputTokens: number | null
  outputTokens: number | null
  costUsd: number | null
  costFrom: 'provider' | 'estimate'
  requestId: string
  step: string
}

/**
 * One row. The provider's reported cost when it gave one (OpenRouter-style `usage.cost`); otherwise
 * the estimate the caller has, marked `estimate`. bloomwinnow makes no cost estimate for a provider
 * call yet, so such a row carries `costUsd: null` with `costFrom: "estimate"` and its tokens.
 */
export function spendRow(o: {
  at: number
  accountId: string
  provider: string
  model: string
  usage?: { prompt?: number; completion?: number; cost?: number } | undefined
  estimateUsd?: number
  requestId: string
  step: string
}): SpendRow {
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)
  const reported = n(o.usage?.cost)
  const fromProvider = reported !== null && reported > 0
  const tokensIn = n(o.usage?.prompt)
  const tokensOut = n(o.usage?.completion)
  const counted = tokensIn !== null || tokensOut !== null
  return {
    at: Timestamp.fromMillis(o.at),
    accountId: o.accountId,
    provider: o.provider,
    model: o.model,
    inputTokens: counted ? (tokensIn ?? 0) : null,
    outputTokens: counted ? (tokensOut ?? 0) : null,
    costUsd: fromProvider ? reported : n(o.estimateUsd),
    costFrom: fromProvider ? 'provider' : 'estimate',
    requestId: o.requestId,
    step: o.step,
  }
}

/**
 * After one call: a row when the key was a sealed one and the provider answered (ok, or usage
 * reported). `id` is unique per call (the event id and the call's number within it). Never throws;
 * a failed write is logged with the account and request only.
 */
export async function recordSpend(
  db: Firestore,
  uid: string,
  paid: PaidKey | undefined,
  call: { id: string; model: string; step: string; requestId: string; result: { ok: boolean; usage?: { prompt?: number; completion?: number; cost?: number } | undefined }; at?: number; estimateUsd?: number },
): Promise<SpendRow | undefined> {
  if (!paid?.ok || paid.from !== 'sealed') return undefined
  if (!call.result.ok && !call.result.usage) return undefined
  const row = spendRow({
    at: call.at ?? Date.now(),
    accountId: paid.accountId,
    provider: paid.provider,
    model: call.model,
    usage: call.result.usage,
    ...(call.estimateUsd !== undefined ? { estimateUsd: call.estimateUsd } : {}),
    requestId: call.requestId,
    step: call.step,
  })
  try {
    await db.doc(`${spendCollection(uid)}/${call.id}`).set(row)
  } catch (e) {
    logger.warn('spend row write failed', { uid, accountId: paid.accountId, requestId: call.requestId, error: (e as Error).message })
  }
  return row
}
