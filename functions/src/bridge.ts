import { randomInt } from 'node:crypto'
import { Timestamp, getFirestore, type Firestore, type Transaction } from 'firebase-admin/firestore'
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https'
import { logger } from 'firebase-functions'
import { expireNodeRequests, expireOwnerRequests } from './bridgeseats.js'
import { DEFAULT_NODE, MAX_NODES, NODE_NAME, nodesOf, pairingDoc, type NodePair } from './bridgenodes.js'
import { publishSeal } from './sealed.js'

/** What pairing does to Firebase Auth accounts (the Admin SDK by default; tests fake it). */
export interface BridgeAccounts {
  /**
   * Mark the bridge account: claims bridge: true and bridgeOf: <ownerUid> (§14.7: storage.rules let
   * it create files only in that owner's inbox), and a linked sign-in method so it is not anonymous.
   */
  mark(bridgeUid: string, ownerUid: string): Promise<void>
  /** Remove a bridge account (unpaired, or replaced by another bridge). */
  remove(bridgeUid: string): Promise<void>
}

/** §14.7 a bridge account's custom claims: what it is, and whose inbox it may write. */
export const bridgeClaims = (ownerUid: string) => ({ bridge: true, bridgeOf: ownerUid })

/** The placeholder sign-in method linked to a bridge account (inert: no Google id looks like it). */
export const bridgeProviderUid = (bridgeUid: string) => `bloomwinnow-bridge-${bridgeUid}`

/** The Admin SDK's accounts (the default app's Auth, or `auth` when given: local scripts). */
export async function adminAccounts(given?: import('firebase-admin/auth').Auth): Promise<BridgeAccounts> {
  const { getAuth } = await import('firebase-admin/auth')
  const auth = given ?? getAuth()
  return {
    mark: async (uid, ownerUid) => {
      await auth.setCustomUserClaims(uid, bridgeClaims(ownerUid))
      const u = await auth.getUser(uid)
      if (!u.providerData.some((p) => p.providerId === 'google.com'))
        await auth.updateUser(uid, { providerToLink: { providerId: 'google.com', uid: bridgeProviderUid(uid), displayName: 'bloomwinnow bridge' } })
    },
    remove: async (uid) => {
      await auth.deleteUser(uid).catch((e: { code?: string }) => {
        if (e?.code !== 'auth/user-not-found') throw e
      })
    },
  }
}

/**
 * Every callable but bridgeHello calls this: a bridge account answers seat requests and can do
 * nothing else (no turns, no keys, no pairing as an owner). The claim reaches the daemon's
 * token at its next refresh; until then an anonymous caller is checked against bridges/{uid}.
 */
export async function refuseBridge(request: Pick<CallableRequest, 'auth'>, db?: Firestore): Promise<void> {
  const token = request.auth?.token as { bridge?: boolean; firebase?: { sign_in_provider?: string } } | undefined
  const refuse = () => {
    throw new HttpsError('permission-denied', 'this account is a bridge: it answers seat requests and can do nothing else')
  }
  if (token?.bridge === true) refuse()
  if (request.auth?.uid && token?.firebase?.sign_in_provider === 'anonymous' && (await (db ?? getFirestore()).doc(`bridges/${request.auth.uid}`).get()).exists) refuse()
}

/** A code lives this long. */
export const CODE_TTL_MS = 10 * 60_000
/** Unambiguous characters (no 0/O, 1/I/L). */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

export function newCode(rand: (n: number) => number = randomInt): string {
  let s = ''
  for (let i = 0; i < 8; i++) s += ALPHABET[rand(ALPHABET.length)]
  return `${s.slice(0, 4)}-${s.slice(4)}`
}

export function normalizeCode(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const s = raw.toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (s.length !== 8 || [...s].some((c) => !ALPHABET.includes(c))) return undefined
  return `${s.slice(0, 4)}-${s.slice(4)}`
}

/** The signed-in account's own address, as the sign-in proved it; never what a caller sent. Never logged. */
export const emailOf = (token: { email?: unknown; email_verified?: unknown } | undefined): string | undefined =>
  token?.email_verified === true && typeof token.email === 'string' && token.email.length > 0 && token.email.length <= 320 ? token.email : undefined

const isAnonymous = (token: { firebase?: { sign_in_provider?: string } } | undefined) => token?.firebase?.sign_in_provider === 'anonymous'

export async function hello(db: Firestore, bridgeUid: string, now = Date.now(), node: string = DEFAULT_NODE): Promise<{ code: string; expiresAt: number; node: string }> {
  if (!NODE_NAME.test(node)) throw new HttpsError('invalid-argument', 'a node name is 1 to 24 of a-z, 0-9 and a dash')
  const prev = await db.collection('bridgeCodes').where('bridgeUid', '==', bridgeUid).get()
  for (const d of prev.docs) await d.ref.delete()
  for (let tries = 0; tries < 5; tries++) {
    const code = newCode()
    const ref = db.doc(`bridgeCodes/${code}`)
    const made = await db
      .runTransaction(async (tx) => {
        if ((await tx.get(ref)).exists) return false
        tx.set(ref, { bridgeUid, node, createdAt: Timestamp.fromMillis(now), expiresAt: Timestamp.fromMillis(now + CODE_TTL_MS) })
        return true
      })
    if (made) return { code, expiresAt: now + CODE_TTL_MS, node }
  }
  throw new HttpsError('resource-exhausted', 'could not make a pairing code; try again')
}

