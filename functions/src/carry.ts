/**
 * Free seats carried by a harness (run contract §17 "The day's top free harness carries a free model"): an approved site marks a `free` seat `carry: true`, and its respond
 * runs first in the runner, the seat's own model inside the free harness that has done best lately, so the answer can look things up and compute. When the harness is
 * asleep, slow, busy or fails, or the site's harness allowance for the day is used, the seat answers through the plain free cascade as always. Its grades and its synthesis
 * are plain calls. Pure parts here; the call itself is `Run.carried` (run.ts).
 */
import { FieldValue, type Firestore } from 'firebase-admin/firestore'
import { AUTO_START_MS, HARNESS_PREFERENCE, StartWatch } from './autoseat.js'
import type { ModelEntry } from './catalog-types.js'
import { providerForRoute, type ProviderDef } from './providers.js'
import { RUNNER_KEY_ONLY, RUNNER_WIRES } from './runner-wires.js'
import { today } from './quota.js'

/** A carried respond ends this long after it began, at the latest, and the plain model answers instead (its answer takes about ten seconds more). */
export const CARRY_MS = 65_000
/** One answer alone waits this long for a second: the others' harness run, and the plain answer after it. */
export const CARRIED_LONE_MS = CARRY_MS + 15_000
/** The runner's first line comes within a second or two when it is awake. Asleep it needs about 45 s: too long to wait, so the plain model answers and the runner is up for the next chat. */
export const CARRY_WAKE_MS = 10_000
/** A run shows its first finished model call or tool call within this long of the runner's first line. */
export const CARRY_START_MS = Math.min(30_000, AUTO_START_MS)
/** The share of a site's daily model calls that carried seats may use up; the rest is kept for plain answers, which every visitor needs. */
export const CARRY_CALLS_SHARE = 0.6

/** Where the runner reaches a model at no cost, and on which of its routes. */
export interface CarryRoute {
  /** The runner seat's route: OpenRouter on the system key, Google's free tier on bloomwinnow's own key, or Kilo's, which takes none. */
  route: 'openrouter.com' | 'google.com' | 'kilo.ai'
  /** The id that host calls the model. */
  model: string
  /** The wires a harness may speak there. */
  wires: readonly string[]
}

/** The route for a catalog model, or undefined when the runner reaches it nowhere for free. Google's free tier is closed to visitors in Europe (`eea`). */
export function carryRoute(entry: ModelEntry | undefined, o: { google: boolean; eea?: boolean }): CarryRoute | undefined {
  if (!entry || !entry.tools || entry.gen) return undefined
  if (entry.free && entry.id.endsWith(':free')) return { route: 'openrouter.com', model: entry.id, wires: ['chat', 'responses', 'messages'] }
  const at = (host: string) => entry.sources?.find((s) => s.host === host && s.free && s.tools)?.id
  const google = o.google && !o.eea ? at('aistudio.google.com') : undefined
  if (google) return { route: 'google.com', model: google, wires: ['chat'] }
  const kilo = at('kilo.ai')
  return kilo ? { route: 'kilo.ai', model: kilo, wires: ['chat'] } : undefined
}

/** Kilo's free tier as the runner knows it (runner/freetiers.mjs, pinned by a test). */
const KILO_FREE = { id: 'kilo-free', host: 'kilo.ai', name: 'Kilo free tier', wires: ['chat'] } as unknown as ProviderDef

/** The provider and key a route needs in the runner; none for OpenRouter, where the runner has its own. */
export const carryPays = (route: CarryRoute['route'], googleKey: string | undefined): { provider: ProviderDef; key: string } | undefined =>
  route === 'google.com' ? { provider: providerForRoute('google.com')!, key: googleKey! } : route === 'kilo.ai' ? { provider: KILO_FREE, key: 'keyless' } : undefined

// ---------------------------------------------------------------- the day's top harness, from what carried seats did

