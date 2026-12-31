/** Pure helpers that turn a turn and its events into what the transcript shows. */
import type { CouncilSnapshot, GateDecision, Grade, RankEntry, RunEvent, Stamp, Turn } from './run-types'
import { canonicalRootId } from './catalog'
import { bridgeSplit, programFailReason, type BridgeSplit } from './bridge-call'
import { localUntil } from './bridge-view'
import { collapsedLabel, expandedPath, inkFor, normalizePeer, shownModel, shownText, vendorFromId, ZEBRA, type Peer } from './council'

type Ev = RunEvent & { id: string }

export const ms = (s: Stamp | undefined): number | undefined =>
  s == null ? undefined : typeof s === 'number' ? s : s.toMillis()

const pad = (n: number, w = 2) => String(n).padStart(w, '0')

/** Local wall-clock time with milliseconds: HH:MM:SS.mmm. */
export function clock(t: number | undefined): string {
  if (t == null) return '—'
  const d = new Date(t)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`
}

/** Background and ink for a peer's chip color (the secretary's zebra included). */
export function chipStyle(peer: Peer | undefined): { background: string; color: string } {
  if (!peer) return { background: 'var(--muted)', color: 'var(--muted-foreground)' }
  if (peer.color === ZEBRA) return { background: ZEBRA, color: '#0b0f1a' }
  return { background: peer.color, color: inkFor(peer.color) }
}

/** Short chip text for a snapshot peer: vendor of its model. */
export const vendorLabel = (peer: Peer | undefined) => vendorFromId(peer?.model) ?? peer?.model ?? '?'

export function peerById(turn: Pick<Turn, 'council'>, id: string | undefined): Peer | undefined {
  if (!id) return undefined
  return id === turn.council.secretary.id ? turn.council.secretary : turn.council.peers.find((p) => p.id === id)
}

/**
 * The chip whose model each event called: `to.peerId`, else a non-user `from.peerId`,
 * else (respond, safety only) the first council peer with that model not yet matched;
 * retries of an already matched call stay with that peer.
 */
export function targetPeers(turn: Turn, events: Ev[]): Map<string, string> {
  const out = new Map<string, string>()
  const taken = new Set<string>()
  for (const e of events) {
    // A secretary-initiated re-call (§9.2) still belongs to the peer it re-calls, never the secretary.
    let id = e.to.peerId ?? (e.from.role === 'council' ? e.from.peerId : undefined)
    if (!id && e.step === 'respond') {
      const same = turn.council.peers.filter((p) => p.model === e.to.model)
      id = (e.attempt > 1 ? same.find((p) => taken.has(p.id))?.id : undefined) ?? same.find((p) => !taken.has(p.id))?.id
    }
    if (id) {
      out.set(e.id, id)
      if (e.step === 'respond') taken.add(id)
    }
  }
  return out
}

export interface Cell {
  grade: Grade
  favorable?: string
  unfavorable?: string
  selfGrade: boolean
  /** A second grade of the same pair (test-retest), not used for ranking. */
  retest?: Grade
  eventId?: string
  /** §13.1: the response had a lost artifact; the grader judged what it could see. */
  partial?: boolean
}

/** grader peerId → receiver peerId → cell. First grade wins; retests are kept beside it. */
export type Matrix = Map<string, Map<string, Cell>>

const sameMap = (a?: Record<string, string>, b?: Record<string, string>) =>
  !!a && !!b && JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort())

/** Who a parsed result grades for: `parsed.graderPeerId`, else the grade event's sender, else (extract) the nearest earlier unparsed grade event with the same blind map. */
function graderOf(e: Ev, events: Ev[]): string | undefined {
  if (e.parsed?.graderPeerId) return e.parsed.graderPeerId
  if (e.step === 'grade') return e.from.peerId
  if (e.step !== 'extract') return undefined
  if (e.parsed?.forEventId) return events.find((x) => x.id === e.parsed!.forEventId)?.from.peerId
  for (let i = events.indexOf(e) - 1; i >= 0; i--) {
    const g = events[i]!
    if (g.step === 'grade' && !g.parsed && sameMap(g.request.blind?.labels, e.request.blind?.labels)) return g.from.peerId
  }
  return undefined
}

export const ownGradeLeftOut = (ranking: Turn['ranking'], grader: string, receiver: string): boolean => grader === receiver && !!ranking && !ranking.find((r) => r.peerId === receiver)?.grades[grader]

export function gradeMatrix(turn: Turn, events: Ev[]): Matrix {
  const m: Matrix = new Map()
  const col = (g: string) => m.get(g) ?? m.set(g, new Map()).get(g)!
  for (const e of events) {
    if (!e.parsed?.grades?.length) continue
    const grader = graderOf(e, events)
    if (!grader) continue
    const c = col(grader)
    for (const g of e.parsed.grades) {
      const prev = c.get(g.peerId)
      if (prev) {
        if (g.retest || prev.grade !== g.grade) prev.retest = g.grade
        continue
      }
      c.set(g.peerId, {
        grade: g.grade,
        favorable: g.favorable,
        unfavorable: g.unfavorable,
        selfGrade: !!g.selfGrade || g.peerId === grader,
        eventId: e.id,
        ...(g.partial ? { partial: true } : {}),
      })
    }
  }
  // Letters the ranking used but no event carried (e.g. events not loaded yet).
  for (const r of turn.ranking ?? []) {
    for (const [grader, grade] of Object.entries(r.grades)) {
      const c = col(grader)
      if (!c.has(r.peerId)) c.set(r.peerId, { grade, selfGrade: grader === r.peerId })
      // §13.3: the ranking also names graders who saw this output only in part.
      if (r.partial?.includes(grader)) c.get(r.peerId)!.partial = true
    }
  }
  return m
}

/** A grade that is not in the matrix, in plain words: a grader whose call failed, or one skipped cell. */
export interface GradeGap {
  graderPeerId: string
  /** The skipped cell's response; absent for a grader whose whole grade failed. */
  peerId?: string
  kind: 'failed' | 'skipped'
  text: string
}

/**
 * Why a failed grade call graded nothing, from its event: the bridge's refusal without its
 * "bridge: unavailable: " head or its "Trying again … will not help" tail, else the error as written.
 */
export function gradeFailText(e: Pick<RunEvent, 'error'> & { bridge?: Pick<NonNullable<RunEvent['bridge']>, 'status' | 'code'> & Partial<Pick<NonNullable<RunEvent['bridge']>, 'kind' | 'until' | 'site'>> }, now = Date.now()): string {
  let msg = (e.error ?? '').trim()
  if (!e.bridge && !/^bridge:/.test(msg)) return `its call failed (${msg || 'no reason recorded'})`
  if (e.bridge?.code === 'unavailable' && e.bridge.kind === 'elsewhere') return 'the site is in use on another of your machines; nothing was sent'
  if (e.bridge?.status === 'expired' && e.bridge.kind === 'not_served') return 'no machine of yours that is on serves it'
  if (e.bridge?.status === 'expired') return 'the bridge did not answer within the deadline'
  // §14.11b a program seat whose plan's allowance was used up (detail.kind `allowance`), with its reset time when stated.
  if (e.bridge?.kind === 'allowance') {
    const until = typeof e.bridge.until === 'string' ? Date.parse(e.bridge.until) : NaN
    return `the plan's allowance was used up${Number.isFinite(until) ? ` (until ${localUntil(until, now)})` : ''}`
  }
  const program = programFailReason(e.bridge, e.error)
  if (program) return program
  msg = msg.replace(/^bridge:\s*/, '')
  const code = e.bridge?.code ?? /^([a-z_]+): /.exec(msg)?.[1]
  if (code && msg.startsWith(`${code}: `)) msg = msg.slice(code.length + 2)
  else if (code && msg === code) msg = ''
  msg = msg.replace(/\s*Trying again\b[^.]*\bwill not help\.?\s*$/i, '').replace(/\.\s*$/, '')
  // Multi-node phase 0: the node that took the request stopped renewing its lease; a seat error like `unavailable`.
  if (code === 'node_lost') return 'the machine running it stopped answering, so the call was not sent again (node_lost)'
  if (code === 'unavailable') return msg ? `the bridge refused it (${msg})` : 'the bridge refused it'
  if (code) return `the bridge could not run it (${[code, msg].filter(Boolean).join(': ')})`
  return msg || 'the bridge gave no reason'
}

