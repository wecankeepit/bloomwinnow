import { initializeApp } from 'firebase-admin/app'
import { FieldPath, FieldValue, getFirestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { providerModelsFor } from './provider-store.js'
import { sealSecretOpt } from './paidkey.js'
import { providerForKind } from './providers.js'
import { addKey, heldView, last4, removeKey, setDefault, type KeyRing } from './keyring.js'
import { SUBSCRIPTION_KINDS, parsePaste, type SubscriptionKind } from './paste.js'
import { McpSession, allowedRedirect, exchangeComputerCode, registerClient } from './pplxcomputer.js'
import { SECRET_KINDS as KINDS, exchangeOpenRouterCode, findSecret, verifySecret, type SecretKind } from './secrets.js'

initializeApp()
const db = getFirestore()

/** Verify a pasted value against its vendor (secrets.ts), as an HttpsError on failure. */
async function verify(kind: SecretKind, value: string): Promise<{ hint: string }> {
  const r = await verifySecret(findSecret(kind)!, value)
  if (!r.ok) throw new HttpsError(r.unimplemented ? 'unimplemented' : 'invalid-argument', r.message)
  return { hint: r.hint }
}

function requireAccount(auth: { uid: string; token: { bridge?: unknown; firebase?: { sign_in_provider?: string } } } | undefined) {
  if (!auth) throw new HttpsError('unauthenticated', 'sign in first')
  // §14.1: a bridge account answers seat requests and nothing else (an unmarked one is still anonymous, refused below).
  if (auth.token.bridge === true) throw new HttpsError('permission-denied', 'this account is a bridge: it answers seat requests and can do nothing else')
  if (auth.token.firebase?.sign_in_provider === 'anonymous')
    throw new HttpsError('permission-denied', 'sign in with Google to add keys')
  return auth.uid
}

const label = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 80) : '')

export const storeSecret = onCall({ cors: true }, async (request) => {
  const uid = requireAccount(request.auth)
  const { kind, value, label: l, makeDefault } = (request.data ?? {}) as { kind?: SecretKind; value?: string; label?: unknown; makeDefault?: unknown }
  if (!kind || !KINDS.includes(kind)) throw new HttpsError('invalid-argument', 'unknown secret kind')
  const v = String(value ?? '').trim()
  if (!v) throw new HttpsError('invalid-argument', 'empty secret')

  const { hint } = await verify(kind, v)
  await keep(uid, kind, v, hint, label(l), { makeDefault: makeDefault === true })
  return { ok: true, hint }
})

/**
 * Rewrite one kind's ring in a transaction: the values where only Functions read them, the
 * client view (labels, hints, which is default) in users/{uid}.held. Whole fields are
 * replaced, so a removed key does not survive a merge.
 */
async function updateRing(uid: string, kind: SecretKind, f: (raw: unknown) => KeyRing | undefined): Promise<KeyRing | undefined> {
  const priv = db.doc(`users/${uid}/private/secrets`)
  const pub = db.doc(`users/${uid}`)
  return db.runTransaction(async (tx) => {
    const ring = f((await tx.get(priv)).get(new FieldPath(kind)))
    tx.set(priv, { [kind]: ring ?? FieldValue.delete() }, { mergeFields: [new FieldPath(kind)] })
    tx.set(pub, { held: { [kind]: ring ? heldView(ring) : FieldValue.delete() }, updatedAt: FieldValue.serverTimestamp() }, { mergeFields: [new FieldPath('held', kind), 'updatedAt'] })
    return ring
  })
}

/**
 * Store a verified secret. API keys join the kind's ring (the first one is the default);
 * `replace` (OAuth sign-ins, one per account) makes it the only key of its kind.
 */
async function keep(uid: string, kind: SecretKind, value: string, hint: string, keyLabel = '', o: { replace?: boolean; makeDefault?: boolean } = {}) {
  const k = { label: keyLabel, value, hint, verifiedAt: new Date().toISOString() }
  await updateRing(uid, kind, (raw) => addKey(o.replace ? undefined : raw, k, { makeDefault: o.makeDefault ?? false }).ring)
}

/** Make one stored key the kind's default (the one the pipeline uses). */
export const setDefaultSecret = onCall({ cors: true }, async (request) => {
  const uid = requireAccount(request.auth)
  const { kind, id } = (request.data ?? {}) as { kind?: SecretKind; id?: unknown }
  if (!kind || !KINDS.includes(kind)) throw new HttpsError('invalid-argument', 'unknown secret kind')
  if (typeof id !== 'string') throw new HttpsError('invalid-argument', 'missing key id')
  await updateRing(uid, kind, (raw) => setDefault(raw, id))
  return { ok: true }
})

