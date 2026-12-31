import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, ChevronRight, Loader2 } from 'lucide-react'
import { shownModel, shownText, type Peer } from '../council/council'
import type { AttachmentMeta } from '../council/run-types'
import { hasOutput, outputCopy } from '../council/artifacts'
import { filesOfTurns, notJudged, partialLines, promptAsides, unreadText, unseenOnCall, unseenText, writerStoodIn, writersFailed, WRITER_REASONS, pagesOnCall, passedOverText, writerPassedOver } from '../council/prompt-files'
import { costText, fmtDuration, lateSeats } from '../council/late'
import { bySurrogate, isBrief, judgeLabel, judgeWrote, surrogateOf } from '../council/surrogate'
import { isRunning, parkedView } from '../council/parked'
import { thinkingRecorded } from '../council/bridge'
import { askedRows, hhmm, researching, researchingText } from '../council/long'
import { ACTIONS_NOT_SHOWN, COULD_ACT_TITLE, MAY_HAVE_ACTED, actionsOf, allowedUnreported, couldAct, mayHaveActed, memorySavedLine, noPictureLine, splitText, toolTag } from '../council/bridge-call'
import { textOnlySeat } from '../council/catalog'
import { FileLine, Files } from './Files'
import { chipStyle, clock, gateFor, gradeGaps, gradeMatrix, ms, outputRoute, peerById, phases, plural, targetPeers, type Matrix } from '../council/run-view'
import { agentLabel, asksYou, combinedLine, filesToUse, firstSentence, gradedLine, lateNoun, madeLine, placeLate, responsesOf, seatName, span, startingStory, stepRows, stepsLine, storyOf, unfinishedBefore, wallTime, type Item, type Placed, type Story, type Work } from '../council/story'
import { foldOf, setFold } from '../council/folds'
import type { EventView, PendingPrompt, TurnView } from '../hooks/useConversation'
import { FinishAtSite, OwnerAnswers } from './OwnerAnswers'
import { AuditCard, CopyButton, Expandable, PromptFilesContext } from './AuditCard'
import { GradeMatrix, type Served } from './GradeMatrix'
import { ProgressBar, useView } from './ProgressBar'
import { Prose } from './Prose'

/*
 * The screen after go (run contract §5): the prompt, then everything in the order it happened. What
 * has joined doesn't move, grow or gain labels; agents at work are one line each, under it. Only an
 * agent's label is colored.
 */

const Streaming = () => <Loader2 size={13} className="animate-spin text-muted-foreground" />

/** The agent that wrote an answer, in its seat's color: the one colored thing on the page. */
const AgentLabel = ({ peer, event, verbose }: { peer: Peer | undefined; event?: EventView; verbose: boolean }) => {
  const route = outputRoute(peer, event)
  return (
    <span data-agent className="rounded-md px-1.5 py-0.5 text-[13px] leading-5 font-semibold break-words" style={chipStyle(peer)} title={verbose ? `model: ${route.model ?? '?'}` : route.expanded}>
      {verbose ? route.expanded : agentLabel(peer, event)}
    </span>
  )
}

const Turning = ({ open }: { open: boolean }) => <ChevronRight size={14} aria-hidden className={`mt-[5px] shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-90' : ''}`} />

/** A card's open or folded state: as the reader left it, else as it starts. */
function useFold(id: string, starts: boolean): [boolean, () => void] {
  const [open, setOpen] = useState(() => foldOf(id) ?? starts)
  const toggle = useCallback(() => {
    setFold(id, !open)
    setOpen(!open)
  }, [id, open])
  return [open, toggle]
}

