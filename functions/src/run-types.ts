/**
 * Run contract types (docs/run-contract.md §2), shared by Functions and the frontend.
 * Pure types: no imports, no values. Mirrored verbatim at src/council/run-types.ts.
 *
 * Times are Firestore Timestamps. `Stamp` is the structural shape both firebase-admin's and
 * the web SDK's Timestamp satisfy, so this file stays import-free.
 */

export interface Stamp {
  seconds: number
  nanoseconds: number
  toMillis(): number
}

export type Grade = 'A' | 'B' | 'C' | 'D' | 'F'
/** The prompt's web grounding; brave/exa name the user's search provider (runs as auto until built). */
export type Grounding = 'off' | 'auto' | 'brave' | 'exa'
export type Stop = 0 | 1 | 2 | 3
export type Level = 1 | 2

/** The frontend's council peer (src/council/council.ts). */
export interface Peer {
  id: string
  role: 'secretary' | 'council'
  color: string
  root?: string
  route?: string
  model?: string
  /** Secretary only: catalog entry ids to fall back to, best first (rankSecretary), the picked model excluded, at most 8. */
  fallback?: string[]
  judge?: { root: string; model: string; route?: string }
  /** §14.7c a bridge seat was sent a `judge` and startTurn dropped it (the seat grades itself); set only by the server. */
  judgeDropped?: true
  /** §14.3 bridge seats: the mode's named effort value, when the user chose one. */
  effort?: string
  /**
   * §14.11 program seats: one of the surface's catalog `permissions` (the program's own levels,
   * least to most), sent on every step; absent, the program's default. Refused on a web site seat.
   */
  permissions?: string
  /**
   * §14.7 bridge seats: the catalog's tool labels, verbatim, switched on for this seat (off by
   * default). Making tools ride respond and synthesize; search rides respond (and grounding, any step).
   */
  tools?: string[]
  acting?: true
  /** §15: the server filled this seat's model (an API seat sent without one); never taken from a caller. */
  picked?: true
  /**
   * §17 `auto@bloomwinnow` (autoseat.ts): the seat a site asked for as "the best free harness seat" and the server resolved at run start: the order of (harness, model)
   * pairs, the one it sits on (`root` and `model` are that pair's), and every pair left behind with why. Set only by the server, never taken from a caller.
   */
  auto?: { pairs: Array<{ harness: string; model: string }>; at: number; tried: Array<{ harness: string; model: string; why: string; kind: string; secs: number; eid?: string }> }
  /** §17 a free seat of an approved site whose respond runs inside the day's top free harness first (carry.ts); its grades and synthesis stay plain. */
  carry?: true
  asked?: {
    sub: 'anthropic' | 'openai' | 'google' | 'nous' | 'opencode'
    /** Absent on a seat asked for at its harness's own default (§15.18, `harnessDefault`). */
    priority?: number
    mode?: string
    site: string
    inferred?: true
    /** `default`: the harness's own default (§15.18), no model and no effort sent. */
    by?: 'levels' | 'ranking' | 'default' | 'named'
    /** §15.18 asked for at the harness's own default (`priority: 'default'` on a `subs` seat). */
    harnessDefault?: true
    subs?: string[]
    surface?: 'program' | 'web' | 'either'
    candidates?: SubCandidate[]
    skipped?: Array<{ sub: string; site: string; surface: 'program' | 'web'; why: string }>
    attempts?: SubAttempt[]
    node?: string
  }
  links?: true
  /**
   * §14.10 a research seat whose respond runs long (start and check): set by runTurn from the
   * bridge catalog (longToolOf), never taken from a caller. Its turn may last 150 minutes.
   */
  long?: true
}

/** §15.16 one surface a `subs` seat may sit on: as resolved at the start (§15.14's deciders at the priority asked). */
export interface SubCandidate {
  sub: 'anthropic' | 'openai' | 'google' | 'nous' | 'opencode'
  site: string
  surface: 'program' | 'web'
  route: string
  model: string
  effort?: string
  /** `default`: the harness's own default (§15.18; `model` is 'default', no effort). */
  by: 'levels' | 'ranking' | 'default' | 'named'
  inferred?: true
  /** §15.18 asked at its default on a surface that does not take one yet: why its level 3 was used instead (insteadLine). */
  instead?: string
  vendor?: string | null
  /** §15.30 the Gemini app worked by code (codeseat.ts): the most characters it takes, and why it goes before Antigravity. Never placed with the others. */
  byCode?: { maxChars: number; why: string }
}

