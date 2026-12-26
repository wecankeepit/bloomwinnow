import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Hourglass, Loader2 } from 'lucide-react'
import { collapsedLabel, shownModel, shownText, type Peer } from '../council/council'
import type { Artifact, AttachmentMeta, Dropped, RankEntry, Turn } from '../council/run-types'
import { fmtBytes, hasOutput, outputCopy } from '../council/artifacts'
import { filesOfTurns, notJudged, partialLines, promptAsides, unreadText, unseenOnCall, unseenText, writerStoodIn, writersFailed, WRITER_REASONS, pagesOnCall, passedOverText, writerPassedOver } from '../council/prompt-files'
import { costText, fmtDuration, lateSeats, lateState, type LateState } from '../council/late'
import { bySurrogate, isBrief, judgeLabel, judgeWrote, surrogateOf } from '../council/surrogate'
import { isRunning, parkedView, type ParkedView } from '../council/parked'
import { BRIDGE_TIME, isBridgeRoot, thinkingRecorded } from '../council/bridge'
import { RESEARCH_CANCEL, askedRows, hhmm, researching, researchingText } from '../council/long'
import { ACTIONS_NOT_SHOWN, COULD_ACT, COULD_ACT_TITLE, MAY_HAVE_ACTED, actionsOf, allowedUnreported, bridgeUnanswered, errorText, couldAct, mayHaveActed, memorySavedLine, noPictureLine, splitText, toolTag } from '../council/bridge-call'
import { textOnlySeat } from '../council/catalog'
import { ArtifactList, ArtifactView } from './ArtifactView'
import { chipStyle, clock, gateFor, gradeGaps, gradeMatrix, ms, outputRoute, peerById, phases, plural, rankText, targetPeers, type OutputRoute } from '../council/run-view'
import type { EventView, PendingPrompt, TurnView } from '../hooks/useConversation'
import { FinishAtSite, OwnerAnswers } from './OwnerAnswers'
import { AuditCard, CopyButton, Expandable, PromptFilesContext } from './AuditCard'
import { GradeMatrix, type Served } from './GradeMatrix'
import { Prose } from './Prose'

/**
 * A chip for a produced output: the route actually taken for its text (outputRoute), in
 * the seat's colour. Expanded mode shows the whole path; collapsed shows vendor@free.
 */
const RouteChip = ({ peer, route, verbose }: { peer: Peer | undefined; route: OutputRoute; verbose: boolean }) => (
  <span
    className="rounded px-1.5 py-0.5 font-mono text-[12px] font-medium break-all"
    style={chipStyle(peer)}
    title={verbose ? `model: ${route.model ?? '?'}` : route.expanded}
  >
    {verbose ? route.expanded : route.collapsed}
  </span>
)

/**
 * The prompt: its text, then its files (§13.9). Once the first leg has ingested a file it shows
 * as any artifact does (a lost one says why); until then its name with "reading…", or why it was
 * never read (the turn cancelled first, or ended without it).
 */
function PromptBubble({ prompt, attachments, turn }: { prompt: string; attachments: AttachmentMeta[]; /** The turn, or 'pending' before it is written. */ turn: Parameters<typeof unreadText>[0] }) {
  const unread = unreadText(turn)
  const files = attachments.filter((a) => a.upload || a.artifact)
  // Turns from before §13.9 carry names only.
  const named = attachments.filter((a) => !a.upload && !a.artifact)
  return (
    <>
      {(prompt || named.length > 0) && (
        <div className="max-w-full self-start rounded-2xl bg-foreground px-5 py-3 text-background">
          {prompt && <div className="whitespace-pre-wrap break-words">{prompt}</div>}
          {named.length > 0 && <div className="mt-1 text-xs opacity-70">{named.map((a) => a.name).join(' · ')}</div>}
        </div>
      )}
      {files.length > 0 && (
        <div className="flex max-w-full flex-col gap-2 self-start" aria-label="the prompt's files">
          {files.map((a, i) =>
            a.artifact ? (
              <ArtifactView key={i} artifact={{ ...a.artifact, name: a.artifact.name || a.name }} prompt />
            ) : (
              <div key={i} className="flex items-center gap-1.5 rounded-md border border-dashed border-border px-2 py-1 font-mono text-[11px] text-muted-foreground" title={`${a.type} · ${fmtBytes(a.size)}`}>
                {unread.spin && <Streaming />}
                <span className="break-all text-foreground">{a.name}</span>
                <span>{fmtBytes(a.size)}</span>
                <span>{unread.text}</span>
              </div>
            ),
          )}
        </div>
      )}
    </>
  )
}

const Streaming = () => <Loader2 size={13} className="animate-spin text-muted-foreground" />


/** A peer's question to the user and the secretary's answer on the user's behalf (§9.2). */
interface Asked {
  question: string
  reply?: string
}

/**
 * One council peer's answer: chip, model, status, rank, and the (streaming) text. A peer
 * the gate dropped stays visible, dimmed and badged; a re-called peer shows what it asked.
 */
/**
 * §13.6 late results: still generating (with when it gives up and whether it may bill), or how
 * the late job settled. A late result is shown, never judged in this turn.
 */