/** One gray line that opens to the machinery behind it. */
function Fold({ line, children }: { line: string; children: () => ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="mt-2">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex items-start gap-1 text-left text-[13px] leading-5 text-muted-foreground hover:text-foreground">
        <ChevronRight size={13} aria-hidden className={`mt-1 shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
        <span>{line}</span>
      </button>
      {open && <div className="mt-2 flex flex-col gap-1.5">{children()}</div>}
    </div>
  )
}

const Gray = ({ children }: { children: ReactNode }) => <div className="mt-1 text-[13px] leading-5 break-words text-muted-foreground">{children}</div>

/**
 * A row: its triangle, label, what it says and when. In a narrow panel what it says goes under the
 * label, on one line of its own, and the time of day gives way to how long it took.
 */
function Row({ open, onToggle, label, says, whole, at, took, live, children }: { /** What it says is the point of the row: a narrow panel wraps it. */ whole?: boolean; open: boolean; onToggle: () => void; label: ReactNode; says?: string; at?: number; took?: number; /** Still at work: the time runs. */ live?: boolean; children?: ReactNode }) {
  return (
    <>
      <button type="button" aria-expanded={open} onClick={onToggle} className="flex w-full items-start gap-2 text-left">
        <Turning open={open} />
        <span className="flex min-w-0 flex-1 flex-wrap items-start gap-x-3 gap-y-1">
          <span className="min-w-0 max-w-full">{label}</span>
          {says && <span className={`order-last min-w-0 basis-full ${whole ? 'line-clamp-4 break-words' : 'truncate'} text-[15px] leading-6 text-muted-foreground @xl:order-none @xl:flex-1 @xl:basis-0`}>{says}</span>}
          <span className="ml-auto shrink-0 text-[13px] leading-6 text-muted-foreground tabular-nums">
            {at != null && <span className="hidden @xl:inline">{wallTime(at)}{took != null ? ' · ' : ''}</span>}
            {took != null && <span {...(live ? { 'data-clock': true } : {})}>{span(took)}</span>}
            {at != null && took == null && <span className="@xl:hidden">{wallTime(at)}</span>}
          </span>
        </span>
      </button>
      {open && children}
    </>
  )
}

/**
 * The prompt: its text, then its files (§13.9). Once the first leg has ingested a file it shows
 * as any artifact does (a lost one says why); until then its name with "reading…", or why it was
 * never read (the turn cancelled first, or ended without it).
 */
function PromptBlock({ prompt, attachments, turn, at, unfinished }: { unfinished: number[]; prompt: string; attachments: AttachmentMeta[]; /** The turn, or 'pending' before it is written. */ turn: Parameters<typeof unreadText>[0]; at?: number }) {
  const unread = unreadText(turn)
  const files = attachments.filter((a) => a.upload || a.artifact)
  // Turns from before §13.9 carry names only.
  const named = attachments.filter((a) => !a.upload && !a.artifact)
  return (
    <div className="flex flex-col gap-2 border-b border-border pb-5">
      <div className="flex flex-wrap items-start justify-end gap-x-3">
        <div className="min-w-0 flex-1 basis-56 text-[17px] leading-7 break-words whitespace-pre-wrap select-text">{prompt}</div>
        {at != null && <span className="shrink-0 text-[13px] leading-7 text-muted-foreground tabular-nums">{wallTime(at)}</span>}
      </div>
      {unfinished.length > 0 && <Gray>Sent before {unfinished.length > 2 ? `${unfinished.length} earlier prompts` : unfinished.map((n) => `P${n}`).join(' and ')} had finished, so its agents may not know {unfinished.length > 1 ? 'those answers' : 'that answer'}</Gray>}
      {named.length > 0 && <div className="text-xs text-muted-foreground">{named.map((a) => a.name).join(' · ')}</div>}
      {files.length > 0 && (
        <div className="flex max-w-full flex-col gap-2 self-start [&_[data-files]]:mt-0" aria-label="the prompt's files">
          {files.map((a, i) =>
            // The same line before and after it is read, so nothing under the prompt moves.
            a.artifact ? <Files key={i} artifacts={[{ ...a.artifact, name: a.artifact.name || a.name }]} lines prompt /> : <FileLine key={i} name={a.name} note={<>{unread.spin && <Streaming />} {unread.text}</>} />,
          )}
        </div>
      )}
    </div>
  )
}

/** Everything a turn's rows read, worked out once. */
interface TurnParts {
  turn: TurnView
  responses: Map<string, EventView>
  targets: Map<string, string>
  matrix: Matrix
  verbose: boolean
  cleanview: boolean
}

/** Calls as audit cards, in send order (hidden while cleanview is on). */
function Calls({ parts, events }: { parts: TurnParts; events: EventView[] }) {
  if (!events.length) return null
  if (parts.cleanview) return <Gray>{plural(events.length, 'call')}, hidden while cleanview is on (the switch is under the prompt box)</Gray>
  return (
    <>
      {events.map((e) => (
        <AuditCard key={e.id} event={e} turn={parts.turn} events={parts.turn.events} peer={peerById(parts.turn, parts.targets.get(e.id) ?? e.from.peerId)} />
      ))}
    </>
  )
}

/** One seat's own calls: its answers, their checks by the secretary. */
const callsOf = (parts: TurnParts, peerId: string) => {
  const own = parts.turn.events.filter((e) => e.step === 'respond' && parts.targets.get(e.id) === peerId)
  const ids = new Set(own.map((e) => e.id))
  return parts.turn.events.filter((e) => ids.has(e.id) || (e.step === 'gate' && ids.has(e.parsed?.gate?.forEventId ?? '')))
}

/** An agent's steps in plain words, in order. */
function Steps({ event }: { event: EventView | undefined }) {
  const rows = stepRows(event)
  if (!rows.length) return null
  return (
    <ol className="max-h-72 overflow-auto text-[13px] leading-6 text-muted-foreground">
      {rows.map((r, i) => (
        <li key={i} className="flex gap-3">
          <span className="w-20 shrink-0 tabular-nums">{r.at != null ? wallTime(r.at) : ''}</span>
          <span className="min-w-0 break-words">{r.text}</span>
        </li>
      ))}
    </ol>
  )
}

/** What stands behind an answer, as gray lines: how it was run, what it cost. */
function facts(peer: Peer | undefined, e: EventView | undefined): string[] {
  if (!e) return []
  const route = outputRoute(peer, e)
  const sent = ms(e.sentAt)
  const got = ms(e.receivedAt)
  const tools = e.bridge ? toolTag(e.request.raw, e.bridge.by) : undefined
  const cost = costText(e)
  return [
    /\?\//.test(route.expanded) ? '' : `asked ${route.expanded}`,
    sent != null && got != null ? `the call itself took ${span(got - sent)}` : '',
    thinkingRecorded(e) ?? '',
    tools?.tools ? `tools: ${tools.tools}` : '',
    tools?.ordinary ? 'in an ordinary chat, which stays in your history at the site' : '',
    route.cascade && route.host ? `served by ${route.host}` : '',
    peer && textOnlySeat(peer) && !e.response.artifacts?.some((a) => a.source?.how === 'bridge') ? 'this agent returns text only for now: files it makes are not brought back' : '',
    cost ? (cost === 'pending' ? 'cost pending: the provider has not reported it yet' : `${cost}, billed to your key`) : '',
  ].filter(Boolean)
}

/** What the reader should know about an answer beside its text, in gray: substitutes, what it could not see, what it did. */
function Notes({ parts, peer, event: e }: { parts: TurnParts; peer: Peer | undefined; event: EventView }) {
  const { turn } = parts
  const route = outputRoute(peer, e)
  const unseen = unseenText(unseenOnCall(e, turn))
  const pages = pagesOnCall(e, turn)
  const actions = actionsOf(e)
  // Why this very substitute answered; a later one (for a grade) must not change what stands here.
  const why = route.substituteFor ? turn.substitutions?.find((s) => s.seat === peer?.id && !s.surrogate && !WRITER_REASONS.has(s.reason) && [e.to.entry, e.to.model].includes(s.to))?.reason : undefined
  const lines = [
    route.substituteFor ? `${shownModel(route.model) ?? 'Another model'} answered in place of ${route.substituteFor}${why ? `: ${why}` : ''}` : '',
    route.answeredBy ? `${route.answeredBy}${route.answeredHost ? ` on ${route.answeredHost}` : ''} answered in place of ${shownModel(e.to.model)} (free fallback)` : '',
    unseen ? `it ${unseen} and answered from a line naming the file` : '',
    pages ? `it ${pages}: its model takes images but not files, so it was sent the PDF's pages as images` : '',
    ...askedRows(e).map((a) => `${a.at != null ? `${hhmm(a.at)} · ` : ''}${a.text}`),
    noPictureLine(e) ?? '',
    memorySavedLine(e) ?? '',
    couldAct(e) ? COULD_ACT_TITLE : '',
    actions && 'notShown' in actions ? ACTIONS_NOT_SHOWN : '',
    allowedUnreported(e) ?? '',
  ].filter(Boolean)
  return (
    <>
      {lines.map((l, i) => (
        <Gray key={i}>{l}</Gray>
      ))}
      {actions && 'items' in actions && (
        <ul className="mt-1 list-disc pl-5 text-[13px] leading-5 text-muted-foreground">
          {actions.items.map((t, i) => <li key={i}>{t}</li>)}
          {actions.more && <li className="-ml-5 list-none">and more</li>}
        </ul>
      )}
      <OwnerAnswers event={e} className="mt-1" />
    </>
  )
}

/** Re-called peers: their first reply was a question the secretary answered (§9.2). */
function askedOf(parts: TurnParts, peerId: string, last: EventView | undefined): { question: string; reply?: string } | undefined {
  if (!last || last.attempt < 2 || last.from.role !== 'secretary') return undefined
  const first = parts.turn.events.find((e) => e.step === 'respond' && e.attempt === 1 && parts.targets.get(e.id) === peerId)
  return first && { question: first.response.text, reply: gateFor(parts.turn.events, first.id)?.reply }
}

/** One agent's answer, or that it has none. The first is open, the later ones are one line. */
function AnswerRow({ parts, item, first, paler, since, from }: { /** It joined under a later prompt: the number of its own. */ from?: number; parts: TurnParts; item: Extract<Item, { kind: 'answer' }>; first: boolean; /** The combined answer is in: this one steps back. */ paler: boolean; since?: number }) {
  const { turn, verbose } = parts
  const [open, toggle] = useFold(`${turn.id}/${item.key}`, first || asksYou(item.event))
  const peer = peerById(turn, item.peerId)
  const e = item.event as EventView | undefined
  const text = e?.response.text ?? ''
  const artifacts = e?.response.artifacts
  const output = hasOutput(text, artifacts) || !!artifacts?.length
  const asked = askedOf(parts, item.peerId, e)
  const files = artifacts?.filter((a) => !a.lost).length ?? 0
  const end = ms(turn.finishedAt)
  const after = end != null && item.at > end ? `${fmtDuration(item.at - end)} after ${from ? 'its end' : 'the end'}` : ''
  const says =
    item.outcome === 'none' ? [from && `P${from}: `, item.why].filter(Boolean).join('')
    : item.outcome === 'late' ? `${lateNoun(e)}${from ? ` for P${from}` : ''} is in${after ? `, ${after}` : ''}, not graded`
    : firstSentence(text) || (files ? `made ${plural(files, 'file')}` : 'answered')
  return (
    <div data-joined={from ? `${turn.id}/${item.key}` : item.key} className="border-b border-border py-4">
      <Row open={open} onToggle={toggle} label={<AgentLabel peer={peer} event={e} verbose={verbose} />} {...(open && item.outcome === 'answered' ? {} : { says })} whole={item.outcome !== 'answered'} at={item.at} {...(since != null ? { took: item.at - since } : {})}>
        <div className="mt-3 select-text">
          {asked && (
            <div className="mb-2 flex flex-col gap-0.5">
              <Expandable label="it asked" text={asked.question} />
              {asked.reply != null && <Expandable label="answered for you" text={asked.reply} />}
            </div>
          )}
          {asksYou(e) && (
            <div className="text-[15px] leading-6">
              It needs an answer that only you can give. The chat waits in your history at {e?.bridge?.site ?? 'the site'}
              <FinishAtSite bridge={e?.bridge} />. The other agents go on without it.
            </div>
          )}
          {item.outcome === 'none' && !asksYou(e) && (
            <Gray>
              {item.dropped?.reason && item.dropped.kind !== 'error' ? item.dropped.reason : item.why}
              {e && mayHaveActed(e) ? `; ${MAY_HAVE_ACTED}` : ''}
              <FinishAtSite bridge={e?.bridge} />
            </Gray>
          )}
          {output && (
            <div className={paler || item.outcome === 'none' ? 'text-muted-foreground' : ''}>
              {text && <Prose text={text} className="text-[15px] leading-6" />}
              <Files artifacts={artifacts} />
            </div>
          )}
          {e && <Notes parts={parts} peer={peer} event={e} />}
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <Fold line={stepsLine(e) ?? 'How it was made'}>
                {() => (
                  <>
                    <div>{facts(peer, e).map((l, i) => <Gray key={i}>{l}</Gray>)}</div>
                    <Steps event={e} />
                    <Calls parts={parts} events={callsOf(parts, item.peerId)} />
                  </>
                )}
              </Fold>
            </div>
            {output && <span className="mt-2"><CopyButton text={outputCopy(text, artifacts)} label="response" /></span>}
          </div>
        </div>
      </Row>
    </div>
  )
}

/** The grading, in one line where it happened; the table and what went wrong in it are behind the line. */
function GradedRow({ parts, at }: { parts: TurnParts; at: number }) {
  const [open, toggle] = useFold(`${parts.turn.id}/graded`, false)
  return (
    <div data-joined="graded" className="border-b border-border py-4">
      <Row open={open} onToggle={toggle} label={<span className="text-[15px] leading-6">Graded</span>} says={gradedLine(parts.turn, parts.responses)} whole at={at}>
        <Grades parts={parts} />
      </Row>
    </div>
  )
}

function Grades({ parts }: { parts: TurnParts }) {
  const { turn, matrix, responses } = parts
  const { events } = turn
  const peers = turn.council.peers
  /**
   * Matrix headers name the seat, as its chip does (label and colour), rows and columns alike;
   * the model that actually answered (rows) or graded (columns) is the title, with its route.
   */
  const served = useMemo(() => {
    const label = (e: EventView | undefined): Served | undefined => {
      if (!e?.to.model) return undefined
      const seat = peerById(turn, e.to.peerId ?? e.from.peerId)
      const r = outputRoute(seat, e)
      return {
        text: seat ? seatName(turn, responses, seat.id) : r.vendor,
        title: [`${e.step === 'grade' ? 'graded' : 'answered'} by ${r.model ?? r.vendor}`, r.expanded, r.substituteFor ? `substitute for ${r.substituteFor}` : ''].filter(Boolean).join('\n'),
      }
    }
    const rows = new Map<string, Served>()
    const cols = new Map<string, Served>()
    for (const [pid, e] of responses) {
      const l = label(e)
      if (l) rows.set(pid, l)
    }
    for (const e of events) {
      if (e.step !== 'grade' || !e.from.peerId || (e.status !== 'ok' && e.status !== 'salvaged')) continue
      // A surrogate's grades fill its seat's column, which keeps the seat's own label (§13.8).
      if (bySurrogate(e, peerById(turn, e.from.peerId))) continue
      const l = label(e)
      if (l) cols.set(e.from.peerId, l)
    }
    for (const [pid, l] of rows) if (!cols.has(pid)) cols.set(pid, l)
    return { rows, cols }
  }, [responses, events, turn])

  const nameOf = (id: string) => seatName(turn, responses, id)
  const dropped = new Set((turn.dropped ?? []).map((d) => d.peerId))
  const ranked = turn.ranking ? new Set(turn.ranking.map((r) => r.peerId)) : undefined
  // Once ranked, the matrix covers exactly the ranked peers; before, every gradable one.
  // Seats still generating (or settled late) have no row or column in this turn (§13.6).
  const lateIds = lateSeats(turn)
  const inMatrix = (p: Peer) => !lateIds.has(p.id) && (ranked ? ranked.has(p.id) : !dropped.has(p.id))
  // A grader whose every cell was skipped (§13.3) still has a column of dashes.
  const graderIds = new Set([...events.filter((e) => e.step === 'grade').map((e) => e.from.peerId), ...matrix.keys(), ...(turn.skipped ?? []).map((c) => c.graderPeerId)])
  const answersOnly = new Set(turn.answersOnly ?? [])
  // "Answers only" seats (§13.3) have a row and no column.
  const graders = peers.filter((p) => graderIds.has(p.id) && inMatrix(p) && !answersOnly.has(p.id))
  const receivers = peers.filter((p) => inMatrix(p) && (['ok', 'salvaged'].includes(responses.get(p.id)?.status ?? '') || [...matrix.values()].some((c) => c.has(p.id))))
  const judges = peers.flatMap((p) => {
    if (!p.judge) return []
    const sub = (turn.substitutions ?? []).filter((s) => s.surrogate && s.seat === p.id).at(-1)
    return [`${seatName(turn, responses, p.id)} is judged by ${judgeLabel(p.judge)}${sub ? `, replaced by ${shownModel(sub.to)} (${sub.reason})` : ''}`]
  })
  const steps = events.filter((e) => e.step === 'grade' || e.step === 'extract' || (e.step === 'gate' && events.some((x) => x.id === e.parsed?.gate?.forEventId && x.step === 'grade')))
  return (
    <div className="mt-3 flex flex-col gap-2 select-text">
      <PartialNote parts={parts} />
      {graders.length > 0 && receivers.length > 0 ? (
        <GradeMatrix
          graders={graders}
          receivers={receivers}
          matrix={matrix}
          ranking={turn.ranking}
          rowServed={served.rows}
          colServed={served.cols}
          skipped={turn.skipped}
          answersOnly={answersOnly}
          aside={promptAsides(turn, events)}
          notJudged={notJudged(turn, events)}
          gaps={gradeGaps(turn, events, graders, matrix, nameOf)}
          nameOf={nameOf}
        />
      ) : (
        <Gray>no grade is in yet</Gray>
      )}
      {judges.map((l, i) => (
        <Gray key={i}>{l}</Gray>
      ))}
      <Fold line={`${plural(steps.length, 'call')} for the grading`}>{() => <Calls parts={parts} events={steps} />}</Fold>
    </div>
  )
}

/** §13.9: why the turn is partial (no judge saw a file, one seat alone saw it): the backend's lines as written. */
function PartialNote({ parts }: { parts: TurnParts }) {
  const lines = partialLines(parts.turn, parts.turn.events)
  if (!lines.length) return null
  return (
    <div role="note">
      {lines.map((l, i) => (
        <Gray key={i}>{shownText(l)}</Gray>
      ))}
    </div>
  )
}

/** Who wrote the combined answer, from which call, and what there is to say about that. */
function synthesisOf(parts: TurnParts) {
  const { turn, targets } = parts
  const { events } = turn
  // The synthesis call, not a surrogate's brief (§13.8): the brief is shown above the output. A
  // bridge seat writes its own (§14.7c) and has no brief; the call the turn records wins.
  const seatOf = (e: EventView) => peerById(turn, targets.get(e.id) ?? e.from.peerId)
  const recorded = turn.synthesis?.eventId ? events.find((e) => e.id === turn.synthesis!.eventId && e.step === 'synthesize') : undefined
  const event = recorded ?? [...events].reverse().find((e) => e.step === 'synthesize' && !isBrief(e, seatOf(e)))
  const writer = peerById(turn, turn.synthesis?.writerPeerId ?? (event ? targets.get(event.id) ?? event.from.peerId : undefined))
  const brief = turn.synthesis?.brief && { text: turn.synthesis.brief.text, model: shownModel(turn.synthesis.brief.model) }
  // A turn from before §14.7c, when the same-site judge wrote: read from the recorded call's `surrogate` only.
  const writerJudge = event && writer && judgeWrote(event, writer) ? surrogateOf(event, writer) : undefined
  const judge = writerJudge ? judgeLabel({ ...writer!.judge, ...writerJudge } as Parameters<typeof judgeLabel>[0]) : undefined
  const stoodIn = writerStoodIn(turn, events)
  const nameOf = (id: string) => seatName(turn, parts.responses, id)
  // The chosen writer's call failed and the next ranked seat wrote (substitution reason 'error').
  const failed = writersFailed(turn).filter((id) => id !== stoodIn?.winner)
  const failedNote = failed.length ? `${failed.map(nameOf).join(' and ')}, whose call${failed.length > 1 ? 's' : ''} failed` : undefined
  // §13.4: the rank-1 seat was passed over as writer: it cannot see every ranked answer (reason 'outputs').
  const passed = writerPassedOver(turn)
  const notes = [
    passed && writer ? passedOverText(nameOf(passed.seat), nameOf(writer.id), passed.detail) : '',
    stoodIn
      ? `wrote instead of ${nameOf(stoodIn.winner)}, which ${stoodIn.why}${failedNote ? `, and of ${failedNote}` : ''}`
      : failedNote
        ? `wrote instead of ${failedNote}`
        : !turn.partial?.length && event && unseenOnCall(event, turn).length
          ? `the writer ${unseenText(unseenOnCall(event, turn))!.replace(/^cannot/, 'could not')}`
          : '',
    judge ? `written by its judge (${judge})` : '',
  ].filter(Boolean)
  return { event, writer, brief, notes }
}

/** The files to use, under the final answer: its own, or those of the answer it builds on, in one line each. */
function UsefulFiles({ parts }: { parts: TurnParts }) {
  const { artifacts, peerId } = filesToUse(parts.turn, parts.responses)
  if (!artifacts.length) return null
  return (
    <>
      <Files artifacts={artifacts} lines={!!peerId} />
      {peerId && <Gray>{artifacts.length === 1 ? 'made' : 'all made'} by {seatName(parts.turn, parts.responses, peerId)}</Gray>}
    </>
  )
}

/** The end of a turn: the framed answer, or in one line why there is none; how it was made is behind a line. */
function EndRow({ parts, item, since }: { parts: TurnParts; item: Extract<Item, { kind: 'end' }>; since?: number }) {
  const { turn, verbose } = parts
  // One agent asked, one answer: its own card says it all.
  if (item.how === 'plain' && turn.council.peers.length === 1) return null
  const made = (
    <Fold line={madeLine(turn, turn.events, parts.matrix)}>
      {() => (
        <>
          {item.how !== 'final' && <PartialNote parts={parts} />}
          <Phases parts={parts} />
          <Calls parts={parts} events={turn.events} />
        </>
      )}
    </Fold>
  )
  if (item.how === 'final') {
    const { event, writer, brief, notes } = synthesisOf(parts)
    const text = turn.synthesis!.text
    const artifacts = turn.synthesis!.artifacts
    return (
      <div data-joined="end" className="mt-5 rounded-xl border-2 border-foreground p-4 select-text @xl:p-5">
        <div className="mb-3 flex flex-wrap items-start gap-x-2 gap-y-1 text-[15px] leading-6">
          <AgentLabel peer={writer} event={event} verbose={verbose} />
          <span className="text-muted-foreground">{combinedLine(turn.ranking?.length ?? 0)}</span>
          <span className="ml-auto shrink-0 text-[13px] text-muted-foreground tabular-nums">
            <span className="hidden @xl:inline">{wallTime(item.at)} · </span>
            {since != null && span(item.at - since)}
          </span>
        </div>
        {brief && (
          <Fold line={`the brief it worked from, by ${brief.model}`}>
            {() => (
              <div className="rounded-md border border-border px-3 py-2">
                <Prose text={brief.text} className="text-sm leading-relaxed" />
                <CopyButton text={brief.text} label="brief" />
              </div>
            )}
          </Fold>
        )}
        {text && <Prose text={text} className="text-base leading-7" />}
        <UsefulFiles parts={parts} />
        {notes.map((n) => (
          <Gray key={n}>{n}</Gray>
        ))}
        {event && <Notes parts={parts} peer={writer} event={event} />}
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">{made}</div>
          <span className="mt-2"><CopyButton text={outputCopy(text, artifacts)} label="synthesis" /></span>
        </div>
      </div>
    )
  }
  const top = peerById(turn, turn.stands?.peerId ?? turn.ranking?.[0]?.peerId)
  const line =
    item.how === 'stands' ? <>The answer from <AgentLabel peer={top} event={parts.responses.get(top?.id ?? '')} verbose={verbose} /> stands: no agent here could see every answer and combine them</>
    : item.how === 'only' ? <>Only <AgentLabel peer={top} event={parts.responses.get(top?.id ?? '')} verbose={verbose} /> gave an answer that can be used, so nothing was graded or combined</>
    : item.how === 'unjudged' ? `Not graded: ${turn.unjudged}`
    : item.how === 'stopped' ? 'You stopped this. What had come in stays'
    : item.how === 'failed' ? `This ended early: ${turn.error ?? 'the turn failed'}`
    : undefined
  return (
    <div data-joined="end" className="py-4">
      {line && (
        <div className="text-[15px] leading-7" {...(item.how === 'stands' ? { title: turn.stands!.reason } : {})}>
          {line}
        </div>
      )}
      {item.how === 'stands' && <UsefulFiles parts={parts} />}
      {made}
    </div>
  )
}

const secs = (n: number) => `${n < 10_000 ? (n / 1000).toFixed(1) : Math.round(n / 1000)} s`

/** One line per pipeline step: calls, model-calling loops, tool calls, and wall time. */
function Phases({ parts, now }: { parts: TurnParts; /** While the turn runs. */ now?: number }) {
  const rows = phases(parts.turn.events)
  const legs = parts.turn.legs
  return (
    <div className="flex flex-col font-mono text-[11px] text-muted-foreground">
      {rows.map((r) => {
        const end = r.open && now != null ? now : r.last
        return (
          <div key={r.step}>
            {r.step} · {plural(r.calls, 'call')} · {plural(r.loops, 'loop')} · {plural(r.tools, 'tool')} · {r.first != null && end != null ? secs(end - r.first) : '—'}
            {r.bridge && ` · ${splitText(r.bridge)}`}
          </div>
        )
      })}
      {legs != null && legs > 1 && <div>{legs} legs</div>}
    </div>
  )
}

function useTick(on: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!on) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(id)
  }, [on])
  return now
}

