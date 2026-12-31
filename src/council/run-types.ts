/**
 * Shared shapes of a council run in Firestore (docs/run-contract.md §2).
 * Pure types; mirrored by functions/src/run-types.ts.
 */
import type { Grounding } from './grounding'
import type { Peer } from './council'

/** Firestore Timestamp as read by the web SDK, or epoch ms (fixtures). */
export type Stamp = number | { toMillis(): number }

export type Grade = 'A' | 'B' | 'C' | 'D' | 'F'
export type Level = 1 | 2

/**
 * The secretary as a turn carries it. fallback: catalog entry ids the backend falls back
 * to when the secretary's model runs out, best first (rankSecretary's healthy order),
 * without the current model, at most 8. Absent on turns sent before it existed.
 */
export type SecretarySnapshot = Peer & { fallback?: string[] }

export interface CouncilSnapshot {
  secretary: SecretarySnapshot
  peers: Peer[]
  stop: number
  /** The prompt's web grounding; brave/exa name a search provider (recorded, runs as auto for now). */
  grounding: Grounding
  level: Level
  thinking?: 1 | 2 | 3 | 4 | 5
}

export interface AttachmentMeta {
  name: string
  type: string
  size: number
  url?: string
  /** §13.9: the uploadId the client uploaded it under (uploads/{uid}/{uploadId}). */
  upload?: string
  /** §13.9: set by the first leg once the file is ingested (source.how 'upload'), or recorded lost. */
  artifact?: Artifact
}

/** parked/waking (§14.4): between legs, waiting on the bridge; waking: a leg is about to claim it. */
export type TurnStatus = 'queued' | 'responding' | 'grading' | 'synthesizing' | 'done' | 'error' | 'parked' | 'waking'

/** What a parked turn waits on (§14.4). */
export interface ParkedWait {
  kind: 'bridge'
  peerId: string
  step: Step
  /** The event that will carry the answer ('awaiting' until it does). */
  eventId: string
  requestId: string
  site?: string
  /**
   * §14.10 a long run answered `running`: no request is open (`requestId` empty); the scheduled
   * check writes the next one no sooner than `checkAt` (ms).
   */
  long?: { run: string; checkAt: number }
}

export interface RankEntry {
  peerId: string
  model: string
  rank: number
  /** Absent when only one response was gradable (§9.3). */
  majorityGrade?: Grade
  grades: Record<string, Grade>
  /** §13.3: graders whose grade here was on a partly seen output. */
  partial?: string[]
}

export interface Synthesis {
  text: string
  writerPeerId: string
  model: string
  eventId: string
  /** §13.4: a synthesis is an output like any other. */
  artifacts?: Artifact[]
  /** §13.8: a generator seat's synthesis: the brief its surrogate wrote, which the generator ran. */
  brief?: { text: string; eventId: string; model: string }
}

// §13.1, verbatim from docs/run-contract.md (both run-types.ts mirrors).
export type ArtifactKind = 'image' | 'video' | 'audio' | 'pdf' | 'text' | 'binary'
export interface Artifact {
  /** 'a1', 'a2', … in the order the seat produced them; stable within its event. */
  id: string
  kind: ArtifactKind            // from the sniffed mime, never from the name alone
  mime: string
  name: string
  bytes: number
  sha256: string
  /** Cloud Storage object: artifacts/{uid}/{cid}/{tid}/{eid}/{id}.{ext} */
  path: string
  /** How it reached us: inline bytes on the wire, a URL we fetched, a file the agent wrote,
   *  a vendor file API. `from` is the URL's host or the workspace-relative path. */
  source: { how: 'inline' | 'url' | 'workspace' | 'file-api' | 'upload' | 'bridge'; from?: string; /** §14.7 how 'bridge': the site that made it. */ site?: string }
  meta?: { width?: number; height?: number; seconds?: number; pages?: number }
  /** kind 'text' only (utf-8 text, code, svg, csv, json, html, markdown): the content,
   *  when at most 200k characters. It is the artifact itself, not a description of it. */
  text?: string
  /** Absent when stored. Otherwise why the bytes are not in Storage; the record stays. */
  /** `not-carried` (§14.7): the site made it (counted in `response.media`) but it did not travel to us. */
  lost?: 'too-large' | 'fetch-failed' | 'type-refused' | 'quota' | 'store-failed' | 'not-carried'
  invalid?: string
}
export type MessagePart =
  | { type: 'text'; text: string }
  /** An artifact sent to a model. `as` is the wire form it took. The bytes are not copied
   *  into Firestore; the audit card resolves the reference and shows the artifact. */
  | { type: 'artifact'; eventId: string; id: string; sha256: string; label: string
      as: 'image' | 'audio' | 'video' | 'file' | 'text'
      /** Set when the bytes sent differ from the stored artifact (a downscaled image). */
      altered?: string
      /** §13.3: one page of a PDF sent as an image to a model that takes images but not files. */
      page?: number }

