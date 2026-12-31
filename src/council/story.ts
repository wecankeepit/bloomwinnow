/**
 * A turn as a story in clock order (run contract §5): what has joined the page, in the order it
 * happened, and what is still at work under it. What has joined never moves, grows or gains a label;
 * an agent at work is one line, and its answer joins when it is finished. Everything here is read from the stored turn and
 * its events, so a reopened conversation shows the order that was seen live. Pure, so it is tested
 * without React.
 */
import { catalogOf, isBridgeRoot, isProgramSurface, modeOf, programName, siteName, siteOf } from './bridge'
import { errorText, gapText } from './bridge-call'
import { findRoot, type ModelEntry } from './catalog'
import { chipModelLabel, collapsedLabel, shownModel, vendorOf, type Peer } from './council'
import { fmtDuration, lateState } from './late'
import { hhmm, researching } from './long'
import { isRunning } from './parked'
import { ms, outputRoute, peerById, targetPeers, type Matrix } from './run-view'
import type { Artifact, Dropped, RunEvent, TraceItem, Turn } from './run-types'

type Ev = RunEvent & { id: string }

// ---- names ----

/** Which agent: "codex", "claude code", "chatgpt chat", "hermes-agent", "free" (a model alone, on free sources). */
export function agentName(peer: Peer | undefined): string {
  if (!peer) return 'an agent'
  if (isBridgeRoot(peer.root)) {
    const site = siteOf(peer.root)!
    if (isProgramSurface(site)) return programName(site).toLowerCase()
    const mode = modeOf(peer.root, peer.route)?.label ?? peer.route
    return [siteName(site), (catalogOf(site)?.modes.length ?? 2) > 1 ? mode : ''].filter(Boolean).join(' ').toLowerCase()
  }
  const root = findRoot(peer.root)
  // The free root's harness is an empty text, not a missing one.
  return root?.harness || root?.mode || vendorOf(peer.model) || peer.root || '?'
}

const shortModel = (id: string | undefined) => shownModel(id)?.split('/').pop()?.replace(/:free$/, '')

/** The label of an answer: the agent and the model that wrote it ("codex · gpt-6.2-sol"), the substitute's when there was one. */
export function agentLabel(peer: Peer | undefined, e?: Ev): string {
  const own = peer && isBridgeRoot(peer.root) ? chipModelLabel(peer) : undefined
  const model = shortModel(own ?? outputRoute(peer, e).model)
  const name = agentName(peer)
  // A model alone, on free sources: its own name says it all.
  return name === 'free' && model ? model : [name, model].filter(Boolean).join(' · ')
}

/** A chip's label, as its answer will have it; the model stands beside it. A free model alone reads vendor@free. */
export const chipName = (peer: Peer, catalog?: ModelEntry[]): string => (peer.root && findRoot(peer.root)?.harness !== '' ? agentName(peer) : collapsedLabel(peer, catalog))

// ---- what has joined ----

export type Item =
  /** One seat's answer, or that it has none. `why`: said in its line when there is no answer. */
  | { kind: 'answer'; key: string; at: number; peerId: string; event?: Ev; outcome: 'answered' | 'none' | 'late'; why?: string; dropped?: Dropped }
  | { kind: 'graded'; key: 'graded'; at: number }
  /** How the turn ended: always the last of its items, except results that came after it. */
  | { kind: 'end'; key: 'end'; at: number; how: 'final' | 'stands' | 'only' | 'unjudged' | 'plain' | 'stopped' | 'failed' }

export type Work =
  | { kind: 'agent'; key: string; peerId: string; event?: Ev; text: string }
  | { kind: 'grading'; key: 'grading'; text: string }
  | { kind: 'writing'; key: 'writing'; peerId?: string; event?: Ev; text: string }

export interface Story {
  items: Item[]
  work: Work[]
  /** What the reader is waiting for, in one sentence; undefined once the turn is over. */
  waiting?: string
  /** The key of the first answer: open from the start, the later ones are one line. */
  first?: string
}