/** One line of work: who, its latest step, and the time since go. Opened: what it has written so far and every step. */
function WorkRow({ parts, work, council, since, now }: { parts?: TurnParts; work: Work; council: { peers: Peer[] }; since?: number; now: number }) {
  const id = work.kind === 'grading' ? undefined : work.peerId
  // A line left open joins open: the answer's card, or the grading's, starts as its line of work was. A line
  // closed again is forgotten, so the card starts as it would have.
  const fold = !parts || work.kind === 'writing' ? undefined : `${parts.turn.id}/${work.kind === 'grading' ? 'graded' : `a:${work.peerId}`}`
  const [open, setOpen] = useState(() => (fold ? foldOf(fold) === true : false))
  const peer = council.peers.find((p) => p.id === id)
  const e = work.kind === 'grading' ? undefined : (work.event as EventView | undefined)
  const long = researching(e)
  return (
    <div className="py-2.5">
      <Row
        open={open}
        onToggle={() => {
          if (fold) setFold(fold, open ? undefined : true)
          setOpen(!open)
        }}
        label={work.kind === 'grading' ? <span className="text-[15px] leading-6">Grading</span> : <AgentLabel peer={peer} event={e} verbose={parts?.verbose ?? false} />}
        says={work.text}
        live
        {...(since != null ? { took: Math.max(0, now - since) } : {})}
      >
        {work.kind === 'grading' ? (
          parts && <Grades parts={parts} />
        ) : (
          <div className="mt-2 select-text">
            {long && <Gray>{researchingText(long)}</Gray>}
            {e?.awaiting?.note && <Gray>{e.awaiting.note}</Gray>}
            {askedRows(e).map((a, i) => <Gray key={i}>{a.text}</Gray>)}
            {e?.response.text ? <Prose text={e.response.text} className="text-[15px] leading-6 text-muted-foreground" /> : <Gray>nothing written yet</Gray>}
            <Steps event={e} />
            {parts && <div className="mt-2 flex flex-col gap-1.5"><Calls parts={parts} events={work.kind === 'writing' ? parts.turn.events.filter((x) => x.step === 'synthesize') : callsOf(parts, work.peerId)} /></div>}
          </div>
        )}
      </Row>
    </div>
  )
}

