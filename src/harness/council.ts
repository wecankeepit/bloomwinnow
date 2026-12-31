/**
 * Several AIs on one question in the visitor's browser (run contract §19, job `council`): each answers through the harness, they grade each other without knowing who wrote
 * what, and the best one writes the combined answer. The method, its words, the reading of the grades and the ranking are the server's own (functions/src). Only the answers
 * need a harness; a grade and the combined answer are one model call each, made by the page. No DOM here.
 */
import type { Council } from '../ask/protocol'
import { rank } from '../../functions/src/engine/index'
import { combiningText, gradingText, shuffle } from '../../functions/src/instructions'
import { parseJudgments, parsePartial } from '../../functions/src/parse'
import type { Grade } from '../../functions/src/run-types'
import { endRelay, modelCall, newRelay, type Relay, type Served } from './relay'
import { WorkFailed } from './work'

/** Most model calls of one seat: a visitor's address has about 100 an hour. */
export const SEAT_CALLS = 20
export const WAITS = {
  /** Without any answer by then, the site's other way is quicker. */
  first: 100_000,
  /** What a slower seat still gets once one answer is in, and once two are. */
  second: 45_000,
  third: 15_000,
  grades: 30_000,
  /** What the other graders still get once one is done. */
  graded: 10_000,
  /** When a second AI begins to write too, because the best one takes long. */
  writer: 15_000,
  combined: 60_000,
}

const said = (o: { name?: string; model: string }) => o.name ?? o.model

/** Each seat gets a model of its own to begin with, and models no other seat has to go on with. */
export function seatsOf(models: readonly Served[], ais: number): Served[][] {
  const first = models.filter((m, i) => models.findIndex((o) => said(o) === said(m)) === i)
  const seats: Served[][] = first.slice(0, ais).map((m) => [m])
  models.filter((m) => !seats.some(([lead]) => lead === m)).forEach((m, i) => seats[i % seats.length]?.push(m))
  return seats
}

/** The text of a chat completion, streamed or whole. */
export async function textOf(res: Response): Promise<string> {
  const body = await res.text()
  const read = (json: string, part: 'delta' | 'message') => {
    try {
      return String(JSON.parse(json).choices?.[0]?.[part]?.content ?? '')
    } catch {
      return ''
    }
  }
  if (body.trimStart().startsWith('{')) return read(body, 'message')
  return body.split('\n').filter((l) => l.startsWith('data:')).map((l) => read(l.slice(5), 'delta')).join('')
}

export interface Voice {
  relay: Relay
  /** What this seat answered, through the harness. */
  answer: Promise<string>
}
/** Whether the model a seat began with did its part in time: an answer through the harness, and grades. */
export interface Turn {
  model: Served
  good: boolean
}
export interface CouncilWork {
  prompt: string
  seats: Served[][]
  /** Starts a seat's harness. */
  ask: (relay: Relay) => Promise<string>
  /** Every relay of the council, so that a stop reaches what runs now. */
  using: (relay: Relay) => void
  heard: (c: Council) => void
  send?: typeof fetch
  waits?: typeof WAITS
}