const earlier = (a: Timestamp, b: Timestamp) => a.toMillis() < b.toMillis()
/** The pairing document for these nodes (see bridgenodes.ts). */
const docOf = (nodes: Record<string, NodePair<Timestamp>>) => pairingDoc(nodes, earlier)
function flagOf(nodes: Record<string, NodePair<Timestamp>>): { pairedAt?: Timestamp; nodes: Record<string, { pairedAt?: Timestamp }> } | null {
  const names = Object.keys(nodes)
  if (!names.length) return null
  const d = docOf(nodes)
  return { ...(d.pairedAt ? { pairedAt: d.pairedAt as Timestamp } : {}), nodes: Object.fromEntries(names.map((n) => [n, nodes[n]!.pairedAt ? { pairedAt: nodes[n]!.pairedAt } : {}])) }
}
/** Replace the profile's `bridge` field whole (a merge would keep a removed node's entry). */
const setFlag = (tx: Transaction, db: Firestore, uid: string, nodes: Record<string, NodePair<Timestamp>>) =>
  tx.set(db.doc(`users/${uid}`), { bridge: flagOf(nodes) }, { mergeFields: ['bridge'] })

export async function pair(db: Firestore, ownerUid: string, rawCode: unknown, now = Date.now(), accounts?: BridgeAccounts, ownerEmail?: string): Promise<{ bridgeUid: string; node: string }> {
  const code = normalizeCode(rawCode)
  if (!code) throw new HttpsError('invalid-argument', 'that is not a pairing code (8 letters and digits, as the bridge shows it)')
  const cref = db.doc(`bridgeCodes/${code}`)
  const released: { bridges: string[] } = { bridges: [] }
  const done = await db.runTransaction(async (tx) => {
    released.bridges = []
    const c = await tx.get(cref)
    if (!c.exists) throw new HttpsError('not-found', 'no such pairing code; ask the bridge for a new one')
    const bridgeUid = c.get('bridgeUid') as string
    const named = c.get('node')
    const node = typeof named === 'string' && NODE_NAME.test(named) ? named : DEFAULT_NODE
    if ((c.get('expiresAt') as Timestamp).toMillis() < now) {
      tx.delete(cref)
      throw new HttpsError('deadline-exceeded', 'that pairing code has expired; ask the bridge for a new one')
    }
    if (bridgeUid === ownerUid) throw new HttpsError('invalid-argument', 'a bridge cannot pair with itself')
    const mine = db.doc(`users/${ownerUid}/private/bridge`)
    const bref = db.doc(`bridges/${bridgeUid}`)
    const [old, other] = await Promise.all([tx.get(mine), tx.get(bref)])
    // A bridge uid has one owner: another owner's entry for it is released (their other machines stay).
    const oldOwner = other.get('ownerUid') as string | undefined
    const theirs = oldOwner && oldOwner !== ownerUid ? await tx.get(db.doc(`users/${oldOwner}/private/bridge`)) : undefined
    const nodes = nodesOf<Timestamp>(old.data())
    // The same node: an earlier identity is replaced (its documents and account go). The same uid under another node moves.
    const had = nodes[node]
    if (had && had.uid !== bridgeUid) {
      tx.delete(db.doc(`bridges/${had.uid}`))
      released.bridges.push(had.uid)
    }
    for (const [n, p] of Object.entries(nodes)) if (n !== node && p.uid === bridgeUid) delete nodes[n]
    if (!had && Object.keys(nodes).length >= MAX_NODES)
      throw new HttpsError('failed-precondition', `${MAX_NODES} bridges are paired already, the most there can be; unpair one first (or pair this one under the name of a bridge to replace)`)
    if (oldOwner && oldOwner !== ownerUid) {
      const rest = nodesOf<Timestamp>(theirs?.data())
      for (const [n, p] of Object.entries(rest)) if (p.uid === bridgeUid) delete rest[n]
      if (Object.keys(rest).length) tx.set(db.doc(`users/${oldOwner}/private/bridge`), docOf(rest))
      else tx.delete(db.doc(`users/${oldOwner}/private/bridge`))
      setFlag(tx, db, oldOwner, rest)
    }
    const at = Timestamp.fromMillis(now)
    nodes[node] = { uid: bridgeUid, pairedAt: at }
    tx.set(mine, docOf(nodes))
    tx.set(bref, { ownerUid, node, pairedAt: at, ...(ownerEmail ? { ownerEmail } : {}) })
    setFlag(tx, db, ownerUid, nodes)
    tx.delete(cref)
    return { bridgeUid, node }
  })
  // The account side: the new bridge made permanent and marked; an identity it replaced removed.
  const acc = accounts ?? (await adminAccounts())
  try {
    await acc.mark(done.bridgeUid, ownerUid)
  } catch (e) {
    // Only this machine's pairing is undone (the others stay); the identity it replaced is already cut off, so it goes too.
    await unpair(db, ownerUid, { mark: async () => {}, remove: async () => {} }, done.node).catch(() => {})
    for (const u of released.bridges) await acc.remove(u).catch(() => {})
    throw new HttpsError('internal', `could not make the bridge account permanent: ${(e as Error).message}; nothing was paired`)
  }
  for (const u of released.bridges) await acc.remove(u).catch(() => {})
  return done
}

