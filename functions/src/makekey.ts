/**
 * §15.25 makers: which key pays for a make, and nothing else. Never guessed, never another payer's:
 *
 *   openrouter  the account's OWN stored OpenRouter key, as its media seats resolve it (the default of its key ring). Never bloomwinnow's own key, which serves ":free" models only.
 *   fal         the ONE fal key onebrowser shares, opened from its sealed copy for this one call, else the account's OWN stored fal key (paidkey.ts paidKeyForCall).
 *   heygen      ONE payments-profile entry of provider `other:HeyGen`, kind `media`, shared and reading `usable: true`, opened from its sealed copy for this one call. Exactly one such
 *               entry pays; with several, only the one MAKE_HEYGEN_ENTRY names, and with none named the make is refused.
 *
 * Where a provider has no key the words say so; nothing stands in. The plain key is returned for one call and held by nothing.
 */
import type { Firestore } from 'firebase-admin/firestore'
import { defaultValue } from './keyring.js'
import { MAKE_HEYGEN_ENTRY } from './makeprices.js'
import { PAYMENTS_PROFILE, capRefusal, keyMissing, type OwnSpend, type PaygEntry, type Profile } from './payg.js'
import { paidKeyForCall, readOwnSpend } from './paidkey.js'
import { openSealed, readProfile, sealedPath, type SealPublic, type SealedDoc } from './sealed.js'
import { findSecret } from './secrets.js'

export const HEYGEN_PROVIDER = 'other:HeyGen'
/** onebrowser names it `heygen` when picked from its own list, `other:HeyGen` when typed by hand. */
const isHeygen = (provider: string) => /^(other:\s*)?hey[\s-]?gen$/i.test(provider)

export type MakeKey =
  | { ok: true; key: string; via: 'stored' }
  | { ok: true; key: string; via: 'sealed'; accountId: string; provider: string }
  | { ok: false; why: string }

export interface MakeKeyDeps {
  db: Firestore
  readSecrets: (uid: string) => Promise<Record<string, unknown> | undefined>
  /** The private half of the seal key; called only when a box is to be opened. */
  secret: () => string | undefined
  now: () => number
  /** Tests: the profile already read (null: none); absent reads it. */
  profile?: Profile | null
  /** Tests: the published public half. */
  current?: SealPublic
  /** Tests: bloomwinnow's own spend through an entry. */
  own?: (uid: string, entry: PaygEntry) => Promise<OwnSpend | undefined>
}

const FAL_LABEL = findSecret('fal')?.label ?? 'fal.ai key'

/** A HeyGen key onebrowser shares for this: kind media (a key for a different use is not this one), shared, and usable by onebrowser's own check. */
export const heygenOffered = (e: Pick<PaygEntry, 'provider' | 'kind' | 'shared' | 'usable'>): boolean => isHeygen(e.provider) && e.kind === 'media' && e.shared === true && e.usable === true

/**
 * `purpose` 'start' is a new make: the entry's own spend cap (set in onebrowser) is held to it. 'look' is for a video already started and paid for (its checks, its fetch, a cancel): the cap is NOT
 * applied, because a cap that this very video reached must never stop us fetching what was paid for. Every other test (shared, usable, kind, one entry) holds for both.
 * `via`: how the video being looked at was paid. fal shows a job only to the account that started it, so a job on the stored key is looked at with that key, and one on the sealed key with that.
 */
export async function resolveMakeKey(d: MakeKeyDeps, uid: string, provider: 'openrouter' | 'fal' | 'heygen', estimateUsd?: number, purpose: 'start' | 'look' = 'start', via?: 'stored' | 'sealed'): Promise<MakeKey> {
  try {
    if (provider === 'openrouter') {
      const key = defaultValue((await d.readSecrets(uid))?.openrouter)
      return key ? { ok: true, key, via: 'stored' } : { ok: false, why: `${keyMissing('openrouter', 'OpenRouter key')}: a make is paid with your own key, never with bloomwinnow's` }
    }
    if (provider === 'fal') {
      const stored = defaultValue((await d.readSecrets(uid))?.fal)
      if (stored && (via === 'stored' || !PAYMENTS_PROFILE)) return { ok: true, key: stored, via: 'stored' }
      const deps = { db: d.db, secret: d.secret, now: d.now(), ...('profile' in d ? { profile: d.profile } : {}), ...('current' in d ? { current: d.current } : {}) }
      const k = await paidKeyForCall(deps, { uid, provider: 'fal', stored: via === 'sealed' ? undefined : stored, label: FAL_LABEL, ...(estimateUsd !== undefined ? { estimateUsd } : {}), ...(purpose === 'look' ? { purpose: 'list' as const } : {}) })
      if (!k.ok) return { ok: false, why: `${k.why}: a make is paid with your own key, never with bloomwinnow's` }
      return k.from === 'sealed' ? { ok: true, key: k.key, via: 'sealed', accountId: k.accountId, provider: k.provider } : { ok: true, key: k.key, via: 'stored' }
    }
    return await heygenKey(d, uid, estimateUsd, purpose)
  } catch {
    // A read that failed (Firestore, the secret): in words of our own, never the error's text.
    return { ok: false, why: 'the key for this maker could not be read just now' }
  }
}

async function heygenKey(d: MakeKeyDeps, uid: string, estimateUsd: number | undefined, purpose: 'start' | 'look'): Promise<MakeKey> {
  if (!PAYMENTS_PROFILE) return { ok: false, why: 'HeyGen is paid with a key shared from onebrowser, and the payments profile is not switched on' }
  const profile = d.profile !== undefined ? (d.profile ?? undefined) : await readProfile(d.db, uid, d.now())
  const all = (profile?.payg ?? []).filter((e) => isHeygen(e.provider))
  const usable = all.filter(heygenOffered)
  if (!usable.length)
    return {
      ok: false,
      why: all.length
        ? 'onebrowser has a HeyGen key but it is not shared as a media key that reads usable now, so bloomwinnow may not use it'
        : 'HeyGen is paid with a key shared from onebrowser (provider HeyGen, kind media, shared, usable), and the profile has none',
    }
  const named = MAKE_HEYGEN_ENTRY === undefined ? undefined : usable.find((e) => e.id === MAKE_HEYGEN_ENTRY)
  if (MAKE_HEYGEN_ENTRY !== undefined && !named) return { ok: false, why: 'the HeyGen key bloomwinnow is set to pay with is not offered by the onebrowser profile now' }
  if (!named && usable.length > 1) return { ok: false, why: `onebrowser shares ${usable.length} HeyGen media keys and bloomwinnow is not told which pays, so none is used (it never guesses between two)` }
  const entry = named ?? usable[0]!
  if (purpose === 'start') {
    const cap = capRefusal(entry, estimateUsd, await (d.own ?? ((u, e) => readOwnSpend(d.db, u, e, d.now())))(uid, entry))
    if (cap) return { ok: false, why: cap }
  }
  const doc = (await d.db.doc(sealedPath(uid, entry.id)).get()).data() as SealedDoc | undefined
  const opened = await openSealed(doc, { uid, accountId: entry.id, profileEntry: entry, secret: d.secret(), ...('current' in d ? { current: d.current } : {}) })
  return opened.ok ? { ok: true, key: opened.key, via: 'sealed', accountId: entry.id, provider: entry.provider } : { ok: false, why: opened.why }
}