/** §15.16 one respond sent to a candidate: `allowance` (the plan was used up; the seat moved on), `node_lost` (the node that took it stopped answering; the seat moved on, multi-node phase 0), `answered`, or `failed` (any other end; the seat stays). */
export interface SubAttempt {
  site: string
  outcome: 'allowance' | 'answered' | 'failed' | 'passed' | 'node_lost'
  /** When the plan resets, as the program said (an ISO time). */
  until?: string
  reason?: string
}

export interface CouncilSnapshot {
  secretary: Peer
  peers: Peer[]
  stop: Stop
  grounding: Grounding
  level: Level
  thinking?: 1 | 2 | 3 | 4 | 5
}

export interface Attachment {
  name: string
  type: string
  size: number
  url?: string
  /** §13.9: the client's upload id (uploads/{uid}/{upload}), checked by runTurn, ingested by the first leg. */
  upload?: string
  /** §13.9: the stored file, an artifact of the turn under `prompt-<tid>`. */
  artifact?: Artifact
}

/** conversations/{cid} */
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

/** parked/waking (§14.4): between legs, waiting on the bridge; waking: a leg is about to claim it. */
export type TurnStatus = 'queued' | 'responding' | 'grading' | 'synthesizing' | 'done' | 'error' | 'parked' | 'waking'

/** What a parked turn waits on (§14.4). */
export interface ParkedWait {
  kind: 'bridge'
  peerId: string
  step: EventStep
  /** The event that will carry the answer ('awaiting' until it does). */
  eventId: string
  requestId: string
  site?: string
  /**
   * §14.7b a one-more-try waiting out the bridge's `busy` (or its `retryAfter`): no request yet
   * (`requestId` empty; `eventId` the refused one); the second request is written at this time (ms).
   */
  notBefore?: number
  /**
   * §14.10 a long run answered `running`: no request is open (`requestId` empty); the scheduled
   * check (checkLongRuns) writes `{ check: { run } }` at `checkAt` (ms) and the turn wakes when
   * that request closes.
   */
  long?: { run: string; checkAt: number }
}

export interface Ranking {
  peerId: string
  model: string
  rank: number
  /** Absent when only one response was gradable (nothing to compare, §9.3). */
  majorityGrade?: Grade
  /** graderPeerId → grade. Self-grades and retests are excluded. */
  grades: Record<string, Grade>
  /** Graders (keys of `grades`) whose grade was given on a response with a lost artifact (§13.1). */
  partial?: string[]
}

