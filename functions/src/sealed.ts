import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Timestamp, type Firestore } from 'firebase-admin/firestore'
import { PROFILE_MAX_AGE_MS, parseProfile, unusableWords, type PaygEntry, type Profile } from './payg.js'
import { anyNodePaired } from './bridgenodes.js'

/** The Functions secret holding the private half (declared with defineSecret in paidkey.ts, B3). */
export const SEAL_SECRET = 'SEAL_PRIVATE_KEY'

export interface SealPublic {
  kid: string
  /** X25519 public key, standard base64 (32 bytes). */
  publicKey: string
}

export const sealCurrentPath = (uid: string) => `users/${uid}/bridge/v1/seal/current`
export const sealedPath = (uid: string, accountId: string) => `users/${uid}/bridge/v1/sealed/${accountId}`
/**
 * The profile document. §16.1 names `bridge/v1/profile`, which in Firestore is a collection path
 * (as `status` was for the heartbeat), so the document is `profile/current`, beside `seal/current`.
 */
export const profilePath = (uid: string) => `users/${uid}/bridge/v1/profile/current`

const KID = /^[A-Za-z0-9._-]{1,64}$/

/** Bytes from base64 (standard or URL-safe), or undefined when it is not base64 of `len` bytes. */
function bytes(s: unknown, len?: number): Buffer | undefined {
  if (typeof s !== 'string' || !s || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(s)) return undefined
  const b = Buffer.from(s, 'base64')
  if (!b.length || (len !== undefined && b.length !== len)) return undefined
  return b
}

/** A { kid, publicKey } that is well formed, or undefined. */
export function parseSealPublic(o: unknown): SealPublic | undefined {
  const p = o as Partial<SealPublic> | null
  if (!p || typeof p !== 'object' || typeof p.kid !== 'string' || !KID.test(p.kid) || !bytes(p.publicKey, 32)) return undefined
  return { kid: p.kid, publicKey: p.publicKey! }
}

/** seal-public.json read from a path (tests), or undefined when absent or malformed. */
export function readSealPublicFile(path: string | URL): SealPublic | undefined {
  try {
    return parseSealPublic(JSON.parse(readFileSync(path, 'utf8')))
  } catch {
    return undefined
  }
}

let cached: { pub: SealPublic | undefined } | undefined
export function sealPublic(): SealPublic | undefined {
  cached ??= { pub: readSealPublicFile(new URL('../src/seal-public.json', import.meta.url)) }
  return cached.pub
}

export type PublishResult = 'published' | 'current' | 'no-key'

/** seal/current for one account: written when missing or different from `pub`; nothing while there is no key pair. */
export async function publishSeal(db: Firestore, uid: string, pub: SealPublic | null | undefined = sealPublic(), now = Date.now()): Promise<PublishResult> {
  if (!pub) return 'no-key'
  const ref = db.doc(sealCurrentPath(uid))
  const had = (await ref.get()).data() as Partial<SealPublic> | undefined
  if (had?.kid === pub.kid && had?.publicKey === pub.publicKey) return 'current'
  await ref.set({ kid: pub.kid, publicKey: pub.publicKey, publishedAt: Timestamp.fromMillis(now) })
  return 'published'
}

/** seal/current for every paired account (bridges/{bridgeUid}.ownerUid), as checkLongRuns runs it. */
export async function publishSeals(db: Firestore, pub: SealPublic | null | undefined = sealPublic(), now = Date.now()): Promise<{ published: number; current: number }> {
  const out = { published: 0, current: 0 }
  if (!pub) return out
  const pairs = await db.collection('bridges').get()
  const owners = new Set(pairs.docs.map((d) => d.get('ownerUid')).filter((x): x is string => typeof x === 'string' && !!x))
  for (const uid of owners) {
    const r = await publishSeal(db, uid, pub, now)
    if (r === 'published') out.published++
    else out.current++
  }
  return out
}

// ---------------------------------------------------------------- the profile (§16.1)

export { PROFILE_MAX_AGE_MS, parseProfile, type PaygEntry, type Profile, type SubscriptionEntry } from './payg.js'

/**
 * The account's profile, or undefined (none: free options only, §16.5) when the document is absent
 * or stale, or no bridge is paired to the account now (a profile left from an earlier pairing).
 */
export async function readProfile(db: Firestore, uid: string, now = Date.now(), maxAgeMs = PROFILE_MAX_AGE_MS): Promise<Profile | undefined> {
  const [pairing, prof] = await Promise.all([db.doc(`users/${uid}/private/bridge`).get(), db.doc(profilePath(uid)).get()])
  if (!pairing.exists || !anyNodePaired(pairing.data()) || !prof.exists) return undefined
  return parseProfile(prof.data(), now, maxAgeMs)
}