/** §13.3 skip rule: a grader that cannot perceive every stored artifact in a response is not asked to grade it. */
export interface SkippedCell {
  /** The grader's peer id (the matrix column). */
  graderPeerId: string
  /** The graded response's peer id (the row). */
  peerId: string
  /** 'cannot perceive video'. */
  reason: string
}

export interface Conversation {
  uid: string
  createdAt: Stamp
  updatedAt: Stamp
  title?: string
  /** §15.9: set when an API caller's raw turn opened it: the key id (first 12 characters), as Turn.api has it. */
  api?: { key: string }
}

/** §15.9 a raw message: a string only (no content parts), and no tool roles. */
export interface RawMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

/** §15.9 the whitelisted sampling parameters a raw turn passes on; nothing else reaches the wire. */
export interface RawParams {
  temperature?: number
  top_p?: number
  max_tokens?: number
  stop?: string | string[]
  seed?: number
  response_format?: { type: 'text' } | { type: 'json_object' } | { type: 'json_schema'; json_schema: Record<string, unknown> }
}

/**
 * §15.9 a raw turn: one seat answers the caller's messages as given (an API caller, never the
 * app). `prompt` is the last user message; the turn always opens its own conversation.
 */
export interface RawTurn {
  messages: RawMessage[]
  params: RawParams
}

export interface Turn {
  seq: number
  prompt: string
  attachments: AttachmentMeta[]
  council: CouncilSnapshot
  status: TurnStatus
  startedAt: Stamp
  finishedAt?: Stamp
  error?: string
  /** §15.2: set when the turn was started through the HTTP API: the API key's id (first 12 characters) and its label. Never the key. */
  api?: {
    key: string
    label: string
    acting?: true
    /** §15.15 with `acting`: the kinds of acting tool the key allowed when the turn started. */
    actingKinds?: string[]
    /** §15.15 seats whose answer's `by.tools` showed acting kinds on that the key did not allow (written as each such answer closes). */
    actedBeyond?: Array<{ peerId: string; kinds: string[] }>
  }
  /** §15.9: a raw turn: the caller's messages and whitelisted params, sent as given (the page says "sent as given by an API caller (N messages)"). */
  raw?: RawTurn
  /** When the pipeline trigger claimed the turn ('queued' → 'responding'). */
  pipelineStartedAt?: Stamp
  /** Cloud Run instance that ran the pipeline. */
  pipelineInstance?: string
  /** Set by cancelTurn; the pipeline aborts in-flight calls. */
  cancelRequested?: boolean
  ranking?: RankEntry[]
  synthesis?: Synthesis
  /** Peers whose response was not gradable this turn (§9.3). */
  dropped?: Dropped[]
  /** Seats that moved to the next-ranked model after every free source failed (§10.3). */
  substitutions?: Substitution[]
  /** §13.3: cells not asked for because the grader cannot perceive the response's artifacts. */
  skipped?: SkippedCell[]
  /** §13.3: peer ids that answered and are ranked but do not grade. */
  answersOnly?: string[]
  /**
   * §13.3 enough judges: set when fewer than two seats can grade and perceive the outputs, so
   * the turn stopped after respond with every output shown ("no seat here can judge images:
   * add seats whose models accept images"). The turn is 'done', unranked.
   */
  unjudged?: string
  partial?: string[]
  /** §13.4 "#1 stands": no seat could synthesize, so this output is the turn's answer. Stored by the backend. */
  stands?: { peerId: string; eventId: string; reason: string }
  /**
   * §13.6: media seats whose job was still running when respond ended: not ranked, shown as
   * "still generating". outcome is set by the sweep when the late result settles.
   */
  generating?: Array<{ peerId: string; eventId: string; outcome?: 'stored' | 'failed' | 'expired' }>
  /**
   * §14.4 resumable turns. A leg is one invocation; `legs` counts them. While parked the turn
   * waits on `waitingOn` and is woken when one closes, or at `wakeAt`; the leg that wakes it
   * rebuilds its state from this document and the events.
   */
  parked?: { since: Stamp; wakeAt: Stamp; waitingOn: ParkedWait[] }
  legs?: number
  /** §14.4: the order the seats' responses arrived in, so a later leg forms the same grade batches. */
  arrivals?: string[]
  wokenBy?: string
}

export type Step = 'respond' | 'gate' | 'grade' | 'extract' | 'synthesize'
/** 'awaiting': a media job outlived the step; its result is fetched later (Event.awaiting, Event.late). */
export type EventStatus = 'pending' | 'streaming' | 'ok' | 'error' | 'salvaged' | 'awaiting'

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  /** §13.1: text, or text and artifact parts in the order the model was sent them. */
  content: string | MessagePart[]
}

