import type { ResolvedScheme } from './payg.js'
import { DEFAULT_SUBS } from './subfallback.js'
import type { Sub } from './subseats.js'

export const SCHEME_EVERYWHERE = true

let forced: boolean | undefined
/** Tests only: the switch as this test wants it (undefined: the constant). */
export const forceSchemeEverywhere = (on: boolean | undefined): void => {
  forced = on
}
export const schemeEverywhereOn = (): boolean => forced ?? SCHEME_EVERYWHERE

export interface OwnerPlans {
  /** The plans, in order: the scheme's when it lists any, else DEFAULT_SUBS. */
  plans: Sub[]
  /** The scheme listed sub plans: `plans` is its list (the plans it leaves out are not asked). False: the built-in order stands, every plan in. */
  listed: boolean
  source: 'profile' | 'built-in'
  setAt?: string
  /** The profile's own notes, then one line per plan the scheme leaves out; every line begins `scheme: `. */
  notes: string[]
}

export function ownerPlansOf(s: ResolvedScheme): OwnerPlans {
  const listed = Array.isArray(s.plans) && s.plans.length > 0
  const plans = listed ? (s.plans as Sub[]) : [...DEFAULT_SUBS]
  const left = listed ? DEFAULT_SUBS.filter((x) => !plans.includes(x)) : []
  return {
    plans,
    listed,
    source: s.source,
    ...(s.setAt ? { setAt: s.setAt } : {}),
    notes: [...s.notes.map((x) => `scheme: ${x}`), ...left.map((x) => `scheme: ${x} is not in your scheme (set in onebrowser), so it is not asked`)],
  }
}

/** The `scheme` an answer carries so a caller can tell which order ran (the general ask's field). */
export const schemeField = (o: OwnerPlans): { source: 'profile' | 'built-in'; setAt?: string } => ({ source: o.source, ...(o.setAt ? { setAt: o.setAt } : {}) })

/** What an old-field ask's answer says about the order that ran: `scheme`, and `notes` when there are any. */
export const schemeFields = (o: OwnerPlans | undefined): { scheme?: ReturnType<typeof schemeField>; notes?: string[] } =>
  o ? { scheme: schemeField(o), ...(o.notes.length ? { notes: o.notes } : {}) } : {}