/** One pay-per-use entry of the profile by its account id. */
export const paygEntry = (p: Profile | undefined, accountId: string) => p?.payg.find((e) => e.id === accountId)

// ---------------------------------------------------------------- opening a sealed key (§16.2)

/** users/{uid}/bridge/v1/sealed/{accountId} as onebrowser writes it. */
export interface SealedDoc {
  kid?: unknown
  box?: unknown
  sealedAt?: unknown
  fingerprint?: unknown
}

export type Opened = { ok: true; key: string } | { ok: false; why: string }

/** First 8 hex characters of the SHA-256 of a key (the profile's fingerprint). */
export const fingerprintOf = (key: string) => createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 8)

type Sodium = typeof import('libsodium-wrappers').default
let sodiumP: Promise<Sodium> | undefined
/** libsodium, loaded on first use (no cost at a cold start of any other function). */
async function sodium(): Promise<Sodium> {
  sodiumP ??= import('libsodium-wrappers').then(async (m) => {
    await m.default.ready
    return m.default
  })
  return sodiumP
}

/**
 * Open a sealed key for one paid call. Returns the plain key, or why not, in words that never hold
 * any part of a key. Checks, in order:
 *   - the profile entry is this account's, `shared` and `usable`;
 *   - the sealed copy is there and was sealed to the current kid;
 *   - the secret is the private half of the published public key;
 *   - the box opens;
 *   - the `accountId` and `provider` inside equal the document id and the profile entry's;
 *   - the opened key's fingerprint equals the profile's.
 */
export async function openSealed(
  doc: SealedDoc | undefined,
  o: { uid: string; accountId: string; profileEntry: PaygEntry | undefined; secret: string | undefined; current?: SealPublic | undefined },
): Promise<Opened> {
  const current = 'current' in o ? o.current : sealPublic()
  const e = o.profileEntry
  const no = (why: string): Opened => ({ ok: false, why })
  if (!e || e.id !== o.accountId) return no(`the shared key for this call is not in this account's onebrowser profile`)
  const which = `the ${e.provider} key shared from onebrowser`
  if (!e.shared) return no(`${which} is not shared with bloomwinnow`)
  if (!e.usable) return no(`${which} is not usable now (${unusableWords(e)})`)
  if (!current) return no('bloomwinnow has no seal key yet (seal-public.json is absent)')
  if (!doc) return no(`no sealed copy of ${which} has arrived yet`)
  if (doc.kid !== current.kid) return no(`${which} was sealed to another seal key (${typeof doc.kid === 'string' && KID.test(doc.kid) ? doc.kid : 'none'}; current ${current.kid}); onebrowser reseals at its next heartbeat`)
  const sk = bytes(o.secret, 32)
  if (!sk) return no(`the ${SEAL_SECRET} secret is missing or malformed`)
  const s = await sodium()
  const pk = Buffer.from(current.publicKey, 'base64')
  let plain: Uint8Array | undefined
  try {
    if (!Buffer.from(s.crypto_scalarmult_base(sk)).equals(pk)) return no(`the ${SEAL_SECRET} secret is not the private half of seal-public.json (${current.kid})`)
    const box = bytes(doc.box)
    if (!box) return no(`the sealed copy of ${which} has no box`)
    try {
      plain = s.crypto_box_seal_open(box, pk, sk)
    } catch {
      return no(`the sealed copy of ${which} does not open with seal key ${current.kid}`)
    }
    let inner: Record<string, unknown> | undefined
    try {
      inner = JSON.parse(Buffer.from(plain).toString('utf8')) as Record<string, unknown>
    } catch {
      // The parser's own message can quote the text: never passed on.
      return no(`the sealed copy of ${which} is not the agreed JSON`)
    }
    if (!inner || typeof inner !== 'object' || typeof inner.key !== 'string' || !inner.key) return no(`the sealed copy of ${which} holds no key`)
    if (inner.accountId !== o.accountId) return no(`the sealed copy of ${which} was sealed for another account; not used`)
    if (inner.provider !== e.provider) return no(`the sealed copy of ${which} names another provider than the profile (${e.provider}); not used`)
    if (fingerprintOf(inner.key) !== e.fingerprint.toLowerCase()) return no(`the sealed key of ${which} is not the one the profile lists (fingerprint differs); not used`)
    return { ok: true, key: inner.key }
  } finally {
    s.memzero(sk)
    if (plain) s.memzero(plain)
  }
}
