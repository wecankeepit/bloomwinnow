/**
 * §16 B2 on the page: the kinds an account holds (stored keys plus, while PAYMENTS_PROFILE is on,
 * the onebrowser profile's offered entries, through the one function functions/src/payg.ts
 * heldKinds), and the keys screen's read-only view of the profile's pay-per-use entries. Pure, so
 * it is tested without React.
 */
import { PAYMENTS_PROFILE, heldKinds, kindOfProvider, LONE_KINDS, offered, paygFor, SEALED_PROVIDERS, twoKeys, unusableWords, type Profile } from '../../functions/src/payg'
import type { Secrets } from './council'

/** The page's Secrets map (kind → true) from the stored kinds (users/{uid}.held) and the profile. */
export function secretsHeld(stored: Iterable<string>, profile: Profile | undefined, on: boolean = PAYMENTS_PROFILE): Secrets {
  const s: Record<string, true> = {}
  for (const k of heldKinds(stored, profile?.payg, on)) s[k] = true
  return s as Secrets
}

export const ONEBROWSER_LINE = "pay-per-use keys are kept in onebrowser, on your own computer: add, share, cap or remove them on onebrowser's dashboard. bloomwinnow gets a locked copy of each key you share and opens it only for a call"

export interface PaygRow {
  id: string
  label: string
  provider: string
  shared: boolean
  usable: boolean
  /** "$5.00 a day", or "no cap". */
  cap: string
  /** "$1.20 today", or "" when the profile gives no figure. */
  spentToday: string
  /** Offered to seats here (shared, usable, and a key that a seat here opens). */
  used: boolean
  /** Why a listed entry is not offered, in words. */
  why?: string
}

const money = (n: number) => `$${n.toFixed(2)}`

/** The profile's pay-per-use entries as the keys screen lists them, read-only. */
export function paygRows(profile: Profile | undefined): PaygRow[] {
  return (profile?.payg ?? []).map((e) => {
    const why = !e.shared
      ? 'not shared with bloomwinnow'
      : !e.usable
        ? `not usable now (${unusableWords(e)})`
        : LONE_KINDS.has(kindOfProvider(e.provider))
          ? paygFor(profile?.payg, kindOfProvider(e.provider)) === e
            ? undefined
            : twoKeys(profile?.payg, kindOfProvider(e.provider), e.provider) ?? `a ${e.kind} key: not offered to seats`
        : !offered(e)
          ? `a ${e.kind} key: not offered to seats`
          : !SEALED_PROVIDERS.has(e.provider)
            ? 'no seat here uses a key from onebrowser for this provider yet'
            : undefined
    return {
      id: e.id,
      label: e.label ?? e.id,
      provider: e.provider,
      shared: e.shared,
      usable: e.usable,
      cap: e.cap?.perDayUsd !== undefined ? `${money(e.cap.perDayUsd)} a day` : 'no cap',
      spentToday: e.cap?.spentTodayUsd !== undefined ? `${money(e.cap.spentTodayUsd)} today` : '',
      used: !why,
      ...(why ? { why } : {}),
    }
  })
}