/** Under everything that has joined: what the reader waits for and a line per agent at work. */
function WorkZone({ parts, story, council, since }: { parts?: TurnParts; story: Story; council: { peers: Peer[] }; since?: number }) {
  const now = useTick(true)
  const turn = parts?.turn
  const running = !turn || isRunning(turn.status)
  const parked = turn && parkedView(turn, turn.events, (id) => { return seatName(turn, parts!.responses, id) })
  return (
    <div data-work className="pt-4">
      {story.waiting && <div role="status" className="mb-1.5 text-[15px] leading-6">{story.waiting}</div>}
      {story.work.map((w) => (
        <WorkRow key={w.key} work={w} council={council} now={now} {...(parts ? { parts } : {})} {...(since != null ? { since } : {})} />
      ))}
      {running && (
        <div className="mt-2 flex flex-col gap-2 text-[13px] leading-5 text-muted-foreground">
          {turn && <div>You can close this page. The answer will be here when you come back.</div>}
          {parts && turn && turn.events.length > 0 && (
            <Fold line={`${plural(turn.events.length, 'call')} so far`}>
              {() => (
                <>
                  {parked && (
                    <Gray>
                      {parked.text}
                      {parked.wakeAt != null ? `; checks again by itself at ${clock(parked.wakeAt)}${parked.wakeAt > now ? ` (in ${fmtDuration(parked.wakeAt - now)})` : ''}` : ''}
                    </Gray>
                  )}
                  <Phases parts={parts} now={now} />
                  <Calls parts={parts} events={turn.events} />
                </>
              )}
            </Fold>
          )}
        </div>
      )}
    </div>
  )
}

