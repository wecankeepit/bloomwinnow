/**
 * run-contract §15.30: each signed-in person switches paid voices, paid videos and decision asks on for their own API keys, under a monthly limit they set, on their own accounts.
 * Pure and shared with the page: the switch, the bounds, and the shape the keys screen reads.
 */

export const PAID_SELF: boolean = true
let forced: boolean | undefined
/** Tests only: on, off, or the constant (undefined). */
export const forcePaidSelf = (v: boolean | undefined): void => {
  forced = v
}
export const paidSelfOn = (): boolean => forced ?? PAID_SELF

export const PAID_KINDS = ['speak', 'make', 'decide'] as const
export type PaidKind = (typeof PAID_KINDS)[number]
export type PaidGrants = Record<PaidKind, boolean>
/** Which of the two monthly limits holds a kind: voices and videos share one, decisions have their own (they use a plan's allowance, counted at list price). */
export type LimitName = 'makeUsd' | 'decideUsd'
export const limitFor = (k: PaidKind): LimitName => (k === 'decide' ? 'decideUsd' : 'makeUsd')

export const LIMIT_MAX: Readonly<Record<LimitName, number>> = { makeUsd: 500, decideUsd: 100 }
/** New videos and texts one account may start in a UTC day, whatever its limit: the work and the stored files are the server's. */
export const DAY_MAX: Readonly<Record<'make' | 'speak', number>> = { make: 20, speak: 500 }

/** Dollars with at most two decimals, from 0 (nothing may run) to the most; else undefined. */
export const limitValue = (v: unknown, name: LimitName): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= LIMIT_MAX[name] && Math.abs(v * 100 - Math.round(v * 100)) < 1e-6 ? Math.round(v * 100) / 100 : undefined

export interface PaidAccounts {
  /** The accounts that could pay now, by name. */
  ready: string[]
  /** What to do when none can. */
  add: string
}
export interface PaidSettings {
  /** Null: none set, so nothing of that kind may be switched on. */
  limits: Record<LimitName, number | null>
  /** This UTC month. `makeHeldUsd` is the part of `makeUsd` set aside for work still open. */
  month: { makeUsd: number; makeHeldUsd: number; decideUsd: number }
  keys: Record<string, PaidGrants>
  accounts: Record<PaidKind, PaidAccounts>
}

// ---------------------------------------------------------------- how the documents are read

export type Get = (field: string) => unknown

/** What a key document allows: the operator's permission, or, while the switch is on, the person's own. */
export function grantsOf(get: Get): PaidGrants {
  const own = (paidSelfOn() ? get('paidOn') : undefined) as Partial<Record<PaidKind, unknown>> | undefined
  const g = (k: PaidKind) => get(k) === true || own?.[k] === true
  return { speak: g('speak'), make: g('make'), decide: g('decide') }
}

/** The person's own figure as stored, or undefined when none is. A malformed one is 0: it never opens anything. */
export function ownLimit(get: Get, name: LimitName): number | undefined {
  if (!paidSelfOn()) return undefined
  const v = get(name)
  return v === undefined ? undefined : (limitValue(v, name) ?? 0)
}
