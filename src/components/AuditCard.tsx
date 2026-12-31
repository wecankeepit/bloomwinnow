import { createContext, useContext, useEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { CopyButton } from './CopyButton'
export { CopyButton }
import { shownModel, shownText, type Peer } from '../council/council'
import type { ChatMessage, GateDecision, GateKind, RunEvent, TraceItem, Turn } from '../council/run-types'
import { contentCopy, partLine, partsOf, resolvePart } from '../council/artifacts'
import { passedOverText, promptPart, unseenOnCall, unseenText, writerPassedOver, type AttachmentLookup } from '../council/prompt-files'
import { judgeWrote, surrogateOf } from '../council/surrogate'
import { isBridgeRoot, thinkingRecorded } from '../council/bridge'
import { askedRows, researching, researchingText } from '../council/long'
import { MAY_HAVE_ACTED, callSurface, fallbackView, isNotActingItem, mayHaveActed, notActingReason, attachedLine, bridgeEnd, effortLine, fileRefusedLine, mediaLine, noPictureLine, siteFilesLine, byText, finishView, gapText, inputLine, permissionsLine, reformattedLine, replyLine, siteCouldSearch, statusRows, toolLines, traceText, usageLine } from '../council/bridge-call'
import { ArtifactList, ArtifactView } from './ArtifactView'
import { chipStyle, clock, ms, peerById, plural, vendorLabel } from '../council/run-view'
import { responsesOf, seatName } from '../council/story'
import { FinishAtSite, OwnerAnswers } from './OwnerAnswers'

const STATUS_TONE: Record<RunEvent['status'], string> = {
  pending: 'text-muted-foreground',
  streaming: 'text-muted-foreground',
  ok: 'text-muted-foreground',
  salvaged: 'text-foreground',
  error: 'text-foreground',
  awaiting: 'text-muted-foreground',
}

/** Re-render every 100 ms while `on`, for live latency. */
function useNow(on: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!on) return
    const id = setInterval(() => setNow(Date.now()), 100)
    return () => clearInterval(id)
  }, [on])
  return now
}

const Block = ({ title, text, copyLabel }: { title: string; text: string; copyLabel: string }) => (
  <div className="rounded-md border border-border bg-background/60">
    <div className="flex items-center justify-between gap-2 border-b border-border px-2 py-0.5">
      <span className="font-mono text-[11px] text-muted-foreground">{title}</span>
      <CopyButton text={text} label={copyLabel} />
    </div>
    <pre className="max-h-96 overflow-auto px-2 py-1.5 font-mono text-[11px] leading-snug whitespace-pre-wrap break-words">
      {text || <span className="text-muted-foreground">(empty)</span>}
    </pre>
  </div>
)

type Ev = RunEvent & { id: string }

/** §13.9: every turn's attachments in the open conversation, by turn id (Transcript provides it). */
export const PromptFilesContext = createContext<AttachmentLookup>(() => undefined)

/**
 * One request message (§13.5): plain text as before; a message with parts shows each text part
 * and each artifact part as the artifact itself, under the blind label the judge saw. Copy takes
 * the text parts and names the artifacts.
 */