export interface ParsedGrade {
  label: string
  peerId: string
  grade: Grade
  favorable: string
  unfavorable: string
  selfGrade?: boolean
  retest?: boolean
  /** §13.1: the response had a lost artifact or a binary, so the grader judged an output it could not fully see. */
  partial?: boolean
}

export type GateKind = 'answer' | 'question' | 'refusal' | 'empty'

/** The secretary's verdict on one respond or grade reply (§9.2). */
export interface GateDecision {
  /** Written when the gate call is created. */
  peerId: string
  forEventId: string
  /** Filled when the call settles; absent while it is pending. */
  kind?: GateKind
  reason?: string
  /** question only: the secretary's answer on the user's behalf. */
  reply?: string
}

/** A @free seat answered by another model: `seat` is the peer id, `from`/`to` model ids. */
export interface Substitution {
  seat: string
  from: string
  to: string
  reason: string
  via?: 'secretary-order'
  /** surrogate (§13.8): the seat's judging surrogate was substituted, not its generator. */
  surrogate?: true
  /** reason 'outputs' (§13.4): what the rank-1 seat could not see, e.g. 'image'. */
  detail?: string
}

/** A peer whose response was not gradable this turn; not in ranking, grade or synthesize. */
export interface Dropped {
  peerId: string
  kind: 'refusal' | 'empty' | 'error'
  reason: string
  eventId: string
  after?: number
}

export interface TraceItem {
  /** What the agent did, in stream order. */
  kind: 'reasoning' | 'call' | 'output' | 'message' | 'status'
  /** When the item finished arriving. */
  at: Stamp
  /** call/output: tool name and the agent's call id that pairs them (Hermes, runner, agent-api). */
  name?: string
  callId?: string
  /** call: the exact JSON argument string. output: the tool's result text. message: the
   *  assistant text. reasoning: the summary. status: the agent's lifecycle line (hermes.status, runner.status). */
  text: string
}

