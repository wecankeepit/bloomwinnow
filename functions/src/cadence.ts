export interface BatchItem {
  peerId: string
  retest?: boolean
  self?: boolean
}

export interface Batch {
  grader: string
  items: BatchItem[]
}

export class Cadence {
  private arrived: string[] = []
  private sent = new Map<string, Set<string>>()
  private selfDone = new Set<string>()

  constructor(
    private level: 1 | 2,
    private random: () => number = Math.random,
  ) {}

  /** Record an arrival; returns the batches to launch now (level 1 only). */
  arrive(peerId: string): Batch[] {
    this.arrived.push(peerId)
    return this.level === 1 ? this.dispatch(false) : []
  }

  /** Every response has settled: the remaining batches. `order` re-sorts arrivals (council order). */
  finish(order?: string[]): Batch[] {
    if (order) this.arrived.sort((a, b) => order.indexOf(a) - order.indexOf(b))
    return this.dispatch(true)
  }

  private dispatch(final: boolean): Batch[] {
    const out: Batch[] = []
    for (const g of this.arrived) {
      const sent = this.sent.get(g) ?? new Set<string>()
      const ungraded = this.arrived.filter((p) => p !== g && !sent.has(p))
      let items: BatchItem[] = []
      if (ungraded.length >= 2) items = ungraded.map((peerId) => ({ peerId }))
      else if (final && ungraded.length === 1) {
        items = [{ peerId: ungraded[0]! }]
        const done = this.arrived.filter((p) => sent.has(p))
        if (done.length) items.push({ peerId: done[Math.floor(this.random() * done.length)]!, retest: true })
      }
      if (!items.length) continue
      for (const it of items) sent.add(it.peerId)
      this.sent.set(g, sent)
      if (!this.selfDone.has(g)) {
        this.selfDone.add(g)
        items.push({ peerId: g, self: true })
      }
      out.push({ grader: g, items })
    }
    return out
  }
}

/** What the event of a grader nobody waited for says. */
export const GRADES_IN_LINE = 'not waited for: enough seats had graded'

/** How long the graders still at work get after the second one is done, as long as the two took but within these, and after the first. */
export const GRADE_GRACE_MS = 5_000
export const GRADE_GRACE_MOST_MS = 10_000
export const LONE_GRADE_GRACE_MS = 20_000

export async function enoughGrades(batches: Array<Promise<{ grader: string; grades: unknown[] }>>, end: () => void, graceMs = GRADE_GRACE_MS, loneMs = LONE_GRADE_GRACE_MS): Promise<void> {
  const began = Date.now()
  const graders = new Set<string>()
  let left = batches.length
  const timers: NodeJS.Timeout[] = []
  await Promise.allSettled(
    batches.map(async (b) => {
      try {
        const { grader, grades } = await b
        if (!grades.length || graders.has(grader) || left === 1) return
        graders.add(grader)
        if (graders.size <= 2) timers.push(setTimeout(end, graders.size === 1 ? loneMs : Math.max(graceMs, Math.min(GRADE_GRACE_MOST_MS, Date.now() - began))))
      } finally {
        left--
        if (!left) timers.forEach(clearTimeout)
      }
    }),
  )
}

export const ANSWER_GRACE_MS = 6_000

/** What they get while only one has answered. */
export const LONE_ANSWER_GRACE_MS = 40_000

/** What the event of a seat nobody waited for says. */
export const ANSWERS_IN_LINE = 'not waited for: enough seats had answered'

export function enoughAnswers(end: () => void, graceMs = ANSWER_GRACE_MS, loneMs = LONE_ANSWER_GRACE_MS): { answered: () => void; over: () => void } {
  const began = Date.now()
  let n = 0
  const timers: NodeJS.Timeout[] = []
  return {
    answered: () => {
      if (++n <= 2) timers.push(setTimeout(end, n === 1 ? loneMs : Math.max(graceMs, Date.now() - began)))
    },
    over: () => timers.forEach(clearTimeout),
  }
}