function MessageBlock({ m, events, turn }: { m: ChatMessage; events: Ev[]; turn: Turn & { id?: string } }) {
  // The conversation's turns, so a part from an earlier turn's prompt (in the history) resolves too.
  const all = useContext(PromptFilesContext)
  const files = (tid: string) => (tid === turn.id ? turn.attachments : all(tid))
  if (typeof m.content === 'string') return <Block title={`request · ${m.role}`} text={m.content} copyLabel={`${m.role} message`} />
  const parts = partsOf(m.content)
  const shown = parts.filter((p) => p.type === 'artifact').length
  return (
    <div className="rounded-md border border-border bg-background/60">
      <div className="flex items-center justify-between gap-2 border-b border-border px-2 py-0.5">
        <span className="font-mono text-[11px] text-muted-foreground">
          request · {m.role} · {parts.length} parts{shown ? ` · ${shown} artifact${shown === 1 ? '' : 's'}` : ''}
        </span>
        <CopyButton text={contentCopy(m.content)} label={`${m.role} message`} />
      </div>
      <div className="flex flex-col gap-1.5 px-2 py-1.5">
        {parts.map((p, i) => {
          if (p.type === 'text')
            return (
              <pre key={i} className="max-h-96 overflow-auto font-mono text-[11px] leading-snug whitespace-pre-wrap break-words">
                {p.text || <span className="text-muted-foreground">(empty)</span>}
              </pre>
            )
          // §13.9: a `prompt-<tid>` part is one of the user's files, found on the turn, not on an event.
          const a = promptPart(p, files) ?? resolvePart(p, events)
          // §13.3: a PDF sent as page images: "page N", the PDF itself shown once (at its first page).
          if (p.page != null) {
            const first = !parts.slice(0, i).some((q) => q.type === 'artifact' && q.id === p.id && q.eventId === p.eventId && q.page != null)
            return (
              <div key={i} className="flex flex-col gap-1">
                <div className="font-mono text-[11px] text-muted-foreground">
                  <span className="rounded bg-muted px-1 text-foreground">page {p.page}</span> · as {p.as}
                  {a ? ` · of ${a.name || a.id}` : ` · not found on event ${p.eventId} (${p.id})`}
                  {p.altered ? ` · ${p.altered}` : ''}
                </div>
                {first && a && <ArtifactView artifact={a} sentAs={p} />}
              </div>
            )
          }
          return a ? (
            <ArtifactView key={i} artifact={a} sentAs={p} />
          ) : (
            <div key={i} className="rounded border border-dashed border-border px-2 py-1 font-mono text-[11px] text-muted-foreground">
              {partLine(p)} · not found on event {p.eventId} ({p.id})
            </div>
          )
        })}
      </div>
    </div>
  )
}

const KIND_TONE: Record<TraceItem['kind'], string> = {
  reasoning: 'text-muted-foreground',
  call: 'text-muted-foreground',
  output: 'text-muted-foreground',
  message: 'text-foreground',
  status: 'text-foreground',
}