export async function runCouncil({ prompt, seats, ask, using, heard, send, waits = WAITS }: CouncilWork): Promise<{ text: string; council: Council; turns: Turn[] }> {
  const relays = seats.map((models) => ({ ...newRelay(models), most: SEAT_CALLS }))
  const council: Council = { stage: 'answering', seats: seats.map(([m], i) => ({ seat: `s${i + 1}`, name: '', model: said(m!) })), answers: [], grades: [] }
  const tell = () => heard(structuredClone(council))
  const by = new Map<string, Served>()
  let stopped = false
  const use = (r: Relay) => {
    r.cut.signal.addEventListener('abort', () => (stopped ||= r.over === 'stopped'))
    using(r)
  }
  /** Nothing is said about a model that shared its seat with another, or whose place had used up the visitor's allowance. */
  const turns = (): Turn[] => seats.flatMap(([model], i) => {
    const { answered, spent } = relays[i]!
    const mine = answered.includes(model!)
    if ((mine && answered.length > 1) || (!mine && spent === model!.at)) return []
    const seat = `s${i + 1}`
    return [{ model: model!, good: mine && council.answers.some((a) => a.seat === seat) && (council.answers.length < 2 || council.grades.some((g) => g.by === seat)) }]
  })
  const check = () => {
    if (stopped) throw new WorkFailed('stopped', 'Stopped.')
  }
  relays.forEach(use)
  tell()

  const failures: unknown[] = []
  await new Promise<void>((enough) => {
    let timer = setTimeout(enough, waits.first)
    const next = () => {
      const open = seats.length - council.answers.length - failures.length
      // One AI alone is no council. That is only said while nothing has been shown.
      if (!open || stopped || (!council.answers.length && seats.length > 1 && open < 2)) return enough()
      if (!council.answers.length) return
      clearTimeout(timer)
      timer = setTimeout(enough, council.answers.length > 1 ? waits.third : waits.second)
    }
    relays.forEach((relay, i) => {
      const seat = council.seats[i]!
      ask(relay).then((text) => {
        const from = relay.answered.at(-1)
        if (council.stage !== 'answering' || relay.over === 'stopped') return
        if (!text.trim() || !from) throw new WorkFailed('failed', 'No answer came.')
        by.set(seat.seat, from)
        seat.model = said(from)
        council.answers.push({ seat: seat.seat, text })
        tell()
      }).catch((e) => failures.push(e)).finally(next)
      relay.cut.signal.addEventListener('abort', next, { once: true })
    })
  })
  const { answers } = council
  council.stage = 'grading'
  relays.forEach((r, i) => !answers.some((a) => a.seat === `s${i + 1}`) && endRelay(r, stopped ? 'stopped' : 'limit'))
  check()
  if (!answers.length) throw failures.find((e) => e instanceof WorkFailed && e.kind === 'allowance') ?? failures[0] ?? new WorkFailed('failed', 'No AI answered in time.')
  if (answers.length === 1) {
    council.stage = 'done'
    return { text: answers[0]!.text, council, turns: turns() }
  }

  /** One call to the model that sits there, never another in its place. */
  const call = async (seat: string, content: string, ms: number, relay = newRelay([by.get(seat)!])): Promise<string> => {
    use(relay)
    const timer = setTimeout(() => endRelay(relay, 'limit'), ms)
    try {
      const text = await textOf(await modelCall(relay, JSON.stringify({ messages: [{ role: 'user', content }], reasoning_effort: 'low', stream: true }), 1, send))
      return relay.over ? '' : text
    } catch {
      return ''
    } finally {
      clearTimeout(timer)
    }
  }

  tell()
  const grades: Record<string, Record<string, Grade>> = {}
  const graders = answers.map(({ seat }) => ({ seat, relay: newRelay([by.get(seat)!]) }))
  let late: ReturnType<typeof setTimeout> | undefined
  await Promise.all(graders.map(async ({ seat: grader, relay }) => {
    const mixed = shuffle([...answers])
    const labels = mixed.map((_, i) => String(i + 1))
    const reply = await call(grader, gradingText(prompt, mixed.map((a) => a.text)), waits.grades, relay)
    const read = parseJudgments(reply, labels) ?? parsePartial(reply, labels)
    mixed.forEach(({ seat }, i) => {
      const grade = read[labels[i]!]?.grade
      if (!grade) return
      ;(grades[seat] ??= {})[grader] = grade
      council.grades.push({ by: grader, of: seat, grade })
    })
    if (Object.keys(read).length) late ??= setTimeout(() => graders.forEach((g) => endRelay(g.relay, 'limit')), waits.graded)
    if (!stopped) tell()
  }))
  clearTimeout(late)
  check()

  // Everyone's grade of their own answer counts, as on the server. Where an answer has no grade at all, there is nothing to compare: they stay in the order they came.
  const seated = answers.map((a) => a.seat)
  const fair = seated.every((s) => Object.keys(grades[s] ?? {}).length > 0)
  const order = fair ? rank({ candidates: seated, graders: seated, grades }).rankings.map((r) => r.candidateId) : seated
  const ranked = order.map((s) => answers.find((a) => a.seat === s)!)
  council.stage = 'combining'
  tell()
  // The best one writes. When it fails, or takes long, the next one begins as well, and the first text stands.
  const asked = `${combiningText(prompt, ranked.map((a) => a.text))}\n\nKeep the links to the web pages that candidate_new rests on.`
  const writing = ranked.map(({ seat }) => ({ seat, relay: newRelay([by.get(seat)!]) }))
  const until = Date.now() + waits.combined
  const written = await new Promise<{ seat: string; text: string } | undefined>((done) => {
    let next = 0
    let open = 0
    const begin = () => {
      const w = writing[next++]
      if (!w || stopped) return void (open || done(undefined))
      open++
      const slow = setTimeout(begin, waits.writer)
      void call(w.seat, asked, until - Date.now(), w.relay).then((text) => {
        clearTimeout(slow)
        open--
        if (text.trim()) done({ seat: w.seat, text })
        else if (Date.now() < until) begin()
        else if (!open) done(undefined)
      })
    }
    begin()
  })
  writing.forEach((w) => endRelay(w.relay, 'limit'))
  check()
  if (written) {
    council.stage = 'done'
    council.writer = written.seat
    return { text: written.text, council, turns: turns() }
  }
  // Nobody wrote one: the best answer stands.
  council.stage = 'done'
  return { text: ranked[0]!.text, council, turns: turns() }
}
