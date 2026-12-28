/**
 * §19 "Which harness and model": the pairs that can do a job in a visitor's browser, best first. Nothing here names a harness or a model: the page says which harnesses it can run, the
 * models come from the daily catalog, and what decides is how earlier runs of the same job turned out (`workRanks/{job}`), with the catalog's score as the first guess for a pair
 * nobody has tried.
 */
import type { Firestore } from 'firebase-admin/firestore'
import type { ModelEntry } from './catalog-types.js'

export const JOBS = ['change-repo', 'answer', 'council'] as const
export type Job = (typeof JOBS)[number]
export const isJob = (v: unknown): v is Job => JOBS.includes(v as Job)

/** Where a model is reached: `kilo` by the page itself without a key, `ours` with a ticket. */
export interface Pair {
  harness: string
  place: 'kilo' | 'ours'
  model: string
  /** The catalog's name of the model, for a site to show. */
  name?: string
}
export interface Tally {
  good: number
  bad: number
}
export type Rows = Record<string, Tally>
export const rowOf = (p: Pair): string => `${p.harness}|${p.place}|${p.model}`

/** A repository, what a harness reads of it and its own words need this much. */
const LEAST_CONTEXT = 100_000
/** A model with fewer calls a day than this would end in the middle of a wish. */
const LEAST_RPD = 400
/** How much the first guess weighs, in runs. */
const GUESS_RUNS = 2
/** Each run counts a little less with every newer one, so that a model that got better or worse moves within some weeks. */
const FADE = 0.95
const MOST_EACH = 4

/** What a pair is expected to do right, from 0 to 1. A model nobody has scored is guessed low, and one that often doesn't answer (the day's calls of every seat) lower still. */
export const scoreOf = (t: Tally | undefined, m: Pick<ModelEntry, 'iq' | 'live'>): number => {
  const answers = ((m.live?.okAnswers ?? 0) + 1) / ((m.live?.okAnswers ?? 0) + (m.live?.errors ?? 0) + 1)
  const guess = (m.iq ? 0.5 + Math.min(m.iq, 50) / 100 : 0.3) * answers
  return ((t?.good ?? 0) + GUESS_RUNS * guess) / ((t?.good ?? 0) + (t?.bad ?? 0) + GUESS_RUNS)
}

interface Place {
  m: ModelEntry
  place: Pair['place']
  model: string
}
/** The free models with tools at the two places. One that was found dead, or that lately only failed, is left out. */
function places(models: readonly ModelEntry[]): Place[] {
  return models
    .filter((m) => m.tools && !m.gen && m.alive !== false && !(m.live && m.live.errors >= 2 && !m.live.okAnswers))
    .flatMap((m) =>
      (m.sources ?? []).flatMap((s): Place[] => {
        if (!s.free || !s.tools) return []
        if (s.host === 'kilo.ai' && (s.context ?? 0) >= LEAST_CONTEXT) return [{ m, place: 'kilo', model: s.id }]
        if (s.host === 'aistudio.google.com' && (s.rpd ?? 0) >= LEAST_RPD) return [{ m, place: 'ours', model: s.id }]
        return []
      }),
    )
}

export function rank(models: readonly ModelEntry[], harnesses: readonly string[], rows: Rows): Pair[] {
  return harnesses
    .flatMap((harness) => places(models).map(({ m, place, model }) => ({ m, pair: { harness, place, model, name: m.id } })))
    .map((x) => ({ ...x, score: scoreOf(rows[rowOf(x.pair)], x.m) }))
    .sort((a, b) => b.score - a.score || (b.m.live?.okAnswers ?? 0) - (a.m.live?.okAnswers ?? 0) || (b.m.measuredSpeed ?? 0) - (a.m.measuredSpeed ?? 0))
    .map((x) => x.pair)
}

/** What the page is told: a few of each harness at each place, so that neither place crowds out the other. */
export const plan = (pairs: readonly Pair[]): Pair[] => pairs.filter((p, i) => pairs.slice(0, i).filter((q) => q.harness === p.harness && q.place === p.place).length < MOST_EACH)

export const readRows = async (db: Firestore, job: Job): Promise<Rows> => ((await db.doc(`workRanks/${job}`).get()).get('rows') as Rows | undefined) ?? {}

export async function countRun(db: Firestore, job: Job, pair: Pair, good: boolean): Promise<void> {
  const ref = db.doc(`workRanks/${job}`)
  const row = rowOf(pair)
  await db.runTransaction(async (tx) => {
    const t = (((await tx.get(ref)).data() ?? {}) as { rows?: Rows }).rows?.[row] ?? { good: 0, bad: 0 }
    tx.set(ref, { rows: { [row]: { good: t.good * FADE + (good ? 1 : 0), bad: t.bad * FADE + (good ? 0 : 1) } } }, { merge: true })
  })
}