/** conversations/{cid}/turns/{tid} */
export interface Turn {
  seq: number
  prompt: string
  attachments: Attachment[]
  council: CouncilSnapshot
  status: TurnStatus
  /** When runTurn created the turn (status 'queued'). */
  startedAt: Stamp
  finishedAt?: Stamp
  error?: string
  /** When the pipeline trigger claimed the turn ('queued' → 'responding'). */
  pipelineStartedAt?: Stamp
  /** Cloud Run instance (K_REVISION + instance id) that ran the pipeline. */
  pipelineInstance?: string
  /** Set by cancelTurn; the pipeline aborts in-flight calls and ends with status 'error'. */
  cancelRequested?: boolean
  /** Peers whose response was not gradable this turn; they are not in ranking, grade or synthesize. */
  dropped?: Array<{ peerId: string; kind: 'refusal' | 'empty' | 'error'; reason: string; eventId: string }>
  /** chat\*@free seats whose model was replaced after every source failed or the gate refused. */
  /** surrogate (§13.8): the seat's judging surrogate was substituted, not its generator. */
  /** reason 'outputs' (§13.4): the rank-1 seat passed over as writer; `detail` the kind it could not see. */
  substitutions?: Array<{ seat: string; from: string; to: string; reason: string; via?: 'secretary-order'; surrogate?: true; detail?: string }>
  /** 'eea' (EEA, UK, Switzerland): Google AI Studio is never used for this turn. */
  region?: 'eea'
  site?: string
  /** §17: on an approved site's anonymous visitor's turn: when Firestore deletes it (clientsites.ts siteExpiry). Its events carry the same. */
  expireAt?: Stamp
  /** §15.2: set when the turn was started through the HTTP API: the API key's id (first 12 characters) and its label. Never the key. */
  api?: {
    key: string
    label: string
    acting?: true
    /** §15.15 with `acting`: the kinds of acting tool the key allowed when the turn started. */
    actingKinds?: string[]
    /** §15.15 seats whose answer's `by.tools` showed acting kinds on that the key did not allow (written as each such answer closes). */
    actedBeyond?: Array<{ peerId: string; kinds: string[] }>
    /**
     * §15.19 a front-door ask's own fields as asked (FRONT_DOOR): `outputSchema` as JSON text (the answer is
     * checked against it), and `distinct` (one panel's seats never fall back onto a plan or vendor another seat sits on).
     */
    ask?: { outputSchema?: string; first?: string; privacy?: string; /** §15.28 A every bridge request of the ask carries `tools: ["none"]`. */ tools?: 'none'; /** §15.28 B bloomwinnow deletes its own storage of the run after it (a marker in keepRuns says when); `requestPath`: the requestId record to flag when it is deleted. */ keep?: false; requestPath?: string; urgency?: string; kind?: string; requestId?: string; channel?: string; distinct?: true; heldId?: string; spend?: 'on_sub_only'; leftOut?: Array<{ site: string; reason: string }>; images?: { n: number; sha256: string[] }; /** §15.22 the ask was made with `need`: what it said (its answer is read in the general shape). */ need?: Record<string, unknown> }
  }
  /** §15.9: a raw turn: the caller's messages and whitelisted params, sent as given (the page says "sent as given by an API caller (N messages)"). */
  raw?: RawTurn
  ranking?: Ranking[]
  /** §13.4: may carry artifacts; absent when no seat could write it (see `stands`). */
  /**
   * brief (§13.8): when a generator seat writes the synthesis, the prompt its surrogate wrote
   * for it (the generator's output is the synthesis).
   */
  synthesis?: { text: string; writerPeerId: string; model: string; eventId: string; artifacts?: Artifact[]; brief?: { text: string; eventId: string; model: string } }
  /**
   * §13.3 skip rule: grade cells not asked for because the grader cannot perceive an artifact
   * in the response. reason: 'cannot perceive image'. A skipped cell is not a grade.
   */
  skipped?: SkippedCell[]
  partial?: string[]
  /** §13.3: peer ids that answered and are ranked but do not grade (their model only generates media). */
  answersOnly?: string[]
  /**
   * §13.3 enough judges: set when fewer than two seats can grade and perceive the outputs.
   * The turn ends 'done' after respond, every output shown, nothing ranked. The line to show.
   */
  unjudged?: string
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
  /** §14.4: a short reason the turn was last woken (written by wakeTurn). */
  wokenBy?: string
  /** §13.4: no ranked seat could write the synthesis, so the rank-1 output is the answer ("#1 stands"). */
  stands?: { peerId: string; eventId: string; reason: string }
}

/** One grade cell not asked for (§13.3): grader × response. */
export interface SkippedCell {
  graderPeerId: string
  peerId: string
  reason: string
}

export type EventStep = 'respond' | 'grade' | 'extract' | 'synthesize' | 'gate'

export type GateKind = 'answer' | 'question' | 'refusal' | 'empty'

/** The secretary's verdict on one respond or grade reply (§9). */
export interface GateVerdict {
  /** The peer whose reply was gated. */
  peerId: string
  /** The respond/grade event whose reply was gated. */
  forEventId: string
  /** Absent while the gate call is pending. */
  kind?: GateKind
  /** Absent while the gate call is pending. */
  reason?: string
  /** question only: the secretary's answer, as the user would give it. */
  reply?: string
}
/** 'awaiting': a media job outlived the step; its result is fetched later (Event.awaiting, Event.late). */
export type EventStatus = 'pending' | 'streaming' | 'ok' | 'error' | 'salvaged' | 'awaiting'

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  /** A string, or parts when the message carries artifacts (§13.1). Never base64. */
  content: string | MessagePart[]
}

// ---------------------------------------------------------------- outputs (§13.1)