/** The secretary's gate calls on one reply. */
const gatesOn = (events: Ev[], id: string) => events.filter((e) => e.step === 'gate' && e.parsed?.gate?.forEventId === id)
const latest = (...ts: (number | undefined)[]) => {
  const known = ts.filter((t): t is number => t != null)
  return known.length ? Math.max(...known) : undefined
}
const answered = (e: Ev | undefined) => e?.status === 'ok' || e?.status === 'salvaged'
const cancelled = (turn: Pick<Turn, 'cancelRequested' | 'error'>) => !!turn.cancelRequested || turn.error === 'cancelled'

/** The latest respond call of each seat (a retry, a substitute or a re-call replaces the one before). */
export function responsesOf(turn: Turn, events: Ev[]): Map<string, Ev> {
  const targets = targetPeers(turn, events)
  const m = new Map<string, Ev>()
  for (const e of events) if (e.step === 'respond' && targets.get(e.id)) m.set(targets.get(e.id)!, e)
  return m
}

/** The site's tool stopped to ask the reader something: only they can answer it, there (§14.7d `needs_input`). */
export const asksYou = (e: Ev | undefined) => e?.bridge?.kind === 'needs_input'

/** Why a seat has no answer, as its line says it. */
function noAnswer(turn: Turn, e: Ev | undefined, d: Dropped | undefined): string {
  if (asksYou(e)) return 'stopped to ask you something'
  if (d?.kind === 'refusal') return 'declined to answer'
  if (d?.kind === 'empty') return 'gave an empty answer'
  if (!d && cancelled(turn)) return 'was stopped before it answered'
  const why = (e && errorText(e)) ?? d?.reason
  return why ? `could not answer: ${why.replace(/^bridge: /, '').replace(/^(unavailable|site_error|expired|file_refused|invalid|busy|crashed): /, '')}` : 'did not answer'
}

/** The answers that have joined, in the order they came. */
function joined(turn: Turn, events: Ev[], responses: Map<string, Ev>): Extract<Item, { kind: 'answer' }>[] {
  const over = !isRunning(turn.status)
  // Respond is over: a seat the turn has no record of (an old turn, or a write that failed) is read from its events.
  const respondOver = over || turn.status === 'grading' || turn.status === 'synthesizing'
  const end = ms(turn.finishedAt)
  const settledAt = (e: Ev | undefined) => (e ? latest(ms(e.receivedAt), ...gatesOn(events, e.id).map((g) => ms(g.receivedAt))) : undefined)
  const out: Extract<Item, { kind: 'answer' }>[] = []
  const seen = new Set<string>()
  const add = (peerId: string, at: number, rest: Pick<Extract<Item, { kind: 'answer' }>, 'outcome'> & Partial<Extract<Item, { kind: 'answer' }>>) => {
    seen.add(peerId)
    out.push({ kind: 'answer', key: `a:${peerId}`, peerId, at, ...rest })
  }
  // The server's own record: it lists a seat once its answer is in and checked, in that order, and a dropped
  // seat with the number of answers that had joined before it. Nothing passes one whose call is not here yet.
  let before = 0
  let held = false
  const gone = (d: Dropped) => {
    if (seen.has(d.peerId)) return
    const e = responses.get(d.peerId) ?? events.find((x) => x.id === d.eventId)
    const settled = settledAt(events.find((x) => x.id === d.eventId) ?? e) ?? end
    if (settled == null) {
      held = d.after != null
      return
    }
    const at = d.after == null ? settled : Math.max(before, settled)
    if (d.after != null) before = at
    add(d.peerId, at, { outcome: 'none', dropped: d, why: noAnswer(turn, e, d), ...(e ? { event: e } : {}) })
  }
  const dropped = turn.dropped ?? []
  const arrivals = turn.arrivals ?? []
  for (let i = 0; i <= arrivals.length && !held; i++) {
    for (const d of dropped) if (!held && d.after != null && (d.after === i || (i === arrivals.length && d.after > i))) gone(d)
    const id = arrivals[i]
    if (held || id == null || seen.has(id)) continue
    const e = responses.get(id)
    if (!answered(e)) {
      if (respondOver) continue
      break
    }
    before = Math.max(before, settledAt(e) ?? before)
    add(id, before, { outcome: 'answered', event: e! })
  }
  for (const d of dropped) if (d.after == null) gone(d)
  for (const p of turn.council.peers) {
    if (seen.has(p.id)) continue
    const e = responses.get(p.id)
    const late = lateState(turn, p.id, e)
    if (late) {
      // §13.6: a result that came after the turn joins at its end; until then the seat is at work.
      if (late.state === 'generating') continue
      const at = late.at ?? end
      if (at != null && over) add(p.id, Math.max(at, end ?? at), { outcome: late.state === 'stored' ? 'late' : 'none', ...(late.state === 'stored' ? {} : { why: late.note || 'no result came' }), ...(e ? { event: e } : {}) })
      continue
    }
    if (!respondOver) continue
    const at = settledAt(e)
    // A turn stopped or broken off settles what was still open at that moment, never before what had already joined.
    const checked = !!e && gatesOn(events, e.id).some((g) => ms(g.receivedAt) != null)
    const when = turn.status === 'error' && !checked ? latest(at, end) : (at ?? end)
    if (when == null) continue
    if (answered(e)) add(p.id, when, { outcome: 'answered', event: e! })
    else add(p.id, when, { outcome: 'none', why: noAnswer(turn, e, undefined), ...(e ? { event: e } : {}) })
  }
  // A stable sort: seats of the same moment keep the order above.
  return out.sort((a, b) => a.at - b.at)
}