/** A turn as the page tells it, worked out once for its block, the bar and the results that move. */
interface Told {
  parts: TurnParts
  story: Story
  placed: Placed
}

function useTold(turns: TurnView[], verbose: boolean, cleanview: boolean): Told[] {
  const stories = useMemo(
    () =>
      turns.map((turn) => {
        const { events } = turn
        const matrix = gradeMatrix(turn, events)
        // Its calls are not here yet: nothing is said about any agent.
        const story: Story = turn.loading ? { items: [], work: [] } : storyOf(turn, events, matrix)
        return { turn, matrix, story, responses: responsesOf(turn, events) as Map<string, EventView>, targets: targetPeers(turn, events) }
      }),
    [turns],
  )
  return useMemo(() => {
    const placed = placeLate(stories.map((s) => ({ startedAt: ms(s.turn.startedAt), story: s.story })))
    return stories.map(({ story, ...rest }, i) => ({ story, placed: placed[i]!, parts: { ...rest, verbose, cleanview } }))
  }, [stories, verbose, cleanview])
}

/** In place of a line of work whose result joined under a later prompt: as high as that line, so nothing below moves. */
function MovedRow({ parts, item, to, onGo }: { parts: TurnParts; item: Extract<Item, { kind: 'answer' }>; to: number; onGo: () => void }) {
  return (
    <div data-moved={item.key} className="py-2.5">
      <Row open={false} onToggle={onGo} label={<AgentLabel peer={peerById(parts.turn, item.peerId)} event={item.event as EventView | undefined} verbose={parts.verbose} />} says={`came later: see under P${to}`} at={item.at} />
    </div>
  )
}

