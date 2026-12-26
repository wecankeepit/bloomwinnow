import { withModes } from './programseats.js'
import { surfaceName, type SiteCatalog } from './bridgeseats.js'

export const BACKUP_EXCLUDED_MAKERS: readonly string[] = ['google', 'openai', 'anthropic']
/** The surfaces whose model the ruling picks (hermes: the one program with no default model of its own whose catalog publishes `provider`, `images` and `price`). */
export const BACKUP_SITES: ReadonlySet<string> = new Set(['hermes'])

export interface BackupPicked {
  /** The seat's model as a seat names it (`label:<its label>`). */
  model: string
  /** The model's own id and label, and its maker. */
  id: string
  label: string
  provider: string
  effort?: string
  /** Why it was picked, in words (the seat's `instead`). */
  line: string
}

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined)

/** The first version number of an id after its `maker/`: [major, minor, …], or undefined when it has none. */
export function versionOf(id: string): number[] | undefined {
  const rest = id.includes('/') ? id.slice(id.indexOf('/') + 1) : id
  const m = /\d+(?:\.\d+)*/.exec(rest)
  return m ? m[0].split('.').map(Number) : undefined
}
/** Compares two versions part by part (a missing part is 0): positive when a is newer. */
const cmp = (a: number[], b: number[]): number => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0)
  return 0
}

export const MEASURE_MAX_AGE_MS = 45 * 24 * 3600 * 1000
/** A tie is a difference within this many standard errors of the difference. */
export const MEASURE_TIE_SIGMAS = 2

interface Meas {
  battery: string
  atMs: number
  right: number
  of: number
  turns: number
  cost: { mean: number; se: number }
  secs: { mean: number; se: number }
}
const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined)
const stat = (v: unknown): { mean: number; se: number } | undefined => {
  const o = obj(v)
  const mean = num(o?.mean)
  const se = num(o?.se)
  return mean !== undefined && se !== undefined ? { mean, se } : undefined
}
/** What a models[] entry publishes as `measured` (§27), read loosely: undefined when it has none, or `notMeasured`, or its full-size numbers are not there. */
function measuredOf(m: Record<string, unknown>): Meas | undefined {
  if (m.notMeasured !== undefined) return undefined
  const me = obj(m.measured)
  if (!me) return undefined
  const battery = text(me.battery)
  const atText = text(me.at)
  const atMs = atText ? Date.parse(atText) : NaN
  const right = num(me.right)
  const of = num(me.of)
  const full = obj(obj(me.bySize)?.full)
  const turns = num(full?.turns)
  const cost = stat(full?.costPerTurn)
  const secs = stat(full?.seconds)
  if (!battery || !Number.isFinite(atMs) || right === undefined || of === undefined || turns === undefined || !cost || !secs) return undefined
  return { battery, atMs, right, of, turns, cost, secs }
}