export type ArtifactKind = 'image' | 'video' | 'audio' | 'pdf' | 'text' | 'binary'
export interface Artifact {
  /** 'a1', 'a2', … in the order the seat produced them; stable within its event. */
  id: string
  kind: ArtifactKind            // from the sniffed mime, never from the name alone
  mime: string
  name: string
  bytes: number
  sha256: string
  /** Cloud Storage object: artifacts/{uid}/{cid}/{tid}/{eid}/{id}.{ext} (an anonymous visitor's prompt files: artifacts-anon/…, kept a day) */
  path: string
  /** How it reached us: inline bytes on the wire, a URL we fetched, a file the agent wrote,
   *  a vendor file API. `from` is the URL's host or the workspace-relative path. */
  source: { how: 'inline' | 'url' | 'workspace' | 'file-api' | 'upload' | 'bridge'; from?: string; /** §14.7 how 'bridge': the site that made it. */ site?: string }
  meta?: { width?: number; height?: number; seconds?: number; pages?: number }
  /** kind 'text' only (utf-8 text, code, svg, csv, json, html, markdown): the content,
   *  when at most 200k characters. It is the artifact itself, not a description of it. */
  text?: string
  /** Absent when stored. Otherwise why the bytes are not in Storage; the record stays. */
  /** 'not-carried' (§14.7, main 26c0662): a file a bridge site made that did not travel to us (counted in `response.media`). */
  lost?: 'too-large' | 'fetch-failed' | 'type-refused' | 'quota' | 'store-failed' | 'not-carried'
  /**
   * Set when the stored bytes are not a valid file of their kind (an image that does not
   * decode, a PDF with no end marker): the reason as a phrase, e.g. 'is not a decodable image'.
   * The record and bytes stay; models are sent a plain line instead of the artifact. A fact
   * about the seat's output for judges to weigh: not `partial`, never a skip.
   */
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
      /** §13.3 a PDF's page sent as an image (1-based), for a model that takes images but not files. */
      page?: number }

export interface ParsedGrade {
  /** Blind label as the grader saw it: '1'..'n'. */
  label: string
  peerId: string
  grade: Grade
  favorable: string
  unfavorable: string
  selfGrade?: boolean
  retest?: boolean
  /** The response had a lost artifact: the grader judged an output it could not fully see (§13.1). */
  partial?: boolean
}

/** One thing an agentic call (Hermes) did between request and final text, in stream order. */
export interface TraceItem {
  kind: 'reasoning' | 'call' | 'output' | 'message' | 'status'
  /** When the item finished arriving. */
  at: Stamp
  /** call/output: tool name and the Hermes call id that pairs them. */
  name?: string
  callId?: string
  /** call: the exact JSON argument string. output: the tool's result text. message: the
   *  assistant text. reasoning: the summary. status: Hermes's lifecycle line. */
  text: string
}