/** At most this much pasted text, and this many keys, per paste. */
const PASTE_MAX_CHARS = 20_000
const PASTE_MAX_KEYS = 60

export interface PasteLine {
  line: number
  /** The label as written, never the key. */
  label: string
  kind?: SecretKind
  status: 'stored' | 'failed' | 'unrecognized'
  reason?: string
  /** The key's last four characters, for telling keys apart. */
  last4?: string
}

/**
 * Paste-all: parse a free-form block of labels and keys (paste.ts) server-side, so keys never
 * sit in client logs; verify each key, store the ones that pass in their kind's ring, set
 * the SUBSCRIPTIONS flags, and report per key: stored, failed (why) or unrecognized. The
 * report carries labels and last-4 hints only.
 */
export const pasteSecrets = onCall({ cors: true, timeoutSeconds: 120 }, async (request) => {
  const uid = requireAccount(request.auth)
  const text = String((request.data ?? {}).text ?? '')
  if (!text.trim()) throw new HttpsError('invalid-argument', 'nothing pasted')
  if (text.length > PASTE_MAX_CHARS) throw new HttpsError('invalid-argument', `paste at most ${PASTE_MAX_CHARS.toLocaleString('en-US')} characters`)
  const parsed = parsePaste(text)
  if (parsed.keys.length > PASTE_MAX_KEYS) throw new HttpsError('invalid-argument', `paste at most ${PASTE_MAX_KEYS} keys at a time`)

  const report: PasteLine[] = []
  const checks = await Promise.all(
    parsed.keys.map(async (k) => {
      const def = k.kind ? findSecret(k.kind) : undefined
      if (!def) return { k, ok: false as const, reason: 'no known service for this label or key' }
      const r = await verifySecret(def, k.value)
      return r.ok ? { k, ok: true as const, hint: r.hint } : { k, ok: false as const, reason: r.message }
    }),
  )
  // Stored one at a time: keys of the same kind join one ring in order.
  for (const c of checks) {
    const base = { line: c.k.line, label: c.k.written, ...(c.k.kind ? { kind: c.k.kind } : {}), last4: last4(c.k.value) }
    if (!c.ok) {
      report.push({ ...base, status: c.k.kind ? 'failed' : 'unrecognized', reason: c.reason })
      continue
    }
    await keep(uid, c.k.kind!, c.k.value, c.hint, c.k.label)
    report.push({ ...base, status: 'stored' })
  }
  for (const u of parsed.unrecognized) report.push({ line: u.line, label: u.text, status: 'unrecognized' })
  const subs = Object.keys(parsed.subscriptions) as SubscriptionKind[]
  if (subs.length) await db.doc(`users/${uid}`).set({ subscriptions: Object.fromEntries(subs.map((k) => [k, true])), updatedAt: FieldValue.serverTimestamp() }, { merge: true })
  return { report: report.sort((a, b) => a.line - b.line), subscriptions: subs }
})

/**
 * Subscription flags (users/{uid}.subscriptions): which consumer plans the account holds,
 * for the bloomwinnow bridge (coming). No secrets; nothing reads them yet. Replaced whole.
 */
export const setSubscriptions = onCall({ cors: true }, async (request) => {
  const uid = requireAccount(request.auth)
  const raw = ((request.data ?? {}) as { subscriptions?: Record<string, unknown> }).subscriptions ?? {}
  const flags = Object.fromEntries(SUBSCRIPTION_KINDS.filter((k) => raw[k] === true).map((k) => [k, true]))
  await db.doc(`users/${uid}`).set({ subscriptions: flags, updatedAt: FieldValue.serverTimestamp() }, { mergeFields: ['subscriptions', 'updatedAt'] })
  return { ok: true, subscriptions: Object.keys(flags) }
})

/**
 * "Connect OpenRouter" (OAuth PKCE): the browser sent the user to openrouter.ai/auth with a
 * code challenge and came back with a code; this trades code and verifier for a key
 * server-side, verifies it like a pasted one and stores it the same way. The key never
 * reaches the browser.
 */
export const connectOpenRouter = onCall({ cors: true }, async (request) => {
  const uid = requireAccount(request.auth)
  const { code, codeVerifier } = (request.data ?? {}) as { code?: unknown; codeVerifier?: unknown }
  if (typeof code !== 'string' || !code || code.length > 512) throw new HttpsError('invalid-argument', 'missing connect code')
  // RFC 7636: a verifier is 43 to 128 unreserved characters.
  if (typeof codeVerifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(codeVerifier)) throw new HttpsError('invalid-argument', 'bad code verifier')
  const x = await exchangeOpenRouterCode(code, codeVerifier)
  if (!x.ok) throw new HttpsError('failed-precondition', x.message)
  const { hint } = await verify('openrouter', x.key)
  await keep(uid, 'openrouter', x.key, hint, 'connected')
  return { ok: true, hint }
})