export function backupPick(cat0: SiteCatalog, now: number = Date.now()): BackupPicked | { refuse: string } {
  const cat = withModes(cat0)
  const name = surfaceName(cat.site, cat.label)
  const models = (cat.modes[0]?.models ?? []) as unknown as Array<Record<string, unknown>>
  const who = `${name} has no model for the contact sheets after a Google refusal`
  const sees = models.filter((m) => m && m.images === true)
  if (!sees.length) return { refuse: `${who}: of its ${models.length} listed, none is measured to see images (images: true)` }
  const made = sees.filter((m) => {
    const p = text(m.provider)?.toLowerCase()
    return !!p && !BACKUP_EXCLUDED_MAKERS.includes(p)
  })
  if (!made.length) return { refuse: `${who}: the ${sees.length} that see images are from ${BACKUP_EXCLUDED_MAKERS.join(', ')} or name no maker` }
  // The latest generation of each maker: the highest version that maker lists among these; a model with no version number is kept.
  const idOf = (m: Record<string, unknown>) => text(m.id) ?? text(m.label) ?? ''
  const makerOf = (m: Record<string, unknown>) => text(m.provider)!.toLowerCase()
  const newest = new Map<string, number[]>()
  for (const m of made) {
    const v = versionOf(idOf(m))
    if (v && (!newest.get(makerOf(m)) || cmp(v, newest.get(makerOf(m))!) > 0)) newest.set(makerOf(m), v)
  }
  const latest = made.filter((m) => {
    const v = versionOf(idOf(m))
    const top = newest.get(makerOf(m))
    return !v || !top || cmp(v, top) === 0
  })
  // Measurement first. The battery in use is the one of the newest measurement among these models (qualifying or not), whatever its name.
  const read = latest.map((m) => ({ m, me: measuredOf(m) }))
  const latestRun = read.reduce<Meas | undefined>((a, r) => (r.me && (!a || r.me.atMs > a.atMs) ? r.me : a), undefined)
  const qualified = latestRun
    ? read.filter((r): r is { m: Record<string, unknown>; me: Meas } => {
        const me = r.me
        return !!me && me.of > 0 && me.right === me.of && now - me.atMs <= MEASURE_MAX_AGE_MS && me.turns >= 2 && me.battery === latestRun.battery
      })
    : []
  let measuredBest: { m: Record<string, unknown>; me: Meas; tied: number } | undefined
  if (qualified.length) {
    const low = qualified.reduce((a, r) => (r.me.cost.mean < a.me.cost.mean ? r : a))
    const ties = qualified.filter((r) => r.me.cost.mean - low.me.cost.mean <= MEASURE_TIE_SIGMAS * Math.hypot(r.me.cost.se, low.me.cost.se))
    ties.sort((a, b) => a.me.secs.mean - b.me.secs.mean || a.me.cost.mean - b.me.cost.mean || idOf(a.m).localeCompare(idOf(b.m)))
    measuredBest = { m: ties[0]!.m, me: ties[0]!.me, tied: ties.length - 1 }
  }
  const cost = (m: Record<string, unknown>) => {
    const pr = m.price && typeof m.price === 'object' && !Array.isArray(m.price) ? (m.price as Record<string, unknown>) : undefined
    const i = num(pr?.inputPerM)
    const o = num(pr?.outputPerM)
    return i !== undefined && o !== undefined ? { i, o, total: i + o } : undefined
  }
  const levels = (cat.levels ?? {}) as Record<string, Record<string, unknown> | null>
  // The lowest level (as the table keys it) whose row names the model, by id or by label; undefined when no row does.
  const levelOf = (m: Record<string, unknown>): string | undefined => {
    const id = text(m.id) ?? text(m.label)
    const label = text(m.label)
    return Object.keys(levels)
      .sort((a, b) => Number(a) - Number(b) || a.localeCompare(b))
      .find((k) => {
        const r = levels[k]
        return !!r && ((id !== undefined && r.model === id) || (label !== undefined && r.modelLabel === label))
      })
  }
  const anyPrice = latest.some((m) => !!cost(m))
  const byId = (a: Record<string, unknown>, b: Record<string, unknown>) => idOf(a).localeCompare(idOf(b))
  const ranked = [...latest].sort((a, b) => {
    if (!anyPrice) {
      // No price anywhere: the lowest level among those in the table, then those not in it, then the id.
      const x = levelOf(a)
      const y = levelOf(b)
      if (x === undefined || y === undefined) return Number(x === undefined) - Number(y === undefined) || byId(a, b)
      return Number(x) - Number(y) || x.localeCompare(y) || byId(a, b)
    }
    const x = cost(a)
    const y = cost(b)
    if (!x || !y) return Number(!x) - Number(!y) || byId(a, b)
    return x.total - y.total || x.i - y.i || byId(a, b)
  })
  const best = measuredBest ? measuredBest.m : ranked[0]!
  const label = text(best.label)
  const id = text(best.id) ?? label
  if (!label || !id) return { refuse: `${who}: the cheapest model that qualifies is listed with no label` }
  const rowKey = levelOf(best)
  // The battery sends no effort on any turn (§27.1), so when measurement decides none is sent either, and the real ask matches the figures.
  const row = !measuredBest && rowKey !== undefined && levels[rowKey] && text(levels[rowKey]!.effort) ? levels[rowKey]! : undefined
  const c = cost(best)
  const usd = (n: number) => `$${Number(n.toPrecision(3))}`
  const how = measuredBest
    ? `the cheapest model that sees images among the latest of each maker other than ${BACKUP_EXCLUDED_MAKERS.join(', ')}, decided by measurement on ${measuredBest.me.battery} (${
        measuredBest.me.of
      } of ${measuredBest.me.of} right in the newest battery run): ${usd(measuredBest.me.cost.mean)} per full-size turn (se ${usd(measuredBest.me.cost.se)}), ${measuredBest.me.secs.mean.toFixed(1)} s, ${
        measuredBest.tied ? `tied within the noise with ${measuredBest.tied} other${measuredBest.tied === 1 ? '' : 's'} and the fastest of them` : 'cheaper than every other measured model by more than the noise'
      }`
    : anyPrice
    ? `the cheapest model that sees images (measured) among the latest of each maker other than ${BACKUP_EXCLUDED_MAKERS.join(', ')} (${
        c ? `$${c.i} in and $${c.o} out per million tokens` : 'no price published'
      })`
    : `a model that sees images (measured) among the latest of each maker other than ${BACKUP_EXCLUDED_MAKERS.join(', ')}: no model of its table publishes a price yet, so ${
        rowKey !== undefined ? `the lowest level among those that qualify is used (level ${rowKey})` : 'the first by id among those that qualify is used'
      }`
  return {
    model: `label:${label}`,
    id,
    label,
    provider: text(best.provider)!,
    ...(row ? { effort: text(row.effort)! } : {}),
    line: `${name} does not yet take its own default, and after Google's content refusal it is asked at ${id}: ${how}`,
  }
}