export function storyOf(turn: Turn, events: Ev[], matrix: Matrix): Story {
  const { peers } = turn.council
  const over = !isRunning(turn.status)
  const end = ms(turn.finishedAt)
  const responses = responsesOf(turn, events)
  const answers = joined(turn, events, responses)
  const has = new Set(answers.map((a) => a.peerId))
  const inTurn = answers.filter((a) => a.outcome !== 'late' && !(turn.generating ?? []).some((g) => g.peerId === a.peerId))
  const after = answers.filter((a) => !inTurn.includes(a))
  const items: Item[] = [...inTurn]
  const lastAt = inTurn.at(-1)?.at ?? 0

  const single = turn.ranking?.length === 1 && !turn.synthesis
  const graded = [...matrix.values()].some((c) => c.size > 0)
  if (!single && graded && ((turn.ranking?.length ?? 0) > 1 || over)) {
    const at = latest(...events.filter((e) => e.step === 'grade' || e.step === 'extract').map((e) => ms(e.receivedAt)))
    items.push({ kind: 'graded', key: 'graded', at: Math.max(lastAt, at ?? end ?? lastAt) })
  }
  if (over) {
    const how =
      turn.status === 'error' ? (cancelled(turn) ? 'stopped' : 'failed')
      : turn.synthesis ? 'final'
      : turn.stands ? 'stands'
      : turn.unjudged ? 'unjudged'
      : single && peers.length > 1 ? 'only'
      : 'plain'
    items.push({ kind: 'end', key: 'end', at: Math.max(items.at(-1)?.at ?? 0, end ?? 0), how })
  }
  items.push(...after)

  // ---- still at work ----
  const work: Work[] = []
  for (const p of peers) {
    if (has.has(p.id)) continue
    const e = responses.get(p.id)
    work.push({ kind: 'agent', key: `w:${p.id}`, peerId: p.id, ...(e ? { event: e } : {}), text: workText(turn, events, p, e) })
  }
  const story: Story = { items, work }
  const first = answers.find((a) => a.outcome === 'answered')
  if (first) story.first = first.key
  if (over) return story

  const n = peers.length
  const good = inTurn.filter((a) => a.outcome === 'answered').length
  const none = inTurn.length - good
  const open = work.length
  const many = (k: number, one: string, more: string) => (k === 1 ? one : more)
  const soFar = good === n ? (n === 1 ? 'Answered' : `All ${n} answered`) : `${good} of ${n} ${many(n, 'agent', 'agents')} answered${none ? `, ${none} could not` : ''}`
  if ((turn.ranking?.length ?? 0) > 1) {
    // The call that writes: a judging surrogate's brief for its generator is part of it (§13.8).
    const e = [...events].reverse().find((x) => x.step === 'synthesize')
    const id = e ? (e.to.peerId ?? e.from.peerId) : turn.ranking!.find((r) => r.rank === 1)?.peerId
    work.push({ kind: 'writing', key: 'writing', ...(id ? { peerId: id } : {}), ...(e ? { event: e } : {}), text: e && !answered(e) ? callText(e, 'combining the answers') : 'combining the answers' })
    story.waiting = 'The answers are graded. Now they are combined into one'
  } else if (!open && good > 1) {
    const graders = inTurn.filter((a) => a.outcome === 'answered' && !(turn.answersOnly ?? []).includes(a.peerId)).length
    const done = [...matrix.entries()].filter(([, c]) => c.size > 0).length
    work.push({ kind: 'grading', key: 'grading', text: `${Math.min(done, graders)} of ${graders} graders done` })
    story.waiting = `${soFar}. Now the answers are graded`
  } else if (open === 0) story.waiting = `${soFar}. Finishing`
  else if (inTurn.length === 0) story.waiting = `Waiting for ${n} ${many(n, 'agent', 'agents')} to answer`
  else story.waiting = `${soFar}, waiting for the rest`
  return story
}