function TurnBlock({ told, n, room, unfinished, reveal }: { told: Told[]; /** Its place in the conversation, from 0. */ n: number; room?: number; unfinished: number[]; reveal: (turn: string, to?: { part?: string }) => void }) {
  const { parts, story, placed } = told[n]!
  const { turn } = parts
  const since = ms(turn.startedAt)
  // Its calls are not here yet: nothing is said about any agent, or a finished one would first read as silent.
  if (turn.loading)
    return (
      <section data-turn={turn.id} className="@container" {...(room ? { style: { minHeight: room } } : {})}>
        <PromptBlock prompt={turn.prompt} attachments={turn.attachments ?? []} turn={turn} unfinished={unfinished} {...(since != null ? { at: since } : {})} />
        {turn.status === 'queued' || turn.status === 'responding' ? (
          <WorkZone story={startingStory(turn.council.peers)} council={turn.council} {...(since != null ? { since } : {})} />
        ) : (
          <div className="pt-4 text-[13px] text-muted-foreground">opening…</div>
        )}
      </section>
    )
  const paler = !!turn.synthesis && turn.status === 'done'
  // Results of earlier prompts stand where they came in this one.
  const rows: { item: Item; guest?: number }[] = placed.items.map((item) => ({ item }))
  for (const g of placed.guests) {
    const i = rows.findIndex((r) => r.item.at > g.item.at)
    rows.splice(i < 0 ? rows.length : i, 0, { item: g.item, guest: g.turn })
  }
  const time = since != null ? { since } : {}
  return (
    <section data-turn={turn.id} className="@container" {...(room ? { style: { minHeight: room } } : {})}>
      <PromptBlock prompt={turn.prompt} attachments={turn.attachments ?? []} turn={turn} unfinished={unfinished} {...(since != null ? { at: since } : {})} />
      {rows.map(({ item: i, guest }) =>
        guest != null && i.kind === 'answer' ? (
          <AnswerRow key={`${told[guest]!.parts.turn.id}/${i.key}`} parts={told[guest]!.parts} item={i} first={false} paler={false} from={guest + 1} {...(ms(told[guest]!.parts.turn.startedAt) != null ? { since: ms(told[guest]!.parts.turn.startedAt)! } : {})} />
        ) : i.kind === 'answer' ? (
          <AnswerRow key={i.key} parts={parts} item={i} first={i.key === story.first} paler={paler} {...time} />
        ) : i.kind === 'graded' ? (
          <GradedRow key={i.key} parts={parts} at={i.at} />
        ) : (
          <EndRow key={i.key} parts={parts} item={i} {...time} />
        ),
      )}
      {(story.work.length > 0 || story.waiting) && <WorkZone parts={parts} story={story} council={turn.council} {...time} />}
      {placed.moved.length > 0 && (
        <div className={story.work.length ? '' : 'pt-4'}>
          {placed.moved.map((m) => (
            <MovedRow key={m.item.key} parts={parts} item={m.item} to={m.turn + 1} onGo={() => reveal(told[m.turn]!.parts.turn.id, { part: `[data-joined="${turn.id}/${m.item.key}"]` })} />
          ))}
        </div>
      )}
    </section>
  )
}