function LateBlock({ late }: { late: LateState }) {
  if (late.state === 'generating') {
    const left = late.giveUpAt != null ? late.giveUpAt - Date.now() : undefined
    return (
      <div className="mb-1.5 flex flex-col gap-0.5 text-sm">
        <div className="flex items-center gap-1.5 font-medium">
          <Hourglass size={13} className="text-violet-500" /> still generating
        </div>
        {late.note && <div className="text-muted-foreground">{late.note}</div>}
        {late.giveUpAt != null && (
          <div className="font-mono text-[11px] text-muted-foreground">
            gives up at {clock(late.giveUpAt)}
            {left != null && left > 0 ? ` (in ${fmtDuration(left)})` : ''}; the files appear here when they arrive, not judged in this turn
          </div>
        )}
        {late.mayBill && (
          <div className="text-xs text-amber-600 dark:text-amber-400">this job may be billed to your key even if it does not finish in time</div>
        )}
      </div>
    )
  }
  if (late.state === 'stored')
    return (
      <div className="mb-1.5 font-mono text-[11px] text-violet-500">
        arrived late{late.after != null ? `, ${fmtDuration(late.after)} after the turn` : ''}; not judged in this turn
      </div>
    )
  return (
    <div className="mb-1.5 flex items-start gap-1.5 text-sm text-amber-600 dark:text-amber-400">
      <AlertTriangle size={13} className="mt-0.5 shrink-0" />
      <span>{late.note || (late.state === 'expired' ? 'no result arrived before the job was given up' : 'the job failed')}</span>
    </div>
  )
}