/** One trace item: +Δms, kind, tool, and its text, collapsed to one line until opened. */
function TraceRow({ item, sent, name, color }: { item: TraceItem; sent?: number; name?: string; color: string }) {
  const [open, setOpen] = useState(false)
  const at = ms(item.at)
  const delta = at != null && sent != null ? `+${at - sent}ms` : '+—'
  const id = item.callId ? item.callId.slice(-6) : undefined
  const label = item.kind === 'output' && name ? `← ${name}` : name
  return (
    <li className="relative pl-4">
      <span aria-hidden className="absolute top-1.5 left-[-4px] h-2 w-2 rounded-full" style={{ background: color }} />
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full min-w-0 items-baseline gap-1.5 text-left font-mono text-[11px] leading-snug"
      >
        <span className="w-16 shrink-0 text-muted-foreground tabular-nums">{delta}</span>
        <span className={`shrink-0 font-semibold ${KIND_TONE[item.kind]}`}>{item.kind}</span>
        {label && <span className="shrink-0">{label}</span>}
        {id && <span className="shrink-0 text-muted-foreground" title={item.callId}>#{id}</span>}
        {!open && <span className="min-w-0 truncate text-muted-foreground">{item.text.replace(/\s+/g, ' ')}</span>}
      </button>
      {open && (
        <div className="mt-1 mb-1 rounded-md border border-border bg-background/60">
          <div className="flex items-center justify-between gap-2 border-b border-border px-2 py-0.5">
            <span className="font-mono text-[11px] text-muted-foreground">
              {item.kind}
              {label ? ` ${label}` : ''}
              {item.callId ? ` · ${item.callId}` : ''}
            </span>
            <CopyButton text={item.text} label={`${item.kind} text`} />
          </div>
          <pre className="max-h-80 overflow-auto px-2 py-1.5 font-mono text-[11px] leading-snug whitespace-pre-wrap break-words">
            {item.text || <span className="text-muted-foreground">(empty)</span>}
          </pre>
        </div>
      )}
    </li>
  )
}

/** The agent's steps between request and final text, in stream order; outputs take their call's tool name by callId. */
function TraceTimeline({ trace, sent, color }: { trace: TraceItem[]; sent?: number; color: string }) {
  const names = new Map(trace.filter((t) => t.kind === 'call' && t.callId).map((t) => [t.callId!, t.name]))
  return (
    <div className="rounded-md border border-border bg-background/60 px-2 py-1.5">
      <div className="mb-1 font-mono text-[11px] text-muted-foreground">trace · {trace.length} items</div>
      <ol className="ml-1 flex flex-col gap-1 border-l-2 pl-0" style={{ borderColor: color }}>
        {trace.map((t, i) => (
          <TraceRow key={i} item={t} sent={sent} name={t.name ?? (t.callId ? names.get(t.callId) : undefined)} color={color} />
        ))}
      </ol>
    </div>
  )
}

const GATE_TONE: Record<GateKind, string> = {
  answer: 'text-muted-foreground',
  question: 'text-muted-foreground',
  refusal: 'text-foreground',
  empty: 'text-foreground',
}

/** The secretary's verdict on a reply: kind, reason, and (question) the reply it gave for the user. */
function GateLine({ gate, turn }: { gate: GateDecision; turn: Turn }) {
  const p = peerById(turn, gate.peerId)
  return (
    <div className="flex flex-col gap-1 rounded-md border border-border bg-background/60 px-2 py-1.5 font-mono text-[11px]">
      <div className="flex flex-wrap items-center gap-x-1.5">
        <span className="rounded px-1" style={chipStyle(p)} title={shownModel(p?.model)}>{p ? vendorLabel(p) : gate.peerId}</span>
        <span className="text-muted-foreground">{gate.forEventId}</span>
        <span>
          kind:{' '}
          {gate.kind ? (
            <span className={`font-semibold ${GATE_TONE[gate.kind]}`}>{gate.kind}</span>
          ) : (
            <span className="text-muted-foreground">pending</span>
          )}
        </span>
        <span className="text-muted-foreground">·</span>
        <span className="min-w-0 break-words">reason: {gate.reason || '—'}</span>
      </div>
      {gate.reply != null && <Expandable label="reply" text={gate.reply} />}
    </div>
  )
}

function BridgeBlock({ e, grounding, peer }: { e: Ev; grounding?: string; peer?: Peer }) {
  const b = e.bridge!
  // §15.16 a seat over several subscriptions: which one answered, and each used up before it.
  const fallback = fallbackView(peer, e)
  const searched = siteCouldSearch(b.by, grounding, e.request.raw)
  const rows = statusRows(e.trace, b.openedAt)
  const by = byText(b.by)
  const effort = effortLine(e.request.raw, b.by)
  const tools = toolLines(e.request.raw, b.by)
  const input = inputLine(b.input)
  const reformatted = reformattedLine(b.input)
  const attached = attachedLine(b.input)
  const refused = fileRefusedLine(b)
  const reply = replyLine(b.reply)
  const end = bridgeEnd(b, e.error)
  const finish = finishView(b.finish)
  const opened = ms(b.openedAt)
  const started = ms(b.startedAt)
  // §14.11b a program seat's call: the permissions it ran with, its usage and its own trace, when present.
  const permissions = permissionsLine(b.by)
  const usage = usageLine(b.usage)
  const programTrace = traceText(b.trace)
  return (
    <div className="flex flex-col gap-2">
      {e.request.raw && <Block title="request · as queued" text={e.request.raw} copyLabel="request as queued" />}
      <div className="flex flex-col gap-0.5 rounded-md border border-border bg-background/60 px-2 py-1 font-mono text-[11px]">
        <div className="text-muted-foreground">
          bridge · {b.site} · {b.mode} · request {b.requestId}
          {b.status ? ` · ${b.status}` : ''}
        </div>
        {opened != null && (
          <div className="text-muted-foreground">
            opened {clock(opened)}
            {started != null ? ` · taken by your bridge ${clock(started)} (after ${gapText(started - opened)})` : e.status === 'awaiting' ? ' · not taken yet' : ''}
            {ms(b.finishedAt) != null ? ` · closed ${clock(ms(b.finishedAt))}` : ''}
          </div>
        )}
        {rows.map((r, i) => (
          <div key={i} className="flex gap-2">
            <span className="w-24 shrink-0 text-muted-foreground tabular-nums">{clock(r.at)}</span>
            <span className="w-20 shrink-0 text-muted-foreground tabular-nums">{r.gap != null ? `+${gapText(r.gap)}` : ''}</span>
            <span>{r.text}</span>
          </div>
        ))}
        {}
        {askedRows(e).map((a, i) => (
          <div key={`asked-${i}`} className="flex gap-2">
            <span className="w-24 shrink-0 text-muted-foreground tabular-nums">{a.at != null ? clock(a.at) : ''}</span>
            <span>{a.text}</span>
          </div>
        ))}
        {researching(e) && <div className="text-muted-foreground">{researchingText(researching(e)!)}</div>}
        {fallback && (
          <>
            {fallback.after.map((l) => (
              <div key={l} className="text-foreground">
                {l}
              </div>
            ))}
            <div className="text-muted-foreground">{fallback.answered}</div>
          </>
        )}
        {by && <div>selected: {by}</div>}
        {permissions && <div>{permissions}</div>}
        {usage && <div className="text-muted-foreground">{usage}</div>}
        {effort && <div className={effort.amber ? 'text-foreground' : 'text-muted-foreground'}>{effort.text}</div>}
        {thinkingRecorded(e) && <div className="text-muted-foreground">{thinkingRecorded(e)}</div>}
        {tools.map((l) => (
          <div key={l} className={/ordinary chat/.test(l) ? 'text-foreground' : ''}>
            {l}
          </div>
        ))}
        {searched && <div className="text-foreground">{searched}</div>}
        {/* §14.7d: this respond could have acted and went without: the backend's reason, as written. */}
        {notActingReason(e.trace) && <div className="text-foreground">{notActingReason(e.trace)}</div>}
        {input && <div>{input}</div>}
        {attached && (
          <div className="text-muted-foreground" title={attached.title}>
            {attached.text}
          </div>
        )}
        {reformatted && (
          <div className="text-muted-foreground" title={reformatted.title}>
            {reformatted.text}
          </div>
        )}
        {reply && <div>{reply}</div>}
        {finish && <div className={finish.amber ? 'text-foreground' : 'text-muted-foreground'}>{finish.text}</div>}
        {siteFilesLine(b.artifacts, e.response.artifacts) && <div className="text-muted-foreground">{siteFilesLine(b.artifacts, e.response.artifacts)}</div>}
        {mediaLine(b.media) && <div className="text-muted-foreground">{mediaLine(b.media)}</div>}
        {noPictureLine(e) && <div className="text-foreground">{noPictureLine(e)}</div>}
        {end && <div className={end.tone === 'error' ? 'text-foreground' : 'text-muted-foreground'}>{end.text}{mayHaveActed(e) ? `; ${MAY_HAVE_ACTED}` : ''}<FinishAtSite bridge={b} /></div>}
        {refused && <div className="text-foreground">{refused}</div>}
        {programTrace && <ProgramTrace {...programTrace} />}
        {}
        <OwnerAnswers event={e} />
      </div>
    </div>
  )
}

/** §14.11b a program's own record of its steps: collapsed until opened; plain text (React escapes it), never HTML. */
function ProgramTrace({ text, steps }: { text: string; steps?: number }) {
  return (
    <details className="mt-0.5">
      <summary className="cursor-pointer text-muted-foreground">
        the program's trace{steps != null ? ` · ${plural(steps, 'step')}` : ''}
      </summary>
      <div className="mt-1 flex justify-end">
        <CopyButton text={text} label="the program's trace" />
      </div>
      <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words text-[11px] leading-snug">{text}</pre>
    </details>
  )
}

/** A one-line preview that opens to the full text with a copy button (trace rows, asked/reply lines). */
export function Expandable({ label, text, className = '' }: { label: string; text: string; className?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={`flex min-w-0 items-start gap-1 ${className}`}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex min-w-0 flex-1 items-baseline gap-1 text-left font-mono text-[11px]"
      >
        <span className="shrink-0 text-muted-foreground">{label}:</span>
        <span className={`min-w-0 ${open ? 'whitespace-pre-wrap break-words' : 'truncate'}`}>“{open ? text : text.replace(/\s+/g, ' ')}”</span>
      </button>
      {open && <CopyButton text={text} label={label} />}
    </div>
  )
}

/**
 * One model call, with the same header for every step:
 * step · from → to · sent HH:MM:SS.mmm · +Δms · tokens in/out · $cost · status.
 * Expanded: the exact request messages (and body), the agent trace when there is one,
 * and the raw response, each copyable.
 */
export function AuditCard({ event: e, turn, peer, events = [] }: { event: Ev; turn: Turn & { id?: string }; peer?: Peer; /** The turn's events, to resolve artifact parts. */ events?: Ev[] }) {
  // §13.9: the prompt's files this call was not sent (a manifest line went in their place).
  const unseen = unseenText(unseenOnCall(e, turn))
  const [open, setOpen] = useState(false)
  const sent = ms(e.sentAt)
  const received = ms(e.receivedAt)
  const live = received == null && (e.status === 'pending' || e.status === 'streaming')
  const now = useNow(live)
  const end = received ?? (live ? now : undefined)
  const latency = sent != null && end != null ? end - sent : undefined
  const u = e.response.usage
  const raw = e.response.raw ?? e.response.text
  const params = [
    // A bridge call sends neither (a web chat has no sampling fields).
    e.request.params.temperature != null ? `temperature ${e.request.params.temperature}` : '',
    e.request.params.max_tokens != null ? `max_tokens ${e.request.params.max_tokens}` : '',
    e.request.params.tools ? `tools ${JSON.stringify(e.request.params.tools)}` : '',
    `attempt ${e.attempt}`,
    e.keyOwner ? `key ${e.keyOwner}` : '',
    e.response.finish ? `finish ${e.response.finish}` : '',
    // §14.4 replay bookkeeping: which logical call this is, and whether it ended there.
    e.callKey ? `call ${e.callKey.slice(0, 10)}${e.done ? ' done' : ''}${e.callOk === false ? ' (call returned, recorded error)' : ''}` : '',
  ].filter(Boolean)
  const blind = e.request.blind?.labels
  // Gate and extract calls act on someone else's reply: name that chip in the header.
  const forId = e.step === 'gate' ? e.parsed?.gate?.peerId : e.step === 'extract' ? e.parsed?.graderPeerId : undefined
  const forPeer = peerById(turn, forId)
  const loops = e.loops ?? 1
  const tools = e.toolCalls ?? 0
  const color = peer ? (peer.color.startsWith('#') ? peer.color : '#ffe119') : 'var(--muted-foreground)'
  // §13.4: on the writer's synthesize line, why the rank-1 seat did not write (reason 'outputs').
  const passedOver = e.step === 'synthesize' && e.from.peerId === turn.synthesis?.writerPeerId ? writerPassedOver(turn) : undefined
  const nameOf = (id: string) => seatName(turn, responsesOf(turn, events as (Ev & { id: string })[]), id)
  const rank1 = peerById(turn, passedOver?.seat)
  const passed = passedOver && peer ? passedOverText(rank1 ? nameOf(rank1.id) : passedOver.seat, nameOf(peer.id), passedOver.detail) : undefined
  const fallback = fallbackView(peer, e)

  return (
    <div className="relative overflow-hidden rounded-lg border border-border bg-muted/40 pl-[3px] text-xs">
      <span aria-hidden className="absolute inset-y-0 left-0 w-[3px]" style={{ background: chipStyle(peer).background }} />
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-start gap-1.5 px-2 py-1.5 text-left font-mono text-[11px] leading-snug"
      >
        <ChevronRight size={13} className={`mt-px shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
        <span className="flex min-w-0 flex-wrap gap-x-1.5">
          <span className="font-semibold">{e.step}</span>
          <span className="text-muted-foreground">·</span>
          <span className="break-all">
            {/* Secretary-initiated calls (gate, extract, re-calls) read "secretary", label on hover. */}
            {e.from.role === 'secretary' ? <span title={shownText(e.from.label)}>secretary</span> : shownText(e.from.label)} →{' '}
            <span title={shownText(e.to.path)}>{shownModel(e.to.model)}</span>
            {e.bridge && (
              <>
                {' '}
                <span className="text-muted-foreground">·</span> <span title={`${e.bridge.site} ${e.bridge.mode}`}>{callSurface(e.bridge)}</span>
              </>
            )}
            {forPeer && (
              <>
                {' '}
                <span className="text-muted-foreground">·</span> for{' '}
                <span className="rounded px-1" style={chipStyle(forPeer)} title={shownModel(forPeer.model)}>
                  {nameOf(forPeer.id)}
                </span>
              </>
            )}
          </span>
          {surrogateOf(e, peer) && (
            <>
              <span className="text-muted-foreground">·</span>
              <span className="text-muted-foreground" title={isBridgeRoot(peer?.root) ? `${shownModel(surrogateOf(e, peer)!.model)} grades in this seat's place, in a temporary chat at the same site (§14.7c)` : `${shownModel(surrogateOf(e, peer)!.model)} on ${surrogateOf(e, peer)!.root} is this seat's judging surrogate (§13.8)`}>
                {e.step === 'synthesize' ? (judgeWrote(e, peer) ? 'written by the judge' : 'brief by surrogate') : isBridgeRoot(peer?.root) ? 'graded by' : 'surrogate judge'} {shownModel(surrogateOf(e, peer)!.model)}
              </span>
            </>
          )}
          {passed && (
            <>
              <span className="text-muted-foreground">·</span>
              <span className="text-foreground">{passed}</span>
            </>
          )}
          {fallback?.fellBack && (
            // §15.16: this seat's first subscription was used up, and another answered (the lines are in the bridge block).
            <>
              <span className="text-muted-foreground">·</span>
              <span className="text-foreground" title={[...fallback.after, fallback.answered].join('\n')}>
                fell back
              </span>
            </>
          )}
          <span className="text-muted-foreground">·</span>
          <span>sent {clock(sent)}</span>
          <span className="text-muted-foreground">·</span>
          <span>{latency != null ? `+${latency}ms` : '+—'}</span>
          <span className="text-muted-foreground">·</span>
          <span>{u ? `${u.prompt}/${u.completion} tok` : '—/— tok'}</span>
          <span className="text-muted-foreground">·</span>
          <span>{u?.cost ? `$${u.cost.toFixed(u.cost < 0.01 ? 5 : 2)}` : e.costLookup ? '$ pending' : u ? '$0.00' : '$—'}</span>
          {(loops > 1 || tools > 0) && (
            <>
              <span className="text-muted-foreground">·</span>
              <span>{plural(loops, 'loop')}</span>
              <span className="text-muted-foreground">·</span>
              <span>{plural(tools, 'tool')}</span>
            </>
          )}
          {e.request.stripped && (
            <>
              <span className="text-muted-foreground">·</span>
              <span className="text-foreground" title={`media removed after ${e.request.stripped.after} was rejected: ${e.request.stripped.labels.join(', ')}`}>
                media removed
              </span>
            </>
          )}
          <span className="text-muted-foreground">·</span>
          <span className={STATUS_TONE[e.status]}>{researching(e) ? 'researching' : e.bridge && e.status === 'awaiting' ? 'at the bridge' : e.status}</span>
        </span>
      </button>
      {open && (
        <div className="flex flex-col gap-2 px-2 pb-2">
          <div className="font-mono text-[11px] break-all text-muted-foreground">
            <div>
              to {shownText(e.to.path)}
              {e.request.endpoint ? ` via ${e.request.endpoint}` : ''}
            </div>
            <div>{params.join(' · ')}</div>
            {blind && (
              <div className="flex flex-wrap items-center gap-1">
                blind
                {Object.entries(blind).map(([label, id]) => {
                  const p = peerById(turn, id)
                  return (
                    <span key={label} className="flex items-center gap-0.5">
                      {label}→
                      <span className="rounded px-1" style={chipStyle(p)} title={shownModel(p?.model)}>
                        {p ? vendorLabel(p) : id}
                      </span>
                    </span>
                  )
                })}
              </div>
            )}
            {e.parsed?.grades && (
              <div>
                parsed {e.parsed.grades.map((g) => `${g.label}:${g.grade}${g.selfGrade ? '(self)' : ''}${g.retest ? '(retest)' : ''}`).join(' ')}
                {e.parsed.graderPeerId ? ` for ${e.parsed.graderPeerId}` : ''}
                {e.parsed.forEventId ? ` (from ${e.parsed.forEventId})` : ''}
              </div>
            )}
          </div>
          {(e.awaiting || e.late || e.costLookup) && (
            <div className="flex flex-col gap-0.5 rounded-md border border-foreground/30 px-2 py-1 font-mono text-[11px]">
              {e.awaiting && (
                <div>
                  <span className="text-muted-foreground">awaiting</span> {e.awaiting.provider} job {e.awaiting.jobId} · since {clock(ms(e.awaiting.since))} · gives up {clock(ms(e.awaiting.giveUpAt))}
                  {e.awaiting.mayBill ? ' · may bill' : ''}
                  <div className="text-muted-foreground">{e.awaiting.note}</div>
                </div>
              )}
              {e.late && (
                <div>
                  <span className={e.late.outcome === 'stored' ? 'text-muted-foreground' : 'text-foreground'}>late · {e.late.outcome}</span> at {clock(ms(e.late.at))}
                  <div className="text-muted-foreground">{e.late.note}</div>
                </div>
              )}
              {e.costLookup && <div>cost pending · generation {e.costLookup.generationId}</div>}
            </div>
          )}
          {e.bridge && <BridgeBlock e={e} grounding={turn.council?.grounding} peer={peer} />}
          {e.request.stripped && (
            <div className="rounded-md border border-foreground/50 px-2 py-1 font-mono text-[11px] text-foreground">
              media removed after the provider rejected it (see event {e.request.stripped.after}): {e.request.stripped.labels.join(', ')} sent as a
              line, not as media
            </div>
          )}
          {unseen && (
            <div className="rounded-md border border-foreground/50 px-2 py-1 font-mono text-[11px] text-foreground">
              {unseen}: it was sent a line naming the file in its place
            </div>
          )}
          {e.request.messages.map((m, i) => (
            <MessageBlock key={i} m={m} events={events} turn={turn} />
          ))}
          {e.parsed?.gate && <GateLine gate={e.parsed.gate} turn={turn} />}
          {e.request.raw && !e.bridge && <Block title="request · exact body" text={e.request.raw} copyLabel="exact request body" />}
          {/* A bridge call's status items are in its bridge block; anything else it traced stays here. */}
          {(() => {
            const t = e.bridge ? (e.trace ?? []).filter((x) => x.kind !== 'status' && !isNotActingItem(x)) : (e.trace ?? [])
            return t.length > 0 ? <TraceTimeline trace={t} sent={sent} color={color} /> : null
          })()}
          <Block
            title={`response${e.response.raw ? ' · raw' : ''}`}
            text={raw}
            copyLabel="response"
          />
          {e.response.artifacts?.length ? (
            <div className="font-mono text-[11px] text-muted-foreground">
              response · {e.response.artifacts.length} artifact{e.response.artifacts.length === 1 ? '' : 's'}
              <ArtifactList artifacts={e.response.artifacts} />
            </div>
          ) : null}
          {e.error && !(e.bridge && bridgeEnd(e.bridge, e.error)) && <div className="rounded-md border border-foreground/50 px-2 py-1 font-mono text-[11px] text-foreground">{e.error}</div>}
        </div>
      )}
    </div>
  )
}
