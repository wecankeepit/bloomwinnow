import { providerOf, type Sub } from './subseats.js'
import { windowsOf } from './frontdoor.js'
import { DEFAULT_SUBS } from './subfallback.js'
import type { SiteCatalog } from './bridgeseats.js'
import type { ResolvedScheme } from './payg.js'

export const SPARE_FIRST: boolean = true
let forced: boolean | undefined
/** Tests only: the switch as this test wants it (undefined: the constant). */
export const forceSpareFirst = (on: boolean | undefined): void => {
  forced = on
}
export const spareFirstOn = (): boolean => forced ?? SPARE_FIRST

const DAY_MS = 86_400_000

/** The least left in any window of any of the plan's surfaces, as percent a day until that window resets; undefined when none was read. */
export function leftPerDay(sub: Sub, catalogs: readonly SiteCatalog[], hb: Record<string, unknown> | undefined, now: number): number | undefined {
  const scores = catalogs
    .filter((c) => providerOf(c)?.sub === sub)
    .flatMap((c) => windowsOf(hb, c.site))
    .map((w) => (100 - w.usedPct) / Math.max((Date.parse(w.resetsAt) - now) / DAY_MS, 1 / 24))
  return scores.length ? Math.min(...scores) : undefined
}

/** The same plans, the most left first; one that was not read never passes one that was, and ties keep the order given. */
export function spareOrder(plans: readonly Sub[], catalogs: readonly SiteCatalog[], hb: Record<string, unknown> | undefined, now: number): Sub[] {
  const score = new Map(plans.map((p) => [p, leftPerDay(p, catalogs, hb, now) ?? -1]))
  return [...plans].sort((a, b) => score.get(b)! - score.get(a)!)
}

/** The scheme with its plans in that order (none listed: every plan), and a note where that changed it. */
export function spareScheme(s: ResolvedScheme, catalogs: readonly SiteCatalog[], hb: Record<string, unknown> | undefined, now: number): ResolvedScheme {
  const saved = (s.plans?.length ? s.plans : DEFAULT_SUBS) as Sub[]
  const plans = spareOrder(saved, catalogs, hb, now)
  return plans.every((p, i) => p === saved[i]) ? s : { ...s, plans, notes: [...s.notes, `your plans are tried by what is left of each per day until it resets: ${plans.join(', ')}`] }
}