/** Before the turn is written: the same lines, all starting. */
export const startingStory = (peers: Peer[]): Story => ({
  items: [],
  work: peers.map((p) => ({ kind: 'agent', key: `w:${p.id}`, peerId: p.id, text: 'starting' })),
  waiting: `Waiting for ${peers.length} ${peers.length === 1 ? 'agent' : 'agents'} to answer`,
})

// ---- files ----

/**
 * The files to use beside a final answer: its own, else those its text names, else those of the best-ranked
 * answer that has any. `peerId`: whose answer they come from, when not its own.
 */
export function filesToUse(turn: Pick<Turn, 'synthesis' | 'ranking' | 'stands'>, responses: Map<string, Ev>): { artifacts: Artifact[]; peerId?: string } {
  const own = turn.synthesis?.artifacts ?? []
  if (own.some((a) => !a.lost)) return { artifacts: own }
  const kept = (id: string) => (responses.get(id)?.response.artifacts ?? []).filter((a) => !a.lost)
  const order = turn.stands ? [turn.stands.peerId] : [...(turn.ranking ?? [])].sort((a, b) => a.rank - b.rank).map((r) => r.peerId)
  const text = turn.synthesis?.text ?? ''
  for (const id of order) {
    const named = kept(id).filter((a) => a.name.length > 3 && text.includes(a.name.split('/').pop()!))
    if (named.length) return { artifacts: named, peerId: id }
  }
  const best = order.find((id) => kept(id).length)
  return best ? { artifacts: kept(best), peerId: best } : { artifacts: [] }
}

// ---- results that come after the end ----

/** What came late: "the research", "the video", "the picture", "the file"; "the result" when it is only text. */
export function lateNoun(e: Ev | undefined): string {
  if (e?.bridge?.long) return 'the research'
  const kinds = (e?.response.artifacts ?? []).filter((a) => !a.lost).map((a) => a.kind)
  const noun = { image: 'the picture', video: 'the video', audio: 'the sound' } as Record<string, string>
  return kinds.length ? (noun[kinds[0]!] ?? 'the file') : 'the result'
}