export function gradeGaps(turn: Pick<Turn, 'status' | 'skipped' | 'council'>, events: Ev[], graders: Peer[], matrix: Matrix, named?: (id: string) => string): GradeGap[] {
  if (turn.status !== 'synthesizing' && turn.status !== 'done' && turn.status !== 'error') return []
  const name = (id: string) => {
    if (named) return named(id)
    const p = peerById(turn, id)
    return p ? collapsedLabel(p) : id
  }
  const out: GradeGap[] = []
  for (const g of graders) {
    if (matrix.get(g.id)?.size) continue
    const last = [...events].reverse().find((e) => e.step === 'grade' && (e.parsed?.graderPeerId ?? e.from.peerId) === g.id)
    if (last?.status !== 'error') continue
    out.push({ graderPeerId: g.id, kind: 'failed', text: `${name(g.id)} did not grade: ${gradeFailText(last)}` })
  }
  const shown = new Set(graders.map((g) => g.id))
  for (const c of turn.skipped ?? []) {
    if (c.reason === 'prompt' || !shown.has(c.graderPeerId)) continue
    out.push({ graderPeerId: c.graderPeerId, peerId: c.peerId, kind: 'skipped', text: `${name(c.graderPeerId)} did not grade ${name(c.peerId)}'s answer: ${c.reason}` })
  }
  return out
}

/** "#2", or "#1 tie" when another ranked peer shares the rank (the engine allows ties). */
export function rankText(entry: RankEntry, ranking: RankEntry[] | undefined): string {
  const tied = (ranking ?? []).some((r) => r.peerId !== entry.peerId && r.rank === entry.rank)
  return `#${entry.rank}${tied ? ' tie' : ''}`
}

