/**
 * §15.30 the server half of paidself.ts.
 *
 *   paidLimits/{uid}                 { makeUsd?, decideUsd? }   the person's monthly limits (USD, UTC months). Absent: none set; 0: nothing may run.
 *   apiKeys/{id}.paidOn              { speak?, make?, decide? }  what the person switched on for a key, honoured only while PAID_SELF is on (grantsOf). The older top-level
 *                                    `speak`, `make`, `decide` are the operator's (scripts/key-permit.mjs) and hold either way.
 *   decideMonths/{uid}_{YYYY-MM}     { usd }                     what decision calls took of the plan, at list price: set aside before each call, corrected after it.
 *
 * An account with an operator's permission and no limit of its own keeps MAKE_MONTH_USD, and its decisions keep the plan's own line only, as before. Limits and permissions are changed by
 * the signed-in person alone: no API key reaches these calls.
 */
import { FieldValue, Timestamp, getFirestore, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { refuseBridge } from './bridge.js'
import { defaultValue } from './keyring.js'
import { heygenOffered } from './makekey.js'
import { makeMonthUsd } from './makeprices.js'
import { monthOf } from './paidcalls.js'
import { LIMIT_MAX, PAID_KINDS, grantsOf, limitFor, limitValue, ownLimit, paidSelfOn, type Get, type PaidKind, type PaidSettings } from './paidself.js'
import { offered, paygFor, type Profile } from './payg.js'
import { readProfile } from './sealed.js'
import type { SpeakProvider } from './speak.js'
import { SPEAK_LABEL, speakPayer } from './speakkey.js'

export const limitsPath = (uid: string) => `paidLimits/${uid}`
export const decideMonthPath = (uid: string, now: number) => `decideMonths/${uid}_${monthOf(now)}`
const round = (n: number) => Math.round(n * 1e6) / 1e6
const money = (n: number) => `$${Math.round(n * 1e4) / 1e4}`

/** The month's limit for voices and videos: the person's, else MAKE_MONTH_USD. */
export async function makeLimitOf(db: Firestore, uid: string): Promise<number | undefined> {
  if (!paidSelfOn()) return makeMonthUsd()
  const s = await db.doc(limitsPath(uid)).get()
  return ownLimit((f) => s.get(f), 'makeUsd') ?? makeMonthUsd()
}

export const OWNER_TOOL = 'manager'
/** Where a person turns a kind on, for a refusal. */
export const howToAllow = () => (paidSelfOn() ? 'switch it on for this key under "Paid features" on the keys page' : 'the owner sets that on the key')

/**
 * Read again at the moment a job is sent (it was admitted earlier): why it may no longer go, or undefined. The month's figure already holds this job's own reservation, so a limit lowered
 * since then refuses it. `free`: a voice that costs nothing is not held to the money.
 */
export async function stopBeforeSend(db: Firestore, kind: 'make' | 'speak', job: { uid: string; keyId: string }, monthDoc: string, free = false): Promise<string | undefined> {
  if (!paidSelfOn()) return undefined
  const [user, month, limit] = await Promise.all([db.doc(`users/${job.uid}`).get(), db.doc(`makeMonths/${monthDoc}`).get(), makeLimitOf(db, job.uid)])
  const tool = job.keyId === OWNER_TOOL
  const id = Object.keys((user.get('apiKeys') as object | undefined) ?? {}).find((k) => k.startsWith(job.keyId))
  const key = id ? await db.doc(`apiKeys/${id}`).get() : undefined
  if (!tool && (!key?.exists || !grantsOf((f) => key.get(f))[kind])) return 'this was switched off for the API key before anything was sent'
  const usd = Number(month.get('usd')) || 0
  if (!free && (limit === undefined || usd > limit)) return `the monthly limit was lowered to ${money(limit ?? 0)} before anything was sent`
  return undefined
}

// ---------------------------------------------------------------- decisions: one count for every server instance

export type Admitted = { ok: true; /** Counted: settle it. Absent where the account has no limit of its own. */ held?: { uid: string; month: string; usd: number } } | { ok: false; why: string; limitUsd: number }
interface Waiting {
  usd: number
  done: (a: Admitted) => void
  fail: (e: unknown) => void
}
interface Lane {
  waiting: Waiting[]
  /** Corrections to a month, and who waits for them to be written. */
  fixes: Array<{ month: string; usd: number; done: () => void; fail: (e: unknown) => void }>
  busy: boolean
}
/** An account seen to have no limit of its own is not looked up again for this long. */
const NONE_MS = 30_000

/**
 * The person's own monthly limit for decisions. A call's estimate is added to the month's one document, in the transaction that checks the limit, before the call is sent; the difference to what
 * it took is written after. Calls that arrive while a write is under way go together in the next one, so a burst is a few writes, not one per call.
 */
export class DecideMeter {
  private lanes = new Map<string, Lane>()
  private none = new Map<string, number>()

  async admit(db: Firestore, uid: string, usd: number, now: number): Promise<Admitted> {
    if (!paidSelfOn()) return { ok: true }
    const seen = this.none.get(uid)
    if (seen !== undefined && now - seen >= 0 && now - seen < NONE_MS) return { ok: true }
    return new Promise((done, fail) => {
      this.lane(uid).waiting.push({ usd, done, fail })
      void this.run(db, uid, now)
    })
  }

  /** The call is over and took `usd` (0: the provider answered with an error). */
  async settle(db: Firestore, held: NonNullable<Extract<Admitted, { ok: true }>['held']>, usd: number, now: number): Promise<void> {
    if (Math.abs(usd - held.usd) < 1e-9) return
    return new Promise((done, fail) => {
      this.lane(held.uid).fixes.push({ month: held.month, usd: usd - held.usd, done, fail })
      void this.run(db, held.uid, now)
    })
  }

  private lane(uid: string): Lane {
    let l = this.lanes.get(uid)
    if (!l) this.lanes.set(uid, (l = { waiting: [], fixes: [], busy: false }))
    return l
  }

  private async run(db: Firestore, uid: string, now: number): Promise<void> {
    const lane = this.lane(uid)
    if (lane.busy) return
    lane.busy = true
    try {
      while (lane.waiting.length || lane.fixes.length) {
        const waiting = lane.waiting.splice(0)
        const fixes = lane.fixes.splice(0)
        try {
          const month = decideMonthPath(uid, now)
          const answers = await db.runTransaction(async (tx) => {
            const paths = [...new Set([month, ...fixes.map((f) => f.month)])]
            const [lim, ...docs] = await Promise.all([tx.get(db.doc(limitsPath(uid))), ...paths.map((p) => tx.get(db.doc(p)))])
            const usd = new Map(paths.map((p, i) => [p, Number(docs[i]!.get('usd')) || 0]))
            for (const f of fixes) usd.set(f.month, Math.max(0, usd.get(f.month)! + f.usd))
            const limit = ownLimit((f) => lim.get(f), 'decideUsd')
            let added = false
            const out = waiting.map((w): Admitted => {
              if (limit === undefined) return { ok: true }
              if (usd.get(month)! + w.usd > limit) return { ok: false, limitUsd: limit, why: `your own monthly limit for decisions is ${money(limit)} and ${money(usd.get(month)!)} of it is used or set aside (UTC month); nothing was sent` }
              usd.set(month, usd.get(month)! + w.usd)
              added = true
              return { ok: true, held: { uid, month, usd: w.usd } }
            })
            for (const p of paths) if (fixes.some((f) => f.month === p) || (p === month && added)) tx.set(db.doc(p), { uid, usd: round(usd.get(p)!), updatedAt: Timestamp.fromMillis(now) }, { merge: true })
            return { out, limit }
          })
          if (waiting.length) answers.limit === undefined ? this.none.set(uid, now) : this.none.delete(uid)
          waiting.forEach((w, i) => w.done(answers.out[i]!))
          for (const f of fixes) f.done()
        } catch (e) {
          for (const w of waiting) w.fail(e)
          for (const f of fixes) f.fail(e)
        }
      }
    } finally {
      lane.busy = false
    }
  }
}

/** The person's own limit for decisions and what the month holds, or undefined when none is set. */
export async function decideOwn(db: Firestore, uid: string, now: number): Promise<{ limitUsd: number; usedUsd: number; leftUsd: number } | undefined> {
  if (!paidSelfOn()) return undefined
  const s = await db.doc(limitsPath(uid)).get()
  const limitUsd = ownLimit((f) => s.get(f), 'decideUsd')
  if (limitUsd === undefined) return undefined
  const usedUsd = Number((await db.doc(decideMonthPath(uid, now)).get()).get('usd')) || 0
  return { limitUsd, usedUsd, leftUsd: round(Math.max(0, limitUsd - usedUsd)) }
}

/** The start of the next UTC month: when a month's limit is fresh again. */
export const nextMonth = (now: number): string => {
  const d = new Date(now)
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString()
}

// ---------------------------------------------------------------- the settings

const SHARE = 'share a key with bloomwinnow in onebrowser'

/** Which of the person's accounts could pay for each kind now. Opens no key. */
export function paidAccounts(profile: Profile | undefined, secrets: Record<string, unknown> | undefined): PaidSettings['accounts'] {
  const voices = (Object.keys(SPEAK_LABEL) as SpeakProvider[]).filter((p) => !('why' in speakPayer(profile, secrets, p)))
  const names: Record<SpeakProvider, string> = { google: 'Google', deepinfra: 'DeepInfra', fal: 'fal', fish: 'Fish Audio' }
  const video = [
    defaultValue(secrets?.openrouter) ? 'OpenRouter' : '',
    defaultValue(secrets?.fal) || paygFor(profile?.payg, 'fal') ? 'fal' : '',
    (profile?.payg ?? []).filter(heygenOffered).length === 1 ? 'HeyGen' : '',
  ].filter(Boolean)
  const plan = (profile?.payg ?? []).some((e) => e.provider === 'opencode' && offered(e))
  return {
    speak: { ready: voices.map((p) => names[p]), add: `${SHARE}: Google, DeepInfra, fal or Fish Audio` },
    make: { ready: video, add: `connect OpenRouter above, or ${SHARE}: fal or HeyGen` },
    decide: { ready: plan ? ['OpenCode Go'] : [], add: 'share your OpenCode Go key with bloomwinnow in onebrowser' },
  }
}

const idsOf = (user: { get: Get }) => Object.keys((user.get('apiKeys') as object | undefined) ?? {}).filter((k) => /^[0-9a-f]{64}$/.test(k))

export async function readPaidSettings(db: Firestore, uid: string, now = Date.now()): Promise<PaidSettings> {
  const month = `${uid}_${monthOf(now)}`
  const open = (c: string) => ['queued', 'running'].map((s) => db.collection(c).where('uid', '==', uid).where('status', '==', s).get())
  const [user, lim, make, decide, secrets, profile, ...jobs] = await Promise.all([
    db.doc(`users/${uid}`).get(),
    db.doc(limitsPath(uid)).get(),
    db.doc(`makeMonths/${month}`).get(),
    db.doc(decideMonthPath(uid, now)).get(),
    db.doc(`users/${uid}/private/secrets`).get(),
    readProfile(db, uid, now).catch(() => undefined),
    ...open('makeJobs'),
    ...open('speakJobs'),
  ])
  const docs = await Promise.all(idsOf(user).map(async (id) => [id, await db.doc(`apiKeys/${id}`).get()] as const))
  const mine = docs.filter(([, d]) => d.exists && d.get('uid') === uid)
  // An operator's permission from before these limits runs under MAKE_MONTH_USD: that is the limit it shows.
  const before = mine.some(([, d]) => d.get('speak') === true || d.get('make') === true)
  return {
    limits: { makeUsd: ownLimit((f) => lim.get(f), 'makeUsd') ?? (before ? (makeMonthUsd() ?? null) : null), decideUsd: ownLimit((f) => lim.get(f), 'decideUsd') ?? null },
    month: {
      makeUsd: Number(make.get('usd')) || 0,
      makeHeldUsd: round(jobs.flatMap((q) => q.docs).reduce((n, d) => n + (Number(d.get('reservedUsd')) || 0), 0)),
      decideUsd: Number(decide.get('usd')) || 0,
    },
    keys: Object.fromEntries(mine.map(([id, d]) => [id, grantsOf((f) => d.get(f))])),
    accounts: paidAccounts(profile, secrets.data()),
  }
}

export async function setPaidLimit(db: Firestore, uid: string, name: unknown, usd: unknown): Promise<void> {
  if (name !== 'makeUsd' && name !== 'decideUsd') throw new HttpsError('invalid-argument', 'which limit?')
  const v = limitValue(usd, name)
  if (v === undefined) throw new HttpsError('invalid-argument', `a monthly limit is dollars from 0 to ${LIMIT_MAX[name]}, to the cent`)
  await db.doc(limitsPath(uid)).set({ [name]: v, updatedAt: FieldValue.serverTimestamp() }, { merge: true })
}

/** Off takes the operator's permission away too. On needs a limit above 0 first. */
export async function setPaidKey(db: Firestore, uid: string, id: unknown, kind: unknown, on: unknown): Promise<void> {
  if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id)) throw new HttpsError('invalid-argument', 'which key?')
  if (!PAID_KINDS.includes(kind as PaidKind) || typeof on !== 'boolean') throw new HttpsError('invalid-argument', `kind is ${PAID_KINDS.join(', ')} and on is true or false`)
  const k = kind as PaidKind
  const ref = db.doc(`apiKeys/${id}`)
  await db.runTransaction(async (tx) => {
    const [key, lim] = await Promise.all([tx.get(ref), tx.get(db.doc(limitsPath(uid)))])
    if (!key.exists || key.get('uid') !== uid) throw new HttpsError('not-found', 'no such key')
    if (on) {
      if (key.get(k) === true) return
      if (!((ownLimit((f) => lim.get(f), limitFor(k)) ?? 0) > 0)) throw new HttpsError('failed-precondition', 'set a monthly limit first')
    }
    tx.update(ref, { [`paidOn.${k}`]: on ? true : FieldValue.delete(), ...(on ? {} : { [k]: FieldValue.delete() }) })
  })
}

export const PAID_SELF_OFF = 'paid features are not switched on yet'

function requireAccount(auth: { uid: string; token: { firebase?: { sign_in_provider?: string } } } | undefined): string {
  if (!paidSelfOn()) throw new HttpsError('failed-precondition', PAID_SELF_OFF)
  if (!auth) throw new HttpsError('unauthenticated', 'sign in first')
  if (auth.token.firebase?.sign_in_provider === 'anonymous') throw new HttpsError('permission-denied', 'sign in with Google to use paid features')
  return auth.uid
}

/** With nothing: the settings. With `{ limit: { name, usd } }` or `{ key: { id, kind, on } }`: that one change, then the settings. */
export const paidSettings = onCall({ cors: true }, async (request) => {
  const uid = requireAccount(request.auth)
  await refuseBridge(request)
  const d = (request.data ?? {}) as { limit?: { name?: unknown; usd?: unknown }; key?: { id?: unknown; kind?: unknown; on?: unknown } }
  const db = getFirestore()
  if (d.limit) await setPaidLimit(db, uid, d.limit.name, d.limit.usd)
  if (d.key) await setPaidKey(db, uid, d.key.id, d.key.kind, d.key.on)
  return readPaidSettings(db, uid)
})
