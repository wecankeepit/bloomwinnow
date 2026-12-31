/**
 * §15.26 speech: which key pays for a voice. Always the account's OWN: a key onebrowser shares, opened from its sealed copy for the one call, or the account's own key stored here where it
 * has one. Never bloomwinnow's, never another service's, never a guess between two.
 *
 *   google      the one Google entry the paid video and audio calls use (VIDEO_GOOGLE_ACCOUNT, video.ts); an account whose profile offers none, its stored key.
 *   deepinfra   the first DeepInfra entry the profile offers, else the stored key.
 *   fal, fish   ONE entry of provider `fal`, or `fish` (`other:Fish Audio` from a onebrowser that has no Fish in its list yet), of kind inference, media or none, shared and usable. Two such
 *               entries pay nothing until one is unshared. fal alone may also have a key stored here.
 */
import type { Firestore } from 'firebase-admin/firestore'
import { defaultValue } from './keyring.js'
import { paidKeyForCall, readOwnSpend, type PaidKey } from './paidkey.js'
import { paidSelfOn } from './paidself.js'
import { PAYMENTS_PROFILE, capRefusal, keyMissing, offered, paygFor, type OwnSpend, type PaygEntry, type Profile } from './payg.js'
import { openSealed, readProfile, sealedPath, type SealPublic, type SealedDoc } from './sealed.js'
import type { SpeakProvider } from './speak.js'
import { VIDEO_GOOGLE_ACCOUNT } from './video.js'

export const SPEAK_LABEL: Readonly<Record<SpeakProvider, string>> = { google: 'Google AI key (a Gemini API key)', deepinfra: 'DeepInfra key', fal: 'fal.ai key', fish: 'Fish Audio key' }

const isOf = (provider: 'fal' | 'fish') => (e: Pick<PaygEntry, 'provider'>) => (provider === 'fal' ? e.provider === 'fal' : /^(other:\s*)?fish(\s?audio|\.audio)?$/i.test(e.provider))
const speaks = (e: PaygEntry) => e.shared === true && e.usable === true && (e.kind === undefined || e.kind === 'inference' || e.kind === 'media')

export interface SpeakKeyDeps {
  db: Firestore
  readSecrets: (uid: string) => Promise<Record<string, unknown> | undefined>
  secret: () => string | undefined
  now: () => number
  /** Tests: the profile already read (null: none), the published public half, our own spend through an entry. */
  profile?: Profile | null
  current?: SealPublic
  own?: (uid: string, entry: PaygEntry) => Promise<OwnSpend | undefined>
}

const missing = (p: SpeakProvider) => keyMissing(p, SPEAK_LABEL[p])

/** Which entry or stored key would pay, or why none does. Opens nothing. */
export function speakPayer(profile: Profile | undefined, secrets: Record<string, unknown> | undefined, provider: SpeakProvider): { entry: PaygEntry } | { stored: string } | { why: string } {
  const stored = provider === 'fish' ? undefined : defaultValue(secrets?.[provider])
  if (provider === 'google' || provider === 'deepinfra') {
    const any = paygFor(profile?.payg, provider)
    // §15.30 as paidkey.ts: the named entry binds only a profile that lists it.
    const pinned = provider === 'google' && (!paidSelfOn() || profile?.payg.some((e) => e.id === VIDEO_GOOGLE_ACCOUNT) === true)
    const entry = pinned && any ? profile!.payg.find((e) => e.id === VIDEO_GOOGLE_ACCOUNT && e.provider === 'google' && offered(e)) : any
    if (any && !entry) return { why: 'speech pays only with the one Google key bloomwinnow is set to use, and onebrowser does not offer it now' }
    return entry ? { entry } : stored ? { stored } : { why: missing(provider) }
  }
  const all = (profile?.payg ?? []).filter(isOf(provider))
  const usable = all.filter(speaks)
  if (usable.length > 1) return { why: `onebrowser shares ${usable.length} of these keys (${SPEAK_LABEL[provider]}) and bloomwinnow is not told which pays, so none is used` }
  if (usable.length) return { entry: usable[0]! }
  if (stored) return { stored }
  return { why: all.length ? `onebrowser has a ${SPEAK_LABEL[provider]}, but it is not shared with bloomwinnow and usable now` : missing(provider) }
}

/** The key for one call, its cap in onebrowser held to `budgetUsd`. The plain key is the caller's for that call and is kept nowhere. */
export async function resolveSpeakKey(d: SpeakKeyDeps, uid: string, provider: SpeakProvider, budgetUsd: number): Promise<PaidKey> {
  try {
    const secrets = await d.readSecrets(uid)
    const profile = !PAYMENTS_PROFILE ? undefined : d.profile !== undefined ? (d.profile ?? undefined) : await readProfile(d.db, uid, d.now())
    const payer = speakPayer(profile, secrets, provider)
    if ('why' in payer) return { ok: false, why: payer.why }
    if ('stored' in payer) return { ok: true, key: payer.stored, from: 'store' }
    const { entry } = payer
    if (provider === 'google' || provider === 'deepinfra')
      return await paidKeyForCall(
        { db: d.db, secret: d.secret, now: d.now(), profile: profile ?? null, ...('current' in d ? { current: d.current } : {}) },
        { uid, provider, stored: defaultValue(secrets?.[provider]), label: SPEAK_LABEL[provider], estimateUsd: budgetUsd, ...(provider === 'google' ? { accountId: VIDEO_GOOGLE_ACCOUNT } : {}) },
      )
    const cap = capRefusal(entry, budgetUsd, await (d.own ?? ((u, e) => readOwnSpend(d.db, u, e, d.now())))(uid, entry))
    if (cap) return { ok: false, why: cap }
    const doc = (await d.db.doc(sealedPath(uid, entry.id)).get()).data() as SealedDoc | undefined
    const opened = await openSealed(doc, { uid, accountId: entry.id, profileEntry: entry, secret: d.secret(), ...('current' in d ? { current: d.current } : {}) })
    return opened.ok ? { ok: true, key: opened.key, from: 'sealed', accountId: entry.id, provider: entry.provider } : { ok: false, why: opened.why }
  } catch {
    // A read that failed (Firestore, the secret): in words of our own, never the error's text.
    return { ok: false, why: 'the key for this voice could not be read just now' }
  }
}