/**
 * Unpair: with `node`, that machine only (its entry, its bridges document and its account, and the requests it had
 * taken); with none, every machine (§14.12). Another machine's account is never touched.
 */
export async function unpair(db: Firestore, ownerUid: string, accounts?: BridgeAccounts, node?: string): Promise<{ unpaired: boolean }> {
  if (node !== undefined && !NODE_NAME.test(node)) throw new HttpsError('invalid-argument', 'a node name is 1 to 24 of a-z, 0-9 and a dash')
  const mine = db.doc(`users/${ownerUid}/private/bridge`)
  const out = await db.runTransaction(async (tx) => {
    const p = await tx.get(mine)
    const nodes = nodesOf<Timestamp>(p.data())
    const names = node === undefined ? Object.keys(nodes) : node in nodes ? [node] : []
    if (!names.length) return { unpaired: false as const, uids: [] as string[], rest: 0 }
    const uids = names.map((n) => nodes[n]!.uid)
    const brefs = uids.map((u) => db.doc(`bridges/${u}`))
    const bs = await Promise.all(brefs.map((r) => tx.get(r))) // every read before the first write
    for (const n of names) delete nodes[n]
    const rest = Object.keys(nodes).length
    if (rest) tx.set(mine, docOf(nodes))
    else tx.delete(mine)
    brefs.forEach((r, i) => {
      if (bs[i]!.get('ownerUid') === ownerUid) tx.delete(r)
    })
    setFlag(tx, db, ownerUid, nodes)
    return { unpaired: true as const, uids, rest }
  })
  // The bridge account goes with the pairing: it was made permanent only to stay paired; a
  // daemon that pairs again starts from a new anonymous sign-in and bridgeHello.
  if (out.unpaired) {
    const acc = accounts ?? (await adminAccounts())
    for (const u of out.uids) await acc.remove(u)
    // Its requests can no longer be answered: they close now (their seats fail and turns go on),
    // not after the 90 s check (§14.8) or their ten minutes. One machine: only what it had taken.
    if (node !== undefined && out.rest) await expireNodeRequests(db, ownerUid, node, `the bridge ${node} was unpaired`).catch(() => 0)
    else await expireOwnerRequests(db, ownerUid, 'the bridge was unpaired').catch(() => 0)
  }
  return { unpaired: out.unpaired }
}

export const bridgeHello = onCall({ cors: true }, async (request) => {
  const uid = request.auth?.uid
  if (!uid) throw new HttpsError('unauthenticated', 'sign in first (the bridge signs in anonymously)')
  const node = (request.data as { node?: unknown } | undefined)?.node
  if (node !== undefined && (typeof node !== 'string' || !NODE_NAME.test(node))) throw new HttpsError('invalid-argument', 'node: 1 to 24 of a-z, 0-9 and a dash')
  return hello(getFirestore(), uid, Date.now(), node)
})

export const pairBridge = onCall({ cors: true }, async (request) => {
  const uid = request.auth?.uid
  if (!uid) throw new HttpsError('unauthenticated', 'sign in first')
  await refuseBridge(request)
  if (isAnonymous(request.auth?.token as never)) throw new HttpsError('permission-denied', 'sign in with Google to pair a bridge')
  const db = getFirestore()
  const out = await pair(db, uid, (request.data as { code?: unknown } | undefined)?.code, undefined, undefined, emailOf(request.auth?.token))
  // §16.2 the seal key for onebrowser to seal shared keys to (nothing while there is no key pair).
  // A failure here does not undo the pairing: checkLongRuns publishes it within five minutes.
  await publishSeal(db, uid).catch((e) => logger.warn('seal/current not published at pairing', { uid, error: (e as Error).message }))
  return out
})

export const unpairBridge = onCall({ cors: true }, async (request) => {
  const uid = request.auth?.uid
  if (!uid) throw new HttpsError('unauthenticated', 'sign in first')
  await refuseBridge(request)
  const node = (request.data as { node?: unknown } | undefined)?.node
  if (node !== undefined && (typeof node !== 'string' || !NODE_NAME.test(node))) throw new HttpsError('invalid-argument', 'node: 1 to 24 of a-z, 0-9 and a dash')
  return unpair(getFirestore(), uid, undefined, node)
})