/** What one harness did for carried seats on one day: `ok` answers and the seconds they took together, `failed` runs that left the seat to the plain model. */
export interface HarnessDay {
  ok?: number
  failed?: number
  secs?: number
}
export type HarnessDays = Array<Record<string, HarnessDay>>
/** How many days count, today included. */
export const RANK_DAYS = 3
const rankPath = (day: string) => `system/harnessDays/days/${day}`

/**
 * The free harnesses for these wires, best first: by the share of runs that answered in the last days, counted with one success and one failure to begin with, less a little
 * for slow answers. A harness nobody has tried lately has only its beginning, so one that starts to fail gives way to the next. Ties keep HARNESS_PREFERENCE's order.
 */
export function rankHarnesses(days: HarnessDays, wires: readonly string[], harnesses: readonly string[] = HARNESS_PREFERENCE): string[] {
  const score = (h: string) => {
    let ok = 0
    let failed = 0
    let secs = 0
    for (const d of days) {
      ok += d[h]?.ok ?? 0
      failed += d[h]?.failed ?? 0
      secs += d[h]?.secs ?? 0
    }
    return (ok + 1) / (ok + failed + 2) - (ok ? Math.min(1, secs / ok / 60) * 0.2 : 0.1)
  }
  return harnesses
    .filter((h) => !RUNNER_KEY_ONLY[h] && RUNNER_WIRES[h]?.some((w) => wires.includes(w)))
    .map((h, i) => ({ h, i, s: score(h) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.h)
}

/** The last days' records, newest first; a record that can't be read counts as none. */
export async function readHarnessDays(db: Firestore, now = Date.now()): Promise<HarnessDays> {
  const refs = Array.from({ length: RANK_DAYS }, (_, i) => db.doc(rankPath(today(new Date(now - i * 86_400_000)))))
  return (await db.getAll(...refs)).map((d) => (d.data() ?? {}) as Record<string, HarnessDay>)
}

export async function noteHarness(db: Firestore, harness: string, answered: boolean, ms: number, now = Date.now()): Promise<void> {
  const add = answered ? { ok: FieldValue.increment(1), secs: FieldValue.increment(Math.round(ms / 1000)) } : { failed: FieldValue.increment(1) }
  await db.doc(rankPath(today(new Date(now)))).set({ [harness]: add }, { merge: true })
}

/** Whether a site's day still has room for a carried seat. */
export const carryRoom = (used: { calls: number; runnerSeconds: number }, caps: { maxCalls?: number; maxRunnerSeconds?: number }): boolean =>
  used.runnerSeconds < (caps.maxRunnerSeconds ?? 0) && used.calls < (caps.maxCalls ?? Infinity) * CARRY_CALLS_SHARE

// ---------------------------------------------------------------- watching a carried run

export const MOVED_MODEL_ERROR = "carry: the seat's model did not answer the harness; the plain model answers instead"
/** The proxy's line when a call leaves the asked model for a fallback (runner/proxy.mjs). Three seats that all fell to one model would be one opinion three times. */
const MOVED = /^model call \d+: .+; using .+/

/** The start watch of a carried run, which also ends it as soon as the harness's proxy leaves the seat's own model. */
export class CarryWatch extends StartWatch {
  private readonly end: (why: string) => void
  constructor(o: { fire: (why: string) => void; set?: (fn: () => void, ms: number) => unknown; clear?: (t: unknown) => void }) {
    super({ startMs: CARRY_START_MS, wakeMs: CARRY_WAKE_MS, ...o })
    this.end = o.fire
  }
  override see(items: ReadonlyArray<{ kind: string; text: string }>): void {
    if (this.fired) return
    if (items.some((i) => i.kind === 'status' && MOVED.test(i.text))) {
      this.fired = MOVED_MODEL_ERROR
      this.stop()
      return this.end(MOVED_MODEL_ERROR)
    }
    super.see(items)
  }
}

/** Whose failure it was: a runner asleep, busy or out of reach says nothing about the harness, and neither does a model that didn't answer it. */
export const blamesHarness = (error: string): boolean => !/^runner wake:|^carry:|HTTP 429|runner is busy|^HTTP 5\d\d|^network:|ID token|rate.?limit|no free model left/i.test(error)