function ResponseCard({ peer, event, rank, ranking, dropped, asked, subReason, surrogateSub, only, answersOnly, stands, notJudged, late, atBridge, unanswered, verbose, unseen, pages }: {
  peer: Peer
  event?: EventView
  rank?: RankEntry
  ranking?: RankEntry[]
  dropped?: Dropped
  asked?: Asked
  /** Why the seat substituted, from the turn's record. */
  subReason?: string
  /** §13.8: the seat's judging surrogate was substituted (its generator was not). */
  surrogateSub?: { from: string; to: string; reason: string }
  /** The turn's single gradable answer: no matrix, no synthesis. */
  only?: boolean
  /** §13.3: the seat's model only generates media; it answered and was ranked but did not grade. */
  answersOnly?: boolean
  /** §13.4: no seat could synthesize, so this rank-1 output is the turn's answer. */
  stands?: boolean
  /** §13.9: the one seat that saw a file, ranked without grades ("not judged: no other seat could see attachment 1 (image)"). */
  notJudged?: string
  /** §13.6: still generating after the turn, or a result that arrived (or gave up) late. */
  late?: LateState
  /** §14.4: the turn is parked on this seat's bridge call (its site). */
  atBridge?: string
  /** A bridge seat with no answer once the turn is over: what to say instead of waiting. */
  unanswered?: string
  /** Expanded chip mode (the council bar's toggle). */
  verbose: boolean
  /** §13.9: the prompt's files this seat's answer was not sent ("cannot see attachment 2 (video)"). */
  unseen?: string
  /** §13.3: a prompt PDF it was sent only the first pages of, as images. */
  pages?: string
}) {
  const route = outputRoute(peer, event)
  // Collapsed chips name only the vendor: the host goes on the side line instead.
  const servedBy = !verbose && route.cascade ? route.host : undefined
  const status = event?.status ?? 'pending'
  // §14.10: a research seat's respond answered running: researching, with its times.
  const research = researching(event)
  const text = event?.response.text ?? ''
  const artifacts = event?.response.artifacts
  const output = hasOutput(text, artifacts) || !!artifacts?.length
  const sent = ms(event?.sentAt)
  const got = ms(event?.receivedAt)
  return (
    <div
      className={`rounded-xl border border-border bg-muted/30 p-3 ${dropped ? 'opacity-55' : ''}`}
      style={{ borderLeft: `3px solid ${chipStyle(peer).background}` }}
    >
      <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <RouteChip peer={peer} route={route} verbose={verbose} />
        {!verbose && <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">{route.model}</span>}
        {textOnlySeat(peer) && !artifacts?.some((a) => a.source?.how === 'bridge') && (
          <span className="rounded border border-border px-1 font-mono text-[10px] text-muted-foreground" title="this harness returns text only for now: files it makes are not captured yet (§13.2)">
            text only
          </span>
        )}
        {peer.judge && isBridgeRoot(peer.root) && (
          // §14.7c: a same-site grader for a mode with no temporary chat; it only grades.
          <span className="rounded border border-border px-1 font-mono text-[10px] text-muted-foreground" title={`${judgeLabel(peer.judge)}, in a temporary chat at the same site, grades in this seat's place; it only grades`}>
            graded by {judgeLabel(peer.judge)}
          </span>
        )}
        {peer.judge && !isBridgeRoot(peer.root) && (
          <span
            className="rounded border border-border px-1 font-mono text-[10px] text-muted-foreground"
            title={`a judging surrogate (${shownModel(peer.judge.model)} on ${peer.judge.root}) grades in this seat's place and writes its brief${surrogateSub ? `\nsubstituted: ${shownModel(surrogateSub.from)} → ${shownModel(surrogateSub.to)} (${surrogateSub.reason})` : ''}`}
          >
            judged by {surrogateSub ? `${surrogateSub.to.split('/').pop()} (substitute for ${judgeLabel(peer.judge)})` : judgeLabel(peer.judge)}
          </span>
        )}
        {event?.bridge &&
          (() => {
            // §14.7: the tools this answer asked for and what the page showed on; an ordinary chat.
            const t = toolTag(event.request.raw, event.bridge.by)
            return (
              <>
                {t.tools && (
                  <span className="rounded border border-sky-500/50 px-1 font-mono text-[10px] text-sky-600 dark:text-sky-400" title={t.title}>
                    {t.tools}
                  </span>
                )}
                {couldAct(event) && (
                  <span className="rounded border border-rose-500/50 px-1 font-mono text-[10px] text-rose-600 dark:text-rose-400" title={COULD_ACT_TITLE}>
                    {COULD_ACT}
                  </span>
                )}
                {t.ordinary && (
                  <span className="rounded border border-amber-500/50 px-1 font-mono text-[10px] text-amber-600 dark:text-amber-400" title={t.title}>
                    ordinary chat
                  </span>
                )}
              </>
            )
          })()}
        {pages && (
          <span className="rounded border border-border px-1 font-mono text-[10px] text-muted-foreground" title={`${pages}: its model takes images but not files, so it was sent the PDF's pages as images`}>
            {pages}
          </span>
        )}
        {unseen && (
          <span className="rounded border border-amber-500/50 px-1 font-mono text-[10px] text-amber-600 dark:text-amber-400" title={`${unseen}: it answered from a line naming the file`}>
            {unseen}
          </span>
        )}
        {answersOnly && !peer.judge && (
          <span className="rounded border border-border px-1 font-mono text-[10px] text-muted-foreground" title="this model only generates media: it answers and is ranked, but does not grade">
            answers only
          </span>
        )}
        <span className="ml-auto flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
          {dropped && (
            <span className="rounded border border-border px-1 text-foreground" title={dropped.reason}>
              not graded · {dropped.kind}
            </span>
          )}
          {rank && (
            <span className="text-foreground" title={notJudged}>
              {only ? '#1 · only gradable answer' : `${rankText(rank, ranking)}${rank.majorityGrade ? ` · ${rank.majorityGrade}` : ''}${notJudged ? ' · not judged' : ''}${stands ? ' · stands' : ''}`}
            </span>
          )}
          {sent != null && got != null && <span>{((got - sent) / 1000).toFixed(1)}s</span>}
          {/* The provider's reported cost, on the user's key; "pending" while a speech cost is looked up. */}
          {costText(event) && (
            <span title={event?.costLookup ? 'the provider has not reported the cost yet; it fills in by itself' : 'reported by the provider; billed to your key'}>
              {costText(event) === 'pending' ? 'cost pending' : costText(event)}
            </span>
          )}
          {unanswered ? (
            <span title={unanswered}>not answered</span>
          ) : (
            <>
              {(status === 'pending' || status === 'streaming') && <Streaming />}
              {status === 'awaiting' && <span className="text-violet-500">{research ? 'researching' : atBridge ? 'at the bridge' : 'generating'}</span>}
              {status === 'error' && <span className="text-red-500">error</span>}
            </>
          )}
          {output && <CopyButton text={outputCopy(text, artifacts)} label="response" />}
        </span>
      </div>
      {/* What the turn's thinking level became for this call, as the event recorded it ("thinking 4 → High", or why none was sent). */}
      {event && thinkingRecorded(event) && <div className="-mt-1 mb-1.5 font-mono text-[11px] text-muted-foreground">{thinkingRecorded(event)}</div>}
      {(route.substituteFor || route.answeredBy || servedBy) && (
        <div className="-mt-1 mb-1.5 flex flex-wrap gap-x-2 font-mono text-[11px] text-muted-foreground">
          {route.substituteFor && <span title={subReason}>substitute for {route.substituteFor}</span>}
          {route.answeredBy && <span title={`the seat's model was ${shownModel(event?.to.model)}`}>answered by {route.answeredBy}{route.answeredHost ? ` on ${route.answeredHost}` : ''} (free fallback)</span>}
          {servedBy && <span title={shownModel(event?.to.model)}>served by {servedBy}</span>}
        </div>
      )}
      {asked && (
        <div className="mb-1.5 flex min-w-0 flex-col gap-0.5 border-b border-border/60 pb-1.5 sm:flex-row sm:items-start sm:gap-2">
          <Expandable label="asked" text={asked.question} className="sm:max-w-[50%]" />
          {asked.reply != null && <Expandable label="secretary" text={asked.reply} className="sm:flex-1" />}
        </div>
      )}
      {late && <LateBlock late={late} />}
      {atBridge && !output && (
        <div className="text-sm text-muted-foreground">
          {research
            ? `${researchingText(research)}; you can close this page and come back`
            : peer.long
              ? `waiting on the bridge: ${atBridge}. It is taken up within about 20 s, then the site researches (a research seat usually takes 15 to 25 minutes); you can close this page and come back`
              : `waiting on the bridge: ${atBridge}. It is taken up within about 20 s, then ${BRIDGE_TIME.replace('about ', 'takes about ')}; you can close this page and come back`}
        </div>
      )}
      {}
      {askedRows(event).length > 0 && (
        <ul className="mb-1 flex flex-col gap-0.5 font-mono text-[11px] text-muted-foreground">
          {askedRows(event).map((a, i) => (
            <li key={i}>
              {a.at != null ? `${hhmm(a.at)} · ` : ''}
              {a.text}
            </li>
          ))}
        </ul>
      )}
      {unanswered ? (
        <div className="text-sm text-muted-foreground">{unanswered}</div>
      ) : late?.state === 'generating' ? null : status === 'error' ? (
        late ? null : <div className="font-mono text-xs text-red-500">{(event && errorText(event)) ?? 'failed'}{event && mayHaveActed(event) ? `; ${MAY_HAVE_ACTED}` : ''}<FinishAtSite bridge={event?.bridge} /></div>
      ) : output ? (
        <>
          {text && <Prose text={text} className="text-sm leading-relaxed" />}
          <ArtifactList artifacts={artifacts} />
        </>
      ) : atBridge ? null : (
        <div className="text-sm text-muted-foreground">{event ? 'waiting for the first tokens…' : 'not sent yet'}</div>
      )}
      {event && noPictureLine(event) && <div className="mt-1 font-mono text-[11px] text-amber-600 dark:text-amber-400">{noPictureLine(event)}</div>}
      {event && memorySavedLine(event) && <div className="mt-1 font-mono text-[11px] text-amber-600 dark:text-amber-400">{memorySavedLine(event)}</div>}
      {event && actionsOf(event) && (() => {
        // §14.7d: what the seat did with its acting tools, in the site's words.
        const a = actionsOf(event)!
        return 'notShown' in a ? (
          <div className="mt-1 font-mono text-[11px] text-muted-foreground">{ACTIONS_NOT_SHOWN}</div>
        ) : (
          <ul className="mt-1 list-disc pl-5 font-mono text-[11px] text-muted-foreground">
            {a.items.map((t, i) => <li key={i}>{t}</li>)}
            {a.more && <li className="list-none -ml-5">and more</li>}
          </ul>
        )
      })()}
      {event && allowedUnreported(event) && <div className="mt-1 font-mono text-[11px] text-rose-600 dark:text-rose-400">{allowedUnreported(event)}</div>}
      {}
      {event && <OwnerAnswers event={event} className="mt-1" />}
    </div>
  )
}

/** The winner's synthesis in its chip color, with who wrote it. */
function SynthesisCard({ writer, event, text, artifacts, brief, streaming, verbose, note, passed, judge }: {
  writer: Peer | undefined
  /** A turn from before §14.7c, whose same-site judge wrote it ("Chat · GPT-6"): "written by <seat>'s judge (…)". */
  judge?: string
  /** §13.9: why another seat wrote, or what the writer could not see. */
  note?: string
  /** §13.4: "<rank-1> ranked first but cannot see every answer (image), so <writer> wrote". */
  passed?: string
  /** §13.8: the brief the writer's surrogate wrote for its generator (shown above the output). */
  brief?: { text: string; model: string }
  /** The synthesize call whose text is shown: its route names the chip. */
  event?: EventView
  text: string
  artifacts?: Artifact[]
  streaming: boolean
  verbose: boolean
}) {
  const c = chipStyle(writer)
  return (
    <div className="rounded-xl border-2 p-4" style={{ borderColor: writer?.color.startsWith('#') ? writer.color : '#ffe119' }}>
      <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span className="rounded px-1.5 py-0.5 font-medium" style={c}>synthesis</span>
        <span>written by</span>
        <RouteChip peer={writer} route={outputRoute(writer, event)} verbose={verbose} />
        {judge && <span className="-ml-2">{`'s judge (${judge})`}</span>}
        {streaming && <Streaming />}
        {(text || artifacts?.length) && <span className="ml-auto"><CopyButton text={outputCopy(text, artifacts)} label="synthesis" /></span>}
      </div>
      {passed && <div className="mb-2 font-mono text-[11px] text-amber-600 dark:text-amber-400">{passed}</div>}
      {note && <div className="mb-2 font-mono text-[11px] text-amber-600 dark:text-amber-400">{note}</div>}
      {brief && (
        <div className="mb-2 rounded-md border border-border bg-background/60 px-3 py-2">
          <div className="mb-1 flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
            brief, written by {brief.model} (judging surrogate) for the generator
            <span className="ml-auto">
              <CopyButton text={brief.text} label="brief" />
            </span>
          </div>
          <Prose text={brief.text} className="text-sm leading-relaxed" />
        </div>
      )}
      {text || artifacts?.length ? (
        <>
          {text && <Prose text={text} className="leading-relaxed" />}
          <ArtifactList artifacts={artifacts} />
        </>
      ) : (
        <div className="text-sm text-muted-foreground">writing…</div>
      )}
      {event && noPictureLine(event) && <div className="mt-1 font-mono text-[11px] text-amber-600 dark:text-amber-400">{noPictureLine(event)}</div>}
      {event && memorySavedLine(event) && <div className="mt-1 font-mono text-[11px] text-amber-600 dark:text-amber-400">{memorySavedLine(event)}</div>}
      {event && <OwnerAnswers event={event} className="mt-1" />}
    </div>
  )
}

/** §13.4: no seat could synthesize, so the rank-1 output stands as the turn's answer. */
function StandsLine({ peer, verbose, event, reason }: { peer: Peer | undefined; verbose: boolean; event?: EventView; reason: string }) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border-2 border-dashed border-border px-4 py-2 text-xs text-muted-foreground" title={reason}>
      <span className="font-medium text-foreground">#1 stands</span>
      {peer && <RouteChip peer={peer} route={outputRoute(peer, event)} verbose={verbose} />}
      <span>no seat here could see every ranked output and write a synthesis, so this output above is the answer</span>
    </div>
  )
}