/** Remove one key (`id`), or every key of the kind when no id is given. */
export const removeSecret = onCall({ cors: true }, async (request) => {
  const uid = requireAccount(request.auth)
  const { kind, id } = (request.data ?? {}) as { kind?: SecretKind; id?: unknown }
  if (!kind || !KINDS.includes(kind)) throw new HttpsError('invalid-argument', 'unknown secret kind')
  await updateRing(uid, kind, (raw) => (typeof id === 'string' ? removeKey(raw, id) : undefined))
  return { ok: true }
})

/**
 * "Connect Perplexity" (Perplexity Computer MCP OAuth, pplxcomputer.ts), step 1: register a
 * public client for this redirect (open dynamic client registration) and return its id for
 * the browser's authorize URL. Registered per connect, so no shared client record is kept.
 */
export const perplexityConnectStart = onCall({ cors: true }, async (request) => {
  requireAccount(request.auth)
  const { redirectUri } = (request.data ?? {}) as { redirectUri?: unknown }
  if (!allowedRedirect(redirectUri)) throw new HttpsError('invalid-argument', 'redirect not allowed')
  const r = await registerClient(redirectUri)
  if (!r.ok) throw new HttpsError('unavailable', r.message)
  return { clientId: r.value }
})

/**
 * Step 2: trade the code and PKCE verifier for tokens server-side, check them with an MCP
 * initialize, and store them as the perplexity-computer secret (token JSON). The tokens
 * never reach the browser.
 */
export const connectPerplexity = onCall({ cors: true }, async (request) => {
  const uid = requireAccount(request.auth)
  const { code, codeVerifier, clientId, redirectUri } = (request.data ?? {}) as Record<string, unknown>
  if (typeof code !== 'string' || !code || code.length > 2048) throw new HttpsError('invalid-argument', 'missing connect code')
  if (typeof codeVerifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(codeVerifier)) throw new HttpsError('invalid-argument', 'bad code verifier')
  if (typeof clientId !== 'string' || !clientId || clientId.length > 512) throw new HttpsError('invalid-argument', 'missing client id')
  if (!allowedRedirect(redirectUri)) throw new HttpsError('invalid-argument', 'redirect not allowed')
  const x = await exchangeComputerCode({ code, codeVerifier, clientId, redirectUri })
  if (!x.ok) throw new HttpsError('failed-precondition', x.message)
  const init = await new McpSession(x.value.access_token, fetch, AbortSignal.timeout(15_000)).initialize()
  if (init.error) throw new HttpsError('failed-precondition', `Perplexity Computer did not accept the sign-in (${init.error.slice(0, 200)})`)
  await keep(uid, 'perplexity-computer', JSON.stringify(x.value), 'connected', 'Perplexity account', { replace: true })
  return { ok: true, hint: 'connected' }
})

/**
 * providerModels({kind}) (run contract §12.2): a provider's chat models, listed with the
 * caller's own default key (scoping §12.1: only this account's key), matched to catalog
 * entries for AA rank and vendor, non-chat models dropped. Cached per user for 24 h in
 * users/{uid}/private/models; `refresh: true` skips the cache.
 */
// §16 B2: SEAL_PRIVATE_KEY only while PAYMENTS_PROFILE is on (a provider held only through the profile lists with its sealed key).
export const providerModels = onCall({ cors: true, ...sealSecretOpt() }, async (request) => {
  const uid = requireAccount(request.auth)
  const { kind, refresh } = (request.data ?? {}) as { kind?: unknown; refresh?: unknown }
  const p = providerForKind(typeof kind === 'string' ? kind : undefined)
  if (!p || p.media) throw new HttpsError('invalid-argument', 'no text provider for that key')
  // The body is shared with the HTTP API's seat fill (provider-store.ts).
  return providerModelsFor(db, uid, p, refresh === true)
})

export { refreshCatalog } from './catalog.js'
export { sweepMedia } from './mediasweep.js'
export { bridgeHello, pairBridge, unpairBridge } from './bridge.js'
export { onBridgeRequest } from './bridge-trigger.js'
export { checkLongRuns } from './long-checks.js'
export { cancelTurn, runTurn, runTurnLeg, runTurnPipeline } from './run.js'
export { createApiKey, revokeApiKey, setApiKeyActing, setApiKeyLimit } from './apikeys.js'
export { api } from './api.js'
export { wakeRunner } from './runnerwake.js'
export { runVideoAsk, runVideoStage } from './videojob.js'