type AnswerItem = Extract<Item, { kind: 'answer' }>
export interface Placed {
  /** The turn's own items, without those that joined under a later prompt. */
  items: Item[]
  /** Results of earlier prompts that came while this one was the last: they join here, by time. `turn`: whose, by index. */
  guests: { turn: number; item: AnswerItem }[]
  /** This turn's results that joined under a later prompt (`turn`, by index). */
  moved: { turn: number; item: AnswerItem }[]
}

/**
 * A result that comes after its turn's end joins at the bottom of the page as it was then: under the last prompt
 * sent by that time, so nothing below its own turn is pushed down. The same live and reopened.
 */
export function placeLate(turns: { startedAt: number | undefined; story: Story }[]): Placed[] {
  const out: Placed[] = turns.map(() => ({ items: [], guests: [], moved: [] }))
  turns.forEach(({ story }, n) => {
    const end = story.items.findIndex((i) => i.kind === 'end')
    story.items.forEach((item, i) => {
      let at = n
      if (end >= 0 && i > end) for (let k = n + 1; k < turns.length; k++) if ((turns[k]!.startedAt ?? Infinity) <= item.at) at = k
      if (at === n || item.kind !== 'answer') out[n]!.items.push(item)
      else {
        out[n]!.moved.push({ turn: at, item })
        out[at]!.guests.push({ turn: n, item })
      }
    })
  })
  return out
}

// ---- the top bar: one dot per agent, one button per prompt ----

export interface Dot {
  key: string
  /** `in`: its answer has joined. `asks`: it stopped to ask the reader something. */
  state: 'waiting' | 'in' | 'failed' | 'asks'
  /** Whose dot; a waiting one is nobody's yet: the next to answer takes it. */
  peerId?: string
  says: string
}

export interface Dots {
  agents: Dot[]
  /** The large one, for the final answer: the agents whose answers are in it, in order of arrival. None for a turn with one agent. */
  final?: { state: 'waiting' | 'in' | 'none'; peerIds: string[]; says: string }
}

/** The dots of a turn: filled in the order the answers joined, then gray ones for the agents still at work. */
export function dotsOf(turn: Pick<Turn, 'council' | 'ranking' | 'stands'>, story: Story): Dots {
  const { peers } = turn.council
  const came = story.items.filter((i) => i.kind === 'answer')
  const agents: Dot[] = came.map((i) => {
    const who = agentLabel(peers.find((p) => p.id === i.peerId), i.event)
    if (i.outcome !== 'none') return { key: i.key, state: 'in', peerId: i.peerId, says: `${who} answered` }
    const asks = asksYou(i.event)
    return { key: i.key, state: asks ? 'asks' : 'failed', peerId: i.peerId, says: asks ? `${who} asks you something` : `${who} ${i.why ?? 'did not answer'}` }
  })
  for (let n = came.length; n < peers.length; n++) agents.push({ key: `waiting:${n}`, state: 'waiting', says: 'an agent still at work' })
  if (peers.length < 2) return { agents }
  const end = story.items.find((i) => i.kind === 'end')
  if (!end) return { agents, final: { state: 'waiting', peerIds: [], says: 'the final answer is still to come' } }
  const ranked = new Set(turn.ranking?.map((r) => r.peerId))
  const one = turn.stands?.peerId ?? turn.ranking?.[0]?.peerId
  if (end.how === 'final') return { agents, final: { state: 'in', peerIds: came.filter((i) => ranked.has(i.peerId)).map((i) => i.peerId), says: 'the final answer' } }
  if ((end.how === 'stands' || end.how === 'only') && one) return { agents, final: { state: 'in', peerIds: [one], says: 'the answer that stands' } }
  return { agents, final: { state: 'none', peerIds: [], says: 'no final answer' } }
}

export type PromptState = 'running' | 'stopping' | 'done' | 'stopped' | 'failed'
export const promptState = (turn: Pick<Turn, 'status' | 'cancelRequested' | 'error'>): PromptState =>
  isRunning(turn.status) ? (turn.cancelRequested ? 'stopping' : 'running') : turn.status === 'done' ? 'done' : cancelled(turn) ? 'stopped' : 'failed'