/** §13.3 enough judges: the turn stopped after respond, every output shown, nothing ranked. */
const UnjudgedLine = ({ text }: { text: string }) => (
  <div className="flex items-start gap-1.5 rounded-xl border border-amber-500/50 px-4 py-2 text-xs text-amber-600 dark:text-amber-400">
    <AlertTriangle size={13} className="mt-px shrink-0" /> <span>not judged · {text}</span>
  </div>
)

function useTick(on: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!on) return
    const id = setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(id)
  }, [on])
  return now
}

function StatusLine({ turn, answered, gradersDone, graders, writer, only, stands, generating = [], parked, onCancel, research }: {
  turn: Turn
  answered: number
  gradersDone: number
  graders: number
  writer?: Peer
  only?: boolean
  stands?: boolean
  /** §13.6: seats whose media job is still running after the turn. */
  generating?: string[]
  /** §14.4: what a parked or waking turn waits on. */
  parked?: ParkedView
  /** Stop the turn (cancelTurn); available while it runs, parked included. */
  onCancel?: () => Promise<void>
  /** §14.10: a research seat is running (its long run is out). */
  research?: boolean
}) {
  const [cancelling, setCancelling] = useState(false)
  const running = isRunning(turn.status)
  const now = useTick(running)
  const start = ms(turn.startedAt)
  const end = ms(turn.finishedAt) ?? now
  const elapsed = start != null ? `${((end - start) / 1000).toFixed(1)}s` : ''
  if (turn.status === 'error')
    return (
      <div className="flex items-center gap-1.5 text-xs text-red-500">
        <AlertTriangle size={13} /> {turn.error ?? 'the turn failed'} {elapsed && `· ${elapsed}`}
      </div>
    )
  const text = parked
    ? parked.text
    : turn.status === 'queued'
      ? 'queued'
      : turn.status === 'responding'
      ? `responding · ${answered}/${turn.council.peers.length} answered`
      : turn.status === 'grading'
        ? `grading · ${gradersDone}/${graders} graders done`
        : turn.status === 'synthesizing'
          ? `synthesizing · ${writer ? collapsedLabel(writer) : 'winner'} writing`
          : turn.unjudged
            ? 'done · not judged'
            : only
              ? 'done · only one gradable answer'
              : stands
                ? 'done · #1 stands'
                : 'done'
  return (
    <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
      {running && (parked ? <Hourglass size={12} className="text-violet-500" /> : <Streaming />)}
      {text} {elapsed && `· ${elapsed}`}
      {parked?.wakeAt != null && (
        <span>
          · checks again by itself at {clock(parked.wakeAt)}
          {parked.wakeAt > now ? ` (in ${fmtDuration(parked.wakeAt - now)})` : ''} · you can close this page and come back
        </span>
      )}
      {running && onCancel && (
        <button
          type="button"
          disabled={cancelling || !!turn.cancelRequested}
          onClick={() => {
            setCancelling(true)
            void onCancel().catch(() => setCancelling(false))
          }}
          className="ml-1 rounded border border-border px-1.5 hover:bg-muted hover:text-foreground disabled:opacity-50"
          title="stop this turn: calls still out are dropped; what has arrived stays"
        >
          {cancelling || turn.cancelRequested ? 'cancelling…' : 'cancel'}
        </button>
      )}
      {generating.length > 0 && <span className="text-violet-500">· still generating: {generating.join(', ')}</span>}
      {running && onCancel && research && <span className="basis-full">{RESEARCH_CANCEL}</span>}
    </div>
  )
}