export interface PhaseSummary {
  step: RunEvent['step']
  calls: number
  loops: number
  tools: number
  /** First sentAt and last receivedAt of the step's events (last is undefined while one is still open). */
  first?: number
  last?: number
  open: boolean
  bridge?: BridgeSplit
}

/** Per-step totals derived from events, in pipeline order, for steps that have any events. */
export function phases(events: RunEvent[]): PhaseSummary[] {
  const order: RunEvent['step'][] = ['respond', 'gate', 'grade', 'extract', 'synthesize']
  return order.flatMap((step) => {
    const es = events.filter((e) => e.step === step)
    if (!es.length) return []
    const sents = es.map((e) => ms(e.sentAt)).filter((x): x is number => x != null)
    const gots = es.map((e) => ms(e.receivedAt)).filter((x): x is number => x != null)
    return [{
      step,
      calls: es.length,
      loops: es.reduce((n, e) => n + (e.loops ?? 1), 0),
      tools: es.reduce((n, e) => n + (e.toolCalls ?? 0), 0),
      first: sents.length ? Math.min(...sents) : undefined,
      last: gots.length ? Math.max(...gots) : undefined,
      // An awaiting media job (§13.6) is not an open call: the step ended, the sweep picks it up.
      open: es.some((e) => ms(e.receivedAt) == null && e.status !== 'awaiting'),
      // §14.6: the step's bridge calls, split into waiting to be taken and the seat turn itself.
      ...(bridgeSplit(es) ? { bridge: bridgeSplit(es)! } : {}),
    }]
  })
}

/** "1 loop", "3 loops". */
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/** The gate decision recorded for a given event (the secretary's verdict on that reply). */
export function gateFor(events: RunEvent[], eventId: string): GateDecision | undefined {
  for (const e of events) if (e.step === 'gate' && e.parsed?.gate?.forEventId === eventId) return e.parsed.gate
  return undefined
}

/** The route a produced output actually took, as its chip shows it. */
export interface OutputRoute {
  /** Expanded chip: host/@free/model on @free, the root's own path elsewhere. */
  expanded: string
  /** Collapsed chip: vendor@free, or harness\vendor. */
  collapsed: string
  /** The vendor alone (grade matrix headers). */
  vendor: string
  /** The model called: a catalog entry id when known, else the host's own id. */
  model?: string
  /** The host that served the call; absent before the call exists. */
  host?: string
  /** The seat's model, when the text came from a substitute (§10.3). */
  substituteFor?: string
  /** An agent run's answering model, when the runner's free fallback replaced the seat's. */
  answeredBy?: string
  /** The host it answered on, when not OpenRouter (z.ai). */
  answeredHost?: string
  /** The seat cascades across free sources (@free), so its host varies per call. */
  cascade: boolean
}

export function outputRoute(peer: Peer | undefined, e?: Pick<RunEvent, 'to' | 'from'> & { response?: { model?: string; host?: string } }): OutputRoute {
  const cascade = canonicalRootId(peer?.root) === 'free'
  if (!e?.to.model) {
    return {
      expanded: peer ? expandedPath(peer) : '?',
      collapsed: peer ? collapsedLabel(peer) : '?',
      vendor: vendorLabel(peer),
      ...(peer?.model ? { model: shownModel(peer.model) } : {}),
      cascade,
    }
  }
  const labelled = substitutedFrom(e.from.label)
  const answeredBy = e.response?.model
  const answeredHost = e.response?.host
  const model = answeredBy ?? e.to.entry ?? (cascade && !labelled && peer?.model ? peer.model : e.to.model)
  const substituteFor = labelled ?? (e.to.entry && peer?.model && e.to.entry !== peer.model ? peer.model : undefined)
  // Display only: a `label:` id shows as its label (shownModel).
  const vendor = vendorFromId(model) ?? shownModel(model)
  const shown: Peer | undefined = peer && { ...peer, model }
  return {
    expanded: cascade
      ? `${e.to.host}/@free/${model}`
      : shown
        ? answeredHost
          ? expandedPath(shown).replace('/openrouter.com/', `/${answeredHost}/`)
          : expandedPath(shown)
        : shownText(`${e.to.host}/${model}`),
    collapsed: cascade ? `${vendor}@free` : shown ? collapsedLabel(shown) : vendor,
    vendor,
    model: shownModel(model),
    host: e.to.host,
    ...(substituteFor ? { substituteFor: shownModel(substituteFor) } : {}),
    ...(answeredBy ? { answeredBy: shownModel(answeredBy) } : {}),
    ...(answeredHost ? { answeredHost } : {}),
    cascade,
  }
}

/** "substitute for <model>" in an event's from.label (§10.3), or undefined. */
export function substitutedFrom(label: string): string | undefined {
  return /substitute for (\S+)/.exec(label)?.[1]
}

/** A turn saved by an older build, with its council's root ids read under the current ids. */
export function normalizeTurn<T extends { council: CouncilSnapshot }>(t: T): T {
  const c = t.council
  if (!c) return t
  return { ...t, council: { ...c, secretary: normalizePeer(c.secretary), peers: c.peers.map(normalizePeer) } }
}