/**
 * The earlier prompts (by number) that were still unfinished when this one was sent. The server passes on
 * only finished turns, so its agents may not know their answers. The same live and reopened.
 */
export function unfinishedBefore(turns: Pick<Turn, 'status' | 'startedAt' | 'finishedAt'>[], sentAt: number | undefined): number[] {
  if (sentAt == null) return []
  return turns.flatMap((t, i) => (isRunning(t.status) || (ms(t.finishedAt) ?? 0) > sentAt ? [i + 1] : []))
}

// ---- an agent's latest step ----

type Does = 'search' | 'page' | 'wrote' | 'ran' | 'read' | 'other'

/** What a tool call does, from the tool's name; names differ by program, so an unknown one stays 'other'. */
export function toolDoes(name: string | undefined): Does {
  const n = (name ?? '').toLowerCase()
  if (/grep|glob|find_files|search_files|codebase/.test(n)) return 'read'
  if (/search/.test(n)) return 'search'
  if (/fetch|browse|open_url|navigate|extract|webpage/.test(n)) return 'page'
  if (/write|edit|patch|create_file|save/.test(n)) return 'wrote'
  if (/bash|shell|terminal|exec|command|python|run_code|code_interpreter|code_execution/.test(n)) return 'ran'
  if (/read|view|cat\b|list_files|list_dir|\bls\b/.test(n)) return 'read'
  return 'other'
}

const clip = (s: string, max: number) => {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one
}