export interface RunEvent {
  seq: number
  step: Step
  from: { role: 'user' | 'secretary' | 'council'; peerId?: string; label: string }
  /** peerId: the chip whose model is called (answering, grader, secretary, writer). */
  /**
   * host and model: where the call went and the host's own model id. entry: the catalog
   * entry id of the model called (a substitute's, not the seat's); not yet written by the
   * backend, so readers fall back when it is absent (run-view outputRoute).
   */
  to: { path: string; model: string; host: string; peerId?: string; entry?: string }
  sentAt: Stamp
  receivedAt?: Stamp
  status: EventStatus
  keyOwner?: 'user' | 'bloomwinnow'
  /**
   * §16 B3 (while PAYMENTS_PROFILE is on): a direct chat seat's key came from onebrowser's sealed
   * copy (`accountId`) or the key stored in bloomwinnow; `fellBack` says why a sealed copy was not
   * used. Never the key.
   */
  payment?: { from: 'sealed' | 'store'; accountId?: string; fellBack?: string }
  request: {
    /** Where the call went when not OpenRouter's chat completions, e.g. 'hermes:/v1/responses', 'runner:/v1/responses'. */
    endpoint?: string
    /** The exact JSON body sent, when it is not just messages + params. */
    raw?: string
    messages: ChatMessage[]
    /** The exact sampling/plugin fields sent alongside messages. */
    params: { temperature?: number; max_tokens?: number; plugins?: Array<{ id: string }>; tools?: unknown } & Omit<RawParams, 'temperature' | 'max_tokens'>
    /** Set on the one retry after a provider rejected the media in a call: the rejected
     *  event, and the blind labels of the artifacts replaced by a line. */
    stripped?: { after: string; labels: string[] }
    blind?: { labels: Record<string, string> }
  }
  response: {
    text: string
    /** §13.1: the files the seat produced, in order. */
    artifacts?: Artifact[]
    raw?: string
    usage?: { prompt: number; completion: number; cost: number }
    finish?: string
    /**
     * Agent runs only: the model that actually answered, when it is not the seat's (the
     * runner's free fallback took over after a 429 or outage). Absent otherwise.
     */
    model?: string
    /**
     * Agent runs only: the host that answered, when the runner's free fallback went to a host
     * other than OpenRouter (z.ai). Absent otherwise.
     */
    host?: string
    /** §14.7d: what an acting tool did, in the site's words (at most 50 items); read by bridge-call's actionsOf. */
    actions?: Array<{ text: string }>
    /** §14.7d: the site showed more actions than were kept. */
    actionsCut?: true
    /** §14.3: a bridge seat that asked for links: the answer's links (http and https, at most 50). */
    links?: Array<{ url: string; label: string }>
    linksTruncated?: true
    linksDropped?: number
    linksRead?: false
    /** §14.3 (851e0d2): a Gemini links turn: the source chips the reply showed and how many were read into `links` (both whole numbers ≥ 0). */
    chips?: { shown: number; read: number }
    answered?: Array<{ n: number; question: string; options?: string[]; answer: string; how: 'choice' | 'text' }>
    answeredDropped?: number
    granted?: Array<{ n: number; label: string; class: 'read'; text: string }>
    grantedDropped?: number
  }
  /**
   * graderPeerId: whose column the grades fill (on extract events, the peer whose reply
   * was parsed, never the secretary). forEventId: on extract events, the grade event parsed.
   */
  parsed?: { grades?: ParsedGrade[]; graderPeerId?: string; forEventId?: string; gate?: GateDecision }
  error?: string
  /** 1 for the first call; later attempts are salvage retries or the next source in a §10.3 cascade. */
  attempt: number
  /** Agentic calls only: everything between request and final text, in order. */
  trace?: TraceItem[]
  /** Model calls the agent made inside this event. Absent means 1. */
  loops?: number
  /** Tool calls the agent made inside this event. Absent means 0. */
  toolCalls?: number
  /**
   * §13.6 late results: a media job still running when the step ended (or a cancel the
   * provider cannot honour). The event is 'awaiting'; the sweep fetches the result (never a
   * second generation) or gives up at giveUpAt. note: the plain line, e.g. that an OpenRouter
   * video job may still bill.
   */
  awaiting?: { provider: 'openrouter' | 'fal'; jobId: string; since: Stamp; giveUpAt: Stamp; mayBill: boolean; note: string }
  /** What the sweep did with an awaiting job: its files stored, the job failed, or no result by giveUpAt. */
  late?: { outcome: 'stored' | 'failed' | 'expired'; at: Stamp; note: string }
  /** Speech: the provider's cost was not reported in time; the sweep fills response.usage.cost from this id. */
  costLookup?: { generationId: string }
  /**
   * §13.8: set when a seat's judging surrogate made this call (its grade, or the brief it
   * wrote for its generator): the surrogate's root and model. to.peerId is the seat's.
   */
  surrogate?: { root: string; model: string }
  /**
   * §14.7f the thinking level on this call (respond, grade, synthesize of a council seat): the
   * council's `thinking` asked, the effort value named, and why none was named. Absent when
   * nothing was asked and nothing named.
   */
  thinking?: { asked?: number; sent?: string; why?: string }
  bridge?: {
    requestId: string
    site: string
    mode: string
    by?: unknown
    /** reformatted (§14.7): the site applied markdown in the input as formatting; only ever true, else absent. */
    input?: { chars: number; fnv: string | number; rawDiffers?: boolean; reformatted?: true; files?: Array<{ n: number; sha256: string }> }
    reply?: { chars: number; fnv: string | number; from?: string; /** Beside a copied reply: the page's own rendering of it. */ rendered?: { chars: number; fnv: string | number } }
    finish?: string
    /** The request's last status (done, error, expired, cancelled). */
    status?: string
    code?: string
    kind?: string
    /** §14.11b with kind `allowance`: the reset time the program stated (ISO), when it stated one. */
    until?: string
    /** §14.11b a program seat's `usage` as the program reported it (tokens or cost); shown as given, never summed. */
    usage?: unknown
    /** §14.11b a program seat's `trace`: the program's own record of its steps; shown as plain text, collapsed. */
    trace?: unknown
    sent?: boolean
    acting?: true
    artifacts?: number
    /** §14.7 `response.media`: what the reply element held beside its text, as your bridge counted it. */
    media?: { images?: number; downloads?: number }
    long?: {
      run?: string
      startedAt?: Stamp
      retryAfter?: number
      nextCheckAt?: Stamp
      runningRequestId?: string
      checks?: number
      asked?: Array<{ at: Stamp; asked: string; answered: string }>
    }
    address?: string
    openedAt?: Stamp
    startedAt?: Stamp
    finishedAt?: Stamp
  }
  /**
   * §14.4: the logical call this event belongs to (a hash of step, seat and messages, and its
   * occurrence). A later leg returns the recorded result of a key whose call is `done`
   * instead of calling again.
   */
  callKey?: string
  /** §14.4: set on the event that ended its logical call (the last of a cascade's attempts). */
  done?: true
  /**
   * §14.4: whether that call itself returned ok. It can differ from `status`: a grade reply that
   * did not parse is recorded 'error' to drive a salvage retry, though the call returned.
   */
  callOk?: boolean
}

export interface RunTurnRequest {
  cid?: string
  prompt: string
  attachments?: AttachmentMeta[]
  council: CouncilSnapshot
  /** Coarse, from the browser's timezone: 'eea' keeps Google AI Studio out of the cascade (§10.3). */
  region?: 'eea'
}

export interface RunTurnResult {
  cid: string
  tid: string
}