const secs = (n: number) => `${n < 10_000 ? (n / 1000).toFixed(1) : Math.round(n / 1000)} s`

/** One line per pipeline step: calls, model-calling loops, tool calls, and wall time. */
function PhaseLines({ events, running, legs }: { events: EventView[]; running: boolean; legs?: number }) {
  const now = useTick(running)
  const rows = phases(events)
  if (!rows.length) return null
  return (
    <div className="flex flex-col font-mono text-[11px] text-muted-foreground">
      {rows.map((r) => {
        const end = r.open && running ? now : r.last
        const span = r.first != null && end != null ? secs(end - r.first) : '—'
        return (
          <div key={r.step}>
            {r.step} · {plural(r.calls, 'call')} · {plural(r.loops, 'loop')} · {plural(r.tools, 'tool')} · {span}
            {r.bridge && ` · ${splitText(r.bridge)}`}
          </div>
        )
      })}
      {legs != null && legs > 1 && <div>{legs} legs</div>}
    </div>
  )
}

function TurnBlock({ turn, cleanview, verbose, onCancel }: { turn: TurnView; cleanview: boolean; verbose: boolean; onCancel?: (tid: string) => Promise<void> }) {
  const { events } = turn
  const targets = useMemo(() => targetPeers(turn, events), [turn, events])
  const matrix = useMemo(() => gradeMatrix(turn, events), [turn, events])

  /** The latest respond event per council peer (retries replace earlier attempts). */
  const responses = useMemo(() => {
    const m = new Map<string, EventView>()
    for (const e of events) if (e.step === 'respond' && targets.get(e.id)) m.set(targets.get(e.id)!, e)
    return m
  }, [events, targets])

  /** Dropped peers: the turn's list once written, else live from respond-gate verdicts. */
  const dropped = useMemo(() => {
    const m = new Map<string, Dropped>()
    for (const d of turn.dropped ?? []) m.set(d.peerId, d)
    if (turn.dropped) return m
    for (const e of events) {
      const g = e.step === 'gate' ? e.parsed?.gate : undefined
      if (!g || (g.kind !== 'refusal' && g.kind !== 'empty')) continue
      const target = events.find((x) => x.id === g.forEventId)
      if (target?.step === 'respond' && responses.get(g.peerId)?.id === target.id)
        m.set(g.peerId, { peerId: g.peerId, kind: g.kind, reason: g.reason ?? '', eventId: target.id })
    }
    return m
  }, [turn.dropped, events, responses])

  /** Re-called peers: their first reply was a question the secretary answered (§9.2). */
  const asked = useMemo(() => {
    const m = new Map<string, Asked>()
    for (const [pid, last] of responses) {
      if (last.attempt < 2 || last.from.role !== 'secretary') continue
      const first = events.find((e) => e.step === 'respond' && e.attempt === 1 && targets.get(e.id) === pid)
      if (!first) continue
      m.set(pid, { question: first.response.text, reply: gateFor(events, first.id)?.reply })
    }
    return m
  }, [responses, events, targets])

  /** Per seat: why it substituted, from the turn's latest record for that seat. */
  const subReason = useMemo(() => {
    const m = new Map<string, string>()
    for (const s of turn.substitutions ?? []) if (!s.surrogate && !WRITER_REASONS.has(s.reason)) m.set(s.seat, s.reason)
    return m
  }, [turn.substitutions])
  /** §13.8: per seat, its surrogate's latest substitution. */
  const surrogateSub = useMemo(() => {
    const m = new Map<string, { from: string; to: string; reason: string }>()
    for (const s of turn.substitutions ?? []) if (s.surrogate) m.set(s.seat, { from: s.from, to: s.to, reason: s.reason })
    return m
  }, [turn.substitutions])

  /**
   * Matrix headers name the seat, as its chip does (label and colour), rows and columns alike;
   * the model that actually answered (rows) or graded (columns) is the title, with its route.
   */
  const served = useMemo(() => {
    const label = (e: EventView | undefined): Served | undefined => {
      if (!e?.to.model) return undefined
      const seat = peerById(turn, e.to.peerId ?? e.from.peerId)
      const r = outputRoute(seat, e)
      const verb = e.step === 'grade' ? 'graded' : 'answered'
      return {
        text: seat ? collapsedLabel(seat) : r.vendor,
        title: [`${verb} by ${r.model ?? r.vendor}`, r.expanded, r.substituteFor ? `substitute for ${r.substituteFor}` : ''].filter(Boolean).join('\n'),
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

  const peers = turn.council.peers
  // §14.4: a parked or waking turn says what it waits on; cards and matrix show what has arrived.
  /** A bridge call that is out reads "at the bridge" from the moment its event exists, parked or not (§14.6). */
  // Once the turn is over nothing waits on the bridge any more, whatever an event still says.
  const atBridgeSite = (p: Peer, r: EventView | undefined) =>
    !isRunning(turn.status)
      ? undefined
      : r?.bridge && r.status === 'awaiting'
      ? r.bridge.site
      : parked?.waiting.has(p.id)
        ? (turn.parked?.waitingOn.find((w) => w.peerId === p.id)?.site ?? p.root?.replace(/@bridge$/, '') ?? 'the bridge')
        : undefined
  const parked = useMemo(() => parkedView(turn, events, (id) => { const p = peerById(turn, id); return p ? collapsedLabel(p) : id }), [turn, events])
  const ranked = turn.ranking ? new Set(turn.ranking.map((r) => r.peerId)) : undefined
  const only = turn.ranking?.length === 1 && !turn.synthesis
  const answered = peers.filter((p) => {
    const s = responses.get(p.id)?.status
    return (s === 'ok' || s === 'salvaged') && !dropped.has(p.id)
  })
  // Once ranked, the matrix covers exactly the ranked peers; before, every gradable one.
  // Seats still generating (or settled late) have no row or column in this turn (§13.6).
  const lateIds = lateSeats(turn)
  const inMatrix = (p: Peer) => !lateIds.has(p.id) && (ranked ? ranked.has(p.id) : !dropped.has(p.id))
  // A grader whose every cell was skipped (§13.3) still has a column of dashes.
  const graderIds = new Set([...events.filter((e) => e.step === 'grade').map((e) => e.from.peerId), ...matrix.keys(), ...(turn.skipped ?? []).map((c) => c.graderPeerId)])
  // "Answers only" seats (§13.3) have a row and no column.
  const graders = peers.filter((p) => graderIds.has(p.id) && inMatrix(p) && !(turn.answersOnly ?? []).includes(p.id))
  const receivers = peers.filter((p) => inMatrix(p) && (answered.includes(p) || [...matrix.values()].some((c) => c.has(p.id))))
  const showMatrix = graders.length > 0 && receivers.length > 0 && !only && (turn.ranking?.length ?? 2) > 1

  // The synthesis call, not a surrogate's brief (§13.8): the brief is shown above the output. A
  // bridge seat writes its own (§14.7c) and has no brief; the call the turn records wins.
  const seatOf = (e: EventView) => peerById(turn, targets.get(e.id) ?? e.from.peerId)
  const recorded = turn.synthesis?.eventId ? events.find((e) => e.id === turn.synthesis!.eventId && e.step === 'synthesize') : undefined
  const synthEvent = recorded ?? [...events].reverse().find((e) => e.step === 'synthesize' && !isBrief(e, seatOf(e)))
  const briefEvent = [...events].reverse().find((e) => e.step === 'synthesize' && isBrief(e, seatOf(e)))
  const writerId = turn.synthesis?.writerPeerId ?? (synthEvent ? targets.get(synthEvent.id) ?? synthEvent.from.peerId : briefEvent ? targets.get(briefEvent.id) ?? briefEvent.from.peerId : undefined)
  const writer = peerById(turn, writerId)
  const synthText = turn.synthesis?.text ?? (synthEvent?.status === 'error' ? '' : synthEvent?.response.text ?? '')
  const synthArtifacts = turn.synthesis?.artifacts ?? (synthEvent?.status === 'error' ? undefined : synthEvent?.response.artifacts)
  // A brief box only for a recorded brief (or, while writing, a generator's surrogate brief as it arrives).
  const brief = turn.synthesis
    ? turn.synthesis.brief && { text: turn.synthesis.brief.text, model: shownModel(turn.synthesis.brief.model) }
    : briefEvent && briefEvent.status !== 'error' && briefEvent.response.text
      ? { text: briefEvent.response.text, model: shownModel(briefEvent.to.model) }
      : undefined
  // A turn from before §14.7c, when the same-site judge wrote: "written by <seat>'s judge (Chat · GPT-6)",
  // read from the recorded call's `surrogate` only. A synthesis by a bridge seat now is the seat's own.
  const writerJudge = synthEvent && writer && judgeWrote(synthEvent, writer) ? surrogateOf(synthEvent, writer) : undefined
  const judgeName = writerJudge ? judgeLabel({ ...writer!.judge, ...writerJudge } as Parameters<typeof judgeLabel>[0]) : undefined
  const showSynth = !only && (!!turn.synthesis || (!!synthEvent && synthEvent.status !== 'error') || !!brief)
  // §13.4: the backend records when the rank-1 output stands as the turn's answer.
  const stands = !!turn.stands
  const top = turn.stands
  const answersOnly = new Set(turn.answersOnly ?? [])
  // §13.9 who judges, who writes: graders that stepped aside for the prompt's files; files no judge
  // saw; another seat writing because the winner could not see them, or a writer that could not.
  const asides = promptAsides(turn, events)
  // The backend's Turn.partial lines as written; the derived no-judge line only when they are absent.
  const partial = partialLines(turn, events)
  const unjudgedSeat = notJudged(turn, events)
  const stoodIn = writerStoodIn(turn, events)
  const seatName = (id: string) => {
    const w = peerById(turn, id)
    return w ? collapsedLabel(w) : id
  }
  // The chosen writer's call failed and the next ranked seat wrote (substitution reason 'error').
  const failed = writersFailed(turn).filter((id) => id !== stoodIn?.winner)
  const failedNote = failed.length ? `${failed.map(seatName).join(' and ')}, whose call${failed.length > 1 ? 's' : ''} failed` : undefined
  // §13.4: the rank-1 seat was passed over as writer: it cannot see every ranked answer (reason 'outputs').
  const passed = writerPassedOver(turn)
  const passedNote = passed && writer ? passedOverText(seatName(passed.seat), collapsedLabel(writer), passed.detail) : undefined
  const synthNote = stoodIn
    ? `wrote instead of ${seatName(stoodIn.winner)}, which ${stoodIn.why}${failedNote ? `, and of ${failedNote}` : ''}`
    : failedNote
      ? `wrote instead of ${failedNote}`
      : !turn.partial?.length && synthEvent && unseenOnCall(synthEvent, turn).length
        ? `the writer ${unseenText(unseenOnCall(synthEvent, turn))!.replace(/^cannot/, 'could not')}`
        : undefined

  return (
    <section className="flex flex-col gap-3">
      <PromptBubble prompt={turn.prompt} attachments={turn.attachments ?? []} turn={turn} />
      {peers.map((p) => (
        <ResponseCard
          key={p.id}
          peer={p}
          event={responses.get(p.id)}
          rank={turn.ranking?.find((r) => r.peerId === p.id)}
          ranking={turn.ranking}
          dropped={dropped.get(p.id)}
          asked={asked.get(p.id)}
          subReason={subReason.get(p.id)}
          surrogateSub={surrogateSub.get(p.id)}
          only={only}
          answersOnly={answersOnly.has(p.id)}
          stands={top?.peerId === p.id}
          {...(unjudgedSeat.has(p.id) ? { notJudged: unjudgedSeat.get(p.id)! } : {})}
          late={lateState(turn, p.id, responses.get(p.id))}
          atBridge={atBridgeSite(p, responses.get(p.id))}
          {...(() => {
            const r = responses.get(p.id)
            const u = isBridgeRoot(p.root) || r?.bridge ? bridgeUnanswered(turn, r) : undefined
            return u ? { unanswered: u } : {}
          })()}
          verbose={verbose}
          {...(() => {
            const r = responses.get(p.id)
            const u = r ? unseenText(unseenOnCall(r, turn)) : undefined
            const pg = r ? pagesOnCall(r, turn) : undefined
            return { ...(u ? { unseen: u } : {}), ...(pg ? { pages: pg } : {}) }
          })()}
        />
      ))}
      {turn.unjudged && <UnjudgedLine text={turn.unjudged} />}
      {/* §13.9: why the turn is partial (no judge saw a file, one seat alone saw it), above the ranking. */}
      {(showMatrix || !!turn.partial?.length) && partial.length > 0 && (
        <div role="note" className="flex flex-col gap-0.5 rounded-md border border-amber-500/50 px-2 py-1 text-xs text-amber-600 dark:text-amber-400">
          {partial.map((l, i) => (
            <div key={i} className="flex items-start gap-1.5">
              <AlertTriangle size={13} className="mt-px shrink-0" /> {shownText(l)}
            </div>
          ))}
        </div>
      )}
      {showMatrix && (
        <GradeMatrix
          graders={graders}
          receivers={receivers}
          matrix={matrix}
          ranking={turn.ranking}
          rowServed={served.rows}
          colServed={served.cols}
          skipped={turn.skipped}
          answersOnly={answersOnly}
          aside={asides}
          notJudged={unjudgedSeat}
          gaps={gradeGaps(turn, events, graders, matrix)}
        />
      )}
      {showSynth && <SynthesisCard writer={writer} event={synthEvent} text={synthText} artifacts={synthArtifacts} brief={brief || undefined} streaming={!turn.synthesis} verbose={verbose} {...(synthNote ? { note: synthNote } : {})} {...(passedNote ? { passed: passedNote } : {})} {...(judgeName ? { judge: judgeName } : {})} />}
      {top && <StandsLine peer={peerById(turn, top.peerId)} event={events.find((e) => e.id === top.eventId) ?? responses.get(top.peerId)} verbose={verbose} reason={top.reason} />}
      <StatusLine
        turn={turn}
        answered={answered.length}
        gradersDone={[...matrix.keys()].filter((g) => graders.some((p) => p.id === g)).length}
        graders={answered.filter((p) => !(turn.answersOnly ?? []).includes(p.id)).length}
        writer={writer}
        only={only}
        stands={stands}
        generating={peers.filter((p) => lateState(turn, p.id, responses.get(p.id))?.state === 'generating').map((p) => collapsedLabel(p))}
        parked={parked}
        research={isRunning(turn.status) && (!!turn.parked?.waitingOn.some((w) => w.long) || peers.some((p) => { const r = responses.get(p.id); return !!researching(r) || (!!p.long && r?.status === 'awaiting') }))}
        {...(onCancel ? { onCancel: () => onCancel(turn.id) } : {})}
      />
      {!cleanview && <PhaseLines events={events} running={isRunning(turn.status)} legs={turn.legs} />}
      {!cleanview && events.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <div className="font-mono text-[11px] text-muted-foreground">audit · {events.length} calls in send order</div>
          {events.map((e) => (
            <AuditCard key={e.id} event={e} turn={turn} events={events} peer={peerById(turn, targets.get(e.id) ?? e.from.peerId)} />
          ))}
        </div>
      )}
    </section>
  )
}

/** The conversation: each turn's clean layer, then (cleanview off) its calls in seq order. */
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
  cleanview: boolean
  /** Expanded chip mode, shared with the council bar. */
  verbose?: boolean
  /** Stop a running turn (cancelTurn), parked turns included. */
  onCancel?: (tid: string) => Promise<void>
}) {
  // §13.9: a later turn's calls carry earlier turns' files in the history; their audit cards find them here.
  const files = useMemo(() => filesOfTurns(turns), [turns])
  return (
    <PromptFilesContext.Provider value={files}>
    <div data-private className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-3 pt-20 pb-8 sm:px-4">
      {turns.map((t) => (
        <TurnBlock key={t.id} turn={t} cleanview={cleanview} verbose={verbose} {...(onCancel ? { onCancel } : {})} />
      ))}
      {pending && (
        <section className="flex flex-col gap-3">
          <PromptBubble prompt={pending.prompt} attachments={pending.attachments} turn="pending" />
          <div className="flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
            <Streaming /> starting the council…
          </div>
        </section>
      )}
      {error && (
        <div className="flex items-center gap-1.5 text-sm text-red-500">
          <AlertTriangle size={14} /> {error}
        </div>
      )}
    </div>
    </PromptFilesContext.Provider>
  )
}