/** One argument of a call, by the first of these names it carries. */
function arg(text: string, names: string[]): string | undefined {
  try {
    const o = JSON.parse(text) as Record<string, unknown>
    if (typeof o === 'string') return o
    for (const k of names) {
      const v = o?.[k]
      if (typeof v === 'string' && v.trim()) return v
      if (Array.isArray(v) && typeof v[0] === 'string') return v[0]
    }
  } catch {
    // Not JSON: a program may write its query as plain text.
    if (text && !/^[[{]/.test(text.trim()) && text.length < 200) return text
  }
  return undefined
}

const fileOf = (path: string | undefined) => path?.split(/[\\/]/).pop()

/** onebrowser's one-word states (§14.3) as a person would say them; anything longer is shown as written. */
const STATUS: Record<string, string> = { taken: 'getting ready', opened: 'getting ready', selected: 'getting ready', sent: 'working', generating: 'writing its answer', finished: 'finishing' }

function doingText(t: TraceItem): string {
  if (t.kind === 'reasoning') return 'thinking'
  if (t.kind === 'message') return 'writing its answer'
  if (t.kind === 'status') return STATUS[t.text.trim().toLowerCase()] ?? clip(t.text.replace(/^bloomwinnow: /, ''), 80)
  switch (toolDoes(t.name)) {
    case 'search': {
      const q = arg(t.text, ['query', 'q', 'queries', 'search_query'])
      return q ? `searching the web for “${clip(q, 60)}”` : 'searching the web'
    }
    case 'page': {
      const u = arg(t.text, ['url', 'urls', 'uri'])
      const host = u && /^https?:\/\/([^/?#]+)/.exec(u)?.[1]?.replace(/^www\./, '')
      return host ? `reading ${host}` : 'reading a web page'
    }
    case 'wrote': {
      const f = fileOf(arg(t.text, ['path', 'file_path', 'filename', 'file']))
      return f ? `writing ${clip(f, 40)}` : 'writing a file'
    }
    case 'ran':
      return 'running a command'
    case 'read': {
      const f = fileOf(arg(t.text, ['path', 'file_path', 'filename', 'file']))
      return f ? `reading ${clip(f, 40)}` : 'looking through files'
    }
    default:
      return t.name ? `using ${clip(t.name, 40)}` : 'using a tool'
  }
}

/** Every step of a call in plain words, with its time, for an opened line. What a tool gave back is on the call's own card. */
export function stepRows(e: Pick<RunEvent, 'trace'> | undefined): { at?: number; text: string }[] {
  return (e?.trace ?? []).filter((t) => t.kind !== 'output' && t.kind !== 'message').map((t) => ({ ...(ms(t.at) != null ? { at: ms(t.at)! } : {}), text: doingText(t) }))
}

/** What an open call is doing now: its latest step, and which step that is once there are several. */
function callText(e: Ev, writing: string): string {
  if (e.bridge && e.status === 'awaiting' && e.bridge.status !== 'running' && ms(e.bridge.startedAt) == null) return 'waiting for its turn'
  const long = researching(e)
  if (long) return `researching${long.nextCheckAt != null ? `, next look at ${hhmm(long.nextCheckAt)}` : ''}`
  if (e.response.text) return writing
  const calls = (e.trace ?? []).filter((t) => t.kind === 'call')
  // An output says only that the call before it is over.
  const last = [...(e.trace ?? [])].reverse().find((t) => t.kind !== 'output')
  if (last) return `${doingText(last)}${calls.length > 1 ? `, step ${calls.length}` : ''}`
  return e.bridge && ms(e.bridge.startedAt) == null ? 'waiting for its turn' : e.attempt > 1 ? 'trying again' : e.bridge ? 'working' : 'starting'
}

function workText(turn: Turn, events: Ev[], p: Peer, e: Ev | undefined): string {
  const late = lateState(turn, p.id, e)
  if (late?.state === 'generating')
    return ['still making it', late.giveUpAt != null ? `gives up at ${hhmm(late.giveUpAt)}` : '', late.mayBill ? 'may be billed to your key even if it comes too late' : ''].filter(Boolean).join(', ')
  if (!e) return turn.status === 'queued' ? 'starting' : 'waiting for its turn'
  if (answered(e)) return gatesOn(events, e.id).some((g) => g.parsed?.gate?.kind === 'question') ? 'asked a question, answered for you' : 'answered, being checked'
  if (e.status === 'error') return 'trying another way'
  if (e.from.role === 'secretary') return 'asked a question, answered for you, writing again'
  return callText(e, 'writing its answer')
}

// ---- lines about what has joined ----

/** The first sentence of an answer, without its markdown, for its one line. */
export function firstSentence(text: string): string {
  const plain = text
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .split('\n')
    .map((l) => l.replace(/^\s*(#{1,6}\s+|[-*+]\s+|>\s*|\d+[.)]\s+)/, '').trim())
    .filter((l) => l && !/^([-*_=|:]\s*)+$/.test(l))
    .map((l) => l.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/(\*\*|__|`)/g, '').replace(/(^|\s)[*_](\S.*?\S)[*_](?=\s|[.,;:!?]|$)/g, '$1$2'))
  const line = plain[0] ?? ''
  // A full stop ends it, but not one right after a single letter ("e.g.", "J. Smith") or a few words in.
  // (Older Safari can't read a pattern that looks back.)
  for (const m of line.matchAll(/[.!?](?=\s|$)|[。！？]/g)) {
    const head = line.slice(0, m.index)
    if (head.length > 12 && !/(^|[\s.])\w$/.test(head)) return clip(m[0] === '.' ? head : head + m[0], 200)
  }
  return clip(line.replace(/[.。:]$/, ''), 200)
}

/** "wrote 1 file", "ran 3 commands": what an agent's tool calls add up to. */
const COUNTED: [Does, (n: number) => string][] = [
  ['search', (n) => (n === 1 ? 'searched the web once' : n === 2 ? 'searched the web twice' : `searched the web ${n} times`)],
  ['page', (n) => `read ${n} web ${n === 1 ? 'page' : 'pages'}`],
  ['read', (n) => (n === 1 ? 'looked at files once' : `looked at files ${n} times`)],
  ['ran', (n) => `ran ${n} ${n === 1 ? 'command' : 'commands'}`],
  ['wrote', (n) => `wrote ${n} ${n === 1 ? 'file' : 'files'}`],
]

/** "9 steps: searched the web twice, ran 3 commands"; undefined for a call that used no tool. */
export function stepsLine(e: Pick<RunEvent, 'trace' | 'toolCalls'> | undefined): string | undefined {
  const calls = (e?.trace ?? []).filter((t) => t.kind === 'call')
  const total = Math.max(calls.length, e?.toolCalls ?? 0)
  if (!total) return undefined
  const by = new Map<Does, number>()
  const files = new Set<string>()
  for (const c of calls) {
    const does = toolDoes(c.name)
    // A file written twice is one file.
    const path = does === 'wrote' ? arg(c.text, ['path', 'file_path', 'filename', 'file']) : undefined
    if (path && files.has(path)) continue
    if (path) files.add(path)
    by.set(does, (by.get(does) ?? 0) + 1)
  }
  const parts = COUNTED.flatMap(([k, say]) => (by.get(k) ? [say(by.get(k)!)] : []))
  return `${total} ${total === 1 ? 'step' : 'steps'}${parts.length ? `: ${parts.join(', ')}` : ''}`
}

const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`)

/** A seat's short name in this turn: its agent alone, or with its model where two seats have the same agent. */
export function seatName(turn: Pick<Turn, 'council'>, responses: Map<string, Ev>, id: string): string {
  const p = peerById(turn, id)
  const short = agentName(p)
  const twice = turn.council.peers.filter((x) => agentName(x) === short).length > 1
  return twice || short === 'free' ? agentLabel(p, responses.get(id)) : short
}

/** "the answer from claude code came out best". */
export function gradedLine(turn: Turn, responses: Map<string, Ev>): string {
  const best = (turn.ranking ?? []).filter((r) => r.rank === 1).map((r) => seatName(turn, responses, r.peerId))
  if (!best.length) return 'the grading was not finished'
  return best.length === 1 ? `the answer from ${best[0]} came out best` : `the answers from ${list(best)} came out equal`
}

const NUMBERS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']
/** "combined the three answers". */
export const combinedLine = (n: number) => `combined the ${NUMBERS[n] ?? n} answers`

/**
 * "How this answer was made: 14 calls, 9 steps, 3 graders, no extra cost". The cost is left out while a
 * provider still owes it, so the line never changes once it stands.
 */
export function madeLine(turn: Turn, events: Ev[], matrix: Matrix): string {
  const steps = events.reduce((n, e) => n + (e.toolCalls ?? 0), 0)
  const graders = [...matrix.values()].filter((c) => c.size > 0).length
  const cost = events.reduce((n, e) => n + (e.response.usage?.cost ?? 0), 0)
  const parts = [
    `${events.length} ${events.length === 1 ? 'call' : 'calls'}`,
    steps ? `${steps} ${steps === 1 ? 'step' : 'steps'}` : '',
    graders ? `${graders} ${graders === 1 ? 'grader' : 'graders'}` : '',
    events.some((e) => e.costLookup || e.awaiting) ? '' : cost > 0 ? `$${cost < 0.01 ? cost.toPrecision(2) : cost.toFixed(2)}` : 'no extra cost',
  ]
  return `${turn.synthesis || turn.stands || turn.ranking?.length === 1 ? 'How this answer was made' : 'What was done'}: ${parts.filter(Boolean).join(', ')}`
}

/** "2:15:31 PM", as the reader's own device writes the time. */
export const wallTime = (t: number) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })

/** Whole seconds, so a running clock ticks evenly: "3 s", "4 min 50 s", "1 h 5 min". */
export const span = (d: number) => {
  const s = Math.floor(Math.max(0, d) / 1000)
  return s < 60 ? `${s} s` : s < 3600 ? gapText(s * 1000) : fmtDuration(s * 1000)
}