/** The prompt is on its way: the same lines as the turn will have, all starting. */
function PendingBlock({ pending, room, unfinished }: { pending: PendingPrompt; room?: number; unfinished: number[] }) {
  return (
    <section data-turn="pending" className="@container" {...(room ? { style: { minHeight: room } } : {})}>
      <PromptBlock prompt={pending.prompt} attachments={pending.attachments} turn="pending" unfinished={unfinished} at={pending.at} />
      <WorkZone story={startingStory(pending.peers)} council={{ peers: pending.peers }} since={pending.at} />
    </section>
  )
}

/** The conversation: the bar that stays in view, then each turn's story, in clock order. */
export function Transcript({
  turns,
  pending,
  error,
  cleanview,
  verbose = false,
  onCancel,
}: {
  turns: TurnView[]
  pending: PendingPrompt | null
  error: string | null
  /** On: the calls behind the folds stay hidden. */
  cleanview: boolean
  /** Expanded chip mode, shared with the council bar. */
  verbose?: boolean
  /** Stop a running turn (cancelTurn), parked turns included. */
  onCancel?: (tid: string) => Promise<void>
}) {
  // §13.9: a later turn's calls carry earlier turns' files in the history; their audit cards find them here.
  const files = useMemo(() => filesOfTurns(turns), [turns])
  const told = useTold(turns, verbose, cleanview)
  const root = useRef<HTMLDivElement>(null)
  const { room, seen, reveal } = useView(root, `${turns.map((t) => t.id).join()}|${pending ? 'pending' : ''}`)
  // A conversation opened again shows its last prompt. The calls of the earlier ones arrive after their turns and make
  // them longer, so it is brought back there until all are in, or the reader takes over.
  const placed = useRef(false)
  useLayoutEffect(() => {
    if (pending) placed.current = true
    const last = turns.at(-1)
    if (placed.current || !last || !room) return
    reveal(last.id, { at: 'once' })
    if (!turns.some((t) => t.loading)) placed.current = true
  }, [turns, pending, room, reveal])
  // A prompt just sent goes to the top of the view: nothing has to be scrolled to see what joins.
  const sending = !!pending
  useLayoutEffect(() => {
    if (sending) reveal('pending')
  }, [sending, reveal])
  const lastRoom = (last: boolean) => (last && room ? { room } : {})
  const before = (n: number, at: number | undefined) => unfinishedBefore(turns.slice(0, n), at)
  return (
    <PromptFilesContext.Provider value={files}>
      <div ref={root} data-private className="@container" onWheel={() => { placed.current = true }} onTouchMove={() => { placed.current = true }}>
        <ProgressBar turns={turns} stories={told.map((t) => t.story)} pending={pending} seen={seen} reveal={reveal} {...(onCancel ? { onCancel } : {})} />
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-12 px-3 pt-[var(--shell-air)] pb-8 sm:px-4 @3xl:max-w-[min(56rem,calc(100%-2*var(--shell-br)))]">
          {turns.map((t, i) => (
            <TurnBlock key={t.id} told={told} n={i} reveal={reveal} unfinished={before(i, ms(t.startedAt))} {...lastRoom(!pending && i === turns.length - 1)} />
          ))}
          {pending && <PendingBlock pending={pending} unfinished={before(turns.length, pending.at)} {...lastRoom(true)} />}
          {error && (
            <div className="flex items-center gap-1.5 text-sm text-foreground">
              <AlertTriangle size={14} /> {error}
            </div>
          )}
        </div>
        {/* In a narrow panel the shell's round buttons at the foot get a strip of their own, so nothing is read under them. */}
        <div data-foot aria-hidden className="sticky bottom-0 bg-background @3xl:hidden" style={{ height: 'var(--shell-foot)' }} />
      </div>
    </PromptFilesContext.Provider>
  )
}