/** conversations/{cid}/turns/{tid}/events/{eid} */
export interface Event {
  /**
   * §17 SITE_HARNESSES, on an approved site's events only (switch on): `opened`, on a runner seat's, the files its agent opened as paths relative to the work
   * dir (clientsites.ts openedFilesOf); `errorKind`, on a failed one, `timeout`, `runner_busy`, `cancelled` or `other` (failureKindOf).
   */
  opened?: string[]
  errorKind?: string
  /** §17: as on its turn. */
  expireAt?: Stamp
  seq: number
  step: EventStep
  from: { role: 'user' | 'secretary' | 'council'; peerId?: string; label: string }
  to: { peerId: string; path: string; model: string; host: string; entry?: string }
  /** Whose OpenRouter key paid for the call. Never the key itself. */
  keyOwner: 'user' | 'bloomwinnow'
  /**
   * §16 B3 (while PAYMENTS_PROFILE is on): a direct chat seat's key came from onebrowser's sealed
   * copy (`accountId`) or the key stored in bloomwinnow; `fellBack` says why a sealed copy was not
   * used. Never the key.
   */
  payment?: { from: 'sealed' | 'store'; accountId?: string; fellBack?: string }
  sentAt: Stamp
  receivedAt?: Stamp
  status: EventStatus
  request: {
    /** Where the call went when not OpenRouter's chat completions: 'hermes:/v1/responses'. */
    endpoint?: string
    /** The exact JSON body sent, when it is not just messages + params. */
    raw?: string
    /** The exact array sent (Hermes: the same array, as its `input`). */
    messages: ChatMessage[]
    /** The exact sampling/plugin fields sent alongside messages. */
    params: { temperature?: number; max_tokens?: number; plugins?: Array<{ id: string }>; modalities?: string[]; audio?: { voice: string; format: string } } & Omit<RawParams, 'temperature' | 'max_tokens'>
    stripped?: { after: string; labels: string[] }
    /** label → peerId, so the UI can unblind; the grader never saw it. Extract events
     *  carry a copy of the grade event's map. */
    blind?: { labels: Record<string, string> }
  }
  response: {
    text: string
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
    /** §13.1: what the seat produced besides text, in order. Records stay when the bytes are lost. */
    artifacts?: Artifact[]
    /** §14.7d what an acting bridge tool did, in the site's words (at most 50 items of 300 characters). */
    actions?: Array<{ text: string }>
    /** §14.7d the page showed more actions than were kept. */
    actionsCut?: true
    links?: Array<{ url: string; label: string }>
    linksTruncated?: true
    linksDropped?: number
    linksRead?: false
    /** §14.3 (851e0d2) a Gemini links turn: the source chips the reply showed and how many were read into `links` (both whole numbers ≥ 0). */
    chips?: { shown: number; read: number }
    answered?: Array<{ n: number; question: string; options?: string[]; answer: string; how: 'choice' | 'text' }>
    answeredDropped?: number
    granted?: Array<{ n: number; label: string; class: 'read'; text: string }>
    grantedDropped?: number
  }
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
    placement?: { group: string; candidates: string[]; sentFor: string }
    /** §15.30 the request was for onebrowser's code alone. */
    driver?: 'code'
    surface?: string
    passedOver?: Array<{ site: string; reason: string }>
    /** §14.7a the effort this request asked for (the seat's, or the mode's middle value); compare with `by.effort`. */
    effort?: string
    by?: unknown
    input?: { chars: number; fnv: string | number; rawDiffers?: boolean; reformatted?: true;  files?: Array<{ n: number; sha256: string }> }
    reply?: { chars: number; fnv: string | number; from?: string; rendered?: { chars: number; fnv: string | number } }
    finish?: string
    /** The request's last status (done, error, expired, cancelled). */
    status?: string
    code?: string
    kind?: string
    retry?: boolean
    /** §14.7d this request carried `acting: true` (never sent again by us). */
    acting?: true
    sent?: boolean
    retryAfter?: number
    artifacts?: number
    /** §14.7 `response.media`: what the reply element held beside its text, as your bridge counted it. */
    media?: { images?: number; downloads?: number }
    long?: {
      run?: string
      startedAt?: Stamp
      retryAfter?: number
      nextCheckAt?: Stamp
      runningRequestId?: string
      /** §14.12 (multi-node §10.7) the node whose answer said `running`: the resume's check names it. */
      node?: string
      checks?: number
      asked?: Array<{ at: Stamp; asked: string; answered: string }>
    }
    address?: string
    /** §14.11 on kind `allowance`: when the program said its plan resets (an ISO time). */
    until?: string
    /** §14.11 a program's `response.usage` (tokens or cost, in its own words), as it gave it. */
    usage?: Record<string, unknown>
    /** §15.28 B what a keep: false turn left on the computer, as it said (capped, plain): `response.kept` / `error.kept`. */
    kept?: Array<{ what: string; why: string }>
    keep?: 'asked' | 'web'
    openedAt?: Stamp
    startedAt?: Stamp
    finishedAt?: Stamp
  }
  /** Agentic calls only: everything between request and final text, in order. */
  trace?: TraceItem[]
  /** Model calls the agent made inside this event. Absent means 1. */
  loops?: number
  /** Tool calls the agent made inside this event. Absent means 0. */
  toolCalls?: number
  parsed?: {
    /** On grade events, from.peerId; on extract events, the grader whose reply was parsed
     *  (written at creation). Absent on gate events. */
    graderPeerId?: string
    /** Extract events: the eid of the grade event whose response was parsed. */
    forEventId?: string
    /** Grade and extract events (extract: absent while pending). Absent on gate events. */
    grades?: ParsedGrade[]
    /** Gate events only: { gate } and nothing else. */
    gate?: GateVerdict
  }
  error?: string
  /** 1 for the first call; then salvage retries, re-calls and chat\*@free cascade attempts. */
  attempt: number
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
  /** Coarse region signal from the client; only 'eea' changes anything. */
  region?: 'eea'
  prompt: string
  attachments?: Attachment[]
  council: CouncilSnapshot
  /** §17 "The window for a site": the approved site's address, sent only by bloomwinnow's own page /ask-for.html. */
  forSite?: string
}

export interface RunTurnResult {
  cid: string
  tid: string
}
