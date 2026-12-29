/**
 * The run pipeline (docs/run-contract.md): respond → grade → rank → synthesize, every model
 * call recorded as an event under the turn.
 *
 *   runTurn (callable)        auth, quota, key owner, conversation + turn doc ('queued') → {cid, tid}
 *   runTurnPipeline (trigger) on turn create: claims 'queued' → 'responding', runs the pipeline
 *   cancelTurn (callable)     sets turns/{tid}.cancelRequested; the pipeline aborts in-flight calls
 *
 * The pipeline runs in a Firestore trigger, not in the callable, so a run outlives the
 * browser tab and keeps its CPU (Cloud Run throttles a callable once it has responded).
 */
import { ZEBRA } from './apiview.js'
import { randomUUID } from 'node:crypto'
import { FieldPath, FieldValue, Timestamp, getFirestore, type DocumentReference } from 'firebase-admin/firestore'
import { defaultValue, keyForTurn, withDefaultValue } from './keyring.js'
import { logger } from 'firebase-functions'
import { defineSecret } from 'firebase-functions/params'
import { API_RAW, cleanRaw, rawProblem, respondOf } from './raw.js'
import { PROVIDER_ROOTS, missingOwnKey, missingProviderKey, providerBody, providerEndpoint, providerKey, providerLabel, providerOfRoot, streamProvider } from './providerchat.js'
import { PAYMENTS_PROFILE, keyMissing, type PaygEntry } from './payg.js'
import { fellBackLine, paidKeyForCall, paymentRecord, readOwnSpend, recordSpend, sealSecrets, sealSecretValue, type PaidKey } from './paidkey.js'
import { readProfile } from './sealed.js'
import { AGENT_ENDPOINT, AGENT_FILE_ROOTS, AGENT_ROOTS, agentBody, agentNeeds, prepareAgentKey, runAgent } from './agentapi.js'
import { onDocumentCreated, onDocumentUpdated } from 'firebase-functions/v2/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { EFFORT_AS_FOUND, REPLY_FLOOR, fitEffort, loweredWhy, pinsFor, ranAt, OTHER_SEAT_WHY, REJECTED_LINE, REJECTED_WHY, THINKING_FIELD, hostWhy, openRouterThinking, providerThinking, quickThinking, samplingRefused, reasoningRejected, thinkingOf, type ProviderReasoning, type ThinkingRecord } from './thinking.js'
import { blamesHarness, CARRIED_LONE_MS, CARRY_MS, carryPays, carryRoom, carryRoute, CarryWatch, noteHarness, rankHarnesses, readHarnessDays, type HarnessDays } from './carry.js'
import { ANSWERS_IN_LINE, Cadence, enoughAnswers, enoughGrades, GRADES_IN_LINE, type Batch } from './cadence.js'
import { rank, type Grade, type GradingMatrix } from './engine/index.js'
import { COOLDOWN_MS, MIN_ATTEMPT_MS, Pacer, chatRanking, cleanFallback, cooldownAfter, cooldownFor, endsCascade, nextSubstitute, outputFor, planAttempts, slowFailure, takesLength, tryPlan, type PlanOptions } from './cascade.js'
import { findEntry } from './catalog-sources.js'
import type { ModelEntry } from './catalog.js'
import { HERMES_ENDPOINT, HERMES_HOST, HERMES_TARGET, RUNNER_ENDPOINT, responsesBody, runnerTarget, streamResponses, type ResponsesResult, type StreamFile } from './hermes.js'
import { hostKey } from './live.js'
import { troubleOf } from './oaistream.js'
import { GOOGLE_AI_STUDIO_KEY, HOSTS, SOURCE_SECRETS, hostAvailable, hostBody, hostKeys, secretValue, streamHost, warnUnavailable, type HostId, type HostKeys, type Source } from './sources.js'
import { OPENROUTER_HOST, streamChat, type ChatMedia, type ChatParams, type ChatResult } from './openrouter.js'
import { afterRespond, ARTIFACT_ANSWER_CHARS, decide, DEFAULT_REPLY, isEmptyText } from './gate.js'
import { ArtifactCache, ArtifactSink, storageBlobs, stored, type Blobs } from './artifacts.js'
import { storeMedia } from './media-store.js'
import { gradeChat, OWN_ANSWER_LINE, bridgeAttachments, bridgePerceive, clearOutbox, fillOutbox, seenWhole, ingestBridgeFiles, notCarried } from './bridgefiles.js'
import { checkUploads, ingestOne, promptRefOf, sightAfterRespond, sightedWriters, sightFiles, unseenOf, UPLOAD_ID, withSole } from './uploads.js'
import { AUTO_MIN_LEFT_MS, AUTO_ROOT, AUTO_START_MS, AUTO_WAKE_MS, CUT_OFF_ERROR, cutOffWhileWorking, autoOrder, autoOutcome, pairSeat, StartWatch, type AutoPair, type AutoRecord } from './autoseat.js'
import { attachedFacts } from './askimages.js'
import { anonAttachOn, placedFilesOf, placedLine, ReadGrants, reserveAttach, SITE_ATTACH_DAY_BYTES, type PlacedFile } from './anonattach.js'
import { callNamed, runNodeOf, API_LINKS, LINKS, asksLinks, seatTurnsNeeded, CHECK, LONG, LONG_ENDED_LINE, RUNNING as RUNNING_STATUS, askedLine, askedOf, longBusyLine, longToolOf, ACTING, ACTING_LATER_TURNS, actingStepsOf, actingToolsOn, laterTurnProblem, apiActingProblem, DRIVER, DRIVER_KIND, driverErrorLine, retryWaitMs, GOOGLE_SKIP_WHY, REQUEST_FILES, actingFor, actingLine, ownerAnswersFor, ownerAnswersKept, ownerAnswerLines, bridgeTakes, onceOnly, sentAgain, JUDGE_NOT_USED_LINE, gradeProblem, stepRefusal, stepsOf, takesStep, bridgeProblem, geminiPictureTurn, googleServed, withoutGoogle, cancelTurnRequests, chatFor, effortFor, emptyAnswerLine, endAwaitingBridgeEvents, closeRequest, enqueue, inputTooLong, itemsOf, modeOf, outcomeOf, requestIdOf, requestsOf, resolveSeat, seatInput, seatToolsProblem, siteOfRoot, toolsFor, watchRequest, TERMINAL, PROGRAM_SEATS, LANE, laneOf, type RequestBody as RequestBodyOf, type SiteCatalog } from './bridgeseats.js'
import { dbReader, readCatalog, readHeartbeat } from './bridgemerge.js'
import { API_ACTING, actedBeyond, actedBeyondLine } from './acting.js'
import { ArrivalGate, KeyCounter, LEG_DEAD_MS, LEG_MS, Parked, RUNNING, TURN_MAX_MS, callBase, legDead, resultOfEvent, seeded, turnMaxOf, unfinishedOf } from './legs.js'
import { falPromptField, mediaBody, mediaEndpoint, runMedia, type MediaJob, type MediaResult } from './mediawire.js'
import type { MediaEntry, MediaWire } from './media-catalog.js'
import type { MediaGen } from './catalog.js'
import { AUDIO_HOSTS, CHAT_CARRIES, FILE_HOSTS, IMAGE_HOSTS, VIDEO_HOSTS, fitRunnerBody, hasArtifacts, pagesOf, replaceArtifactParts, skipReason, mediaRejected, mediaSuspect, stripMedia, perceive, plainText, plural, sentKinds, toWire, unperceived, type ArtifactResolver, type OutputRef, type Perceive, type WireMessage } from './outputs.js'
import { parseGate, parseJudgments, parsePartial, type Judgment } from './parse.js'
import {
  extractionPrompt,
  gatePrompt,
  gradingPrompt,
  briefMessages,
  respondMessages,
  synthesisMessages,
  type GradeItem,
  type HistoryTurn,
  type PromptIn,
} from './prompts.js'
import { takeRun, tierFor, type Tier } from './quota.js'
import { type ProviderDef, providerForRoute } from './providers.js'
import { RUNNER_KEY_ONLY } from './runner-wires.js'
import { findSecret } from './secrets.js'
import { getAuth } from 'firebase-admin/auth'
import { refuseBridge } from './bridge.js'
import { corsFor, CLIENT_SITES, SITES, addSiteUse, clientSitesOn, isHomeOrigin, siteNamed, siteOwnAccountOn, siteOwnToolsOn, failureKindOf, openedFilesOf, siteContextOf, siteCouncilProblem, siteExpiry, siteHarnessesOn, siteOfOrigin, siteUsedToday, siteUseOf, withSiteRun } from './clientsites.js'
import { KEEP_TITLE } from './frontdoor.js'
import { keepMarkerPath, runMarker } from './keepruns.js'
import { NONE_TOOL, asCatalog, isProgram, laneOfSeat, noToolsSurface, noToolsWhy, programBody, programSeatProblem } from './programseats.js'
import { API_FALLBACK } from './subseats.js'
import { PLACEMENT, allowanceOf, fallsBack, movedLine, nextCandidate, elsewhereOf, lostAttempt, nodeLostOf, noteAttempt, notServedOf, placementCandidates, sitOn } from './subfallback.js'
import { passedOverOf } from './frontdoor.js'
import { BY_CODE, CODE_KIND, codeBodyProblem, codePassedOf, isByCode } from './codeseat.js'
import { recordUsage } from './frontstore.js'
import { defaultRequest, isHarnessDefault, ranModel } from './harnessdefault.js'
import type {
  Artifact,
  ArtifactKind,
  ChatMessage,
  CouncilSnapshot,
  Event,
  EventStatus,
  EventStep,
  GateKind,
  MessagePart,
  GateVerdict,
  ParsedGrade,
  ParkedWait,
  Peer,
  Ranking,
  RunTurnRequest,
  RunTurnResult,
  SkippedCell,
  SubAttempt,
  SubCandidate,
  TraceItem,
  Turn,
} from './run-types.js'

const OPENROUTER_KEY = defineSecret('OPENROUTER_KEY')
/** Hermes's own bearer for the private Cloud Run service (§8.2). */
const HERMES_API_KEY = defineSecret('HERMES_API_KEY')
/** The runner's own bearer for its private Cloud Run service (§11). */
const RUNNER_API_KEY = defineSecret('RUNNER_API_KEY')

/**
 * Roots that can run (§1, §8.4). openrouter@api only on the user's own key; Hermes under
 * bloomwinnow.com always on bloomwinnow's free-model key. hermes@nous is not runnable yet.
 */
interface RootDef {
  host: string
  harness: string
  mode: string
  needsUserKey: boolean
  via: 'openrouter' | 'hermes' | 'runner' | 'cascade' | 'agent' | 'provider' | 'media' | 'bridge'
  /** Where the harness sends model calls, when not its own host (shown in the path). */
  routeHost?: string
  /**
   * §13.2: false when the root's family cannot capture artifacts yet (Hermes until its adapter
   * moves to the runner; agent-api until each adapter fetches its vendor's files). The chip
   * reads "text only". Absent: the root captures.
   */
  artifacts?: false
}
const ROOT_TABLE: Record<string, RootDef> = {
  'openrouter@api': { host: 'openrouter.com', harness: 'openrouter', mode: 'api', needsUserKey: true, via: 'openrouter' },
  'hermes@bloomwinnow': {
    host: 'bloomwinnow.com',
    harness: 'hermes-agent',
    mode: 'free',
    needsUserKey: false,
    via: 'hermes',
    routeHost: 'openrouter.com',
    artifacts: false,
  },
}
const ROOTS: Record<string, RootDef> = new Proxy(ROOT_TABLE, {
  get(t, k) {
    if (typeof k !== 'string') return undefined
    if (k in t) return t[k]
    const site = siteOfRoot(k)
    return site ? ({ host: site, harness: 'bridge', mode: 'bridge', needsUserKey: true, via: 'bridge', artifacts: false } satisfies RootDef) : undefined
  },
})
/** Agent-api roots (agentapi.ts): vendor-hosted agents on the user's key; antigravity@free on ours. Text only where file capture is not built (§13.2). */
for (const [id, def] of Object.entries(AGENT_ROOTS)) ROOTS[id] = AGENT_FILE_ROOTS.has(id) ? { ...def } : { ...def, artifacts: false }
/** Direct chat seats (§12.3, providerchat.ts): `<provider>@api` on the turn owner's own key. */
Object.assign(ROOTS, PROVIDER_ROOTS)
/**
 * Runner roots (§11.3): `<harness>@bloomwinnow`, one per adapter in the runner image
 * (runner/adapters), each proven by a real free run. The harness id is what the runner's
 * `harness` field takes and what the path shows: codex\bloomwinnow.com@free/openrouter.com/<model>.
 */
export const RUNNER_HARNESSES = ['codex', 'qwen-code', 'goose', 'cline', 'openclaw', 'pi', 'kilo', 'letta-code', 'mimo-code', 'openhands', 'kimi-code', 'grok-build', 'omp', 'claude-code', 'gemini-cli', 'hermes-agent', 'zcode', 'nanobot', 'dsh'] as const
for (const h of RUNNER_HARNESSES)
  ROOTS[`${h}@bloomwinnow`] = { host: 'bloomwinnow.com', harness: h, mode: 'free', needsUserKey: false, via: 'runner', routeHost: 'openrouter.com' }
/**
 * Media seats (§13.6) on fal: `fal@api` with a fal endpoint id as the model, on the turn
 * owner's fal key. OpenRouter media models run on `openrouter@api` (the model picks the wire)
 * and OpenRouter's ":free" speech models on `free`.
 */
ROOTS['fal@api'] = { host: 'fal.ai', harness: 'fal', mode: 'api', needsUserKey: true, via: 'media' }
/** chat\*@free (§10): seats target a model; each call cascades across that model's free sources. */
ROOTS['free'] = { host: '*', harness: '', mode: 'free', needsUserKey: false, via: 'cascade' }
ROOTS['chat@free'] = ROOTS['free']
ROOTS['openrouter@free'] = ROOTS['free']
/**
 * Every root id as a harness-registry connector (docs/harness-registry.md §3), and whether
 * its live test may run: only free routes (no user key) are live-tested.
 */
export const registryConnectors = (): { id: string; free: boolean }[] =>
  // Key-only runner roots (claude-code, gemini-cli, hermes-agent) have no free route: they are
  // proven by unit tests and a probe (runner-probe.ts), never live-tested on a free model.
  Object.entries(ROOTS).map(([id, r]) => ({ id, free: !r.needsUserKey && !(r.via === 'runner' && RUNNER_KEY_ONLY[r.harness]) }))
/** Root ids whose seats cannot return artifacts yet (§13.2 `artifacts: false`), for the registry and the chip. */
export const textOnlyRoots = (): string[] => Object.entries(ROOTS).filter(([, r]) => r.artifacts === false).map(([id]) => id)
/** The system line agent graders get (grade step only). */
export const AGENT_GRADER_NOTE =
  'This step is judging, not the task. Judge the responses in the message as they are. Do not redo the task, and do not create, change or delete files. Use tools only to check a claim a response makes. Reply with the JSON array the message asks for.'
const SURROGATES = new WeakSet<Peer>()
const keyOf = (p: Peer) => (SURROGATES.has(p) ? `${p.id}~judge` : p.id)
export function surrogateOf(seat: Peer): Peer | undefined {
  if (!seat.judge || siteOfRoot(seat.root)) return undefined
  const s: Peer = { id: seat.id, role: 'council', color: seat.color, root: seat.judge.root, model: seat.judge.model, ...(seat.judge.route ? { route: seat.judge.route } : {}) }
  SURROGATES.add(s)
  return s
}
/** Whether two model ids name the same catalog entry (a seat's chosen model, or a substitute). */
export const sameModel = (catalog: Map<string, ModelEntry>, a: string, b: string): boolean => (findEntry(catalog, a)?.id ?? a) === (findEntry(catalog, b)?.id ?? b)
/**
 * §13.4 the rank-1 seat passed over as writer because it (or its judge, which writes for it)
 * cannot see every ranked output: what it could not see. Undefined when it sees them all, or
 * when it cannot write at all (answers only), which is not this rule.
 */
export function passedForOutputs<W extends { peer: Peer; model: string }>(
  ranked: W[],
  writerOf: (w: W) => Peer | undefined,
  unseen: (writer: Peer) => ArtifactKind | undefined,
): { seat: string; from: string; detail: ArtifactKind } | undefined {
  const top = ranked[0]
  const by = top ? writerOf(top) : undefined
  const k = by ? unseen(by) : undefined
  return top && k ? { seat: top.peer.id, from: top.model, detail: k } : undefined
}

/**
 * The substitutions a written synthesis records: the rank-1 seat passed over for what it cannot
 * see (`outputs`, once, when another seat wrote), then the writers whose call failed (`error`).
 */
export function writerSubstitutions(passed: ReturnType<typeof passedForOutputs>, failed: Array<{ peer: { id: string }; model: string }>, writerId: string, to: string) {
  return [
    ...(passed && writerId !== passed.seat ? [{ seat: passed.seat, from: passed.from, to, reason: 'outputs', detail: passed.detail }] : []),
    ...failed.map((f) => ({ seat: f.peer.id, from: f.model, to, reason: 'error' })),
  ]
}

export function gradesBy(s: { media: boolean; text: boolean; judge: boolean }): 'self' | 'judge' | undefined {
  if (!s.media && s.text) return 'self'
  return s.media && s.judge ? 'judge' : undefined
}
/** §14.7f the calls a seat's thinking level applies to: a council seat's respond, grade and synthesize (never the secretary's). */
/** §14.7f a call's params without temperature and top_p (a thinking budget on Anthropic takes neither). */
export const withoutSampling = ({ temperature: _t, top_p: _p, ...rest }: ChatParams): ChatParams => rest
export const thinkingStep = (o: { step: EventStep; to: Pick<Peer, 'role'> }): boolean => o.to.role === 'council' && (o.step === 'respond' || o.step === 'grade' || o.step === 'synthesize')
export function writesBy(s: { media: boolean; text: boolean; judge: boolean }): 'self' | 'brief' | undefined {
  if (!s.media && s.text) return 'self'
  return s.media && s.judge ? 'brief' : undefined
}

/**
 * §14.4 when a parked turn is woken if nothing closes first: ten and a half minutes on, never past
 * its hour; §14.7b a wait for a one-more request wakes it when that is due (the sweep's next pass).
 */
export function parkedWakeAt(now: number, started: number, waits: Array<Pick<ParkedWait, 'notBefore'>>, maxMs = TURN_MAX_MS): number {
  const due = waits.map((w) => w.notBefore).filter((t): t is number => typeof t === 'number')
  return Math.min(now + 10 * 60_000 + 30_000, started + maxMs + 30_000, ...due)
}

/** Substitutions per seat per turn, at most. */
const MAX_SUBSTITUTIONS = 3
/** Recent events read for cooldowns at the start of a turn, newest first. */
const LOOKBACK_EVENTS = 500

/** Per (host, model) pacing shared by every turn this process runs (cascade.ts). */
const PACER = new Pacer()
export const viaOf = (p: Peer) => ROOTS[p.root ?? '']?.via ?? 'openrouter'
/** §15.10: how a root runs (undefined: not a root this build runs). */
export const rootVia = (root: string): string | undefined => ROOTS[root]?.via
/** Hermes and the runner: an agent run behind the Responses SSE contract (§8.2, §11.2). */
const isAgent = (p: Peer) => viaOf(p) === 'hermes' || viaOf(p) === 'runner'
/** How a provider's key is named in messages ("OpenAI key"), as the secrets registry labels it. */
const keyLabel = (p: { kind: string; name: string }) => findSecret(p.kind)?.label ?? `${p.name} key`
const FAL_LABEL = findSecret('fal')?.label ?? 'fal.ai key'
/** §15.4 why a turn an API key started takes no fal seat. */
export const FAL_BY_KEY = 'a fal seat is not available through the API: it costs money that no monthly limit here counts. Ask for a video with `maker` (§15.25) or a voice (§15.26)'
/** A runner seat on the user's own key (§12.4): its route is the provider's host, or '<host>@api'. */
const runnerProvider = (p: Peer) => (viaOf(p) === 'runner' ? providerForRoute(p.route) : undefined)
/**
 * §17 SITE_HARNESSES: whether a runner or Hermes seat is the free kind an approved site's visitor may hold: never on a provider route (the
 * user's own key) and never a harness that has no free route (claude-code, gemini-cli, hermes-agent: RUNNER_KEY_ONLY). Models are free-only
 * where startTurn calls requireFree and the runner's own proxy.
 */
export const siteHarnessOk = (p: Peer): boolean => viaOf(p) === 'hermes' || (viaOf(p) === 'runner' && !runnerProvider(p) && !RUNNER_KEY_ONLY[ROOTS[p.root ?? '']?.harness ?? ''])

/** §15.9: whether a seat may move to another model: always, except a raw turn's seat it was not the server's pick. */
export const mayMove = (turn: { raw?: unknown }, seat: Peer): boolean => !turn.raw || seat.picked === true

export const MAX_PEERS = 10
export const MAX_PROMPT = 400_000
const GRADE_MAX_TOKENS = 32_000
const SYNTH_MAX_TOKENS = 16_000
const EXTRACT_MAX_TOKENS = 8_000
const GATE_MAX_TOKENS = 1_000
const GATE_SALVAGE_MAX_TOKENS = 8_000
/**
 * A first gate attempt on a source that caps output per minute asks for this much: a
 * non-reasoning gate reply is about 30 tokens (Qwen on Groq: 28), and 400 leaves room
 * under Groq's 1,000 OTPM for a Qwen chair on the same model. The salvage retry is never
 * clamped: it needs its 8,000, so such a source is left out of it.
 */
const GATE_ROOM_TOKENS = 400
const SALVAGE_TEMPERATURE = 0.7
const STREAM_WRITE_MS = 250
/** Abort everything this long after the trigger starts (timeoutSeconds is 540). */
const DEADLINE_MS = 520_000
/**
 * Phase budgets, measured from the trigger's start, so one slow free model cannot spend
 * the whole timeout and leave nothing for synthesis. A call still running at its phase's
 * budget is aborted and recorded as an error event.
 */
/** The respond budget of a turn with a video seat: longer clips need it, grading needs the rest. */
const VIDEO_RESPOND_MS = 300_000
const BUDGET_MS: Record<EventStep, number> = {
  respond: 240_000,
  grade: 420_000,
  extract: 450_000,
  gate: 450_000,
  synthesize: DEADLINE_MS,
}

const FIRST_BYTE_MS: Record<EventStep, number> = {
  gate: 20_000,
  extract: 30_000,
  respond: 45_000,
  grade: 60_000,
  synthesize: 60_000,
}
/** Once a free stream has started: give up after this long with no new bytes. */
const IDLE_MS = 30_000
/** A free call with no answer text by this (reasoning only) moves on (oaistream firstTextMs). */
const FIRST_TEXT_MS: Record<EventStep, number> = { gate: 40_000, extract: 60_000, respond: 90_000, grade: 120_000, synthesize: 120_000 }
/**
 * A gate call's whole cascade (its sources and any substitutions) starts no attempt after
 * this, and each attempt's first-byte timeout is capped to it; past it the gate passes the
 * answer through (fail open) instead of waiting on more sources.
 */
const GATE_WINDOW_MS = 30_000

// ---------------------------------------------------------------- shared helpers

/**
 * What graders and the writer see of a response: the final answer only. Some models put
 * their reasoning inline as <think>…</think>; the event keeps the full text as received.
 */
export function finalAnswer(text: string): string {
  return text.replace(/^\s*<think>[\s\S]*?<\/think>/i, '').replace(/^\s*<think>[\s\S]*$/i, '').trim()
}

type KeyOwner = 'user' | 'bloomwinnow'

/** One account's private secrets (keyring.ts ReadSecrets): only ever called with a turn's own uid. */
const readSecrets = async (uid: string) => (await getFirestore().doc(`users/${uid}/private/secrets`).get()).data()

async function userKey(uid: string): Promise<string | undefined> {
  const snap = await getFirestore().doc(`users/${uid}/private/secrets`).get()
  return defaultValue(snap.get('openrouter'))
}

export function peerPath(p: Peer): string {
  const r = ROOTS[p.root ?? '']
  if (!r) return `?/${p.model}`
  if (r.via === 'cascade') return `*/@free/${p.model}`
  // §14.2: <site>/bridge@<mode>/<model or label>[ (<effort>)]
  if (r.via === 'bridge') return `${r.host}/bridge@${p.route ?? '?'}/${p.model}${p.effort ? ` (${p.effort})` : ''}`
  const own = r.via === 'runner' ? providerForRoute(p.route) : undefined
  if (own) return `${r.host}/${r.harness}@api/${own.host}/${p.model}`
  const route = r.routeHost && r.routeHost !== r.host ? `${r.routeHost}/` : ''
  return `${r.host}/${r.harness}@${r.mode}/${route}${p.model}`
}

const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '')

/**
 * A chip colour as the app draws it: a hex colour, or the secretary's zebra whole (the app's
 * own default, 90 characters, which a 40-character cut used to break; a council remembered
 * with the cut one gets it back). Anything else is no colour (''), as a missing one always
 * was, so a stored council never carries arbitrary CSS.
 */
export function chipColor(v: unknown): string {
  if (typeof v !== 'string') return ''
  if (v === ZEBRA || /^#[0-9a-fA-F]{3,8}$/.test(v)) return v
  return v.length >= 20 && ZEBRA.startsWith(v) ? ZEBRA : ''
}

/** §15 the seats the server filled or resolved: ids (a set), or ids with what was asked for (§15.14) where a seat was asked for by provider. */
export type PickedSeats = ReadonlySet<string> | ReadonlyMap<string, NonNullable<Peer['asked']> | true>

function cleanPeer(raw: unknown, role: Peer['role'], picked?: PickedSeats): Peer {
  const p = (raw ?? {}) as Record<string, unknown>
  const peer: Peer = { id: str(p.id), role, color: chipColor(p.color) }
  if (typeof p.root === 'string') peer.root = str(p.root)
  if (typeof p.route === 'string') peer.route = str(p.route)
  if (typeof p.model === 'string') peer.model = str(p.model)
  if (role === 'council' && typeof p.effort === 'string' && p.effort) peer.effort = str(p.effort, 40)
  const j = (p.judge ?? undefined) as Record<string, unknown> | undefined
  if (role === 'council' && j && typeof j.root === 'string' && typeof j.model === 'string' && j.root && j.model) peer.judge = { root: str(j.root), model: str(j.model), ...(typeof j.route === 'string' && j.route ? { route: str(j.route) } : {}) }
  // §14.7: a bridge seat's tool labels, verbatim (checked against its mode's catalog by runTurn).
  if (role === 'council' && Array.isArray(p.tools)) {
    const tools = [...new Set(p.tools.filter((t): t is string => typeof t === 'string' && !!t.trim()).map((t) => str(t, 100)))].slice(0, 16)
    if (tools.length) peer.tools = tools
  }
  // §14.7d the seat's acting switch: only `true` is kept (runTurn accepts it on bridge seats only).
  if (role === 'council' && p.acting === true) peer.acting = true
  // §14.11 a program seat's permission level, verbatim (checked against its surface's catalog by runTurn).
  if (role === 'council' && typeof p.permissions === 'string' && p.permissions) peer.permissions = str(p.permissions, 60)
  // §15: `picked` only for a seat the server itself filled (startTurn's `picked`), never as sent.
  if (picked?.has(peer.id)) peer.picked = true
  // §15.14 `asked` only as the server resolved it (never as sent).
  const asked = picked instanceof Map ? picked.get(peer.id) : undefined
  if (asked && asked !== true) peer.asked = { ...asked }
  // §14.3 links: only `true` is kept (startTurn takes it on bridge seats only, and only with API_LINKS).
  if (role === 'council' && p.links === true) peer.links = true
  // §17 only `true` is kept, and only on a free seat of an approved site (startTurn).
  if (role === 'council' && p.carry === true && peer.root === 'free') peer.carry = true
  const fallback = role === 'secretary' ? cleanFallback(p.fallback) : undefined
  if (fallback) peer.fallback = fallback
  return peer
}

/** The council snapshot as runTurn stores it (exported for tests). */
export function cleanCouncil(raw: unknown, picked?: PickedSeats): CouncilSnapshot {
  const c = (raw ?? {}) as Record<string, unknown>
  const bad = (why: string) => new HttpsError('invalid-argument', why)
  if (!Array.isArray(c.peers) || c.peers.length === 0) throw bad('the council has no peers')
  if (c.peers.length > MAX_PEERS) throw bad(`at most ${MAX_PEERS} council peers`)
  const peers = c.peers.map((p) => cleanPeer(p, 'council', picked))
  const secretary = cleanPeer(c.secretary, 'secretary', picked)
  const ids = new Set<string>()
  for (const p of [secretary, ...peers]) {
    if (!p.id) throw bad('every peer needs an id')
    if (ids.has(p.id)) throw bad(`duplicate peer id ${p.id}`)
    ids.add(p.id)
  }
  for (const p of peers) {
    if (!p.model) throw bad(`peer ${p.id} has no model`)
    if (!ROOTS[p.root ?? '']) throw bad(`peer ${p.id}: ${p.root ?? 'this harness'} can't run yet`)
  }
  if (secretary.model && !ROOTS[secretary.root ?? '']) throw bad(`the secretary's harness (${secretary.root ?? '?'}) can't run yet`)
  const stop = Number(c.stop)
  const level = Number(c.level)
  // §14.7f the council's thinking level: a whole number 1 to 5, kept only when set.
  const thinking = thinkingOf(c[THINKING_FIELD])
  if (thinking === 'bad') throw bad('thinking must be a whole number from 1 to 5 (leave it out for none)')
  return {
    secretary,
    peers,
    stop: ([0, 1, 2, 3].includes(stop) ? stop : 1) as CouncilSnapshot['stop'],
    grounding: (['auto', 'brave', 'exa'] as const).find((g) => g === c.grounding) ?? 'off',
    level: level === 2 ? 2 : 1,
    ...(thinking ? { thinking } : {}),
  }
}

/** A chat\*@free attempt on one source: the host, the host's own id, and the catalog entry it serves. */
interface Route {
  host: HostId
  model: string
  /** Catalog entry id of the model called (the substitute's after a substitution). */
  entry: string
  attempt: number
  label?: string
  firstByteMs?: number
}

/**
 * An event's `to`. `entry` is the catalog entry id of the model called: on a source, the
 * cascade's target (a substitute's id after a substitution) while `model` is the host's own
 * id ('@cf/zai-org/glm-4.7-flash'); elsewhere the seat's model id, which is the catalog id.
 */
export function eventTo(to: Peer, route: Pick<Route, 'host' | 'model' | 'entry'> | undefined, hermes: boolean): Event['to'] {
  if (route) return { peerId: to.id, path: `*/@free/${route.host}/${route.model}`, model: route.model, host: route.host, entry: route.entry }
  return { peerId: to.id, path: peerPath(to), model: to.model!, host: hermes ? HERMES_HOST : (siteOfRoot(to.root) ?? AGENT_ROOTS[to.root ?? '']?.host ?? PROVIDER_ROOTS[to.root ?? '']?.host ?? OPENROUTER_HOST), entry: to.model! }
}

/**
 * Every seat's model calls are paid by the user's own keys: OpenRouter seats with the
 * user's OpenRouter key, agent-api seats on a user key, runner seats on a provider route.
 * Hermes, free runner routes, the cascade and system-key agent roots are bloomwinnow's.
 */
export function paysOwn(peers: Peer[], hasOpenRouterKey: boolean): boolean {
  return peers.every((p) => {
    const via = viaOf(p)
    if (via === 'openrouter') return hasOpenRouterKey
    if (via === 'agent') return !AGENT_ROOTS[p.root ?? '']?.systemKey
    if (via === 'runner') return !!runnerProvider(p)
    if (via === 'media' || via === 'bridge') return true
    return false
  })
}

/** OpenRouter, Hermes or runner peers whose calls bloomwinnow pays for (chat\*@free seats are checked by requireChatFree). */
export const onOurKeys = (peers: Peer[], userHasKey: boolean) => peers.filter((p) => (isAgent(p) && !runnerProvider(p)) || (viaOf(p) === 'openrouter' && !userHasKey))

/** chat\*@free seats must target a catalog model with at least one free source. */
async function requireChatFree(models: string[]) {
  if (!models.length) return
  const snap = await getFirestore().doc('system/catalog').get()
  const list = (snap.get('models') as ModelEntry[] | undefined) ?? []
  const byId = new Map(list.map((m) => [m.id, m]))
  // Either id form resolves (vendor/name today, host:id before). A ":free" media model (§13.6,
  // OpenRouter's free speech models) has no chat sources; it runs on its media endpoint.
  const freeMedia = (e: ModelEntry | undefined) => !!e?.gen && e.free && e.id.endsWith(':free')
  const bad = models.filter((m) => !(findEntry(byId, m)?.sources ?? []).some((x) => x.free) && !freeMedia(findEntry(byId, m)))
  if (bad.length) throw new HttpsError('failed-precondition', `${bad.join(', ')} has no free source today; pick another model`)
}

/** §17 an approved client site's seats write text: a catalog model that generates media (an image, speech, video) is refused. */
async function requireNoMedia(site: string, models: string[]) {
  if (!models.length) return
  const list = ((await getFirestore().doc('system/catalog').get()).get('models') as ModelEntry[] | undefined) ?? []
  const byId = new Map(list.map((m) => [m.id, m]))
  const media = models.filter((m) => !!findEntry(byId, m)?.gen)
  if (media.length) throw new HttpsError('failed-precondition', `${site}: this site's visitors may use only text seats; ${media.join(', ')} makes media. Nothing was counted.`)
}

/** Output kinds of a media wire (§13.8: what a surrogate must perceive). */
const KINDS_OF_WIRE: Record<string, ArtifactKind[]> = { image: ['image'], video: ['video'], speech: ['audio'], music: ['audio'] }

export function judgeProblem(seat: Peer, catalog: ModelEntry[], media: MediaEntry[]): string | undefined {
  const j = seat.judge
  if (!j) return undefined
  const byId = new Map(catalog.map((m) => [m.id, m]))
  const via = ROOTS[seat.root ?? '']?.via
  let wire: string | undefined
  if (via === 'media') wire = media.find((m) => m.routes.some((r) => r.root === 'fal@api' && r.model === seat.model))?.wire ?? (/video/i.test(seat.model ?? '') ? 'video' : /tts|speech|voice|music|audio/i.test(seat.model ?? '') ? 'speech' : 'image')
  else if (via === 'openrouter' || via === 'cascade') wire = findEntry(byId, seat.model ?? '')?.gen?.wire
  if (!wire) return `peer ${seat.id}: only a seat whose model does not output text takes a judging surrogate`
  const needs = KINDS_OF_WIRE[wire] ?? []
  const root = ROOTS[j.root]
  if (!root || !(j.root === 'free' || root.via === 'openrouter' || root.via === 'provider'))
    return `peer ${seat.id}: a judging surrogate runs on the free root or on your own key's root, not ${j.root}`
  const e = findEntry(byId, j.model)
  if (!e) return `peer ${seat.id}: the judging surrogate ${j.model} is not in the catalog`
  if (e.gen || (e.out && !e.out.includes('text'))) return `peer ${seat.id}: the judging surrogate ${j.model} does not write text, so it cannot judge`
  const carries: ArtifactKind[] =
    root.via === 'openrouter'
      ? [...CHAT_CARRIES]
      : root.via === 'provider'
        ? ['image']
        : (() => {
            const hosts = (e.sources ?? []).filter((x) => x.free).map((x) => x.host)
            return [
              ...(hosts.some((h) => IMAGE_HOSTS.has(h)) ? (['image'] as const) : []),
              ...(hosts.some((h) => AUDIO_HOSTS.has(h)) ? (['audio'] as const) : []),
              ...(hosts.some((h) => VIDEO_HOSTS.has(h)) ? (['video'] as const) : []),
            ]
          })()
  const hears = perceive(e.in, carries)
  const missing = needs.find((k) => !hears.has(k))
  if (missing) return `peer ${seat.id}: the judging surrogate ${j.model} cannot perceive ${plural(missing)} on ${j.root}, which its ${wire} model outputs`
  return undefined
}

/** On the bloomwinnow key every model must be free (catalog flag, else a ":free" id). */
async function requireFree(models: string[]) {
  const snap = await getFirestore().doc('system/catalog').get()
  const list = (snap.get('models') as Array<{ id: string; free?: boolean }> | undefined) ?? []
  const free = new Set(list.filter((m) => m.free).map((m) => m.id))
  const paid = models.filter((m) => !free.has(m) && !m.endsWith(':free'))
  if (paid.length)
    throw new HttpsError(
      'failed-precondition',
      `${paid.join(', ')} ${paid.length === 1 ? 'is' : 'are'} not free. Connect OpenRouter to run paid models.`,
    )
}

// ---------------------------------------------------------------- runTurn

// §17 approved client sites: with CLIENT_SITES off this is `cors: true` as always; on, the home origins and the approved sites'.
export const runTurn = onCall({ cors: corsFor(CLIENT_SITES) }, async (request): Promise<RunTurnResult> => {
  const auth = request.auth
  if (!auth) throw new HttpsError('unauthenticated', 'sign in first')
  await refuseBridge(request)
  const headers = (request.rawRequest as { headers?: Record<string, unknown> } | undefined)?.headers
  return startForOrigin({ uid: auth.uid, anonymous: auth.token.firebase?.sign_in_provider === 'anonymous' }, (request.data ?? {}) as Partial<RunTurnRequest>, headers?.origin, { siteKey: headers?.['x-site-key'] })
})

/**
 * §17 runTurn's body: a request from an approved client site's origin (CLIENT_SITES on) takes a council of free seats
 * only, counts one of the site's runs for the day (given back when the turn is refused, the visitor's own quota
 * included) and is tagged with the site. Any other origin, a missing one and the switch off start the turn as always.
 */
/**
 * §17 `auto@bloomwinnow` (autoseat.ts): a site's seat that names no harness and no model. Resolved here, before anything is counted: the order of pairs from the catalog
 * (autoOrder), the seat set on the first pair, and the order, kept for the walk, returned beside the council. A council with no such seat comes back as it came.
 * Refused in words where it is not allowed (not an approved site with SITE_HARNESSES on, more than one such seat, no pair usable now).
 */
export async function resolveAutoSeats(raw: unknown, o: { site: boolean; harnesses: boolean; models?: () => Promise<ModelEntry[]> }): Promise<{ council: unknown; auto: Map<string, AutoRecord> }> {
  const auto = new Map<string, AutoRecord>()
  const c = raw as { peers?: unknown } | null | undefined
  const peers = Array.isArray(c?.peers) ? (c!.peers as Array<Record<string, unknown>>) : []
  const mine = peers.filter((p) => p && p.root === AUTO_ROOT)
  if (!mine.length) return { council: raw, auto }
  if (!o.site || !o.harnesses) throw new HttpsError('failed-precondition', `${AUTO_ROOT} is for approved sites only`)
  if (mine.length > 1) throw new HttpsError('invalid-argument', `a council takes at most one ${AUTO_ROOT} seat`)
  const models = o.models ? await o.models() : (((await getFirestore().doc('system/catalog').get()).get('models') as ModelEntry[] | undefined) ?? [])
  const pairs: AutoPair[] = autoOrder(models)
  if (!pairs.length) throw new HttpsError('unavailable', 'no free harness seat is available right now; try again later. Nothing was counted.')
  const seat = mine[0]!
  auto.set(String(seat.id ?? ''), { pairs, at: 0, tried: [] })
  const { model: _m, route: _r, ...rest } = seat
  return { council: { ...(raw as object), peers: peers.map((p) => (p === seat ? { ...rest, ...pairSeat(pairs[0]!) } : p)) }, auto }
}

/** §17 The window for a site: the most seats a council over the person's own subscriptions has. */
export const WINDOW_SEATS = 3

export async function startForOrigin(who: { uid: string; anonymous: boolean }, data: Partial<RunTurnRequest>, origin: unknown, { siteKey, ...o }: StartTurnOptions & { siteKey?: unknown } = {}): Promise<RunTurnResult> {
  // §17 "The window for a site": from bloomwinnow's own page for an approved site; the person's own subscriptions, and nothing else.
  if (data.forSite !== undefined) {
    const name = clientSitesOn() && siteOwnAccountOn() && typeof origin === 'string' && isHomeOrigin(origin) ? siteNamed(data.forSite) : undefined
    if (!name) throw new HttpsError('failed-precondition', 'this site may not ask here. Nothing was counted.')
    if (who.anonymous) throw new HttpsError('failed-precondition', `${name}: sign in with Google to use your own subscriptions. Nothing was counted.`)
    const own = await ownAccountOf(who.uid, data, o, WINDOW_SEATS)
    if (!own || cleanCouncil(own.council, own.picked).peers.some((p) => !own.picked.has(p.id))) {
      throw new HttpsError('failed-precondition', `${name}: a site can ask only over your own subscriptions (up to ${WINDOW_SEATS} seats, each with \`subs: "default"\`). Nothing was counted.`)
    }
    return startOwn(name, who, { ...data, council: own.council as RunTurnRequest['council'] }, { ...o, picked: own.picked })
  }
  const site = siteOfOrigin(origin, { uid: who.uid, key: siteKey })
  if (!site) return startTurn(who, data, o)
  // Refused before anything is counted: a council the site may not run (a malformed one gets cleanCouncil's own words).
  const resolved = await resolveAutoSeats(data.council, { site: true, harnesses: siteHarnessesOn() })
  if (resolved.auto.size) {
    data = { ...data, council: resolved.council as RunTurnRequest['council'] }
    o = { ...o, autoSeats: resolved.auto }
  }
  // §17 SITE_OWN_ACCOUNT: a signed-in person's own subscriptions (the one `subs` seat, resolved here); anonymous visitors and the switch off: as always.
  const own = siteOwnAccountOn() && !who.anonymous ? await ownAccountOf(who.uid, data, o) : undefined
  if (own) {
    data = { ...data, council: own.council as RunTurnRequest['council'] }
    o = { ...o, picked: own.picked }
  }
  const council = cleanCouncil(data.council, o.picked)
  const harnesses = siteHarnessesOn()
  const attached = Array.isArray(data.attachments) ? data.attachments.length : 0
  // SITE_OWN_TOOLS on: files go as they do from bloomwinnow's own page (uploads/{uid}, §13.9); resolveOwnSubs has passed over every program that cannot open them all.
  if (own?.picked.size && attached && !siteOwnToolsOn()) throw new HttpsError('failed-precondition', `${site.name}: a seat over your subscriptions takes no attachments on this site. Nothing was counted.`)
  const why = siteCouncilProblem(site.name, council, attached, viaOf, { harnesses, harnessOk: siteHarnessOk, ...(own ? { ownSubs: new Set(own.picked.keys()) } : {}) })
  if (why) throw new HttpsError('failed-precondition', why)
  const start = () => startTurn(who, data, { ...o, site: site.name, ...(site.visitorRuns !== undefined ? { visitorRuns: site.visitorRuns } : {}) })
  // A council whose every seat is over the person's own subscriptions spends nothing of the site's free allowance: not counted against it.
  if (own && council.peers.every((p) => own.picked.has(p.id))) return start()
  return withSiteRun(getFirestore(), site, start, Date.now(), { harnessSeats: harnesses && council.peers.some((p) => isAgent(p)) })
}

/** §17 "The window for a site": the turn itself, checked as any site's council and tagged with the site; it spends none of the site's free allowance. */
async function startOwn(site: string, who: { uid: string; anonymous: boolean }, data: Partial<RunTurnRequest>, o: StartTurnOptions): Promise<RunTurnResult> {
  const attached = Array.isArray(data.attachments) ? data.attachments.length : 0
  if (attached && !siteOwnToolsOn()) throw new HttpsError('failed-precondition', `${site}: a seat over your subscriptions takes no attachments on this site. Nothing was counted.`)
  const why = siteCouncilProblem(site, cleanCouncil(data.council, o.picked), attached, viaOf, { harnesses: siteHarnessesOn(), harnessOk: siteHarnessOk, ownSubs: new Set(o.picked?.keys()) })
  if (why) throw new HttpsError('failed-precondition', why)
  return startTurn(who, data, { ...o, site })
}

/**
 * §17 SITE_OWN_ACCOUNT: what a signed-in person of an approved site brings: when the council carries a
 * seat with `subs`, that seat resolved over their own bridge (§15.16, api.ts resolveOwnSubs: only `subs: 'default'`, at most one such seat). The council as it
 * goes on (the subs seat in place, its `asked` in `picked`). Another seat's own `asked` is never taken from the request (cleanPeer).
 * `most`: how many such seats; more than one only for the window, whose council holds nothing else (resolveOwnCouncil deals each a plan of its own).
 */
async function ownAccountOf(uid: string, data: Partial<RunTurnRequest>, o: StartTurnOptions, most = 1): Promise<{ council: unknown; picked: Map<string, NonNullable<Peer['asked']>> } | undefined> {
  const peers = Array.isArray((data.council as { peers?: unknown } | undefined)?.peers) ? ((data.council as { peers: unknown[] }).peers) : []
  const subs = peers.filter((p) => !!p && typeof p === 'object' && 'subs' in (p as object))
  if (!subs.length) return undefined
  if (subs.length > most) throw new HttpsError('invalid-argument', `a council takes at most ${most === 1 ? 'one seat' : `${most} seats`} over your subscriptions (subs). Nothing was counted.`)
  if (subs.some((p) => (p as { subs?: unknown }).subs !== 'default')) throw new HttpsError('invalid-argument', `a seat over your subscriptions on a site is \`subs: "default"\`, your saved order. Nothing was counted.`)
  if (!API_FALLBACK) throw new HttpsError('failed-precondition', 'seats over your subscriptions are not switched on. Nothing was counted.')
  const { resolveOwnSubs, resolveOwnCouncil } = await import('./api.js')
  const db = getFirestore()
  const council = data.council as unknown as { peers: Array<Record<string, unknown>> }
  const opts = { later: typeof data.cid === 'string' && data.cid !== '', programsOn: o.programSeats, promptChars: typeof data.prompt === 'string' ? data.prompt.length : 0, ...(siteOwnToolsOn() && Array.isArray(data.attachments) && data.attachments.length ? { attached: attachedFacts(data.attachments) } : {}) }
  return subs.length > 1 && subs.length === peers.length ? resolveOwnCouncil(db, uid, council, opts) : resolveOwnSubs(db, uid, council, opts)
}

/**
 * Check and queue a turn for `who`: runTurn's whole body, shared with the HTTP API (§15,
 * api.ts), so a turn started with an API key passes exactly the checks the app's turn does.
 * `api` (§15.2) records which API key started it.
 */
/** What startTurn takes beyond the caller and the request; the app's runTurn passes none of it. */
export interface StartTurnOptions {
  /** Tests only: where the attachments' uploads are read (default the project's Storage). */
  blobs?: Pick<Blobs, 'stat'>
  /** §15.2 an API key started the turn: the key id's first 12 characters and its label. */
  api?: Turn['api']
  /** §15: ids of the seats the API filled (and, §15.14, what each was asked as); only these carry `picked`. */
  picked?: PickedSeats
  /** §15.9 an API caller's raw turn ({ messages, params }); never from the app. Its prompt is its last user message. */
  raw?: unknown
  /** The build's switches, API_RAW and API_LINKS, unless a test passes its own. */
  rawOn?: boolean
  linksOn?: boolean
  /** §14.7c tests only: whether a grade in an ordinary chat is taken (default GRADE_IN_ORDINARY). */
  gradeInOrdinary?: boolean
  /** §14.7f tests only: EFFORT_AS_FOUND as this test wants it. */
  effortAsFound?: boolean
  /** §14.7c tests only: whether a mode that requires acting on a grade may sit on a council (default ACTING_EVERY_STEP). */
  everyStep?: boolean
  /** §14.7c tests only: whether a page turn acts on a later turn of a conversation (default ACTING_LATER_TURNS). */
  laterTurns?: boolean
  /** §15.15 tests only: API_ACTING as this test wants it. */
  apiActing?: boolean
  /** §14.11 tests only: PROGRAM_SEATS as this test wants it. */
  programSeats?: boolean
  /** §17 the approved client site the request came from (startForOrigin); recorded on the turn, and a media model is refused. */
  site?: string
  /** §17 this visitor's runs a day on the site (clientsites.ts: the site's `visitorRuns`, or an open trial's for a listed uid); set only by startForOrigin. */
  visitorRuns?: number
  /** §17 the order of pairs of each `auto@bloomwinnow` seat, by peer id (resolveAutoSeats); kept on the stored seat for the walk. Set only by startForOrigin. */
  autoSeats?: Map<string, AutoRecord>
}

export async function startTurn(who: { uid: string; anonymous: boolean }, data: Partial<RunTurnRequest>, o: StartTurnOptions = {}): Promise<RunTurnResult> {
  const { uid, anonymous } = who
  const { api, picked, raw: rawIn } = o
  const rawOn = o.rawOn ?? API_RAW
  const linksOn = o.linksOn ?? API_LINKS

  if (rawIn !== undefined && !rawOn) throw new HttpsError('invalid-argument', 'raw turns are not switched on yet')
  const rawc = rawIn !== undefined ? cleanRaw(rawIn) : undefined
  if (rawc && 'refuse' in rawc) throw new HttpsError('invalid-argument', rawc.refuse)
  if (rawc && (anonymous || !api)) throw new HttpsError('permission-denied', 'raw turns are for API keys')
  const raw = rawc?.raw
  const prompt = rawc ? rawc.prompt : typeof data.prompt === 'string' ? data.prompt.trim() : ''
  if (!prompt) throw new HttpsError('invalid-argument', 'empty prompt')
  if (prompt.length > MAX_PROMPT) throw new HttpsError('invalid-argument', `prompt is over ${MAX_PROMPT} characters`)
  const council = cleanCouncil(data.council, picked)
  for (const p of council.peers) {
    if (!o.site || !siteHarnessesOn()) delete p.carry
    const a = o.autoSeats?.get(p.id)
    if (a) p.auto = JSON.parse(JSON.stringify(a)) as AutoRecord
  }
  for (const p of council.peers)
    if (p.judge && siteOfRoot(p.root)) {
      delete p.judge
      p.judgeDropped = true
    }
  if (api) {
    const paid = [...council.peers, council.secretary, ...council.peers.map(surrogateOf)].find((p) => p?.model && viaOf(p) === 'media')
    if (paid) throw new HttpsError('failed-precondition', `peer ${paid.id}: ${FAL_BY_KEY}`)
  }
  const defaultOff = council.peers.find((p) => isHarnessDefault(p.model) && !siteOfRoot(p.root))
  if (defaultOff) throw new HttpsError('invalid-argument', `peer ${defaultOff.id}: model "default" (the harness's own default) is taken only on a bridge seat`)
  const attachments = (Array.isArray(data.attachments) ? data.attachments : []).slice(0, 100).map((a) => {
    const x = (a ?? {}) as unknown as Record<string, unknown>
    const out: Turn['attachments'][number] = { name: str(x.name), type: str(x.type), size: Number(x.size) || 0 }
    if (typeof x.url === 'string') out.url = str(x.url, 2000)
    // §13.9: the client's upload of the file; runTurn stores it as an artifact of the turn.
    if (typeof x.upload === 'string' && UPLOAD_ID.test(x.upload)) out.upload = x.upload
    return out
  })

  // §13.9: signed in, each file uploaded under this uid, the §13.1 limits; by metadata only (the first leg stores them).
  // An anonymous visitor attaches only where a switch allows it: an approved site's visitor with SITE_HARNESSES on, bloomwinnow's own page with ANON_ATTACH on (anonattach.ts).
  const anonAttach = anonymous && (o.site ? siteHarnessesOn() : anonAttachOn())
  const checked = await checkUploads(o.blobs ?? storageBlobs(), uid, anonymous, attachments, { anonAllowed: anonAttach })
  if (checked.problem) throw new HttpsError(anonymous ? 'failed-precondition' : 'invalid-argument', checked.problem)

  const db = getFirestore()
  // §15.9 a raw turn: one seat on a chat wire, nothing else; checked before any quota is taken.
  if (raw) {
    const seat = council.peers[0]!
    const models = ((await db.doc('system/catalog').get()).get('models') as ModelEntry[] | undefined) ?? []
    const why = rawProblem({
      uid,
      peers: council.peers.length,
      secretary: !!council.secretary.model,
      judge: !!seat.judge,
      via: viaOf(seat),
      root: seat.root ?? '',
      media: !!findEntry(new Map(models.map((e) => [e.id, e])), seat.model!)?.gen,
      tools: !!seat.tools?.length || seat.acting === true,
      attachments: attachments.length,
      grounding: council.grounding,
      cid: data.cid !== undefined && data.cid !== null && data.cid !== '',
    })
    if (why) throw new HttpsError('invalid-argument', why)
  }
  const hasKey = !anonymous && !!(await userKey(uid))
  const keyOwner: KeyOwner = hasKey ? 'user' : 'bloomwinnow'
  // §13.8: judging surrogates are validated against the catalog, then checked like seats for keys and free models.
  // A bridge seat has none by now (dropped above, §14.7c).
  if (council.peers.some((p) => p.judge)) {
    const cat = (await db.doc('system/catalog').get()).data() ?? {}
    for (const p of council.peers) {
      const why = judgeProblem(p, (cat.models as ModelEntry[] | undefined) ?? [], (cat.media as MediaEntry[] | undefined) ?? [])
      if (why) throw new HttpsError('invalid-argument', why)
    }
  }
  // §14.7c a seat on a mode that requires acting, refused once the conversation is known to have an earlier turn (below).
  const actsLater: string[] = []
  // §14.2 bridge seats: the paired account only, its heartbeat fresh, each entry in its published catalog and not locked.
  if (council.peers.some((p) => siteOfRoot(p.root))) {
    // Each site's published catalog, read once.
    const sites = [...new Set(council.peers.map((p) => siteOfRoot(p.root)).filter((x): x is string => !!x))]
    const catalogs = new Map(await Promise.all(sites.map(async (s) => [s, asCatalog(await readCatalog(dbReader(db), uid, s), s)] as const)))
    // §14.11 a seat on a program surface: refused while PROGRAM_SEATS is off, before the heartbeat is read;
    // then its permission level, links and tools (a web site seat may name no permission level).
    for (const p of council.peers.filter((x) => siteOfRoot(x.root))) {
      const why = programSeatProblem(p, catalogs.get(siteOfRoot(p.root)!), { on: o.programSeats ?? PROGRAM_SEATS, alone: council.peers.length === 1 })
      if (why) throw new HttpsError('failed-precondition', why)
    }
    const programs = new Map(sites.filter((s) => isProgram(catalogs.get(s))).map((s) => [s, catalogs.get(s)?.label] as const))
    const webSeat = (p: Peer) => !!siteOfRoot(p.root) && !isProgram(catalogs.get(siteOfRoot(p.root)!))
    const shape = council.peers.map((p) => ({
      id: p.id,
      atBridge: webSeat(p),
      // §14.7c a bridge seat grades itself (no judge by now); a media seat's judge is never at the bridge (judgeProblem).
      gradesAtBridge: webSeat(p),
      long: !!siteOfRoot(p.root) && !isProgram(catalogs.get(siteOfRoot(p.root)!)) && !!longToolOf(p, catalogs.get(siteOfRoot(p.root)!))?.taken,
    }))
    const secretary = !!council.secretary.model
    const level = council.level
    const need = { turns: seatTurnsNeeded(shape, { level, secretary }), level, other: seatTurnsNeeded(shape, { level: level === 1 ? 2 : 1, secretary }) }
    const why = await bridgeProblem(db, uid, anonymous, Date.now(), sites, need, programs)
    if (why) throw new HttpsError('failed-precondition', why)
    for (const p of council.peers.filter((x) => siteOfRoot(x.root))) {
      const cat = catalogs.get(siteOfRoot(p.root)!)
      // §14.7a: a ladder needs a chosen stop with a model it applies to; a model the list does not
      // apply to sends none (one carried is dropped). §14.7f the seat keeps only an effort of its
      // own: with no thinking level and EFFORT_AS_FOUND off, the middle value is stored as before
      // (so every request of the turn names the same one); a level chosen is resolved per call.
      const asFound = o.effortAsFound ?? EFFORT_AS_FOUND
      const ef = effortFor(p, cat, { thinking: council.thinking, asFound })
      if (!ef.ok) throw new HttpsError('failed-precondition', `peer ${p.id}: ${ef.why}`)
      const own = !!p.effort && ef.effort === p.effort
      if (own || (ef.effort && !council.thinking && !asFound)) p.effort = ef.effort
      else delete p.effort
      const r = resolveSeat(p, cat)
      if (!r.ok) throw new HttpsError('failed-precondition', `peer ${p.id}: ${r.why}`)
      // §14.7: its tools must be offered ones (§14.11 a program seat's were checked above: any of its surface's).
      const tools = isProgram(cat) ? undefined : seatToolsProblem(p, cat)
      if (tools) throw new HttpsError('failed-precondition', `peer ${p.id}: ${tools}`)
      if (!isProgram(cat) && longToolOf(p, cat)?.taken) p.long = true
      const cannot = council.peers.length === 1 ? undefined : gradeProblem(p, cat, { gradeInOrdinary: o.gradeInOrdinary, everyStep: o.everyStep, named: callNamed(p, cat, ef.effort) })
      if (cannot) throw new HttpsError('failed-precondition', cannot)
      const later = laterTurnProblem(p, cat)
      if (later) actsLater.push(later)
      const viaApi = api || o.site ? apiActingProblem(p, cat, { alone: council.peers.length === 1, respondActs: !o.site && (o.apiActing ?? API_ACTING) && (p as { acting?: unknown }).acting === true }) : undefined
      if (viaApi) throw new HttpsError('failed-precondition', viaApi)
    }
  }
  const linksSeat = council.peers.find((p) => p.links)
  if (linksSeat && !linksOn) throw new HttpsError('invalid-argument', `peer ${linksSeat.id}: links are not switched on yet`)
  const linksOff = council.peers.find((p) => p.links && !siteOfRoot(p.root))
  if (linksOff) throw new HttpsError('invalid-argument', `peer ${linksOff.id}: links come only from a bridge seat (a web chat's answer)`)
  // §14.7d the acting switch is a bridge seat's (the paired, signed-in owner's, as every bridge seat).
  const actingOff = council.peers.find((p) => p.acting && !siteOfRoot(p.root))
  if (actingOff) throw new HttpsError('invalid-argument', `peer ${actingOff.id}: acting for you is switched on only for bridge seats`)
  const toolsOff = council.peers.find((p) => p.tools?.length && !siteOfRoot(p.root))
  if (toolsOff) throw new HttpsError('invalid-argument', `peer ${toolsOff.id}: tools are switched on only for bridge seats`)
  // §14.11 a permission level is a program seat's (checked against its surface above).
  const permsOff = council.peers.find((p) => p.permissions !== undefined && !siteOfRoot(p.root))
  if (permsOff) throw new HttpsError('invalid-argument', `peer ${permsOff.id}: a permission level is named only on a program seat`)
  if (council.secretary.model && siteOfRoot(council.secretary.root)) throw new HttpsError('invalid-argument', 'a bridge seat cannot be the secretary (it answers one message at a time)')
  const judgeSeats = council.peers.map(surrogateOf).filter((p): p is Peer => !!p)
  const all = [...council.peers, ...(council.secretary.model ? [council.secretary] : []), ...judgeSeats]
  if (!hasKey) {
    const needs = all.find((p) => ROOTS[p.root!]!.needsUserKey && viaOf(p) !== 'agent' && viaOf(p) !== 'provider' && viaOf(p) !== 'media' && viaOf(p) !== 'bridge')
    if (needs) throw new HttpsError('failed-precondition', `peer ${needs.id} runs on your own OpenRouter key; connect it first`)
  }
  const agents = agentNeeds(all.map((p) => p.root), data.region === 'eea' ? 'eea' : undefined)
  if (agents.refused) throw new HttpsError('failed-precondition', agents.refused)
  // Claude Code and Gemini CLI run only on the user's own key for their provider (§12.4).
  for (const p of all) {
    const only = RUNNER_KEY_ONLY[ROOTS[p.root ?? '']?.via === 'runner' ? ROOTS[p.root!]!.harness : '']
    const prov = runnerProvider(p)
    if (only && (!prov || (only.providers && !only.providers.includes(prov.id))))
      throw new HttpsError('failed-precondition', `peer ${p.id}: ${ROOTS[p.root!]!.harness} runs only on your own ${only.providers ? `${only.providers.join(' or ')} key` : 'provider key (its free route is another root)'}`)
  }
  // Agent-api seats need this account's own key (§12.1).
  // §16 B2: while PAYMENTS_PROFILE is on, an entry of the onebrowser profile holds a kind too, for every seat on the account's own key (payg.ts paygFor).
  const ownKeySeats = agents.userKinds.length > 0 || all.some((p) => viaOf(p) === 'provider' || viaOf(p) === 'media' || !!runnerProvider(p))
  const payg = PAYMENTS_PROFILE && !anonymous && ownKeySeats ? (await readProfile(getFirestore(), uid))?.payg : undefined
  const ownSpend = (e: PaygEntry) => readOwnSpend(getFirestore(), uid, e)
  const lackingKey = (kind: string, label: string) => missingOwnKey(readSecrets, { uid, anonymous }, kind, label, payg, undefined, ownSpend)
  for (const kind of agents.userKinds) {
    const k = await lackingKey(kind, findSecret(kind)?.label ?? `${kind} key`)
    if (k) throw new HttpsError('failed-precondition', `an agent seat runs on your own ${kind} key: ${k.message}`)
  }
  // Runner seats on a provider route: the same resolver as direct seats (§12.1).
  for (const p of all) {
    const prov = runnerProvider(p)
    if (!prov) continue
    const k = await lackingKey(prov.kind, keyLabel(prov))
    if (k) throw new HttpsError('failed-precondition', `peer ${p.id} (${ROOTS[p.root!]!.harness} on ${prov.host}): ${k.message}`)
  }
  // fal media seats (§13.6): the turn owner's own fal key, never another payer's.
  if (all.some((p) => viaOf(p) === 'media')) {
    const k = await lackingKey('fal', FAL_LABEL)
    if (k) throw new HttpsError('failed-precondition', `a fal media seat runs on your own key: ${k.message}`)
  }
  // Direct chat seats (§12.3): each needs the turn owner's own key for its provider (§12.1 scoping).
  const providerMissing = await missingProviderKey(readSecrets, { uid, anonymous }, all.map((p) => p.root), payg, undefined, ownSpend)
  if (providerMissing) throw new HttpsError('failed-precondition', providerMissing)
  await requireFree(onOurKeys(all, hasKey).map((p) => p.model!))
  await requireChatFree(all.filter((p) => viaOf(p) === 'cascade').map((p) => p.model!))
  if (o.site) await requireNoMedia(o.site, council.peers.map((p) => p.model!))
  const region = data.region === 'eea' ? 'eea' : undefined

  let cref: DocumentReference
  if (data.cid) {
    if (typeof data.cid !== 'string' || data.cid.includes('/')) throw new HttpsError('invalid-argument', 'bad conversation id')
    cref = db.doc(`conversations/${data.cid}`)
    const c = await cref.get()
    if (!c.exists || c.get('uid') !== uid) throw new HttpsError('not-found', 'no such conversation')
    // §15.28 B a keep: false conversation takes no later turn (its text would be carried on as context, and it is deleted an hour after its run): said in words, on the page's path and the API's.
    if (c.get('keepFalse') === true) throw new HttpsError('failed-precondition', 'this conversation was asked with keep: false and is deleted an hour after its run finishes, so it takes no follow-up (its text would be carried on as context); start a new conversation')
    if (actsLater.length && !(!api && (o.laterTurns ?? ACTING_LATER_TURNS)) && !(await cref.collection('turns').orderBy('seq', 'desc').limit(1).get()).empty)
      throw new HttpsError('failed-precondition', actsLater[0]!)
  } else cref = db.collection('conversations').doc()

  // Hermes, the runner, chat\*@free and antigravity@free spend bloomwinnow's keys whatever the
  // user holds; agent runs (Hermes and the runner, both bloomwinnow's Cloud Run compute) share
  // Hermes's quota.
  const hermes = all.some((p) => isAgent(p) && !runnerProvider(p))
  const ours = hermes || all.some((p) => viaOf(p) === 'cascade' || !!AGENT_ROOTS[p.root ?? '']?.systemKey)
  // A turn whose every model call is on the user's own keys is their own spend (§12.4).
  const tier: Tier = !anonymous && paysOwn(all, hasKey) ? 'own-key' : tierFor({ anonymous, hasKey, hermes: ours })
  // An anonymous visitor's attachment bytes count against the site's day, or against bloomwinnow's per-uid and global anonymous days; given back when the turn is refused after this.
  const giveBack = anonAttach && checked.bytes
    ? await reserveAttach(db, o.site ? { kind: 'site', site: o.site, cap: SITES[o.site]?.maxAttachBytes ?? SITE_ATTACH_DAY_BYTES } : { kind: 'anon', uid }, checked.bytes)
    : undefined
  const tref = cref.collection('turns').doc()
  try {
    await takeRun(db, uid, tier, hermes, o.visitorRuns)
    await db.runTransaction(async (tx) => {
      const last = await tx.get(cref.collection('turns').orderBy('seq', 'desc').limit(1))
      const seq = last.empty ? 1 : Number(last.docs[0]!.get('seq')) + 1
      const now = Timestamp.now()
      // §17 "How long it is kept": a site's anonymous visitor only; a person signed in there keeps their own history.
      const kept = o.site && anonymous ? { expireAt: siteExpiry(now.toMillis()) } : {}
      if (data.cid) tx.update(cref, { updatedAt: now, ...kept })
      // §15.28 B keep: false: the conversation is flagged, its title says nothing of the prompt, and its marker is written in this same transaction (no text without a marker).
      const keepFalse = api?.ask?.keep === false
      if (!data.cid) tx.set(cref, { uid, createdAt: now, updatedAt: now, title: keepFalse ? KEEP_TITLE : prompt.slice(0, 80), ...(raw && api ? { api: { key: api.key } } : {}), ...(keepFalse ? { keepFalse: true } : {}), ...kept })
      if (keepFalse) tx.set(db.doc(keepMarkerPath(cref.id, tref.id)), runMarker({ uid, keyId: api!.key, cid: cref.id, tid: tref.id, now: now.toMillis(), ...(api?.ask?.requestPath ? { requestPath: api.ask.requestPath } : {}) }))
      const turn: Turn = { seq, prompt, attachments, council, status: 'queued', startedAt: now, ...(region ? { region } : {}), ...(api ? { api } : {}), ...(raw ? { raw } : {}), ...(o.site ? { site: o.site } : {}), ...kept }
      tx.set(tref, turn)
    })
  } catch (e) {
    await giveBack?.()
    throw e
  }
  logger.info('runTurn queued', { uid, cid: cref.id, tid: tref.id, keyOwner, tier, peers: council.peers.length, ...(api ? { apiKey: api.key } : {}), ...(o.site ? { site: o.site } : {}) })
  return { cid: cref.id, tid: tref.id }
}

/** §13.9 "Anonymous attachments": Hermes takes no files; its event says so. */
export const HERMES_NO_FILES_LINE = "bloomwinnow: this seat is given no attached files (Hermes cannot be handed files); it answers from the prompt's text"

/** `text` after the last user message (string or parts), for a runner seat told where the visitor's files are. */
export function withLineAfterPrompt(messages: WireMessage[], text: string): WireMessage[] {
  const at = messages.map((m) => m.role).lastIndexOf('user')
  if (at < 0 || !text) return messages
  const m = messages[at]!
  const content = typeof m.content === 'string' ? m.content + text : [...m.content, { type: 'text' as const, text }]
  return messages.map((x, i) => (i === at ? { ...x, content } : x))
}

// ---------------------------------------------------------------- cancelTurn

export const cancelTurn = onCall({ cors: corsFor(CLIENT_SITES) }, async (request) => {
  const uid = request.auth?.uid
  if (!uid) throw new HttpsError('unauthenticated', 'sign in first')
  await refuseBridge(request)
  const { cid, tid } = (request.data ?? {}) as { cid?: string; tid?: string }
  return stopTurn(uid, cid, tid)
})

/** cancelTurn's body, shared with the HTTP API (§15, api.ts). */
export async function stopTurn(uid: string, cid: unknown, tid: unknown): Promise<{ ok: true; already?: Turn['status'] }> {
  if (typeof cid !== 'string' || typeof tid !== 'string' || cid.includes('/') || tid.includes('/'))
    throw new HttpsError('invalid-argument', 'cid and tid are required')
  const db = getFirestore()
  const c = await db.doc(`conversations/${cid}`).get()
  if (!c.exists || c.get('uid') !== uid) throw new HttpsError('not-found', 'no such conversation')
  const tref = db.doc(`conversations/${cid}/turns/${tid}`)
  const t = await tref.get()
  if (!t.exists) throw new HttpsError('not-found', 'no such turn')
  const status = t.get('status') as Turn['status']
  if (status === 'done' || status === 'error') return { ok: true, already: status }
  // §14.4: a parked turn has no leg to see the flag; it is finished here, its waits dropped.
  const ended = await db.runTransaction(async (tx) => {
    const now = await tx.get(tref)
    const s = now.get('status') as Turn['status']
    if (s !== 'parked' && s !== 'waking') {
      tx.update(tref, { cancelRequested: true })
      return false
    }
    tx.update(tref, { cancelRequested: true, status: 'error', error: 'cancelled', finishedAt: Timestamp.now(), parked: FieldValue.delete() })
    return true
  })
  if (ended) {
    await db.doc(`parkedTurns/${tid}`).delete().catch(() => {})
    await cancelTurnWaits(db, uid, cid, tid)
  }
  return { ok: true }
}

// ---------------------------------------------------------------- pipeline trigger

let instanceId: string | undefined
async function instance(): Promise<string> {
  if (!instanceId) {
    let id = ''
    try {
      const r = await fetch('http://metadata.google.internal/computeMetadata/v1/instance/id', {
        headers: { 'Metadata-Flavor': 'Google' },
        signal: AbortSignal.timeout(1000),
      })
      if (r.ok) id = (await r.text()).trim()
    } catch {
      /* not on Cloud Run */
    }
    instanceId = `${process.env.K_REVISION ?? 'local'}/${id ? id.slice(-12) : `pid${process.pid}-${randomUUID().slice(0, 8)}`}`
  }
  return instanceId
}

export const runTurnPipeline = onDocumentCreated(
  {
    document: 'conversations/{cid}/turns/{tid}',
    region: 'us-central1',
    timeoutSeconds: 540,
    memory: '1GiB',
    retry: false,
    // §16 B3: SEAL_PRIVATE_KEY only while PAYMENTS_PROFILE is on (sealSecrets() is [] while off).
    secrets: [OPENROUTER_KEY, HERMES_API_KEY, RUNNER_API_KEY, ...SOURCE_SECRETS, ...sealSecrets()],
  },
  async (event) => {
    const { cid, tid } = event.params
    const db = getFirestore()
    const tref = db.doc(`conversations/${cid}/turns/${tid}`)
    const inst = await instance()

    // Claim: a duplicate delivery finds the status already moved and stops here.
    const claimed = await db.runTransaction(async (tx) => {
      const t = await tx.get(tref)
      if (!t.exists || t.get('status') !== 'queued') return false
      tx.update(tref, { status: 'responding', pipelineStartedAt: Timestamp.now(), pipelineInstance: inst, legs: 1 })
      // §14.4: the claim's own record, in the same write, so a leg killed at any point is found.
      tx.set(db.doc(`runningTurns/${tid}`), { cid, tid, leg: 1, claimedAt: Date.now() })
      return true
    })
    if (!claimed) {
      logger.info('runTurnPipeline: not queued, skipping', { cid, tid })
      return
    }
    await runLeg(cid, tid, tref, 1)
  },
)

/** One leg of a turn (§14.4): it finishes the turn, parks it, or ends it in error. */
async function runLeg(cid: string, tid: string, tref: DocumentReference, leg: number) {
  const run = new Run(cid, tid, tref, { leg })
  // §14.4: the claim wrote runningTurns/{tid}; it goes when this leg ends, however it ends. A
  // leg killed outright leaves it, and the sweep finds it (wakeDeadLegs).
  const running = getFirestore().doc(`runningTurns/${tid}`)
  try {
    await run.go()
  } catch (e) {
    const msg = run.stopReason ?? (e as Error).message ?? String(e)
    logger.warn('runTurnPipeline failed', { cid, tid, leg, error: msg })
    await run.drain()
    await tref.update({ status: 'error', error: msg, finishedAt: Timestamp.now() }).catch(() => {})
    // §14.4: the turn is over: its bridge requests are cancelled and no event is left waiting on them.
    await run.endBridgeWaits(run.stopReason ? 'the turn was cancelled' : 'the turn ended in an error').catch((e) => logger.warn('bridge waits not closed', { cid, tid, error: (e as Error).message }))
    await getFirestore().doc(`parkedTurns/${tid}`).delete().catch(() => {})
  } finally {
    run.close()
    // Only this leg's record: the next leg may already have claimed and written its own.
    await getFirestore()
      .runTransaction(async (tx) => {
        const r = await tx.get(running)
        if (r.exists && r.get('leg') === leg) tx.delete(running)
      })
      .catch(() => {})
    // §15.19 (§9.3) a finished API run counted into its owner's usage summary, last: after the run is written, caught, never failing it.
    await recordUsage(getFirestore(), cid, tid).catch((e) => logger.warn('usage summary not written', { cid, tid, error: (e as Error).message }))
  }
}

/**
 * §14.4 the sweep's part for legs killed outright (out of memory, a lost instance): a running
 * turn whose leg's claim is older than any leg can live (legDead) and that is still on that leg
 * is woken once; the next leg replays from its events. Past its hour it ends in error.
 */
export async function wakeDeadLegs(db: ReturnType<typeof getFirestore>, now = Date.now()): Promise<{ woken: number; ended: number; cleared: number }> {
  const out = { woken: 0, ended: 0, cleared: 0 }
  const due = await db.collection('runningTurns').where('claimedAt', '<=', now - LEG_DEAD_MS).limit(20).get()
  for (const d of due.docs) {
    const { cid, tid, leg, claimedAt } = d.data() as { cid: string; tid: string; leg: number; claimedAt: number }
    if (!legDead(claimedAt, now)) continue
    const tref = db.doc(`conversations/${cid}/turns/${tid}`)
    const what = await db
      .runTransaction(async (tx) => {
        const t = await tx.get(tref)
        // Only the same claim: a later leg, or a turn that has moved on, is not this dead leg's.
        if (!t.exists || !RUNNING.has(String(t.get('status'))) || (Number(t.get('legs')) || 1) !== leg) return 'clear' as const
        const started = (t.get('startedAt') as Timestamp | undefined)?.toMillis?.() ?? now
        if (now - started > turnMaxOf(t.get('council')) + 15 * 60_000) {
          tx.update(tref, { status: 'error', error: 'the turn stopped: its last leg ended without finishing, after the turn\'s hour', finishedAt: Timestamp.fromMillis(now) })
          return 'ended' as const
        }
        tx.update(tref, { status: 'waking', wokenBy: `leg ${leg} ended without finishing (its instance was lost); woken to go on` })
        return 'woken' as const
      })
      .catch(() => 'clear' as const)
    if (what === 'woken') {
      out.woken++
      // On the parked list too, so a wake whose trigger is lost is found again (wakeDueTurns).
      await db.doc(`parkedTurns/${tid}`).set({ cid, tid, wakeAt: now + 10 * 60_000 + 30_000 }).catch(() => {})
    } else if (what === 'ended') out.ended++
    else out.cleared++
    await d.ref.delete().catch(() => {})
  }
  return out
}

/** Set by the bridge module (§14.3): drop a cancelled turn's queued requests, cancel its open one. */
let cancelTurnWaits: (db: ReturnType<typeof getFirestore>, uid: string, cid: string, tid: string) => Promise<void> = async (db, uid, cid, tid) => {
  await cancelTurnRequests(db, uid, tid)
  // Its seats' events waiting on the bridge end too (the page stops showing them at the bridge).
  await endAwaitingBridgeEvents(db.doc(`conversations/${cid}/turns/${tid}`), 'the turn was cancelled')
}
export function setCancelTurnWaits(fn: typeof cancelTurnWaits) {
  cancelTurnWaits = fn
}

/**
 * §14.4 the sweep's part: turns whose wakeAt has passed are woken. One left in 'waking' (its leg
 * trigger lost, or failed before its claim) is woken again, its wakeAt moved on; past the turn's
 * ceiling it ends in error instead. Anything else leaves the list.
 */
export async function wakeDueTurns(db: ReturnType<typeof getFirestore>, now = Date.now()): Promise<{ woken: number; again: number; ended: number; dropped: number }> {
  const out = { woken: 0, again: 0, ended: 0, dropped: 0 }
  const due = await db.collection('parkedTurns').where('wakeAt', '<=', now).limit(20).get()
  for (const d of due.docs) {
    const { cid, tid } = d.data() as { cid: string; tid: string }
    if (await wakeTurn(db, cid, tid, 'wakeAt passed').catch(() => false)) {
      out.woken++
      continue
    }
    const tref = db.doc(`conversations/${cid}/turns/${tid}`)
    const stuck = await db
      .runTransaction(async (tx) => {
        const t = await tx.get(tref)
        if (!t.exists || t.get('status') !== 'waking') return 'no' as const
        const started = (t.get('startedAt') as Timestamp | undefined)?.toMillis?.() ?? now
        if (now - started > turnMaxOf(t.get('council')) + 15 * 60_000) {
          tx.update(tref, { status: 'error', error: 'the turn could not be resumed after it was woken', finishedAt: Timestamp.fromMillis(now) })
          return 'ended' as const
        }
        tx.update(tref, { status: 'parked' })
        return 'again' as const
      })
      .catch(() => 'no' as const)
    if (stuck === 'again' && (await wakeTurn(db, cid, tid, 'woken but never claimed: woken again').catch(() => false))) {
      out.again++
      await d.ref.update({ wakeAt: now + 10 * 60_000 + 30_000 }).catch(() => {})
      continue
    }
    if (stuck === 'ended') out.ended++
    else out.dropped++
    await d.ref.delete().catch(() => {})
  }
  return out
}

/** Wake a parked turn (§14.4): the next leg claims it from 'waking'. No-op unless it is parked. */
export async function wakeTurn(db: ReturnType<typeof getFirestore>, cid: string, tid: string, why: string): Promise<boolean> {
  const tref = db.doc(`conversations/${cid}/turns/${tid}`)
  return db.runTransaction(async (tx) => {
    const t = await tx.get(tref)
    if (!t.exists || t.get('status') !== 'parked') return false
    tx.update(tref, { status: 'waking', wokenBy: why.slice(0, 200) })
    return true
  })
}

/** Legs after the first: a turn moved to 'waking' is claimed and run (§14.4). */
export const runTurnLeg = onDocumentUpdated(
  {
    document: 'conversations/{cid}/turns/{tid}',
    region: 'us-central1',
    timeoutSeconds: 540,
    memory: '1GiB',
    retry: false,
    // §16 B3: SEAL_PRIVATE_KEY only while PAYMENTS_PROFILE is on (sealSecrets() is [] while off).
    secrets: [OPENROUTER_KEY, HERMES_API_KEY, RUNNER_API_KEY, ...SOURCE_SECRETS, ...sealSecrets()],
  },
  async (event) => {
    if (event.data?.after.get('status') !== 'waking' || event.data?.before.get('status') === 'waking') return
    const { cid, tid } = event.params
    const db = getFirestore()
    const tref = db.doc(`conversations/${cid}/turns/${tid}`)
    const inst = await instance()
    const leg = await db.runTransaction(async (tx) => {
      const t = await tx.get(tref)
      if (!t.exists || t.get('status') !== 'waking') return 0
      const n = (Number(t.get('legs')) || 1) + 1
      tx.update(tref, { status: 'responding', legs: n, parked: FieldValue.delete(), pipelineInstance: inst })
      tx.set(db.doc(`runningTurns/${tid}`), { cid, tid, leg: n, claimedAt: Date.now() })
      return n
    })
    if (!leg) return
    logger.info('turn leg', { cid, tid, leg })
    await runLeg(cid, tid, tref, leg)
  },
)

// ---------------------------------------------------------------- one run

interface Arrived {
  peer: Peer
  text: string
  /** The model that wrote `text`: fixed when the answer arrives, since a later grade or synthesis substitution moves the seat on. */
  model: string
  /** The respond event that holds the output (§13.1). */
  eventId: string
  artifacts?: Artifact[]
}

/** What a call returns: its event, the stream result, and the artifacts it stored (§13.1). */
interface Called {
  eid: string
  result: ChatResult
  artifacts?: Artifact[]
  /** A media job that outlived the call: the event is 'awaiting' (§13.6). */
  awaiting?: boolean
  retry?: boolean
  /** §14.7b how long the one more request waits (busy, retryAfter), and when the refusal came. */
  retryWait?: { ms: number; closedAt: number }
  /** The call's key (§14.4), for a retry's own. */
  key?: string
  /** §15.16 a bridge answer `unavailable`, kind `allowance`: the surface whose plan ran out, and when it resets (when said). */
  allowance?: { site: string; until?: string }
  /** Multi-node phase 0: a bridge answer `node_lost`: the surface whose node stopped answering. The seat moves on as it does for `allowance`; the request is not sent again. */
  lost?: { site: string; /** multi-node §14: our close of a request no fresh machine serves (notServedOf), not a node that stopped answering */ unserved?: true;  elsewhere?: true; /** §15.30 the Gemini app's code did not send it (codePassedOf) */ byCode?: true }
  /** §15.16 the first try's key (before §14.7b's `#again`), from which each fallback's own is made. */
  base?: string
  placed?: { surface?: string; passedOver: Array<{ site: string; reason: string }> }
}

/** A media call's result: the call result plus a job left running and a cost to look up. */
type MediaCallResult = ResponsesResult & { pending?: MediaJob; costLookup?: string }

/** A late media job gives up this long after submit (§13.6 ruling). */
export const LATE_GIVE_UP_MS = 30 * 60_000

interface CallOpts {
  step: EventStep
  from: Event['from']
  to: Peer
  messages: ChatMessage[]
  params: ChatParams
  blind?: Record<string, string>
  attempt?: number
  /** Written at creation, so a pending card can say whom the call is for. */
  parsed?: Event['parsed']
  /** Decide the final status/error/parsed from the result and its stored artifacts (defaults: ok unless failed). */
  settle?: (r: ChatResult, eid: string, artifacts: Artifact[], recorded?: Pick<Event, 'status' | 'error'>) => { status?: EventStatus; error?: string; parsed?: Event['parsed'] }
  /** Wall-clock end (Date.now()) for this call, cascade included: the gate's window. A call still running then is cut off. */
  until?: number
  /**
   * The least max_tokens this call can work with, for a source that caps output tokens per
   * minute (Groq's Qwen: 1,000); absent, its own max_tokens. See outputFor in cascade.ts.
   */
  room?: number
  /** Extra fields for this call's mediaJobs record (a late synthesis knows where it lands). */
  job?: Record<string, unknown>
  /** Set on the retry after a media rejection: recorded as request.stripped. */
  stripped?: { after: string; labels: string[] }
  /** §14.4: the logical call's key (set by call()). */
  key?: string
  /** A re-call after the seat's question (recallMessages): a bridge's folded input labels the question and the reply (§14.3). */
  recall?: boolean
  /** §14.7b this call is the one more try of a bridge call; it is never tried again. */
  bridgeRetry?: boolean
  /** A media seat's generation prompt when the last user message carries more than the prompt (its attached files, §13.9). */
  mediaPrompt?: string
  /** §17 an auto seat's pair on trial: cancel this runner call when its trace shows no model call or progress by then, or the proxy says every model failed (autoseat.ts). */
  autoStartMs?: number
  /** §17 an auto seat's pair on trial: whether another pair can still be started in time (a pair is left and AUTO_MIN_LEFT_MS of the step would remain); read by the watch that leaves a pair whose model keeps failing. */
  autoCanMove?: () => boolean
  /** §17 a carried free seat: the catalog entry its harness runs, and the key when that is not OpenRouter's (bloomwinnow's own, for a free tier). */
  carry?: { entry: string; provider?: ProviderDef; key?: string }
  /** Called with the parts about to be replaced, before the retry is sent (grade marks those cells partial). */
  onStripped?: (parts: Array<{ eventId: string; id: string; label: string }>) => void
}

/** Thrown by checkpoints once the run is cancelled or out of time. */
class Stopped extends Error {}

/** Seams for local drivers and tests: where artifacts are stored, and a catalog to read instead of system/catalog. */
export interface RunOptions {
  blobs?: Blobs
  catalog?: ModelEntry[]
  /** §14.4: which leg this is (1: the first; later legs replay recorded calls). */
  leg?: number
  anonymous?: boolean
  /** §14.7c tests only: ACTING_EVERY_STEP as this test wants it (never set by the deployed triggers). */
  everyStep?: boolean
  /** §15.19 tests only: PLACEMENT as this test wants it (never set by the deployed triggers). */
  placement?: boolean
  /** §15.19 tests only: PLACEMENT_SURFACES as this test wants it (never set by the deployed triggers). */
  placementSurfaces?: ReadonlySet<'program' | 'web'>
}

/** The turn's error when an openrouter@api seat's owner key was removed after runTurn took it. */
export const OWN_KEY_GONE = 'your OpenRouter key is no longer stored; add it again and resend'

export class Run {
  private db = getFirestore()
  private seq = 0
  private ctrl = new AbortController()
  /** §17 aborted when an approved site's visitor need not wait for the graders still at work (enoughGrades). */
  private gradesIn = new AbortController()
  /** The same for the seats still answering (enoughAnswers). */
  private answersIn = new AbortController()
  private unsub: (() => void) | undefined
  private deadline: NodeJS.Timeout | undefined
  private inflight = new Set<Promise<unknown>>()
  private started = Date.now()
  stopReason: string | undefined

  private turn!: Turn
  private key!: string
  private keyOwner!: KeyOwner
  private hermesKey = ''
  private runnerKey = ''
  /** Keys for agent-api seats by root: the user's for their kind, ours for antigravity@free. */
  private agentKeys: Record<string, string> = {}
  /** The turn owner's own keys for runner seats on a provider route, by kind (§12.1). */
  private runnerUserKeys: Record<string, { key?: string; message?: string }> = {}
  /** Direct chat seats' keys by root: the turn owner's own default key (§12.1). */
  private providerKeys: Record<string, string> = {}
  private history: HistoryTurn[] = []

  // §13 outputs
  private uid = ''
  private anonymous = false
  private blobs: Blobs
  private readGrants: ReadGrants
  private cache = new ArtifactCache()
  /** eventId → its artifacts: this run's events and the history's. */
  private registry = new Map<string, Artifact[]>()
  /** The turn's prompt with its attached files (§13.9), as the prompt builders take it. */
  private promptIn: PromptIn = ''
  private resolver: ArtifactResolver = {
    record: (eid, id) => this.registry.get(eid)?.find((a) => a.id === id),
    bytes: async (eid, a) => {
      const hit = this.cache.get(eid, a.id)
      if (hit) return hit
      const b = await this.blobs.load(a.path)
      this.cache.put(eid, a.id, b)
      return b
    },
  }
  private videoTurn = false
  private budget(step: EventStep): number {
    return step === 'respond' && this.videoTurn ? VIDEO_RESPOND_MS : BUDGET_MS[step]
  }
  /** Grade cells not asked for (§13.3 skip rule). */
  private skipped: SkippedCell[] = []
  /** §13.9 why the turn is partial (no judge, or no writer, could see the prompt's files). */
  private partialLines: string[] = []
  /** §13.9 the one seat that could see the prompt's files when no other could: ranked without grades. */
  private soleSighted: string | undefined

  // §14.4 legs
  /** Finished logical calls recorded by earlier legs, by call key: their final event. */
  private memo = new Map<string, { id: string; ev: Event }>()
  private callKeys = new KeyCounter()
  private arrivalGate = new ArrivalGate([])
  private arrivalChain: Promise<unknown> = Promise.resolve()
  /** Set when the leg parks: waits reject with Parked, live calls are cut, nothing is marked done. */
  parking = false
  /** External waits (bridge requests) this leg holds, with how to give them up when it parks. */
  private externals = new Map<Promise<unknown>, { wait: ParkedWait; giveUp: () => void; holdUntil?: () => number | undefined }>()
  private idleTicks = 0
  /** call() executions in progress (grade tasks wrap calls and are not counted). */
  private callsRunning = 0
  private watcher: NodeJS.Timeout | undefined
  private legTimer: NodeJS.Timeout | undefined
  /** The turn passed its limit (turnMaxOf: 60 minutes, 150 with a research seat): external waits fail at once instead of parking again. */
  overtime = false
  /** Seats that answered but do not grade (§13.3 "answers only"). */
  private answersOnly: string[] = []
  private bridgeCatalogs = new Map<string, SiteCatalog>()
  /** §14.7d earlier turns of this conversation (any status): a turn with none is a first turn. */
  private earlierTurns = 0
  /** §14.7 observed rule: a turn with a Gemini picture seat: its fallbacks and substitutes skip Google-served models and sources. */
  private googleOut = false
  private bridgeAwaiting = new Map<string, { eid: string; requestId: string }>()
  /** §13.8: each generator seat's judging surrogate, by seat id. */
  private judges = new Map<string, Peer>()
  /** The turn owner's fal key for fal media seats (§13.6, §12.1 scoping). */
  private falKey: { key?: string; message?: string } = {}
  /** AA media entries (system/catalog `media`), for a fal endpoint's category. */
  private media: MediaEntry[] = []

  // chat\*@free state
  /** Keys for the free sources (OpenRouter here is always bloomwinnow's). */
  private keys: HostKeys = {}
  private catalog = new Map<string, ModelEntry>()
  private ranked: ModelEntry[] = []
  /** Seat → the model it targets now (differs from peer.model after a substitution). */
  private seatModel = new Map<string, string>()
  /** Seat → models already tried this turn. */
  private tried = new Map<string, Set<string>>()
  private substitutions = new Map<string, number>()
  /** Per (step, seat): the next cascade attempt number. */
  private attempts = new Map<string, number>()

  constructor(
    private cid: string,
    private tid: string,
    private tref: DocumentReference,
    private opts: RunOptions = {},
  ) {
    this.blobs = opts.blobs ?? storageBlobs()
    this.readGrants = new ReadGrants(this.blobs)
  }

  private stop(reason: string) {
    if (this.stopReason) return
    this.stopReason = reason
    this.ctrl.abort()
  }

  private check() {
    if (this.parking) throw new Parked()
    if (this.stopReason) throw new Stopped(this.stopReason)
  }

  /** Wait for every call still writing its event (after a stop, they end quickly). */
  async drain() {
    while (this.inflight.size) await Promise.allSettled([...this.inflight])
  }

  close() {
    this.unsub?.()
    clearTimeout(this.deadline)
    clearInterval(this.watcher)
    clearTimeout(this.legTimer)
  }

  // ------------------------------------------------------------ legs (§14.4)

  /**
   * Rebuild what earlier legs did: finished calls (memo), the seat substitutions, the arrival
   * order; close calls a dead leg left unfinished (retried, except paid generations, which are
   * closed for good, §13.6); then watch for the moment only external waits remain.
   */
  private async legSetup() {
    const leg = this.opts.leg ?? 1
    const started = (this.turn.startedAt as unknown as Timestamp | undefined)?.toMillis?.() ?? Date.now()
    this.overtime = Date.now() - started > turnMaxOf(this.turn.council)
    this.keepActedBeyond()
    if (leg > 1) {
      const evs = await this.tref.collection('events').get()
      for (const d of evs.docs) {
        const ev = d.data() as Event
        this.seq = Math.max(this.seq, ev.seq ?? 0)
        if (ev.done && ev.callKey) {
          this.memo.set(ev.callKey, { id: d.id, ev })
          continue
        }
        if (ev.status === 'awaiting' && ev.bridge && ev.callKey) {
          this.bridgeAwaiting.set(ev.callKey, { eid: d.id, requestId: ev.bridge.requestId })
          continue
        }
        const u = unfinishedOf(ev)
        if (!u) continue
        await d.ref.update({ ...u.patch, receivedAt: Timestamp.now() })
        // §13.6: a paid generation is returned as recorded (an error), never sent again.
        if (u.memo && ev.callKey) this.memo.set(ev.callKey, { id: d.id, ev: { ...ev, ...u.patch } })
      }
      // Substitutions as recorded, in order: each seat (or surrogate) on the model it last moved to.
      for (const r of this.turn.substitutions ?? []) {
        const k = (r as { surrogate?: true }).surrogate ? `${r.seat}~judge` : r.seat
        this.seatModel.set(k, r.to)
        this.substitutions.set(k, (this.substitutions.get(k) ?? 0) + 1)
        const t = this.tried.get(k) ?? new Set<string>()
        t.add(r.from)
        t.add(r.to)
        this.tried.set(k, t)
      }
      this.arrivalGate = new ArrivalGate(this.turn.arrivals ?? [])
    }
    this.watcher = setInterval(() => {
      const holding = [...this.externals.values()].some((x) => (x.holdUntil?.() ?? 0) > Date.now())
      const idle = this.externals.size > 0 && this.callsRunning <= this.externals.size && !holding
      this.idleTicks = idle ? this.idleTicks + 1 : 0
      if (this.idleTicks >= 4) this.park('only the bridge is left to wait on')
    }, 500)
    this.legTimer = setTimeout(() => {
      if (this.externals.size) this.park("the leg's time is up")
    }, LEG_MS)
  }

  /** End this leg: external waits give up (Parked), live calls are cut and called again next leg. */
  private parkedWaits: ParkedWait[] = []
  private park(why: string) {
    if (this.parking || this.stopReason) return
    logger.info('turn parks', { cid: this.cid, tid: this.tid, why, waits: this.externals.size })
    this.parkedWaits = [...this.externals.values()].map((x) => x.wait)
    this.parking = true
    this.ctrl.abort()
    for (const x of this.externals.values()) x.giveUp()
  }

  private async writeParked() {
    const now = Date.now()
    const started = (this.turn.startedAt as unknown as Timestamp | undefined)?.toMillis?.() ?? now
    const wakeAt = parkedWakeAt(now, started, this.parkedWaits, turnMaxOf(this.turn.council))
    await this.tref.update({ status: 'parked', parked: { since: Timestamp.fromMillis(now), wakeAt: Timestamp.fromMillis(wakeAt), waitingOn: this.parkedWaits } })
    // §14.10 a long run waiting for its next check: checkLongRuns writes it at `checkAt`.
    const checks = this.parkedWaits.map((w) => w.long?.checkAt).filter((t): t is number => typeof t === 'number')
    await this.db.doc(`parkedTurns/${this.tid}`).set({ cid: this.cid, tid: this.tid, wakeAt, ...(checks.length ? { checkAt: Math.min(...checks) } : {}) })
    // A wait that closed while the leg was parking would wake nobody: wake now.
    if (await this.anyClosed?.(this.parkedWaits)) await wakeTurn(this.db, this.cid, this.tid, 'a wait closed while parking')
  }

  /** Set by the bridge (C): whether any of these waits has already closed. */
  anyClosed?: (waits: ParkedWait[]) => Promise<boolean>

  /**
   * Hold an external wait (a bridge request): resolves with its outcome; rejects with Parked
   * when the leg parks (the wait carries over to the next leg, which reattaches to it).
   */
  /**
   * §15.16 a respond that found a plan used up (`unavailable`, kind `allowance`) on a seat over the
   * owner's subscriptions: each next candidate in order, by the same gate as §14.7b's one more try
   * (time left, the bridge's budget), until one answers or none is left. The key of the try on
   * candidate n is the first's with `#fb<n>`, so a later leg finds each recorded or awaiting try and
   * walks the same chain from the events alone. Each attempt is noted on the seat's `asked`, and the
   * stored council is written when the record changed.
   */
  private async fallBack(o: CallOpts, first: Called, once: (x: CallOpts) => Promise<Called>): Promise<Called> {
    if (first.placed) return first
    const seat = o.to
    const base = first.base ?? first.key
    let got: Called = first
    for (;;) {
      const ran = got.allowance
      const gone = ran ? undefined : got.lost
      const site = siteOfRoot(seat.root)
      if (site && !got.result.aborted) await this.noteSubAttempt(seat, { site, ...(got.result.ok ? { outcome: 'answered' as const } : ran ? { outcome: 'allowance' as const } : gone ? lostAttempt(gone) : { outcome: 'failed' as const }), ...(ran?.until ? { until: ran.until } : {}) })
      const moves = ran ?? gone
      const step = moves ? await this.nextFree(seat, moves.site, base) : undefined
      const key = step && base ? `${base}#fb${step.at}` : undefined
      // §15.30 nothing was sent to the Gemini app, so the day's web turns do not decide whether the ask goes on.
      const go = !!key && !this.stopReason && !this.parking && (this.memo.has(key) || this.bridgeAwaiting.has(key) || (gone?.byCode ? !this.overtime : await this.mayRetryBridge()))
      if (!go || !step || !key) return got
      const ev = this.tref.collection('events').doc(got.eid)
      const said = movedLine(step.next)
      const was = String((await ev.get().catch(() => undefined))?.get('error') ?? got.result.error ?? '')
      if (!was.endsWith(said)) await ev.update({ error: `${was}${said}` }).catch(() => {})
      logger.info(ran ? 'bridge: allowance used up; the seat moves on' : gone?.unserved ? 'bridge: no machine serves the surface; the seat moves on' : gone?.elsewhere ? 'bridge: the site is in use on another machine; the seat moves on' : gone?.byCode ? 'bridge: the Gemini app did not send it; the seat moves on' : 'bridge: node lost; the seat moves on', { cid: this.cid, tid: this.tid, seat: seat.id, from: moves!.site, to: step.next.site })
      sitOn(seat, step.next)
      got = await once({ ...o, to: seat, key, attempt: (o.attempt ?? 1) + 1 })
      if (got.placed) {
        await this.notePlaced(seat, got)
        return got
      }
    }
  }

  private async notePlaced(seat: Peer, got: Called): Promise<void> {
    const placed = got.placed!
    const lastAllowance = placed.surface ? -1 : placed.passedOver.map((p) => p.reason).lastIndexOf('allowance')
    for (const [i, p] of placed.passedOver.entries())
      await this.noteSubAttempt(seat, { site: p.site, outcome: p.reason === 'allowance' ? 'allowance' : 'passed', reason: p.reason, ...(i === lastAllowance && got.allowance?.until ? { until: got.allowance.until } : {}) })
    if (!placed.surface) return
    const c = seat.asked?.candidates?.find((x) => x.site === placed.surface)
    if (c && siteOfRoot(seat.root) !== c.site) sitOn(seat, c)
    if (!got.result.aborted) await this.noteSubAttempt(seat, { site: placed.surface, ...(got.result.ok ? { outcome: 'answered' as const } : got.allowance ? { outcome: 'allowance' as const } : got.lost ? lostAttempt(got.lost) : { outcome: 'failed' as const }), ...(got.allowance?.until ? { until: got.allowance.until } : {}) })
  }

  /**
   * §15.16 the candidate a seat moves to after `site`. §15.19 on a front-door ask (`api.ask.distinct`) and §17 on a site's turn
   * never one whose plan or vendor another seat of the turn sits on now (§9.1; closes §15.18's open item):
   * such a candidate is passed over, noted as `passed` for `group_provider`. A later leg follows its
   * recorded chain first (a try already recorded or awaiting is the one taken), so a replay never sends a
   * try the first leg did not.
   */
  private async nextFree(seat: Peer, site: string, base: string | undefined): Promise<{ at: number; next: SubCandidate } | undefined> {
    if (!this.turn.api?.ask?.distinct && !this.turn.site) return nextCandidate(seat, site)
    const all = seat.asked?.candidates ?? []
    const from = all.findIndex((c) => c.site === site)
    if (from < 0) return undefined
    const recorded = (j: number) => !!base && (this.memo.has(`${base}#fb${j}`) || this.bridgeAwaiting.has(`${base}#fb${j}`))
    for (let j = from + 1; j < all.length; j++) if (recorded(j)) return { at: j, next: all[j]! }
    const others = this.turn.council.peers.filter((p) => p !== seat && p.id !== seat.id)
    const sitting = others.map((p) => p.asked?.candidates?.find((c) => c.site === p.asked?.site)).filter((c): c is SubCandidate => !!c)
    const subs = new Set(sitting.map((c) => c.sub))
    const vendors = new Set(sitting.map((c) => c.vendor).filter((v): v is string => typeof v === 'string'))
    for (let j = from + 1; j < all.length; j++) {
      const c = all[j]!
      if (!subs.has(c.sub) && !(typeof c.vendor === 'string' && vendors.has(c.vendor))) return { at: j, next: c }
      await this.noteSubAttempt(seat, { site: c.site, outcome: 'passed', reason: 'group_provider' })
    }
    return undefined
  }

  /** §15.16 one attempt on the seat's `asked`, and the stored council written (in order) when that changed it. */
  private subWrites: Promise<unknown> = Promise.resolve()
  private async noteSubAttempt(seat: Peer, a: SubAttempt): Promise<void> {
    if (!noteAttempt(seat, a)) return
    const peers = JSON.parse(JSON.stringify(this.turn.council.peers)) as Peer[]
    this.subWrites = this.subWrites.then(() => this.tref.update({ 'council.peers': peers })).catch((e) => logger.warn('fallback record write failed', { error: (e as Error).message }))
    await this.subWrites
  }

  /**
   * §14.7b whether a bridge call may be tried once more: the turn not stopped, parking or past its
   * hour, and the day's budget (when the heartbeat states one) with a seat turn left.
   */
  private async mayRetryBridge(): Promise<boolean> {
    if (this.stopReason || this.parking || this.overtime || onceOnly(this.turn)) return false
    const started = (this.turn.startedAt as unknown as Timestamp | undefined)?.toMillis?.() ?? Date.now()
    if (Date.now() - started > turnMaxOf(this.turn.council)) return false
    const b = (await readHeartbeat(dbReader(this.db), this.uid).catch(() => undefined))?.budget as { used?: unknown; limit?: unknown } | undefined
    return !(b && typeof b.used === 'number' && typeof b.limit === 'number' && b.limit - b.used <= 0)
  }

  /** A turn that ended in error: its open bridge requests are cancelled and its waiting bridge events closed. */
  async endBridgeWaits(why: string) {
    if (!this.uid || !this.turn?.council.peers.some((p) => siteOfRoot(p.root))) return
    await cancelTurnRequests(this.db, this.uid, this.tid)
    await endAwaitingBridgeEvents(this.tref, why)
  }

  /**
   * §14.7b wait until `notBefore` before a one-more request: an external wait the leg holds for
   * (it does not park while holding) and that parks with the leg when the leg must end; the
   * parked turn is woken at `notBefore` (writeParked) and its next leg waits out the rest.
   */
  private async retryDelay(o: CallOpts, eventId: string, notBefore: number): Promise<void> {
    const left = notBefore - Date.now()
    if (left <= 0 || this.stopReason) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let onAbort: (() => void) | undefined
    const done = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, left)
      onAbort = () => resolve()
      this.ctrl.signal.addEventListener('abort', onAbort)
    })
    const stop = () => {
      if (timer) clearTimeout(timer)
      if (onAbort) this.ctrl.signal.removeEventListener('abort', onAbort)
    }
    try {
      await this.awaitExternal({ kind: 'bridge', peerId: o.to.id, step: o.step, eventId, requestId: '', ...(siteOfRoot(o.to.root) ? { site: siteOfRoot(o.to.root)! } : {}), notBefore }, done, stop, () => notBefore)
    } finally {
      stop()
    }
  }

  async awaitExternal<T>(wait: ParkedWait, outcome: Promise<T>, stopWatching: () => void, holdUntil?: () => number | undefined): Promise<T> {
    let giveUp!: () => void
    const parked = new Promise<never>((_, reject) => {
      giveUp = () => {
        stopWatching()
        reject(new Parked())
      }
    })
    const p = Promise.race([outcome, parked])
    this.externals.set(p, { wait, giveUp, ...(holdUntil ? { holdUntil } : {}) })
    try {
      return await p
    } finally {
      this.externals.delete(p)
    }
  }

  private track<T>(p: Promise<T>): Promise<T> {
    this.inflight.add(p)
    void p.finally(() => this.inflight.delete(p)).catch(() => {})
    return p
  }

  /**
   * One leg (§14.4): the pipeline from the start, with every call a recorded leg finished
   * returned as recorded. It ends with the turn finished, or parked when only external waits
   * (the bridge) remain or the leg's time is up while one is outstanding.
   */
  async go() {
    try {
      await this.goInner()
      await this.db.doc(`parkedTurns/${this.tid}`).delete().catch(() => {})
    } catch (e) {
      if (!(e instanceof Parked) && !this.parking) throw e
      await this.drain()
      await this.writeParked()
    }
  }

  private async goInner() {
    const snap = await this.tref.get()
    this.turn = snap.data() as Turn
    const conv = await this.db.doc(`conversations/${this.cid}`).get()
    const uid = conv.get('uid') as string
    this.uid = uid
    // Anonymous accounts get the smaller artifact limits (§13.1); unknown counts as anonymous.
    this.anonymous =
      this.opts.anonymous ??
      (await getAuth()
        .getUser(uid)
        .then((u) => u.providerData.length === 0)
        .catch(() => true))
    const own = await userKey(uid)
    this.key = own ?? ''
    this.keyOwner = own ? 'user' : 'bloomwinnow'
    const c = this.turn.council
    for (const p of c.peers) if (fallsBack(p)) sitOn(p, p.asked!.candidates![0]!)
    // §13.8: surrogates are graders on their own roots: their keys, cascade and catalog load with the seats'.
    for (const p of c.peers) {
      const s = surrogateOf(p)
      if (s) this.judges.set(p.id, s)
    }
    const all = [...c.peers, ...(c.secretary.model ? [c.secretary] : []), ...this.judges.values()]
    if (!own && all.some((p) => viaOf(p) === 'openrouter')) throw new Error(OWN_KEY_GONE)
    if (all.some((p) => viaOf(p) === 'hermes')) {
      this.hermesKey = HERMES_API_KEY.value()
      if (!this.hermesKey) throw new Error('no Hermes key is configured')
    }
    if (all.some((p) => viaOf(p) === 'runner' || p.carry)) {
      this.runnerKey = RUNNER_API_KEY.value()
      if (!this.runnerKey) throw new Error('no runner key is configured')
    }
    for (const p of all) if (viaOf(p) === 'provider' && !(p.root! in this.providerKeys)) this.providerKeys[p.root!] = (await providerKey(readSecrets, { uid, anonymous: false }, p.root!)).key
    if (all.some((p) => viaOf(p) === 'agent')) {
      const mine = (await this.db.doc(`users/${uid}/private/secrets`).get()).data() ?? {}
      for (const p of all) {
        const def = AGENT_ROOTS[p.root ?? '']
        if (!def || p.root! in this.agentKeys) continue
        // OAuth kinds hold token JSON: refreshed here when near expiry, and the new tokens kept.
        const k = await prepareAgentKey(def.kind, def.systemKey ? GOOGLE_AI_STUDIO_KEY.value() : (defaultValue(mine[def.kind]) ?? ''))
        // Refreshed OAuth tokens replace the default key's value only, the rest of the ring kept.
        if (k.ok && k.updated) await this.db.doc(`users/${uid}/private/secrets`).set({ [def.kind]: withDefaultValue(mine[def.kind], k.updated) }, { mergeFields: [new FieldPath(def.kind)] })
        this.agentKeys[p.root!] = k.ok ? k.key : ''
      }
    }
    // Runner seats on a provider route: the turn owner's keys through keyForTurn, the one
    // resolver (§12.1). A missing key fails that seat's calls, never another payer's.
    const runnerProviders = all.map(runnerProvider).filter((p) => !!p)
    if (runnerProviders.length) {
      const anonymous = this.anonymous
      for (const prov of runnerProviders) {
        if (prov!.kind in this.runnerUserKeys) continue
        const k = await keyForTurn(readSecrets, { uid, anonymous }, prov!.kind, keyLabel(prov!))
        this.runnerUserKeys[prov!.kind] = k.ok ? { key: k.key } : { message: k.message }
      }
    }
    // The key may have been removed since runTurn checked: re-check before spending ours.
    await requireFree(onOurKeys(all, !!own).map((p) => p.model!))
    if (all.some((p) => viaOf(p) === 'cascade')) await this.loadCascade()
    // Perception (§13.3) reads each seat's model `in`/`out` from the catalog.
    else await this.loadCatalog()
    if (all.some((p) => viaOf(p) === 'media')) {
      try {
        this.media = ((await this.db.doc('system/catalog').get()).get('media') as MediaEntry[] | undefined) ?? []
      } catch {
        this.media = []
      }
      const k = await keyForTurn(readSecrets, { uid, anonymous: this.anonymous }, 'fal', FAL_LABEL)
      this.falKey = k.ok ? { key: k.key } : { message: k.message }
    }
    this.videoTurn = all.some((p) => this.mediaOf(p)?.wire === 'video')
    // §15.16 every candidate's surface too: a seat may move there mid-turn.
    const candidateSites = c.peers.flatMap((p) => (p.asked?.candidates ?? []).map((x) => x.site))
    for (const site of new Set([...all.map((p) => siteOfRoot(p.root)).filter((x): x is string => !!x), ...candidateSites]))
      this.bridgeCatalogs.set(site, asCatalog(await readCatalog(dbReader(this.db), uid, site), site) ?? { site, modes: [] })
    this.googleOut = geminiPictureTurn(this.turn.council.peers, (s) => this.bridgeCatalogs.get(s))
    this.anyClosed = async (waits) => {
      for (const w of waits) {
        // §14.10 a long run's wait has no request until its check is written (checkLongRuns).
        if (w.long) continue
        // §14.7b a delay is "closed" once it is due; it has no request.
        if (typeof w.notBefore === 'number') {
          if (w.notBefore <= Date.now()) return true
          continue
        }
        if (TERMINAL.has(String((await requestsOf(this.db, uid).doc(w.requestId).get()).get('status')))) return true
      }
      return false
    }

    this.deadline = setTimeout(() => this.stop('timed out before finishing'), DEADLINE_MS)
    this.unsub = this.tref.onSnapshot((s) => {
      if (s.get('cancelRequested') === true) this.stop('cancelled')
    })

    await this.legSetup()

    // §13.9: the first act of a leg: store each attached file not yet stored, one at a time,
    // recording each as it lands (a later leg skips those with an artifact).
    await this.ingestAttachments()
    // §13.9: a prompt's attached files resolve under `prompt-<tid>`, like an event's artifacts.
    const withFiles = (t: Turn, tid: string): PromptIn => {
      const files = (t.attachments ?? []).map((a) => a.artifact).filter((a): a is Artifact => !!a)
      if (!files.length) return t.prompt
      this.registry.set(promptRefOf(tid), files)
      return { text: t.prompt, eventId: promptRefOf(tid), artifacts: files }
    }
    this.promptIn = withFiles(this.turn, this.tid)
    const prior = await this.tref.parent.where('seq', '<', this.turn.seq).orderBy('seq').get()
    // §14.7d a first turn has no earlier turn at all (done or not).
    this.earlierTurns = prior.size
    for (const d of prior.docs) {
      const t = d.data() as Turn
      if (t.status !== 'done') continue
      // §13.4: the synthesis whole, or the standing rank-1 output.
      if (t.synthesis && (t.synthesis.text || t.synthesis.artifacts?.length)) {
        const h: HistoryTurn = { prompt: withFiles(t, d.id), answer: t.synthesis.text, eventId: t.synthesis.eventId }
        if (t.synthesis.artifacts?.length) {
          h.artifacts = t.synthesis.artifacts
          this.registry.set(t.synthesis.eventId, t.synthesis.artifacts)
        }
        this.history.push(h)
      } else if (t.stands || (t.ranking?.length === 1 && !t.unjudged)) {
        // §13.4: the standing output; a single-answer turn's one answer stands the same way (§9.3).
        const ev = t.stands
          ? ((await d.ref.collection('events').doc(t.stands.eventId).get()).data() as Event | undefined)
          : await this.onlyAnswer(d.ref, t.ranking![0]!.peerId)
        if (!ev) continue
        const eid = t.stands?.eventId ?? (ev as Event & { id?: string }).id!
        const h: HistoryTurn = { prompt: withFiles(t, d.id), answer: finalAnswer(ev.response.text), eventId: eid }
        if (ev.response.artifacts?.length) {
          h.artifacts = ev.response.artifacts
          this.registry.set(eid, ev.response.artifacts)
        }
        this.history.push(h)
      }
    }

    const arrived = await this.respondAndGrade()
    this.check()
    if (arrived.mode === 'unjudged') {
      // §13.3 enough judges: every output stays shown; nothing is ranked on one seat's opinion.
      await this.tref.update({ unjudged: arrived.line, ...this.skippedPatch(), status: 'done', finishedAt: Timestamp.now() })
      return
    }
    if (arrived.mode === 'single') {
      // One gradable answer: nothing to compare, so no grades and no synthesis (§9.3).
      const only: Ranking = { peerId: arrived.only.peer.id, model: arrived.only.model, rank: 1, grades: {} }
      await this.tref.update({ ranking: [only], status: 'done', finishedAt: Timestamp.now() })
      return
    }
    const ranking = this.rank(arrived.list, arrived.parsed)
    await this.tref.update({ ranking, ...this.skippedPatch(), status: 'synthesizing' })
    this.check()
    await this.synthesize(arrived.list, ranking)
  }

  // ------------------------------------------------------------ calls

  /** OpenRouter's web plugin when grounding is on (brave/exa run as auto until built). Hermes always has its own tools. */
  private thinkingFor(o: CallOpts, route?: Route): { reasoning?: { effort: string }; extra?: ProviderReasoning; dropSampling?: boolean; maxTokens?: number; record?: ThinkingRecord } {
    const n = this.turn.council.thinking
    if (!n && route && this.turn.site && this.anonymous && (o.step === 'grade' || o.step === 'synthesize') && thinkingStep(o)) return quickThinking(route.host, findEntry(this.catalog, route.model) ?? findEntry(this.catalog, route.entry))
    if (!n || !thinkingStep(o)) return {}
    if (route && route.host !== 'openrouter.com') return { record: { asked: n, why: hostWhy(route.host) } }
    if (!route && viaOf(o.to) === 'provider') {
      const p = providerOfRoot(o.to.root)
      // Our catalog's row for the model, by OpenRouter's id (`<vendor>/<model>`), else by its own id.
      const row = p ? (findEntry(this.catalog, `${p.vendor ?? p.id}/${o.to.model}`) ?? findEntry(this.catalog, o.to.model!)) : undefined
      const base = o.params.max_tokens
      return providerThinking(p?.id ?? '', n, { model: o.to.model!, ...(row ? { row } : {}), ...(typeof base === 'number' ? { base } : {}), ...(REPLY_FLOOR[o.step] !== undefined ? { floor: REPLY_FLOOR[o.step] } : {}) })
    }
    if (!route && viaOf(o.to) !== 'openrouter') return { record: { asked: n, why: OTHER_SEAT_WHY } }
    const row = findEntry(this.catalog, route ? route.model : o.to.model!) ?? (route ? findEntry(this.catalog, route.entry) : undefined)
    const t = openRouterThinking(n, row)
    // Reasoning spends the reply's output limit: a call with one (grade, synthesize) is fitted.
    const base = o.params.max_tokens
    const floor = REPLY_FLOOR[o.step]
    if (!t.reasoning || typeof base !== 'number' || floor === undefined) return t
    const fit = fitEffort({ effort: t.reasoning.effort, efforts: row?.efforts ?? [t.reasoning.effort], base, floor, ...(row?.maxOut ? { maxOut: row.maxOut } : {}) })
    const record: ThinkingRecord = { asked: n, ...(fit.effort ? { sent: fit.effort } : {}), ...(fit.lowered ? { why: loweredWhy(t.reasoning.effort) } : {}) }
    return { ...(fit.effort ? { reasoning: { effort: fit.effort } } : {}), ...(fit.effort && fit.maxTokens !== base ? { maxTokens: fit.maxTokens } : {}), record }
  }

  /** §16 B4: one spend row per call made with a sealed key (paidkey.ts recordSpend); the result passes through. */
  private async spend<R extends ChatResult>(paid: PaidKey | undefined, o: { to: Peer; step: string }, eref: DocumentReference, n: number, r: R): Promise<R> {
    await recordSpend(this.db, this.uid, paid, { id: `${eref.id}-${n}`, model: o.to.model!, step: o.step, requestId: eref.path, result: r })
    return r
  }

  /** §14.7f a call that carries `reasoning` and is refused for it (reasoningRejected) goes once more as it would have gone without it (`without`). */
  private async withoutReasoningOnce(carries: boolean, send: (params: ChatParams) => Promise<ChatResult>, params: ChatParams, without: ChatParams, dropped: () => void): Promise<ChatResult> {
    const first = await send(params)
    if (!carries || !reasoningRejected(first)) return first
    dropped()
    logger.info('reasoning refused; sent again without it', { cid: this.cid, tid: this.tid })
    return send(without)
  }

  private grounding(peer: Peer): Pick<ChatParams, 'plugins'> {
    return (this.turn.council.grounding ?? 'off') !== 'off' && viaOf(peer) === 'openrouter' ? { plugins: [{ id: 'web' }] } : {}
  }

  // ------------------------------------------------------------ chat\*@free cascade (§10.3)

  /** The model a seat targets now. */
  private modelOf(p: Peer): string {
    return this.seatModel.get(keyOf(p)) ?? p.model!
  }

  private async loadCatalog() {
    try {
      const list = this.opts.catalog ?? ((await this.db.doc('system/catalog').get()).get('models') as ModelEntry[] | undefined) ?? []
      for (const m of list) this.catalog.set(m.id, m)
    } catch (e) {
      logger.warn('catalog read failed; every seat perceives text only', { error: (e as Error).message })
    }
  }

  /** §15.15 an earlier leg's acted-beyond lines stay in `partial`, which this leg may write whole. */
  private keepActedBeyond() {
    for (const b of this.turn.api?.actedBeyond ?? []) {
      const line = actedBeyondLine(b.peerId, b.kinds)
      if (!this.partialLines.includes(line)) this.partialLines.push(line)
    }
  }

  /**
   * §15.15 an API acting turn's answer (its request carried `acting: true`) whose page showed acting
   * kinds on (`by.tools`) that the key did not allow: recorded loud on Turn.api.actedBeyond, which
   * the run view returns, and as a partial line. Both by arrayUnion, so legs and seats never overwrite each other.
   */
  private async noteActedBeyond(peerId: string, by: unknown) {
    if (!this.turn.api?.acting) return
    const kinds = actedBeyond((by as { tools?: unknown } | undefined)?.tools, this.turn.api.actingKinds ?? [])
    if (!kinds.length) return
    const line = actedBeyondLine(peerId, kinds)
    if (!this.partialLines.includes(line)) this.partialLines.push(line)
    await this.tref
      .update({ 'api.actedBeyond': FieldValue.arrayUnion({ peerId, kinds }), partial: FieldValue.arrayUnion(line) })
      .catch((e) => logger.error('actedBeyond write failed', { peerId, kinds, error: (e as Error).message }))
  }

  private skippedPatch(): Record<string, unknown> {
    return { ...(this.skipped.length ? { skipped: this.skipped } : {}), ...(this.answersOnly.length ? { answersOnly: this.answersOnly } : {}), ...(this.partialLines.length ? { partial: this.partialLines } : {}) }
  }

  // ------------------------------------------------------------ perception (§13.3)

  /** The catalog entry of the model a seat targets now (a provider seat's by vendor/model). */
  private entryOf(p: Peer): ModelEntry | undefined {
    const id = this.modelOf(p)
    const hit = findEntry(this.catalog, id)
    if (hit) return hit
    const prov = viaOf(p) === 'provider' ? providerOfRoot(p.root) : undefined
    return prov?.vendor ? findEntry(this.catalog, `${prov.vendor}/${id}`) : undefined
  }

  /** §14.9 what a bridge seat may be sent on this step (undefined: it reads text only). A judge carries none. */
  private bridgeTakesOf(p: Peer, step: EventStep) {
    const site = siteOfRoot(p.root)
    if (!site || SURROGATES.has(p)) return undefined
    const cat = this.bridgeCatalogs.get(site)
    const r = resolveSeat(p, cat)
    // §14.7c the call's model and effort, so the chat it will really run in (a temporary chat whose picker does not offer them: an ordinary one) is the one asked.
    const named = step === 'respond' ? undefined : this.namedOf(p, cat, step)
    return bridgeTakes(cat, r.ok ? r.mode : (p.route ?? ''), step, p, { everyStep: this.opts.everyStep, ...(named ? { named } : {}) })
  }

  /** §14.7c the model and effort a bridge seat's grade or synthesize names (callNamed), by the effort rule the call itself uses. */
  private namedOf(p: Peer, cat: SiteCatalog | undefined, step: EventStep) {
    const ef = effortFor(p, cat, { thinking: this.turn.council.thinking, ...(pinsFor(step, false) ? { pinned: { value: this.pinned.get(p.id) } } : {}) })
    return callNamed(p, cat, ef.ok ? ef.effort : undefined)
  }

  /**
   * §14.9 step 2: what a bridge seat takes on grade or synthesize after the prompt's pictures,
   * which come first in its input and use the count first. Undefined when it takes none on that
   * step, or the prompt's pictures do not all fit (it then reads text only, as before).
   */
  private stepTake(p: Peer, step: EventStep) {
    const t = this.bridgeTakesOf(p, step)
    if (!t || step === 'respond') return t
    const prompt = this.promptFiles().map(([, a]) => a)
    if (seenWhole([prompt], t)[0]) return undefined
    const used = prompt.filter((a) => !a.lost && !a.invalid && a.kind !== 'text' && (a.kind !== 'binary' || t.kinds.includes('binary'))).length
    return { ...t, count: t.count - used, promptUsed: used }
  }

  /**
   * §13.3/§14.9 sight per artifact: for each list (outputs, in the order the seat's input holds
   * them), undefined when the seat is sent it whole on this step, else why not and the kind. A
   * bridge seat's count is used across the lists in order (`together`: one input holds them
   * all), after the prompt's pictures; every other seat reads by kind and size, as before.
   */
  private seenLists(p: Peer, step: EventStep, lists: Array<Artifact[] | undefined>, together = true): Array<{ reason: string; kind: ArtifactKind } | undefined> {
    const t = this.bridgeTakesOf(p, step) ? this.stepTake(p, step) : undefined
    if (t) return together ? seenWhole(lists, t) : lists.map((l) => seenWhole([l], t)[0])
    const sees = this.perceiveOf(p, step)
    return lists.map((l) => {
      const reason = skipReason(l, sees)
      return reason ? { reason, kind: unperceived(l, sees) ?? 'image' } : undefined
    })
  }

  /** Each seat's respond event this turn (§14.9: a grader's own answer takes no place). */
  private answerOf = new Map<string, string>()
  private pinned = new Map<string, string>()
  private notePinned(seatId: string, step: EventStep, by: unknown) {
    const v = ranAt(by)
    if (step === 'respond' && v && !this.pinned.has(seatId)) this.pinned.set(seatId, v)
    // §15.18 a harness-default seat: the model its answer read back (`by.model`), when the program names one.
    const m = ranModel(by)
    if (step === 'respond' && m) this.ranModels.set(seatId, m)
  }
  /**
   * §15.18 the model a harness-default seat's answer read back (`by.model`; null on codex), live and
   * replayed as `pinned` is. Shown as the answer's model (ranking, synthesis, the run view) in place
   * of "default"; the synthesizer is still chosen by the grades alone, ties by seat order.
   */
  private ranModels = new Map<string, string>()
  /** The model to show for a seat's work: a harness-default seat's read-back model when there is one, else the seat's. */
  private shownModel(p: Peer): string {
    return (isHarnessDefault(p.model) ? this.ranModels.get(p.id) : undefined) ?? this.modelOf(p)
  }

  /** §14.9 an earlier turn's file (its synthesis or standing output, its prompt's) is never sent as a file. */
  private historyRefs(): Set<string> {
    const refs = new Set<string>()
    for (const h of this.history) {
      if (h.eventId) refs.add(h.eventId)
      if (typeof h.prompt === 'object' && h.prompt.eventId) refs.add(h.prompt.eventId)
    }
    return refs
  }

  /** The artifact kinds this seat's wire carries natively. */
  private carries(p: Peer, e: ModelEntry | undefined): ArtifactKind[] {
    const via = viaOf(p)
    if (via === 'openrouter') return [...CHAT_CARRIES]
    if (via === 'provider') return ['image']
    if (via === 'cascade') {
      const hosts = (e?.sources ?? []).filter((s) => s.free).map((s) => s.host)
      return [
        ...(hosts.some((h) => IMAGE_HOSTS.has(h)) ? (['image'] as const) : []),
        ...(hosts.some((h) => FILE_HOSTS.has(h)) ? (['pdf'] as const) : []),
        ...(hosts.some((h) => AUDIO_HOSTS.has(h)) ? (['audio'] as const) : []),
        ...(hosts.some((h) => VIDEO_HOSTS.has(h)) ? (['video'] as const) : []),
      ]
    }
    if (via === 'runner') return ['image']
    return [] // Hermes, agent-api: text artifacts only (§13.3)
  }

  /**
   * What this seat perceives now: its model's inputs its wire carries, plus text. A bridge seat
   * on a step whose chat its mode's upload takes (§14.9 step 1: respond, images): that kind too.
   */
  private perceiveOf(p: Peer, step?: EventStep): Perceive {
    // §14.9: a bridge seat perceives images on a step its mode's upload takes (on grade and
    // synthesize only when the prompt's own pictures fit first: else it reads text, as before).
    const takes = step === 'respond' ? this.bridgeTakesOf(p, step) : step ? this.stepTake(p, step) : undefined
    if (takes) return bridgePerceive(takes.kinds)
    const e = this.entryOf(p)
    return perceive(e?.in, this.carries(p, e))
  }

  /**
   * The seat's grader (§13.8): the seat itself when its model judges, else a media seat's
   * surrogate when it has one, else none ("answers only"). A bridge seat grades itself (§14.7c).
   */
  private graderOf(p: Peer): Peer | undefined {
    if (this.canGrade(p)) return p
    return this.mediaOf(p) ? this.judges.get(p.id) : undefined
  }

  /** §13.9 the prompt's files that count for the sight rule (this turn's only, never history's). */
  private promptFiles(): Array<[number, Artifact]> {
    return sightFiles(this.turn.attachments)
  }

  /** §13.3 the prompt's PDFs this seat sees only as their first pages, as "attachment N (pdf, pages 1–8 of 12)". */
  private promptPagesCut(p: Peer): string[] {
    const sees = this.perceiveOf(p)
    if (!sees.has('pdf-pages')) return []
    return this.promptFiles()
      .filter(([, a]) => a.kind === 'pdf' && pagesOf(a).cut)
      .map(([n, a]) => `attachment ${n} (pdf, pages 1–${pagesOf(a).send} of ${pagesOf(a).total})`)
  }

  /** The prompt's files this seat cannot perceive, as "attachment N (kind)" (empty: it sees them all). */
  private unseenFiles(p: Peer, step?: EventStep): string[] {
    return unseenOf(this.promptFiles(), this.perceiveOf(p, step))
  }

  /** The seat's own facts gradesBy and writesBy decide on. */
  private seatFacts(p: Peer) {
    const out = this.entryOf(p)?.out
    return { media: !!this.mediaOf(p), text: !out || out.includes('text'), judge: this.judges.has(p.id) }
  }

  /** Takes a grading prompt itself (§14.7c: a bridge seat always, its grade in an ordinary chat where its mode has no temporary one). */
  private canGrade(p: Peer): boolean {
    return gradesBy(this.seatFacts(p)) === 'self' && this.takesStepOf(p, 'grade')
  }

  /** §14.7c a bridge seat's mode takes this step (its catalog `steps`, as this leg read it); any other seat takes all. */
  private takesStepOf(p: Peer, step: string): boolean {
    const site = siteOfRoot(p.root)
    return !site || takesStep(this.bridgeCatalogs.get(site), p.route ?? '', step)
  }

  /**
   * Takes a synthesis instruction itself. Media seats generate; they never grade or write (§13.3
   * "answers only"; their surrogate writes by a brief, §13.8). §14.7c: a seat on a mode with no
   * temporary chat writes its own synthesis (synthesize runs in an ordinary chat).
   */
  private canWrite(p: Peer): boolean {
    return writesBy(this.seatFacts(p)) === 'self' && this.takesStepOf(p, 'synthesize')
  }

  /**
   * A media seat (§13.6): fal@api, an OpenRouter media-only model on openrouter@api (the user's
   * key), or an OpenRouter ":free" media model on `free` (bloomwinnow's key, $0). Undefined for
   * chat seats.
   */
  private mediaOf(p: Peer): { provider: 'openrouter' | 'fal'; wire: MediaWire; payer: KeyOwner; gen?: MediaGen } | undefined {
    const via = viaOf(p)
    if (via === 'media') return { provider: 'fal', wire: this.falWire(this.modelOf(p)), payer: 'user' }
    const e = findEntry(this.catalog, this.modelOf(p))
    if (!e?.gen) return undefined
    if (via === 'openrouter') return { provider: 'openrouter', wire: e.gen.wire, payer: this.keyOwner, gen: e.gen }
    if (via === 'cascade' && e.free && e.id.endsWith(':free')) return { provider: 'openrouter', wire: e.gen.wire, payer: 'bloomwinnow', gen: e.gen }
    return undefined
  }

  /** A fal endpoint's wire: its AA media entry's category, else read from the endpoint id. */
  private falWire(endpoint: string): MediaWire {
    const hit = this.media.find((m) => m.routes.some((r) => r.root === 'fal@api' && r.model === endpoint))
    if (hit?.wire) return hit.wire
    if (/video/i.test(endpoint)) return 'video'
    if (/tts|speech|voice/i.test(endpoint)) return 'speech'
    if (/music|audio|song/i.test(endpoint)) return 'music'
    return 'image'
  }

  /** §13.2: ask for generated media when the model's `out` lists it, on the chat wires only. */
  private mediaParams(p: Peer): Pick<ChatParams, 'modalities' | 'audio'> {
    if (this.mediaOf(p)) return {}
    const v = viaOf(p)
    if (v !== 'openrouter' && v !== 'provider' && v !== 'cascade') return {}
    const out = this.entryOf(p)?.out ?? []
    const wants = ['image', 'audio'].filter((m) => out.includes(m))
    if (!wants.length) return {}
    return { modalities: ['text', ...wants], ...(wants.includes('audio') ? { audio: { voice: 'alloy', format: 'wav' } } : {}) }
  }

  private async loadCascade() {
    this.keys = hostKeys(secretValue(OPENROUTER_KEY))
    for (const h of Object.keys(HOSTS)) if (!hostAvailable(h, this.keys)) warnUnavailable(h)
    const list = this.opts.catalog ?? ((await this.db.doc('system/catalog').get()).get('models') as ModelEntry[] | undefined) ?? []
    for (const m of list) this.catalog.set(m.id, m)
    this.ranked = chatRanking(list)
    // Cooldowns: the last two hours of events, each cooling its (host, model) from the time
    // of the failure (cooldownAfter: a per-minute 429 only until its window resets). The
    // catalog's lastRateLimitedAt (no kind recorded) covers only what the events do not: all
    // of it when the query fails, the time before its oldest event when it hit the limit.
    const since = Date.now() - COOLDOWN_MS
    let coveredFrom = Infinity
    try {
      const recent = await this.db
        .collectionGroup('events')
        .where('sentAt', '>=', Timestamp.fromMillis(since))
        .orderBy('sentAt', 'desc')
        .limit(LOOKBACK_EVENTS)
        .select('status', 'error', 'step', 'to.host', 'to.model', 'sentAt', 'receivedAt')
        .get()
      const oldest = (recent.docs.at(-1)?.get('sentAt') as Timestamp | undefined)?.toMillis()
      coveredFrom = recent.size < LOOKBACK_EVENTS || oldest === undefined ? since : oldest
      for (const d of recent.docs) {
        const host = hostKey(d.get('to.host') as string | undefined)
        const at = (d.get('sentAt') as Timestamp | undefined)?.toMillis() ?? Date.now()
        const err = d.get('error')
        if (d.get('status') !== 'error' || typeof err !== 'string') continue
        const took = ((d.get('receivedAt') as Timestamp | undefined)?.toMillis() ?? at) - at
        const ms = cooldownAfter(host, troubleOf(err) ?? slowFailure(err, took, FIRST_BYTE_MS[d.get('step') as EventStep]), err)
        if (!ms) continue
        PACER.coolUntil(host, String(d.get('to.model')), at + ms)
      }
    } catch (e) {
      logger.warn('cooldown query failed; cascade runs on the catalog record only', { error: (e as Error).message })
    }
    for (const m of list)
      for (const src of m.sources ?? []) {
        const last = m.live?.sources?.[src.host]?.lastRateLimitedAt
        if (last && Date.parse(last) < coveredFrom) PACER.coolUntil(src.host, src.id, Date.parse(last) + cooldownFor(src.host))
      }
  }

  private planOpts(fits?: PlanOptions['fits'], noGoogle = false): PlanOptions {
    // §14.7 observed rule: a fallback or substitute in a Gemini picture turn has no Google-served source.
    const keep = withoutGoogle<Source>(noGoogle, fits)
    return {
      ...(keep ? { fits: keep } : {}),
      ...(this.turn.region ? { region: this.turn.region } : {}),
      available: (h) => hostAvailable(h, this.keys),
      // Spacing (OVH) is left in the plan: `PACER.ready` decides per attempt to skip or wait.
      cooled: (h, id) => PACER.hardCooled(h, id),
    }
  }

  private nextAttempt(step: EventStep, seat: string): number {
    const k = `${step}|${seat}`
    const n = (this.attempts.get(k) ?? 0) + 1
    this.attempts.set(k, n)
    return n
  }

  /** Move a seat to the next-ranked model with a usable source (the secretary: its own fallback order first). False when none is left. */
  /**
   * `failed`: the model the caller's call ran on. Calls for one seat run at once (the secretary's
   * gates, a grader's batches); when another call has already moved the seat off that model,
   * its substitution wins and this call follows it (true: call again on the seat's model now),
   * so the record's `from` and the seat's model always agree and no model is passed over untried.
   */
  private async substitute(seat: Peer, reason: string, fits?: PlanOptions['fits'], needs?: ReadonlySet<ArtifactKind>, failed?: string): Promise<boolean> {
    if (this.stopReason || this.parking) return false
    // §15.9 a raw turn's named model answers or the turn fails: never another model (a seat the server picked may move).
    if (!mayMove(this.turn, seat)) return false
    const entryId = (id: string) => findEntry(this.catalog, id)?.id ?? id
    if (failed !== undefined && entryId(this.modelOf(seat)) !== entryId(failed)) {
      logger.info('substitution: another call already moved this seat; following it', { cid: this.cid, tid: this.tid, seat: keyOf(seat), failed, now: this.modelOf(seat) })
      return true
    }
    const n = this.substitutions.get(keyOf(seat)) ?? 0
    if (n >= MAX_SUBSTITUTIONS) return false
    const from = entryId(this.modelOf(seat))
    const tried = this.tried.get(keyOf(seat)) ?? new Set([entryId(seat.model!)])
    tried.add(from)
    this.tried.set(keyOf(seat), tried)
    const c = this.turn.council
    const seated = new Set([...c.peers, ...(c.secretary.model ? [c.secretary] : [])].map((p) => entryId(this.modelOf(p))))
    const accepts = (e: ModelEntry, inputs: Iterable<string>) => [...inputs].every((k) => (e.in ?? []).some((x) => x === k))
    // §14.7 observed rule: in a Gemini picture turn the chain skips Google-served models and sources.
    const pickWith = (also: (e: ModelEntry) => boolean, rule = this.googleOut) =>
      nextSubstitute({
        ranked: this.ranked,
        find: (id) => findEntry(this.catalog, id),
        current: from,
        tried,
        seated,
        // A substitute must also accept what this call sends (§13.3): images stay with vision models.
        usable: (e) => !(rule && googleServed(e.id)) && planAttempts(e.sources, this.planOpts(fits, rule)).length > 0 && accepts(e, [...(needs ?? [])].map((k) => (k === 'pdf' ? 'file' : k))) && also(e),
        ...(seat.role === 'secretary' && seat.fallback?.length ? { order: seat.fallback } : {}),
      })
    // Prefer a substitute that keeps the seat's image and PDF input, so the council's ability to
    // judge artifacts (§13.3) survives a 429; any usable model when none does.
    const keep = findEntry(this.catalog, seat.model!)?.in ?? []
    const pick = (keep.length ? pickWith((e) => accepts(e, keep)) : undefined) ?? pickWith(() => true)
    // The record says what the rule passed over: the pick the chain would have made without it.
    const passed = this.googleOut ? ((keep.length ? pickWith((e) => accepts(e, keep), false) : undefined) ?? pickWith(() => true, false)) : undefined
    if (passed && googleServed(passed.entry.id) && passed.entry.id !== pick?.entry.id) reason = `${reason}; skipped ${passed.entry.id}: ${GOOGLE_SKIP_WHY}`
    if (!pick) return false
    const sub = pick.entry
    this.substitutions.set(keyOf(seat), n + 1)
    this.seatModel.set(keyOf(seat), sub.id)
    tried.add(sub.id)
    const record = { seat: seat.id, from, to: sub.id, reason: reason.slice(0, 300), ...(pick.via ? { via: pick.via } : {}), ...(SURROGATES.has(seat) ? { surrogate: true as const } : {}) }
    await this.tref
      .update({ substitutions: FieldValue.arrayUnion(record) })
      .catch((e) => logger.warn('substitution write failed', { error: (e as Error).message }))
    return true
  }

  /** The catalog entry each cascade event ran on, so a refusal of it substitutes from that model. */
  private entryOfEvent = new Map<string, string>()
  private async ranOn(entry: string, p: Promise<Called>): Promise<Called> {
    const c = await p
    if (c.eid) this.entryOfEvent.set(c.eid, entry)
    return c
  }

  /** Aborts on cancel, when the step's phase budget runs out, or at `until` (for waits before a call). */
  private phaseSignal(step: EventStep, until?: number): AbortSignal {
    const left = Math.min(this.started + this.budget(step), until ?? Infinity) - Date.now()
    return AbortSignal.any([this.cancelOf(step), AbortSignal.timeout(Math.max(0, left))])
  }

  /** Aborted when enough answers, or enough grades, are in without this step's calls that are still at work (§17). */
  private enoughFor(step: EventStep): AbortSignal | undefined {
    return step === 'grade' ? this.gradesIn.signal : step === 'respond' ? this.answersIn.signal : undefined
  }

  /** What ends a call of this step early: the turn's own stop, and enough being in (`atWork`: not that; a carried seat's harness has its own limit). */
  private cancelOf(step: EventStep, atWork = false): AbortSignal {
    const enough = atWork ? undefined : this.enoughFor(step)
    return enough ? AbortSignal.any([this.ctrl.signal, enough]) : this.ctrl.signal
  }

  /** The line of a call nobody waits for any more, or undefined. */
  private tooLate(step: EventStep): string | undefined {
    return this.enoughFor(step)?.aborted ? (step === 'grade' ? GRADES_IN_LINE : ANSWERS_IN_LINE) : undefined
  }

  /**
   * One call for a chat\*@free seat: each of the target's sources in cascade order as its
   * own event, stopping at the first non-empty answer; when all fail, the seat moves to the
   * next-ranked model and the cascade starts again.
   */
  private async cascadeCall(o: CallOpts): Promise<Called> {
    const seat = o.to
    if (seat.carry && o.step === 'respond' && !SURROGATES.has(seat)) {
      const got = await this.carried(o)
      if (got && (got.result.ok || this.stopReason || this.parking || this.tooLate(o.step))) return got
    }
    let last: Called = { eid: '', result: { ok: false, text: '', error: 'no free source is available for this model now', tries: 0 } }
    // The gate never waits on its cascade past GATE_WINDOW_MS; then it fails open.
    const until = o.until ?? (o.step === 'gate' ? Date.now() + GATE_WINDOW_MS : undefined)
    // A source whose per-minute output cap this call's max_tokens cannot fit is left out;
    // one where `room` fits is sent room instead (outputFor).
    const out = (s: Source) => outputFor(s, o.params.max_tokens, o.room)
    // §13.3: a call that sends images or PDFs keeps to hosts whose wire carries them.
    const needs = sentKinds(o.messages, this.resolver)
    const carries = (h: string) =>
      (!needs.has('image') || IMAGE_HOSTS.has(h)) && (!needs.has('pdf') || FILE_HOSTS.has(h)) && (!needs.has('audio') || AUDIO_HOSTS.has(h)) && (!needs.has('video') || VIDEO_HOSTS.has(h))
    const chars = o.messages.reduce((n, m) => n + plainText(m.content).length, 0)
    const fits = (s: Source) => out(s) !== null && carries(s.host) && takesLength(s.host, chars)
    for (;;) {
      const target = this.modelOf(seat)
      const found = findEntry(this.catalog, target)
      // §14.7 observed rule: the seat's own chosen model runs as chosen; a substitute in a Gemini
      // picture turn skips Google-served sources, and the substitution record names them.
      const noGoogle = this.googleOut && !sameModel(this.catalog, target, seat.model!)
      const plan = noGoogle && googleServed(found?.id ?? target) ? [] : planAttempts(found?.sources, this.planOpts(fits, noGoogle))
      const skipped = noGoogle ? (found?.sources ?? []).filter((x) => googleServed(found?.id ?? target, x)).map((x) => x.host) : []
      const label = target !== seat.model ? `substitute for ${seat.model}` : undefined
      const pass = await tryPlan(PACER, plan, {
        stopped: () => !!this.stopReason || this.parking || !!this.tooLate(o.step),
        signal: this.cancelOf(o.step),
        waitSignal: () => this.phaseSignal(o.step, until),
        ...(until !== undefined ? { until } : {}),
        call: (src, firstByteMs) => {
          const max = out(src)
          return this.ranOn(found?.id ?? target, this.callInner(typeof max === 'number' ? { ...o, params: { ...o.params, max_tokens: max } } : o, {
            host: src.host as HostId,
            model: src.id,
            entry: found?.id ?? target,
            attempt: this.nextAttempt(o.step, keyOf(seat)),
            ...(label ? { label } : {}),
            ...(firstByteMs !== undefined ? { firstByteMs } : {}),
          }))
        },
        // A provider that refuses this call's media ends the pass: every host would get the
        // same payload (§13 fix); call() retries once without the media.
        accept: (a) => endsCascade(a.result, (t) => !!finalAnswer(t) || !!a.result.media?.length) || (needs.size > 0 && mediaRejected(a.result)),
      })
      if (pass.last) last = pass.last
      if (pass.stop || this.stopReason || this.parking || this.tooLate(o.step)) return last
      if (needs.size > 0 && mediaRejected(last.result)) return last
      const skippedWhy = skipped.length ? `; skipped ${[...new Set(skipped)].join(', ')}: ${GOOGLE_SKIP_WHY}` : ''
      const why = plan.length ? `every source failed for ${target} (last: ${last.result.error ?? 'empty reply'})${skippedWhy}` : skipped.length ? `${target} is Google-served${skippedWhy}` : `no free source available now for ${target}`
      if (!(await this.substitute(seat, why, fits, needs, target))) return last
    }
  }

  /** §17 what the day's top harness is read from, once a leg. */
  private harnessDays: Promise<HarnessDays> | undefined

  /**
   * §17 a free seat's respond inside the day's top free harness, on the seat's own model (carry.ts). Undefined when nothing was sent: no harness reaches the model for free,
   * or the site's day has no room left. A call that gave no answer is returned as it ended, and the plain cascade answers in its place.
   */
  private async carried(o: CallOpts): Promise<Called | undefined> {
    const seat = o.to
    const site = this.turn.site ? SITES[this.turn.site] : undefined
    if (!site?.maxRunnerSeconds || !siteHarnessesOn() || sentKinds(o.messages, this.resolver).size) return undefined
    try {
      const entry = findEntry(this.catalog, seat.model!)
      const to = carryRoute(entry, { google: !!this.keys.google, eea: this.turn.region === 'eea' })
      if (!to || !carryRoom(await siteUsedToday(this.db, this.turn.site!), site)) return undefined
      this.harnessDays ??= readHarnessDays(this.db)
      const harness = rankHarnesses(await this.harnessDays, to.wires)[0]
      if (!harness) return undefined
      const t0 = Date.now()
      const got = await this.callInner({
        ...o,
        to: { id: seat.id, role: seat.role, color: seat.color, root: `${harness}@bloomwinnow`, route: to.route, model: to.model },
        until: t0 + CARRY_MS,
        carry: { entry: entry!.id, ...carryPays(to.route, this.keys.google) },
      })
      const answered = got.result.ok && !!finalAnswer(got.result.text)
      const error = got.result.error ?? ''
      if (!this.stopReason && !this.parking && !this.tooLate(o.step) && (answered || blamesHarness(error))) void noteHarness(this.db, harness, answered, Date.now() - t0).catch(() => {})
      logger.info('carried seat', { cid: this.cid, tid: this.tid, seat: seat.id, harness, model: to.model, answered, secs: Math.round((Date.now() - t0) / 1000), ...(answered ? {} : { error: error.slice(0, 200) }) })
      return answered ? got : { ...got, result: { ...got.result, ok: false } }
    } catch (e) {
      logger.warn('carried seat: the plain model answers', { cid: this.cid, tid: this.tid, seat: seat.id, error: (e as Error).message })
      return undefined
    }
  }

  /**
   * §17 `auto@bloomwinnow`: one respond walked over the seat's pairs (`seat.auto`, resolved at run start by startForOrigin). Each pair is its own runner call and its own
   * event, counted in the site's calls and seconds. A pair that produced text is final. Any other end leaves for the next pair at once (autoOutcome: a refusal at the
   * start, the runner's 429, a crash before a model call, the proxy giving up on every model, the start deadline, an empty answer) unless the turn was stopped or
   * less than AUTO_MIN_LEFT_MS of the respond budget is left. The seat moves with the walk (`root`, `route`, `model`), so its grade, its synthesis and every later
   * `to` name the pair that answered; `auto.tried` keeps each pair left and why, and the council is written as it changes.
   */
  private async autoCall(o: CallOpts): Promise<Called> {
    const seat = o.to
    const auto = seat.auto!
    const phaseEnd = this.started + this.budget(o.step)
    for (;;) {
      const pair = auto.pairs[auto.at]!
      const t0 = Date.now()
      const canMove = () => !!auto.pairs[auto.at + 1] && phaseEnd - Date.now() >= AUTO_MIN_LEFT_MS
      const got = await this.callInner({ ...o, autoStartMs: AUTO_START_MS, autoCanMove: canMove, attempt: auto.at + 1 })
      const stopped = !!this.stopReason || this.parking || got.result.aborted === true
      const out = autoOutcome(got.result, { hasText: !!finalAnswer(got.result.text), stopped })
      const secs = Math.round((Date.now() - t0) / 100) / 10
      if (!out.leave) {
        if (out.kind === 'answered') await this.noteAutoTry(seat, { ...pair, why: 'answered', kind: 'answered', secs, eid: got.eid })
        return got
      }
      await this.noteAutoTry(seat, { ...pair, why: out.why.slice(0, 300), kind: out.kind, secs, eid: got.eid })
      const next = auto.pairs[auto.at + 1]
      const left = phaseEnd - Date.now()
      // A pair left for its failing model was left on the time-left rule at that moment (autoCanMove); the few seconds the cancel took do not undo it.
      const stay = !next ? 'no pair is left in the order' : left < AUTO_MIN_LEFT_MS && out.kind !== 'model_failing' ? `only ${Math.max(0, Math.round(left / 1000))} s of the step are left` : undefined
      const say = (text: string) =>
        this.tref
          .collection('events')
          .doc(got.eid)
          .get()
          .then((d) => d.ref.update({ error: `${String(d.get('error') ?? got.result.error ?? '')}${text}` }))
          .catch(() => {})
      if (stay) {
        await say(`; the walk stops: ${stay}`)
        return got
      }
      logger.info('auto seat: the pair is left', { cid: this.cid, tid: this.tid, seat: seat.id, harness: pair.harness, model: pair.model, kind: out.kind })
      await say(`; moved on to ${next!.harness} on ${next!.model}`)
      await this.autoSit(seat, auto.at + 1)
    }
  }

  /** §17 the seat sits on the pair at `at`: the same root, route and model fields a page seat on that harness carries. */
  private async autoSit(seat: Peer, at: number): Promise<void> {
    const auto = seat.auto!
    auto.at = at
    Object.assign(seat, pairSeat(auto.pairs[at]!))
    await this.persistPeers()
  }

  private async noteAutoTry(seat: Peer, t: NonNullable<Peer['auto']>['tried'][number]): Promise<void> {
    seat.auto!.tried.push(t)
    await this.persistPeers()
  }

  /** The stored council's peers as they are now, written in order (the same chain as §15.16's attempts). */
  private async persistPeers(): Promise<void> {
    const peers = JSON.parse(JSON.stringify(this.turn.council.peers)) as Peer[]
    this.subWrites = this.subWrites.then(() => this.tref.update({ 'council.peers': peers })).catch((e) => logger.warn('auto seat record write failed', { error: (e as Error).message }))
    await this.subWrites
  }

  /**
   * One model call, one event: created pending, streamed in place (throttled), finished
   * with status, usage and error. Never throws on model failure.
   */
  private call(o: CallOpts): Promise<Called> {
    // A ":free" media seat on `free` runs its one media endpoint, not the chat cascade.
    // §17 an auto seat's respond walks its pairs (autoCall); every other call of that seat, once it sits on a pair, is an ordinary runner call.
    const once = (x: CallOpts) => (viaOf(x.to) === 'cascade' && !this.mediaOf(x.to) ? this.cascadeCall(x) : x.to.auto && x.step === 'respond' && x.recall !== true && !SURROGATES.has(x.to) ? this.autoCall(x) : this.callInner(x))
    // §14.4: the same logical call in every leg has the same key; a finished one is not repeated.
    const keyed = (x: CallOpts): CallOpts => ({ ...x, key: x.key ?? this.callKeys.next(callBase(x.step, keyOf(x.to), x.messages, x.params, x.stripped ? 'stripped' : '')) })
    const run = async (x: CallOpts): Promise<Called> => {
      const k = keyed(x)
      const hit = this.memo.get(k.key!)
      if (hit) {
        const result = resultOfEvent(hit.ev)
        const artifacts = hit.ev.response?.artifacts
        if (artifacts?.length) this.registry.set(hit.id, artifacts)
        if (hit.ev.to?.entry) this.entryOfEvent.set(hit.id, hit.ev.to.entry)
        if (hit.ev.bridge) this.notePinned(k.to.id, hit.ev.step, hit.ev.bridge.by)
        // The settle closures carry decisions (a gate verdict, a salvage retry): re-run, never re-written.
        // `recorded` lets a settle that decided by the clock decide as it did then (§14.4).
        k.settle?.(result, hit.id, artifacts ?? [], { status: hit.ev.status, ...(hit.ev.error ? { error: hit.ev.error } : {}) })
        // §14.11 a program surface's request has its own rule for one more try (programRetry).
        const programHit = !!hit.ev.bridge && isProgram(this.bridgeCatalogs.get(hit.ev.bridge.site))
        const wait = sentAgain(hit.ev.bridge, { program: programHit }) ? retryWaitMs(hit.ev.bridge) : undefined
        const closedAt = (hit.ev.receivedAt as unknown as Timestamp | undefined)?.toMillis?.() ?? Date.now()
        const ran = !result.ok ? allowanceOf(hit.ev.bridge) : undefined
        const lost = !result.ok && !ran ? (nodeLostOf(hit.ev.bridge) ?? notServedOf(hit.ev.bridge) ?? elsewhereOf(hit.ev.bridge) ?? codePassedOf(hit.ev.bridge)) : undefined
        const placed = hit.ev.bridge?.placement ? { ...(hit.ev.bridge.surface ? { surface: hit.ev.bridge.surface } : {}), passedOver: hit.ev.bridge.passedOver ?? [] } : undefined
        return { eid: hit.id, result, ...(placed ? { placed } : {}), ...(artifacts?.length ? { artifacts } : {}), ...(hit.ev.status === 'awaiting' ? { awaiting: true } : {}), ...(sentAgain(hit.ev.bridge, { program: programHit }) ? { retry: true } : {}), ...(wait ? { retryWait: { ms: wait, closedAt } } : {}), ...(ran ? { allowance: ran } : {}), ...(lost ? { lost } : {}), key: k.key! }
      }
      const out = await once(k)
      if (this.parking) throw new Parked()
      // The logical call ended in this leg: later legs return it as recorded.
      // (A cascade that reached no source returns no event: nothing to mark, nothing to replay.)
      if (!this.stopReason && out.eid) await this.tref.collection('events').doc(out.eid).update({ done: true, callKey: k.key, callOk: out.result.ok }).catch(() => {})
      return { ...out, key: k.key! }
    }
    return this.track(
      (async () => {
        this.callsRunning++
        try {
        const withRetry = async (x: CallOpts): Promise<Called> => {
          const first = await run(x)
          if (!first.result.ok && first.retry && !x.bridgeRetry && first.key) {
            const again = `${first.key}#again`
            if (this.memo.has(again) || this.bridgeAwaiting.has(again) || (await this.mayRetryBridge())) {
              // §14.7b busy (or retryAfter): the second request is written only after the wait; the
              // leg holds while it can and parks when it cannot (a later leg waits out the rest).
              const wait = first.retryWait
              if (wait && !this.memo.has(again) && !this.bridgeAwaiting.has(again)) await this.retryDelay(x, first.eid, wait.closedAt + wait.ms)
              const said = wait ? `; sent again after ${Math.round(wait.ms / 1000)} s` : '; sent again'
              const ev = this.tref.collection('events').doc(first.eid)
              const was = String((await ev.get().catch(() => undefined))?.get('error') ?? first.result.error ?? '')
              if (!was.endsWith(said)) await ev.update({ error: `${was}${said}` }).catch(() => {})
              logger.info('bridge: one more try', { cid: this.cid, tid: this.tid, step: x.step, after: first.eid })
              return { ...(await run({ ...x, key: again, bridgeRetry: true, attempt: (x.attempt ?? 1) + 1 })), base: first.key }
            }
          }
          return { ...first, ...(first.key ? { base: first.key } : {}) }
        }
        let first: Called = await withRetry(o)
        if (first.placed && o.step === 'respond' && o.recall !== true && fallsBack(o.to) && !SURROGATES.has(o.to)) await this.notePlaced(o.to, first)
        if (o.step === 'respond' && o.recall !== true && fallsBack(o.to) && !SURROGATES.has(o.to)) first = await this.fallBack(o, first, withRetry)
        // A runner seat is sent images only on its own model (the runner's proxy, §13.3): a free
        // fallback that answered in its place got the lines, so a grade on them is partial.
        const answered = (first.result as { model?: string }).model
        if (first.result.ok && viaOf(o.to) === 'runner' && answered && answered !== this.modelOf(o.to)) {
          const images = o.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((p): p is Extract<MessagePart, { type: 'artifact' }> => p.type === 'artifact' && p.as === 'image')
          if (images.length) o.onStripped?.(images)
        }
        // §13 fix: a provider rejected the media this call carries (or failed on it: a 5xx or a
        // cut stream). Never walk sources or substitutes with the same payload; retry once
        // with the media replaced by a line.
        if (first.result.ok || o.stripped || this.stopReason || !sentKinds(o.messages, this.resolver).size || !mediaSuspect(first.result)) return first
        const { messages, stripped } = stripMedia(o.messages)
        if (!stripped.length) return first
        o.onStripped?.(stripped)
        logger.info('media rejected; retrying without it', { cid: this.cid, tid: this.tid, step: o.step, after: first.eid, parts: stripped.length })
        return run({ ...o, key: undefined, messages, stripped: { after: first.eid, labels: stripped.map((p) => p.label) }, attempt: (o.attempt ?? 1) + 1 })
        } finally {
          this.callsRunning--
        }
      })(),
    )
  }

  /** §17 SITE_HARNESSES: the site's context sources for a runner run; none (and an error line in the log) when the site's entry does not pass its config check. */
  private siteWorkspace(site: string) {
    const c = siteContextOf(site)
    if (c.problem) logger.error('site context refused: the entry is not valid; the run goes without it', { site, problem: c.problem })
    return c.sources
  }

  /**
   * §17 SITE_HARNESSES: a call of an approved site's turn adds its model calls and runner seconds to the site's day when it ends
   * (clientsites.ts siteUseOf), so the day's caps see it before the next run starts. A turn of no site, and the switch off, add nothing.
   */
  private async callInner(o: CallOpts, route?: Route): Promise<Called> {
    const site = this.turn.site
    // SITE_OWN_ACCOUNT: a call on the visitor's own subscriptions is theirs, not the site's free allowance: nothing is added.
    if (!site || !siteHarnessesOn()) return this.callInnerOnce(o, route)
    if (viaOf(o.to) === 'bridge') return this.callInnerOnce(o, route)
    const t0 = Date.now()
    const out = await this.callInnerOnce(o, route)
    await addSiteUse(this.db, site, siteUseOf(viaOf(o.to), out.result as Parameters<typeof siteUseOf>[1], Date.now() - t0)).catch((e) => logger.warn('site usage not counted', { site, error: (e as Error).message }))
    return out
  }

  /** `route`: a chat\*@free attempt on one source (host, the host's model id, the catalog entry). */
  private async callInnerOnce(
    o: CallOpts,
    route?: Route,
  ): Promise<Called> {
    const eref = this.tref.collection('events').doc()
    // Whatever the seat produces besides text lands here (§13.1): limits, Storage, `lost`.
    const sink = new ArtifactSink({ uid: this.uid, cid: this.cid, tid: this.tid, eid: eref.id, anonymous: this.anonymous, blobs: this.blobs, cache: this.cache })
    if (this.stopReason || this.parking || this.tooLate(o.step)) {
      // Never send after a stop, once parking, or for a grade nobody waits for; record nothing (no call was made).
      return { eid: eref.id, result: { ok: false, text: '', error: this.stopReason ?? this.tooLate(o.step), aborted: true, tries: 0 } }
    }
    const phaseEnd = this.started + this.budget(o.step)
    const windowCuts = o.until !== undefined && o.until < phaseEnd
    const left = Math.min(phaseEnd, o.until ?? Infinity) - Date.now()
    // §14.3 a bridge seat: its request carries its own deadline, across legs.
    const bridgeSite = !route ? siteOfRoot(o.to.root) : undefined
    // §14.7f a seat called through OpenRouter: the turn's thinking level as `reasoning.effort`,
    // resolved for the row of the model this call sends (a substitute for its own row).
    const think = !bridgeSite ? this.thinkingFor(o, route) : {}
    const baseParams = o.params
    if (think.reasoning || think.maxTokens) o = { ...o, params: { ...o.params, ...(think.maxTokens ? { max_tokens: think.maxTokens } : {}), ...(think.reasoning ? { reasoning: think.reasoning } : {}) } }
    // §14.7f a seat on a provider's own key: that provider's control; a thinking budget goes without temperature or top_p (Anthropic takes neither with thinking on).
    if (think.extra) o = { ...o, params: { ...(think.dropSampling ? withoutSampling(o.params) : o.params), ...think.extra } }
    if (!route && viaOf(o.to) === 'provider' && providerOfRoot(o.to.root)?.id === 'anthropic' && samplingRefused(o.to.model ?? '')) o = { ...o, params: withoutSampling(o.params) }
    // §14.10 a research seat's respond starts a long run (never a recall, a judge's call or another step).
    const longStart = !!bridgeSite && o.step === 'respond' && o.to.long === true && o.recall !== true && !SURROGATES.has(o.to)
    if (bridgeSite && o.key) {
      const back = this.bridgeAwaiting.get(o.key)
      if (back) {
        if ((await requestsOf(this.db, this.uid).doc(back.requestId).get()).exists) return this.bridgeWait(o, this.tref.collection('events').doc(back.eid), back.requestId, bridgeSite)
        // §14.4: the leg that wrote this event ended before writing its request: nothing will ever
        // answer it. The event closes (and gives up its call key) and the call is made again.
        await this.tref
          .collection('events')
          .doc(back.eid)
          .update({ status: 'error', error: 'bridge: its request was never written (the leg ended first); called again', callKey: FieldValue.delete(), receivedAt: Timestamp.now() })
          .catch(() => {})
        this.bridgeAwaiting.delete(o.key)
      }
    }
    if (left <= 0 && !bridgeSite) return { eid: eref.id, result: { ok: false, text: '', error: `no time left for ${o.step}`, aborted: true, tries: 0 } }
    // A Cloud Run agent run (Hermes or the runner); `hermes` keeps its old name for the shared paths.
    const hermes = !route && isAgent(o.to)
    const runner = hermes && viaOf(o.to) === 'runner' ? ROOTS[o.to.root!]!.harness : undefined
    // The runner ends its run before this step's budget does, keeping its last answer (§11.2).
    const runnerRun = runner ? { step: o.step, deadline: Date.now() + left } : undefined
    // §17 SITE_HARNESSES: the approved site's context (its server-side entry, never the visitor's), placed by the runner in the work dir.
    const siteWorkspace = runner && this.turn.site && siteHarnessesOn() ? this.siteWorkspace(this.turn.site) : undefined
    // §13.9 "Anonymous attachments": a runner seat of a turn whose visitor attached files gets them placed in its work dir (a read address per file, taken just before the request).
    const placed: PlacedFile[] = runner ? placedFilesOf(this.turn.attachments, this.tid) : []
    const attachNotes: string[] = []
    // A runner seat on the user's own key: the provider and that account's key (§12.4).
    const runnerOwn = o.carry ? o.carry.provider : runner ? runnerProvider(o.to) : undefined
    const runnerOwnKey = o.carry ? o.carry.key : runnerOwn ? this.runnerUserKeys[runnerOwn.kind]?.key : undefined
    // A vendor-hosted agent-api run (agentapi.ts).
    const agent = !route && viaOf(o.to) === 'agent' ? AGENT_ROOTS[o.to.root!] : undefined
    const provider = !route && viaOf(o.to) === 'provider' ? providerOfRoot(o.to.root) : undefined
    // A media seat (§13.6): one generation on its media wire; the prompt is the user's last message.
    const media = !route ? this.mediaOf(o.to) : undefined
    const mediaPrompt = media ? (o.mediaPrompt ?? plainText([...o.messages].reverse().find((m) => m.role === 'user')?.content ?? '')) : ''
    const promptField = media?.provider === 'fal' ? await falPromptField(fetch, o.to.model!) : 'prompt'
    // §13.3: stored parts → what the wire carries (data URIs on chat wires, text on agent wires),
    // and the audit form for request.raw (references, never base64).
    const textWire = (hermes && !runner) || !!agent || !!bridgeSite
    // §14.9 a bridge seat sent files: each image it perceives becomes a request file (copied to
    // the outbox before the request opens) and its part a line saying so; the rest read as before.
    // §14.10 a long start carries no files: the prompt's attachments reach it as lines.
    const bridgeTake = bridgeSite && !longStart ? this.bridgeTakesOf(o.to, o.step) : undefined
    const history = bridgeTake ? this.historyRefs() : undefined
    // §14.9: on grade, the grader's own answer takes no place: its pictures stay lines.
    const own = bridgeTake && o.step === 'grade' ? this.answerOf.get(o.to.id) : undefined
    const sendable = (eid: string): boolean | string => (history!.has(eid) ? false : eid === own ? OWN_ANSWER_LINE : true)
    const rid = requestIdOf(this.tid, o.key ?? eref.id)
    let attached = bridgeTake ? bridgeAttachments(o.messages, this.resolver, bridgeTake, this.uid, rid, sendable) : undefined
    let wireIn = attached?.messages ?? o.messages
    let wire: WireMessage[]
    let audit: WireMessage[]
    try {
      // §14.9a a text file stays inline (the site reads it in the message, as a chat seat does);
      // when that makes the input longer than the site takes and its upload takes text, the text
      // files go as files instead, so the call is sent rather than refused as too long.
      if (bridgeTake?.kinds.includes('text') && bridgeSite && hasArtifacts(o.messages)) {
        const cat = this.bridgeCatalogs.get(bridgeSite)
        const r = resolveSeat(o.to, cat)
        const long = r.ok ? inputTooLong(cat, bridgeSite, r.mode, seatInput(await toWire(wireIn, this.resolver, 'text'), { recall: o.recall === true })) : undefined
        if (long) {
          attached = bridgeAttachments(o.messages, this.resolver, bridgeTake, this.uid, rid, sendable, true)
          wireIn = attached.messages
        }
      }
      wire = await toWire(wireIn, this.resolver, textWire ? 'text' : 'chat')
      audit = hasArtifacts(wireIn) ? await toWire(wireIn, this.resolver, textWire ? 'text' : 'chat', true) : wire
    } catch (e) {
      logger.warn('artifact load failed; call not sent', { cid: this.cid, tid: this.tid, step: o.step, error: (e as Error).message })
      return { eid: eref.id, result: { ok: false, text: '', error: `could not load an artifact for this call: ${(e as Error).message}`, tries: 0 } }
    }
    // A runner seat given the visitor's files is told where they are, and is not also sent them in the body: the audit shows the body as it goes when every file is placed
    // (a file that cannot be placed at the call is sent inline instead, below).
    const withoutPlaced = (msgs: ChatMessage[], files: PlacedFile[]) => {
      const byId = new Map(files.map((f) => [f.id, f]))
      return replaceArtifactParts(msgs, (p) => (p.eventId === promptRefOf(this.tid) && byId.has(p.id) ? `[${p.label}: placed in your work folder as ${byId.get(p.id)!.place}]` : undefined))
    }
    if (placed.length && hasArtifacts(o.messages)) {
      try {
        audit = withLineAfterPrompt(await toWire(withoutPlaced(o.messages, placed), this.resolver, textWire ? 'text' : 'chat', true), placedLine(placed))
      } catch (e) {
        logger.warn('audit of placed files not built', { cid: this.cid, tid: this.tid, error: (e as Error).message })
      }
    } else if (placed.length) audit = withLineAfterPrompt(audit, placedLine(placed))
    const sent = route ? hostBody({ host: route.host, model: route.model, messages: wire, params: o.params }) : undefined
    const sentAudit = route && audit !== wire ? hostBody({ host: route.host, model: route.model, messages: audit, params: o.params }) : sent
    // On a source, params are what that host was actually sent (plugins dropped, limits clamped).
    const params: ChatParams = sent
      ? {
          ...(typeof sent.temperature === 'number' ? { temperature: sent.temperature } : {}),
          ...(typeof sent.max_tokens === 'number' ? { max_tokens: sent.max_tokens } : {}),
          ...(Array.isArray(sent.plugins) ? { plugins: sent.plugins as Array<{ id: string }> } : {}),
          // §15.9 a raw turn's whitelisted params, as that host was sent them (absent on every other call).
          ...(typeof sent.top_p === 'number' ? { top_p: sent.top_p } : {}),
          ...(sent.stop !== undefined ? { stop: sent.stop as string | string[] } : {}),
          ...(typeof sent.seed === 'number' ? { seed: sent.seed } : {}),
          ...(sent.response_format !== undefined ? { response_format: sent.response_format as ChatParams['response_format'] } : {}),
          ...(sent.reasoning !== undefined ? { reasoning: sent.reasoning as ChatParams['reasoning'] } : {}),
        }
      : o.params
    const ev: Event = {
      seq: ++this.seq,
      step: o.step,
      from: route?.label ? { ...o.from, label: route.label } : o.from,
      to: eventTo(o.to, route, hermes),
      keyOwner: media ? media.payer : runnerOwn && !o.carry ? 'user' : hermes || route || agent?.systemKey ? 'bloomwinnow' : agent || provider ? 'user' : this.keyOwner,
      sentAt: Timestamp.now(),
      status: 'pending',
      request: { messages: o.messages, params, ...(o.blind ? { blind: { labels: o.blind } } : {}), ...(o.stripped ? { stripped: o.stripped } : {}) },
      response: { text: '' },
      attempt: route?.attempt ?? o.attempt ?? 1,
      ...(this.turn.expireAt ? { expireAt: this.turn.expireAt } : {}),
    }
    if (o.carry) ev.to.entry = o.carry.entry
    if (!route && !provider && !agent && !hermes && audit !== wire) {
      // OpenRouter with artifacts: the exact body, artifact bytes as references.
      ev.request.raw = JSON.stringify({ model: o.to.model!, messages: audit, stream: true, usage: { include: true }, ...o.params })
    }
    if (route && route.host !== 'openrouter.com') {
      ev.request.endpoint = HOSTS[route.host].endpoint
      ev.request.raw = JSON.stringify(sentAudit)
    } else if (route && audit !== wire) ev.request.raw = JSON.stringify(sentAudit)
    if (o.parsed) ev.parsed = o.parsed
    if (o.key) ev.callKey = o.key
    if (SURROGATES.has(o.to)) ev.surrogate = { root: o.to.root!, model: this.modelOf(o.to) }
    // §14.7f a seat not at a bridge: what this call asked and sent, or why nothing was sent.
    if (think.record) ev.thinking = think.record
    if (provider) {
      ev.request.endpoint = providerEndpoint(provider)
      ev.request.raw = JSON.stringify(providerBody(o.to.model!, audit, o.params))
    }
    if (agent) {
      ev.request.endpoint = AGENT_ENDPOINT[agent.adapter]
      ev.request.raw = JSON.stringify(agentBody(o.to.root!, o.to.model!, audit as unknown as ChatMessage[]))
      ev.trace = []
      ev.loops = 1
      ev.toolCalls = 0
    }
    if (hermes) {
      ev.request.endpoint = runner ? RUNNER_ENDPOINT : HERMES_ENDPOINT
      ev.request.raw = JSON.stringify(responsesBody(o.to.model!, audit, runner, runnerRun, runnerOwn?.id, runner ? sink.limits : undefined, [...(siteWorkspace ?? []), ...placed.map((f) => ({ kind: 'upload', url: f.ref, path: f.place }))]))
      ev.trace = []
      ev.loops = 1
      ev.toolCalls = 0
    }
    let bridgeBody: RequestBodyOf | undefined
    let bridgeRefused: string | undefined
    if (bridgeSite) {
      const cat = this.bridgeCatalogs.get(bridgeSite)
      const r = resolveSeat(o.to, cat)
      const requestId = requestIdOf(this.tid, o.key ?? eref.id)
      const mode = r.ok ? r.mode : (o.to.route ?? '')
      // §14.11 a program surface: no chat, never acting, its own queue.
      const program = isProgram(cat)
      const ef = effortFor(o.to, cat, { thinking: this.turn.council.thinking, ...(pinsFor(o.step, o.recall === true) ? { pinned: { value: this.pinned.get(o.to.id) } } : {}) })
      const effort = ef.ok ? ef.effort : undefined
      // §14.7c (temporary-picker.md): a grade or synthesize whose temporary chat does not offer the model and effort it names goes to an ordinary one, the same model and effort.
      const named = r.ok && !r.harnessDefault ? callNamed(o.to, cat, effort) : undefined
      const chat = program ? undefined : (chatFor(o.step, cat, mode, o.to, { everyStep: this.opts.everyStep, ...(named ? { named } : {}) }) ?? (o.step === 'grade' || o.step === 'synthesize' ? gradeChat(bridgeTake, attached?.files.length ?? 0) : undefined))
      // §14.7f what this call asked and named, on a council seat's respond, grade and synthesize.
      if (ef.ok && ef.record && thinkingStep(o)) ev.thinking = ef.record
      const acting = program ? { acting: false } : actingFor({
        // §17 an approved site's turn never acts (SITE_OWN_ACCOUNT's bridge seats are the only ones on such a turn): not a page turn, no switch.
        page: !this.turn.api && !this.turn.site && o.to.role === 'council' && !SURROGATES.has(o.to),
        switchOn: !!this.turn.api && o.to.acting === true && !SURROGATES.has(o.to),
        long: longStart,
        // ACTING_EVERY_MODE off: the page rule only where the catalog this leg read lists an acting tool that starts on.
        actsHere: actingToolsOn(cat, mode).length > 0,
        step: o.step,
        firstTurn: this.earlierTurns === 0,
        history: this.history.length,
        recall: o.recall === true,
        attachments: (this.turn.attachments ?? []).length,
        // §14.7c (78bc00c) the mode requires acting on this step (gemini's task); on only with ACTING_EVERY_STEP.
        requiredOn: actingStepsOf(cat, mode).includes(o.step),
        everyStep: this.opts.everyStep,
      })
      // §14.10 the start: the research tool once and nothing else, an ordinary chat, no files, never acting.
      const research = longStart && !program ? longToolOf(o.to, cat) : undefined
      const files = attached?.files.length ? attached.files.map(({ from: _from, ...f }) => f) : undefined
      // §15.28 A an ask that names `tools: "none"`: every request of it, on every step and every leg, carries `none` (programBody), and is refused below when this leg's catalog no longer lists `none`.
      const noTools = this.turn.api?.ask?.tools === 'none'
      bridgeBody = program
        ? programBody({ site: bridgeSite, catalog: cat, mode, step: o.step, seat: this.turn.site && !siteOwnToolsOn() ? { ...o.to, tools: [NONE_TOOL] } : o.to, ...(effort ? { effort } : {}), input: seatInput(wire, { recall: o.recall === true }), ...(files ? { files } : {}), grounding: (this.turn.council.grounding ?? 'off') !== 'off', ...(this.turn.api?.ask?.images ? { images: true } : {}), ...(noTools ? { none: true as const } : {}) })
        : {
            site: bridgeSite,
            mode,
            // §14.7: the seat's making tools on respond and synthesize, its search on respond, the site's
            // web search on any step when grounding is on; a judge carries none of its seat's tools.
            tools: research ? [research.label] : toolsFor(o.step, o.to, cat, (this.turn.council.grounding ?? 'off') !== 'off'),
            ...(research ? { chat: 'ordinary' as const } : chat ? { chat } : {}),
            ...(r.ok && r.model ? { model: r.model } : {}),
            ...(r.ok && r.modelLabel !== undefined ? { modelLabel: r.modelLabel } : {}),
            ...(effort ? { effort } : {}),
            input: seatInput(wire, { recall: o.recall === true }),
            step: o.step,
            deadline_ms: null,
            ...(files ? { [REQUEST_FILES]: files } : {}),
            ...(acting.acting && !research ? { [ACTING]: true as const } : {}),
            ...ownerAnswersFor({ api: !!this.turn.api, research: !!research, acting: acting.acting && !research }),
            ...(research ? { [LONG]: true as const } : {}),
            // §14.3 the answer's links: the seat's own respond only (never a recall for grading, a judge's call, a grade or the synthesis).
            ...(asksLinks(o.step, o.to, { recall: o.recall === true, judge: SURROGATES.has(o.to) }) ? { [LINKS]: true as const } : {}),
            ...(r.ok && modeOf(cat, r.mode)?.searchAlwaysOn === true ? { acceptSiteSearch: true as const } : {}),
          }
      // §15.18 a seat on the site's own default: the request as defaultRequest says (no model, modelLabel, effort or level).
      if (r.ok && r.harnessDefault) bridgeBody = defaultRequest(bridgeBody)
      const byCode = o.step === 'respond' && o.recall !== true && !SURROGATES.has(o.to) ? o.to.asked?.candidates?.find((c) => c.site === bridgeSite)?.byCode : undefined
      if (byCode) bridgeBody = { ...bridgeBody, driver: BY_CODE }
      const placing = (this.opts.placement ?? PLACEMENT) && o.step === 'respond' && o.recall !== true && fallsBack(o.to) && !SURROGATES.has(o.to) && !longStart && !o.to.asked?.node && !byCode
      // §12.3 the web candidates share this one body: its tools and files must fit each (placementCandidates), and its input each one's limit.
      const placedReport: { programDefaults?: boolean } = {}
      const placed = placing ? placementCandidates(o.to, this.bridgeCatalogs, { ...(this.turn.council.thinking ? { thinking: this.turn.council.thinking } : {}), grounding: (this.turn.council.grounding ?? 'off') !== 'off', files: (attached?.files ?? []).map((f) => ({ kind: f.kind, mime: f.mime, bytes: f.bytes })), ...(noTools ? { none: true as const } : {}), ...(this.opts.placementSurfaces ? { surfaces: this.opts.placementSurfaces } : {}), report: placedReport }) : undefined
      const tooLongFor = (c: SubCandidate) => {
        const cc = this.bridgeCatalogs.get(c.site)
        const rr = resolveSeat({ root: `${c.site}@bridge`, route: c.route, model: c.model, ...(c.effort ? { effort: c.effort } : {}) }, cc)
        return !isProgram(cc) && rr.ok && !!inputTooLong(cc, c.site, rr.mode, bridgeBody!.input)
      }
      const candidates = placed && !(o.to.asked?.candidates ?? []).some((c) => !c.byCode && tooLongFor(c)) ? placed : undefined
      if (candidates) bridgeBody = { ...bridgeBody, group: this.tid, candidates }
      if (candidates && placedReport.programDefaults && !noTools) bridgeBody = { ...bridgeBody, tools: [] }
      // §15.28 B a keep: false run: each program request, whatever its seat, fallback or re-send, asks the computer to remove what the turn leaves there. A chat site's request is left as it is (§37 covers programs); the answer says its chat stays.
      const keepFalse = this.turn.api?.ask?.keep === false
      if (keepFalse && program) bridgeBody = { ...bridgeBody, keep: false }
      // The catalog as this leg read it (a mode may have started refusing, a model been locked, since
      // runTurn checked), then §14.2 limits: either refuses before any request is written.
      bridgeRefused = !ef.ok ? ef.why : r.ok ? inputTooLong(cat, bridgeSite, r.mode, bridgeBody.input) : r.why
      // §15.28 A checked again here, on the catalog this leg read: a surface that no longer truly runs with no tools has the step refused before any request is written, never sent with tools.
      if (!bridgeRefused && noTools && !noToolsSurface(cat, mode)) bridgeRefused = `${noToolsWhy(cat, bridgeSite)}; nothing was sent`
      // §15.19 D all or none, never lines: an ask's images that this catalog now takes fewer of are not sent at all.
      const stills = this.turn.api?.ask?.images?.n
      if (!bridgeRefused && stills && o.recall !== true && !longStart && (attached?.files.filter((f) => f.kind === 'image').length ?? 0) < stills) bridgeRefused = `${bridgeSite} takes fewer than the ${stills} images of this ask (all or none; nothing was sent)`
      // §14.7c a step the mode's catalog `steps` does not list: refused here, before any request is written.
      if (!bridgeRefused && !takesStep(cat, mode, o.step)) bridgeRefused = stepRefusal(bridgeSite, modeOf(cat, mode)?.label ?? mode, stepsOf(cat, mode), o.step)
      // §14.10 the catalog this leg read no longer takes the seat's research run: refused, never sent as an ordinary turn.
      if (!bridgeRefused && longStart && !research?.taken) bridgeRefused = `${bridgeSite} no longer takes a research run (start-and-check) for this seat`
      // §15.30 what the code cannot take is not sent to it: the seat moves on.
      const codeRefused = byCode ? (bridgeRefused ?? codeBodyProblem(bridgeBody, byCode.maxChars)) : undefined
      if (codeRefused) bridgeRefused = codeRefused
      if (!bridgeRefused && attached?.files.length)
        await fillOutbox(this.blobs, attached.files).catch((e) => {
          bridgeRefused = `the files could not be placed for the bridge (${(e as Error).message})`
        })
      ev.status = 'awaiting'
      ev.keyOwner = 'user'
      ev.request.endpoint = `bridge:${bridgeSite}`
      ev.request.raw = JSON.stringify({ route: 'seat', body: { ...bridgeBody, input: seatInput(audit, { recall: o.recall === true }) } })
      ev.bridge = { requestId, site: bridgeSite, mode, ...(bridgeBody.effort ? { effort: bridgeBody.effort } : {}), ...(acting.acting && !research ? { acting: true as const } : {}), ...(research ? { long: {} } : {}), ...(candidates ? { placement: { group: this.tid, candidates: candidates.map((c) => c.site), sentFor: bridgeSite } } : {}), ...(keepFalse ? { keep: program ? ('asked' as const) : ('web' as const) } : {}), ...(byCode ? { driver: BY_CODE } : {}), ...(codeRefused ? { code: 'unavailable', kind: CODE_KIND } : {}) }
      ev.trace = acting.why ? [{ kind: 'status', at: Timestamp.now(), text: actingLine(acting.why) }] : []
      // §14.7c a judge named for this seat was dropped at startTurn: said once, on its respond.
      if (o.step === 'respond' && o.recall !== true && o.to.judgeDropped === true && !SURROGATES.has(o.to)) ev.trace.push({ kind: 'status', at: Timestamp.now(), text: JUDGE_NOT_USED_LINE })
    }
    if (media) {
      ev.to = { ...ev.to, host: media.provider === 'fal' ? 'fal.ai' : OPENROUTER_HOST }
      ev.request.endpoint = mediaEndpoint({ provider: media.provider, wire: media.wire, model: o.to.model! })
      ev.request.raw = JSON.stringify(mediaBody({ provider: media.provider, wire: media.wire, model: o.to.model!, prompt: mediaPrompt, ...(media.gen ? { gen: media.gen } : {}) }, promptField))
      ev.request.params = {}
      ev.trace = []
      ev.loops = 1
      ev.toolCalls = 0
    }
    if (bridgeRefused) {
      const result: ChatResult = { ok: false, text: '', error: `bridge: ${bridgeRefused}`, tries: 0 }
      const s = o.settle?.(result, eref.id, []) ?? {}
      ev.status = s.status ?? 'error'
      ev.error = s.error ?? result.error
      if (s.parsed) ev.parsed = s.parsed
      ev.receivedAt = Timestamp.now()
      try {
        await eref.set(ev)
      } catch (e) {
        logger.error('event write failed', { cid: this.cid, tid: this.tid, step: o.step, error: (e as Error).message })
      }
      const lost = codePassedOf(ev.bridge)
      return { eid: eref.id, result, ...(lost ? { lost } : {}) }
    }
    try {
      await eref.set(ev)
      if (bridgeSite && bridgeBody) {
        // §14.11 a program surface's request queues in its own lane (its catalog `parallel`, PROGRAM_TOTAL), never behind a web one.
        const cat = this.bridgeCatalogs.get(bridgeSite)
        const lane = laneOfSeat(bridgeSite, cat)
        await enqueue(this.db, this.uid, ev.bridge!.requestId, bridgeBody, { cid: this.cid, tid: this.tid, eventId: eref.id, peerId: o.to.id }, Date.now(), lane, 'seat', o.to.asked?.node)
        return this.bridgeWait(o, eref, ev.bridge!.requestId, bridgeSite)
      }
    } catch (e) {
      logger.error('event write failed; call not sent', { cid: this.cid, tid: this.tid, step: o.step, error: (e as Error).message })
      return { eid: eref.id, result: { ok: false, text: '', error: `could not record the call: ${(e as Error).message}`, tries: 0 } }
    }

    // Serialized, throttled writes: the final write always lands last.
    let chain: Promise<unknown> = Promise.resolve()
    const write = (patch: Record<string, unknown>) => {
      chain = chain.then(() => eref.update(patch)).catch((e) => logger.warn('event update failed', { error: (e as Error).message }))
    }
    let lastWrite = 0
    let timer: NodeJS.Timeout | undefined
    let latest: string | undefined
    let trace: { items: TraceItem[]; loops: number; toolCalls: number } | undefined
    let reasoningDropped = false
    let opened = false
    const flush = () => {
      timer = undefined
      lastWrite = Date.now()
      const patch: Record<string, unknown> = {}
      if (latest !== undefined) patch['response.text'] = latest
      if (trace) Object.assign(patch, { trace: trace.items, loops: trace.loops, toolCalls: trace.toolCalls })
      latest = undefined
      trace = undefined
      if (Object.keys(patch).length) write(patch)
    }
    const schedule = () => {
      if (timer) return
      timer = setTimeout(flush, Math.max(0, STREAM_WRITE_MS - (Date.now() - lastWrite)))
    }

    // §16 B3: the key of a seat on the account's own key (a direct chat seat, a runner seat on a provider route, an agent, a fal media seat) opened at call time
    // from onebrowser's sealed copy, for this call only, while PAYMENTS_PROFILE is on (paidkey.ts); the stored key otherwise, as before. A sign-in
    // (perplexity-computer) and bloomwinnow's own agent keys are not onebrowser's and are used as they are.
    const ownKey = o.carry
      ? undefined
      : provider
      ? { provider: provider.id, stored: this.providerKeys[o.to.root!], label: providerLabel(provider) }
      : runnerOwn
      ? { provider: runnerOwn.id, stored: runnerOwnKey, label: keyLabel(runnerOwn) }
      : agent && !agent.systemKey && agent.kind !== 'perplexity-computer'
      ? { provider: agent.kind, stored: this.agentKeys[o.to.root!], label: findSecret(agent.kind)?.label ?? `${agent.kind} key` }
      : media?.provider === 'fal'
      ? { provider: 'fal', stored: this.falKey.key, label: FAL_LABEL }
      : undefined
    const paid: PaidKey | undefined =
      ownKey && PAYMENTS_PROFILE ? await paidKeyForCall({ db: this.db, secret: sealSecretValue }, { uid: this.uid, provider: ownKey.provider, stored: ownKey.stored || undefined, label: ownKey.label }) : undefined
    let calls = 0
    const budget = new AbortController()
    const budgetTimer = setTimeout(() => budget.abort(), left)
    // §17 an auto seat's pair on trial: cancelled (the runner stops its CLI when the stream closes) when no model call or agent progress shows within the start deadline,
    // or the proxy reports every free model failing before any progress; the call then ends as a failure whose words say which (autoseat.ts).
    const walk = new AbortController()
    const watch = runner && o.carry ? new CarryWatch({ fire: () => walk.abort() }) : runner && o.autoStartMs ? new StartWatch({ startMs: o.autoStartMs, wakeMs: AUTO_WAKE_MS, ...(o.autoCanMove ? { failing: { canMove: o.autoCanMove } } : {}), fire: () => walk.abort() }) : undefined
    // Free calls (not Hermes, whose runs keep their own budgets) give up on a silent host.
    const free = !hermes && (!!route || ROOTS[o.to.root ?? '']?.mode === 'free')
    const timeouts = free ? { firstByteMs: Math.min(FIRST_BYTE_MS[o.step], route?.firstByteMs ?? Infinity, left), idleMs: IDLE_MS, firstTextMs: Math.min(FIRST_TEXT_MS[o.step], left) } : {}
    // An answer or a synthesis cut off on a free host moves on to the next source, then the next model. A grade or a gate keeps its own salvage, which can use a reply that parses.
    const whole = free && (o.step === 'respond' || o.step === 'synthesize') ? { needFinish: true } : {}
    const common = {
      model: o.to.model!,
      messages: wire,
      params: o.params,
      signal: AbortSignal.any([this.cancelOf(o.step, !!o.carry), budget.signal, walk.signal]),
      onOpen: () => {
        if (!opened) write({ status: 'streaming' })
        opened = true
      },
      onDelta: (text: string) => {
        latest = text
        schedule()
      },
    }
    const onTrace = (items: TraceItem[], loops: number, toolCalls: number) => {
      trace = { items: [...items], loops, toolCalls }
      schedule()
    }
    const rawResult = media
      ? await this.mediaCall(o, media, mediaPrompt, promptField, Date.now() + left, common.signal, sink.room().perArtifact, onTrace, paid).then((r) => this.spend(paid, o, eref, ++calls, r))
      : provider
      ? paid && !paid.ok
        ? ({ ok: false, text: '', error: `${provider.name}: ${paid.why}`, tries: 0 } as ChatResult)
        : await this.withoutReasoningOnce(
          !!think.extra,
          (params) => streamProvider({ ...common, params, root: o.to.root!, key: paid?.ok ? paid.key : (this.providerKeys[o.to.root!] ?? ''), session: this.cid }).then((r) => this.spend(paid, o, eref, ++calls, r)),
          o.params,
          baseParams,
          () => (reasoningDropped = true),
        )
      : agent
      ? paid && !paid.ok
        ? ({ ok: false, text: '', error: `${agent.harness}: ${paid.why} (this seat never falls back to another payer)`, tries: 0, trace: [], loops: 1, toolCalls: 0 } as ResponsesResult)
        : await runAgent(o.to.root!, { ...common, messages: wire as unknown as ChatMessage[], key: paid?.ok ? paid.key : (this.agentKeys[o.to.root!] ?? ''), onTrace, until: Date.now() + left }).then((r) => this.spend(paid, o, eref, ++calls, r))
      : runnerOwn && !(paid ? paid.ok : runnerOwnKey)
      ? ({
          ok: false,
          text: '',
          error: `${runnerOwn.name}: ${(paid && !paid.ok ? paid.why : this.runnerUserKeys[runnerOwn.kind]?.message) ?? keyMissing(runnerOwn.kind, keyLabel(runnerOwn))} (this seat never falls back to another payer)`,
          tries: 0,
          trace: [],
          loops: 1,
          toolCalls: 0,
        } as ResponsesResult)
      : hermes
      ? await this.readGrants.use(placed, async (uploads, failedPlace) => {
          if (failedPlace.length) attachNotes.push(`bloomwinnow: ${failedPlace.join(', ')} could not be given a read address; this seat gets ${failedPlace.length === 1 ? 'it' : 'them'} in the prompt instead`)
          // The files that were placed leave the body (the prompt's line names them); the rest stay in it. Then the body is kept under the runner's limit.
          const given = placed.filter((f) => uploads.some((u) => u.path === f.place))
          let body: WireMessage[] = wire
          if (given.length) body = withLineAfterPrompt(await toWire(withoutPlaced(o.messages, given), this.resolver, textWire ? 'text' : 'chat'), placedLine(given))
          const fit = runner ? fitRunnerBody(body, Buffer.byteLength(JSON.stringify(responsesBody(o.to.model!, [], runner, runnerRun, runnerOwn?.id, sink.limits, [...(siteWorkspace ?? []), ...uploads])))) : { messages: body, dropped: [] as string[] }
          attachNotes.push(...fit.dropped)
          return streamResponses({
          ...common,
          messages: fit.messages,
          key: runner ? this.runnerKey : this.hermesKey,
          target: runner ? runnerTarget(runner) : HERMES_TARGET,
          ...(runnerRun ? { run: runnerRun } : {}),
          ...((siteWorkspace?.length || uploads.length) ? { workspace: [...(siteWorkspace ?? []), ...uploads] } : {}),
          ...(runnerOwn ? { provider: runnerOwn.id, userKey: paid?.ok ? paid.key : runnerOwnKey } : {}),
          // §13.2: the runner streams the files its agent wrote; each is stored as it completes.
          ...(runner
            ? {
                artifactLimits: sink.limits,
                onArtifact: (f: StreamFile) =>
                  sink.add({ name: f.name, source: { how: 'workspace', from: f.name }, claimedBytes: f.size, ...(f.bytes ? { bytes: f.bytes } : {}), ...(f.mime ? { claimedMime: f.mime } : {}), ...(f.lost ? { lost: f.lost } : {}) }),
              }
            : {}),
          ...(o.autoStartMs || o.carry ? { noRetry: true } : {}),
          onTrace: (items, loops, toolCalls) => {
            trace = { items: [...items], loops, toolCalls }
            watch?.see(items)
            schedule()
          },
        }).then((r) => this.spend(paid, o, eref, ++calls, r))
        })
      : await this.withoutReasoningOnce(
          !!(think.reasoning || think.extra),
          (params) => (route ? streamHost({ ...common, ...timeouts, ...whole, host: route.host, model: route.model, params }, this.keys) : streamChat({ ...common, ...timeouts, ...whole, params, key: this.key })),
          o.params,
          baseParams,
          () => (reasoningDropped = true),
        )
    clearTimeout(timer)
    clearTimeout(budgetTimer)
    watch?.stop()
    // The walk's own cancel is a failure with its reason, not a stop: the next pair is tried (autoOutcome reads these words).
    const walked = watch?.fired && rawResult.aborted && !this.stopReason ? ({ ...rawResult, ok: false, aborted: false, error: watch.fired } as typeof rawResult) : rawResult
    // §17 an approved site's runner seat answers with the agent's last message only: the narration before each tool call ("I'll look at the folder…") stays in the
    // trace, not in the text the site shows (codex, goose and others say something before every step; the runner joins every message with blank lines).
    const siteSeat = !!runner && !!this.turn.site && siteHarnessesOn()
    const siteRunner = siteSeat && walked.ok
    // §17 ... and a run the runner stopped at the step's deadline while the agent was still working (a tool call after its last message) has no answer: its last
    // message was narration. Ended as a failure in words (errorKind `timeout`), the runner's note kept in the trace, no text.
    const cutOff = siteRunner && cutOffWhileWorking((walked as ResponsesResult).trace)
    const siteFinal = siteRunner && !cutOff ? (walked as ResponsesResult).finalMessage : undefined
    const judged = cutOff ? ({ ...walked, ok: false, aborted: false, text: '', error: CUT_OFF_ERROR } as typeof walked) : siteFinal ? ({ ...walked, text: siteFinal } as typeof walked) : walked
    // §17 ... and a call of that seat that did not end ok has no text at all: whatever the agent said before it failed ("I'll take a look at the attached image…") was narration, and a
    // site that shows `response.text` would show it as the answer. The messages stay in the trace.
    const result = siteSeat && !judged.ok && judged.text ? ({ ...judged, text: '' } as typeof walked) : judged

    // §13.2 chat-wire capture: generated images/audio in the message, inline or by URL.
    if (result.media?.length) await this.storeMedia(sink, result.media)
    const artifacts = await sink.settle()
    if (artifacts.length) this.registry.set(eref.id, artifacts)

    const s = o.settle?.(result, eref.id, artifacts) ?? {}
    // §13.6 late results: a job that outlived the step is awaited, not failed.
    const pending = media ? (result as MediaCallResult).pending : undefined
    const costLookup = media ? (result as MediaCallResult).costLookup : undefined
    const status: EventStatus = pending ? 'awaiting' : (s.status ?? (result.ok ? 'ok' : 'error'))
    const outOfTime = o.carry ? `no answer from the harness in ${CARRY_MS / 1000} s; the plain model answers instead` : windowCuts ? `${o.step} window (${GATE_WINDOW_MS / 1000} s) closed; passed through` : `out of time for the ${o.step} step`
    const aborted = this.stopReason ?? (budget.signal.aborted ? outOfTime : (this.tooLate(o.step) ?? 'aborted'))
    const error = pending ? undefined : (s.error ?? (result.ok ? undefined : result.aborted ? aborted : result.error))
    const response: Event['response'] = { text: result.text }
    if (artifacts.length) response.artifacts = artifacts
    if (result.raw) response.raw = result.raw
    if (result.usage) response.usage = result.usage
    if (result.finish) response.finish = result.finish
    const patch: Record<string, unknown> = { status, response, receivedAt: Timestamp.now() }
    if (error) patch.error = error
    // §14.7f the provider refused the effort: sent again without it, said in one trace line.
    if (reasoningDropped) {
      Object.assign(patch, { 'request.params': baseParams, thinking: { ...(think.record?.asked ? { asked: think.record.asked } : {}), why: REJECTED_WHY } satisfies ThinkingRecord, trace: [{ kind: 'status', at: Timestamp.now(), text: REJECTED_LINE }] })
      // A provider seat's exact body as sent again.
      if (provider) patch['request.raw'] = JSON.stringify(providerBody(o.to.model!, audit, baseParams))
    }
    if (s.parsed) patch.parsed = s.parsed
    // §16 B3: where the key came from (never the key), and a fallback to the stored key said once.
    const payment = paid && paymentRecord(paid)
    if (payment) {
      patch.payment = payment
      if (payment.fellBack) patch.trace = [...((patch.trace as TraceItem[] | undefined) ?? []), { kind: 'status', at: Timestamp.now(), text: fellBackLine(payment.fellBack) }]
    }
    if (media && (pending || costLookup)) {
      const now = Date.now()
      const since = pending?.submittedAt ?? now
      if (pending)
        patch.awaiting = {
          provider: pending.provider,
          jobId: pending.jobId,
          since: Timestamp.fromMillis(since),
          giveUpAt: Timestamp.fromMillis(since + LATE_GIVE_UP_MS),
          mayBill: pending.mayBill,
          note: result.error ?? 'still generating',
        }
      if (costLookup) patch.costLookup = { generationId: costLookup }
      // What the sweep needs (mediasweep.ts); no key, only who pays and where to look.
      await this.db
        .doc(`mediaJobs/${eref.id}`)
        .set({
          kind: pending ? 'result' : 'cost',
          event: eref.path,
          uid: this.uid,
          cid: this.cid,
          tid: this.tid,
          eid: eref.id,
          peerId: o.to.id,
          anonymous: this.anonymous,
          payer: media.payer,
          provider: media.provider,
          // Which of the account's keys to look with: a fal job is shown only to the account that started it (mediasweep.ts).
          ...(paid?.ok && paid.from === 'sealed' ? { sealed: true, model: o.to.model!, step: o.step } : {}),
          ...(pending ? { job: pending } : {}),
          ...(costLookup ? { generationId: costLookup } : {}),
          ...(o.job ?? {}),
          createdAt: now,
          giveUpAt: since + LATE_GIVE_UP_MS,
        })
        .catch((e) => logger.error('media job record failed; the late result will not be fetched', { eid: eref.id, error: (e as Error).message }))
    }
    // §17 SITE_HARNESSES: what an approved site reads back from the event beyond its text: the files a runner agent opened and the kind of a failure.
    if (this.turn.site && siteHarnessesOn()) {
      if (runner) patch.opened = openedFilesOf((result as ResponsesResult).trace)
      if (error) patch.errorKind = failureKindOf(error)
    }
    if (hermes || agent || media) {
      const h = result as ResponsesResult
      Object.assign(patch, { trace: h.trace, loops: h.loops, toolCalls: h.toolCalls })
      // The runner's free fallback may have answered in place of the seat's model.
      if (hermes && h.model && (h.model !== o.to.model || h.host)) response.model = h.model
      if (hermes && h.host) response.host = h.host
    }
    // §13.9 "Anonymous attachments": what a seat did not get is said in its trace. Hermes takes no files; a runner seat whose address could not be made went without.
    const hermesNoFiles = hermes && !runner && placedFilesOf(this.turn.attachments, this.tid).length > 0
    if (hermesNoFiles || attachNotes.length)
      patch.trace = [
        ...((patch.trace as TraceItem[] | undefined) ?? []),
        ...(hermesNoFiles ? [HERMES_NO_FILES_LINE] : attachNotes).map((text) => ({ kind: 'status' as const, at: Timestamp.now(), text })),
      ]
    write(patch)
    await chain
    return { eid: eref.id, result, ...(artifacts.length ? { artifacts } : {}), ...(pending ? { awaiting: true } : {}) }
  }

  private async bridgeWait(o: CallOpts, eref: DocumentReference, requestId: string, site: string): Promise<Called> {
    const ref = requestsOf(this.db, this.uid).doc(requestId)
    if (this.overtime) await closeRequest(this.db, ref, 'expired', `the turn passed its ${turnMaxOf(this.turn.council) / 60_000} minutes`)
    const w = watchRequest(ref, this.db)
    const onAbort = () => {
      if (!this.parking && this.stopReason) void closeRequest(this.db, ref, 'cancelled', 'the turn was cancelled').catch(() => {})
    }
    this.ctrl.signal.addEventListener('abort', onAbort)
    let rec: Record<string, unknown>
    try {
      rec = await this.awaitExternal({ kind: 'bridge', peerId: o.to.id, step: o.step, eventId: eref.id, requestId, site }, w.closed, w.stop, w.holdUntil)
    } finally {
      this.ctrl.signal.removeEventListener('abort', onAbort)
    }
    // §14.10 a long run: its start or a check answered running, waits for the next check.
    const body = rec.body as Record<string, unknown> | undefined
    const longCall = body?.[LONG] === true || !!body?.[CHECK]
    if (longCall && rec.status === RUNNING_STATUS) return this.longRunning(o, eref, requestId, site, rec)
    if (body?.[CHECK] && rec.status === 'error') {
      const e = outcomeOf(rec).record
      if (e.code === 'rate_limited' && e.kind === 'busy') return this.longRunning(o, eref, requestId, site, { ...rec, status: RUNNING_STATUS, run: (body[CHECK] as { run?: unknown }).run, retryAfter: e.retryAfter ?? 300 })
    }
    // §14.9 the request is closed (done, error, expired, cancelled): its outbox goes now.
    await clearOutbox(this.blobs, this.uid, requestId, (rec.body as Record<string, unknown> | undefined)?.[REQUEST_FILES])
    const out = outcomeOf(rec)
    const placedReq = Array.isArray(body?.candidates)
    const surface = placedReq && typeof rec.surface === 'string' && rec.surface ? rec.surface.slice(0, 100) : undefined
    const placed = placedReq ? { ...(surface ? { surface } : {}), passedOver: passedOverOf(rec.passedOver) } : undefined
    // §14.10 a check answered after the run's address was cleared: a lost answer, said so.
    const ended = (rec.response as { status?: unknown } | undefined)?.status === 'ended'
    if (longCall && rec.status === 'done' && ended) {
      out.ok = false
      out.text = ''
      out.error = LONG_ENDED_LINE
    }
    // §14.10 one run a site at a time: a second start is refused busy and never waited out.
    if (body?.[LONG] === true && out.record.code === 'rate_limited' && out.record.kind === 'busy') out.error = longBusyLine(site, out.record.retryAfter)
    if (out.record.kind === DRIVER_KIND) {
      const hb = (await readHeartbeat(dbReader(this.db), this.uid).catch(() => undefined))?.[DRIVER]
      out.error = driverErrorLine((rec.error as { detail?: unknown } | undefined)?.detail, hb)
    }
    const result: ChatResult = { ok: out.ok, text: out.text, tries: 1, ...(out.error ? { error: out.error } : {}), ...(out.aborted ? { aborted: true } : {}), ...(out.finish ? { finish: out.finish } : {}) }
    const claims = (rec.response as { artifacts?: unknown } | undefined)?.artifacts
    let files: Awaited<ReturnType<typeof ingestBridgeFiles>> | undefined
    const counted = (out.record.media?.images ?? 0) + (out.record.media?.downloads ?? 0)
    const making = o.step === 'respond' || o.step === 'synthesize'
    if (making && out.record.status === 'done' && ((Array.isArray(claims) && claims.length) || counted)) {
      const sink = new ArtifactSink({ uid: this.uid, cid: this.cid, tid: this.tid, eid: eref.id, anonymous: this.anonymous, blobs: this.blobs, cache: this.cache })
      files = Array.isArray(claims) && claims.length ? await ingestBridgeFiles(this.blobs, sink, { ownerUid: this.uid, requestId, site }, claims) : { artifacts: [], read: [], lines: [] }
      await sink.settle()
      // §14.7: what the page held but did not travel: recorded lost ('not-carried'), never silently absent.
      const missed = await notCarried(sink, site, out.record.media, files.artifacts)
      if (missed.length) {
        files.artifacts.push(...missed)
        files.lines.push(`the site made ${missed.length} file${missed.length === 1 ? '' : 's'} that could not be brought back (${missed.map((a) => a.kind).join(', ')})`)
      }
      await sink.settle()
    }
    const artifacts = files?.artifacts.length ? files.artifacts : undefined
    // The grades and the synthesis sent in this same leg resolve the answer's parts here (a later
    // leg reloads them from the event): without it they read "unavailable".
    if (artifacts) this.registry.set(eref.id, artifacts)
    // §14.7: no text and no file stored: the seat fails (the site's media are counted, never an empty answer).
    if (result.ok && !result.text.trim() && !stored(artifacts).length) {
      result.ok = false
      result.error = emptyAnswerLine(out.record.media)
    }
    const s = o.settle?.(result, eref.id, artifacts ?? []) ?? {}
    // Our own lines written when the event was created (§14.7d why it went without acting) come first;
    // §14.10 a long run's whole trail so far (its start's and earlier checks' items) is kept.
    const before = ((await eref.get().catch(() => undefined))?.get('trace') as TraceItem[] | undefined) ?? []
    const ours = longCall ? before : before.filter((t) => /^bloomwinnow:/.test(t.text ?? ''))
    const trace = [...ours, ...(await itemsOf(ref).catch(() => [] as TraceItem[]))]
    for (const line of files?.lines ?? []) trace.push({ kind: 'status', at: Timestamp.now(), text: `bloomwinnow: ${line}` })
    for (const text of ownerAnswerLines(out)) trace.push({ kind: 'status', at: Timestamp.now(), text })
    if (out.programTrace?.length) trace.push(...out.programTrace)
    // §15.18 a harness-default seat: the model its answer read back, as the event's model (the run view reads it).
    const readBack = isHarnessDefault(o.to.model) ? ranModel(out.record.by) : undefined
    const patch: Record<string, unknown> = {
      status: s.status ?? (result.ok ? 'ok' : 'error'),
      response: { text: result.text, ...(readBack ? { model: readBack } : {}), ...(result.finish ? { finish: result.finish } : {}), ...(artifacts ? { artifacts } : {}), ...(out.actions ? { actions: out.actions } : {}), ...(out.actionsCut ? { actionsCut: true } : {}), ...(out.links ? { links: out.links } : {}), ...(out.linksTruncated ? { linksTruncated: true } : {}), ...(out.linksDropped ? { linksDropped: out.linksDropped } : {}), ...(out.linksRead === false ? { linksRead: false } : {}), ...(out.chips ? { chips: out.chips } : {}), ...ownerAnswersKept(out) },
      receivedAt: Timestamp.now(),
      trace,
      'bridge.status': out.record.status,
      ...(out.record.by ? { 'bridge.by': out.record.by } : {}),
      ...(out.record.input ? { 'bridge.input': out.record.input } : {}),
      ...(out.record.reply ? { 'bridge.reply': out.record.reply } : {}),
      ...(out.record.finish ? { 'bridge.finish': out.record.finish } : {}),
      ...Object.fromEntries((['code', 'kind', 'artifacts', 'media', 'retry', 'sent', 'retryAfter', 'address', 'openedAt', 'startedAt', 'finishedAt', 'until', 'usage', 'kept'] as const).filter((k) => out.record[k] !== undefined).map((k) => [`bridge.${k}`, out.record[k]])),
      ...(placed ? { 'bridge.passedOver': placed.passedOver, ...(surface ? { 'bridge.surface': surface, 'bridge.site': surface } : {}) } : {}),
    }
    const error = s.error ?? (result.ok ? undefined : result.error)
    if (error) patch.error = error
    if (s.parsed) patch.parsed = s.parsed
    await eref.update(patch)
    // The event holds the result: the inbox objects go (the one-day lifecycle catches the rest).
    for (const p of files?.read ?? []) await this.blobs.remove(p).catch((e) => logger.warn('bridge inbox delete failed', { path: p, error: (e as Error).message }))
    // §14.7d never twice: a request that carried `acting: true` is not sent again; §14.10 nor is a
    // long run's start or check (a second start would begin a second research run).
    const acted = (rec.body as Record<string, unknown> | undefined)?.[ACTING] === true
    if (acted) await this.noteActedBeyond(o.to.id, out.record.by)
    this.notePinned(o.to.id, o.step, out.record.by)
    // §14.11 a program surface's request (written with a lane) has its own rule for one more try (programRetry).
    // §15.30 nor is a request for the code: before Send the ask goes on to Antigravity, after it nobody sends it again.
    const again = !longCall && sentAgain({ ...out.record, acting: acted, ...(isByCode(body) ? { driver: BY_CODE } : {}) }, { program: !!laneOf(rec[LANE]) })
    const wait = again ? retryWaitMs(out.record) : undefined
    const ran = !result.ok ? allowanceOf({ site: surface ?? site, code: out.record.code, kind: out.record.kind, until: out.record.until }) : undefined
    const lost = !result.ok && !ran ? (nodeLostOf({ site: surface ?? site, code: out.record.code }) ?? notServedOf({ site: surface ?? site, code: out.record.code, kind: out.record.kind }) ?? elsewhereOf({ site: surface ?? site, code: out.record.code, kind: out.record.kind }) ?? codePassedOf({ site: surface ?? site, code: out.record.code, kind: out.record.kind })) : undefined
    return { eid: eref.id, result, ...(artifacts ? { artifacts } : {}), ...(again ? { retry: true } : {}), ...(wait ? { retryWait: { ms: wait, closedAt: Date.now() } } : {}), ...(ran ? { allowance: ran } : {}), ...(lost ? { lost } : {}), ...(placed ? { placed } : {}) }
  }

  /**
   * §14.10 a long run answered `running` (its start, or a check): the run's id, its `retryAfter`
   * and when our next check is due go on the event (once for each such answer; a later leg finds
   * them there), with what the run asked before it started; then the call waits, parked, for the
   * check that checkLongRuns writes no sooner than that time. A check already written for the
   * event is followed instead. The wait is never held open in a running function.
   */
  private async longRunning(o: CallOpts, eref: DocumentReference, requestId: string, site: string, rec: Record<string, unknown>): Promise<Called> {
    const ev = (await eref.get()).data() as Event | undefined
    const current = ev?.bridge?.requestId
    if (current && current !== requestId) return this.bridgeWait(o, eref, current, site)
    const long = ev?.bridge?.long ?? {}
    const run = typeof rec.run === 'string' && /^[0-9a-f]{8,64}$/i.test(rec.run) ? rec.run : long.run
    // §14.12 (multi-node §10.7) the answer that says `running` names its node beside `run`; kept, and sent on every check of this run. Absent: as before.
    const node = runNodeOf(rec, long.node)
    const fail = async (error: string): Promise<Called> => {
      const result: ChatResult = { ok: false, text: '', error, tries: 1 }
      const s = o.settle?.(result, eref.id, []) ?? {}
      await eref.update({ status: s.status ?? 'error', error: s.error ?? error, receivedAt: Timestamp.now(), 'bridge.status': String(rec.status ?? '') })
      return { eid: eref.id, result }
    }
    if (!run) return fail('bridge: the research run was answered running without its run id')
    if (this.overtime) return fail(`bridge: the research run sent no report within the turn's ${turnMaxOf(this.turn.council) / 60_000} minutes`)
    const retryAfter = Math.min(3600, Math.max(30, Number(rec.retryAfter) || 300))
    const ms = (v: unknown) => (v instanceof Timestamp ? v.toMillis() : undefined)
    let checkAt = long.runningRequestId === requestId ? ms(long.nextCheckAt) : undefined
    if (checkAt === undefined) {
      checkAt = (ms(rec.finishedAt) ?? ms(rec.updatedAt) ?? Date.now()) + retryAfter * 1000
      const rref = requestsOf(this.db, this.uid).doc(requestId)
      const items = await itemsOf(rref).catch(() => [] as TraceItem[])
      const fromItems = ((await rref.collection('items').get().catch(() => undefined))?.docs ?? []).map((d) => askedOf(d.data())).filter((a): a is NonNullable<ReturnType<typeof askedOf>> => !!a)
      const besides = [...(Array.isArray(rec.trace) ? rec.trace : [])].map(askedOf).filter((a): a is NonNullable<ReturnType<typeof askedOf>> => !!a)
      const asked = [...fromItems, ...besides]
      const at = Timestamp.now()
      const line = `bloomwinnow: ${long.run ? 'still researching' : 'researching'} at ${site}; next check no sooner than ${new Date(checkAt).toISOString().slice(11, 16)}Z (the bridge's retryAfter, ${retryAfter} s)`
      await eref.update({
        'bridge.status': RUNNING_STATUS,
        'bridge.long.run': run,
        'bridge.long.retryAfter': retryAfter,
        'bridge.long.nextCheckAt': Timestamp.fromMillis(checkAt),
        'bridge.long.runningRequestId': requestId,
        ...(node ? { 'bridge.long.node': node } : {}),
        ...(long.startedAt ? {} : { 'bridge.long.startedAt': at }),
        ...(asked.length ? { 'bridge.long.asked': [...(long.asked ?? []), ...asked.map((a) => ({ at: Timestamp.fromMillis(a.at), asked: a.asked, answered: a.answered }))] } : {}),
        trace: [...((ev?.trace as TraceItem[] | undefined) ?? []), ...items, ...besides.map((a) => ({ kind: 'status' as const, at: Timestamp.fromMillis(a.at), text: askedLine(a) })), { kind: 'status' as const, at, text: line }],
      })
    }
    return this.awaitExternal<Called>({ kind: 'bridge', peerId: o.to.id, step: o.step, eventId: eref.id, requestId: '', site, long: { run, checkAt } }, new Promise<never>(() => {}), () => {})
  }

  /**
   * One media generation (§13.6) as a call result: the provider's files as media for the
   * store, its reported cost as usage, its submit/poll/download lines as the trace.
   */
  private async mediaCall(
    o: CallOpts,
    m: NonNullable<ReturnType<Run['mediaOf']>>,
    prompt: string,
    promptField: string,
    until: number,
    signal: AbortSignal,
    maxBytes: number,
    onTrace: (items: TraceItem[], loops: number, toolCalls: number) => void,
    /** fal: the key for this call, when PAYMENTS_PROFILE is on. */
    paid?: PaidKey,
  ): Promise<MediaCallResult> {
    const key = m.provider === 'fal' ? (paid ? (paid.ok ? paid.key : undefined) : this.falKey.key) : m.payer === 'bloomwinnow' ? secretValue(OPENROUTER_KEY) : this.key
    const items: TraceItem[] = []
    if (!key)
      return {
        ok: false,
        text: '',
        error: m.provider === 'fal' ? `fal: ${(paid && !paid.ok ? paid.why : this.falKey.message) ?? keyMissing('fal', FAL_LABEL)} (this seat never falls back to another payer)` : 'no OpenRouter key for this media seat',
        tries: 0,
        trace: items,
        loops: 1,
        toolCalls: 0,
      }
    const r: MediaResult = await runMedia({
      provider: m.provider,
      wire: m.wire,
      model: o.to.model!,
      prompt,
      key,
      ...(m.gen ? { gen: m.gen } : {}),
      signal,
      until,
      maxBytes,
      promptField,
      onLog: (lines) => {
        while (items.length < lines.length) items.push({ kind: 'status', at: Timestamp.now(), text: lines[items.length]! })
        onTrace(items, 1, 0)
      },
    })
    const files: ChatMedia[] = r.files.map((f) => ({
      kind: f.kind,
      ...(f.bytes ? { bytes: f.bytes } : {}),
      ...(f.url !== undefined ? { url: f.url } : {}),
      ...(f.mime ? { mime: f.mime } : {}),
      name: f.name,
      how: f.bytes && !f.url ? 'inline' : 'url',
      from: m.provider === 'fal' ? 'fal.media' : 'openrouter.ai',
    }))
    return {
      ok: r.ok,
      text: r.text,
      ...(r.error ? { error: r.error } : {}),
      ...(r.aborted ? { aborted: true } : {}),
      ...(r.raw ? { raw: r.raw } : {}),
      ...(r.cost !== undefined ? { usage: { prompt: 0, completion: 0, cost: r.cost } } : {}),
      ...(files.length ? { media: files } : {}),
      ...(r.pending ? { pending: r.pending } : {}),
      ...(r.costLookup ? { costLookup: r.costLookup } : {}),
      tries: 1,
      trace: r.log.map((text, i) => items[i] ?? { kind: 'status', at: Timestamp.now(), text }),
      loops: 1,
      toolCalls: 0,
    }
  }

  /** Store a chat reply's generated media: data URIs decoded, vendor URLs fetched once (§13.1 Fetching). */
  private storeMedia(sink: ArtifactSink, media: ChatMedia[]) {
    return storeMedia(sink, media, this.ctrl.signal)
  }

  // ------------------------------------------------------------ secretary gate (§9)

  /**
   * Classify one respond or grade reply. Deterministic first: no text and no stored artifact
   * is 'empty' with no call; a stored artifact with under 200 characters of text is 'answer'
   * with no call (§13.3). A failed or unreadable gate call is 'answer' (fail open; its error
   * event stays). Otherwise the secretary sees the text, a manifest line per artifact, and
   * the artifacts it perceives.
   */
  private async gate(
    peer: Peer,
    step: 'respond' | 'grade',
    forEventId: string,
    text: string,
    gradingInstruction?: string,
    output?: OutputRef,
  ): Promise<{ kind: GateKind; reason: string; reply?: string }> {
    const kept = stored(output?.artifacts).length
    if (isEmptyText(text) && !kept) return { kind: 'empty', reason: 'no usable text' }
    if (kept && text.trim().length < ARTIFACT_ANSWER_CHARS) return { kind: 'answer', reason: `${kept} artifact${kept === 1 ? '' : 's'} and little text: an answer without a gate call` }
    const sec = this.turn.council.secretary
    if (!sec.model) return { kind: 'answer', reason: 'no secretary to gate with' }
    let verdict: { kind: GateKind; reason: string; reply?: string } = { kind: 'answer', reason: 'gate call failed; passed through' }
    // One window for the whole gate (both attempts and their cascades): it fails open anyway.
    const until = Date.now() + GATE_WINDOW_MS
    const unseen = this.unseenFiles(sec)
    const messages = gatePrompt(this.promptIn, text, { step, ...(gradingInstruction ? { gradingInstruction } : {}), ...(output?.artifacts?.length ? { output } : {}), perceive: this.perceiveOf(sec), ...(unseen.length ? { unseen } : {}) })
    // A reasoning secretary can spend the whole 1k budget thinking and return no text; one
    // retry with room to finish if the window allows, then fail open.
    for (const [attempt, max_tokens] of [[1, GATE_MAX_TOKENS], [2, GATE_SALVAGE_MAX_TOKENS]] as const) {
      let again = false
      await this.call({
        until,
        step: 'gate',
        from: { role: 'secretary', peerId: sec.id, label: 'secretary' },
        to: sec,
        messages,
        params: { temperature: 0, max_tokens },
        ...(attempt === 1 ? { room: GATE_ROOM_TOKENS } : {}),
        attempt,
        parsed: { gate: { peerId: peer.id, forEventId } },
        settle: (r, _eid, _arts, recorded) => {
          const g = r.ok ? parseGate(finalAnswer(r.text) || r.text) : null
          if (r.ok && !g && !r.text.trim() && r.finish === 'length' && attempt === 1) {
            again = recorded ? /retrying with more room/.test(recorded.error ?? '') : until - Date.now() >= MIN_ATTEMPT_MS
            const error = again ? 'no text within max_tokens; retrying with more room' : 'no text within max_tokens; gate window closed, passed through'
            return { status: 'error', error, parsed: { gate: { peerId: peer.id, forEventId } } }
          }
          if (g) verdict = g
          else if (r.ok) verdict = { kind: 'answer', reason: 'gate reply had no verdict; passed through' }
          const gate: GateVerdict = { peerId: peer.id, forEventId, kind: verdict.kind, reason: verdict.reason }
          if (verdict.reply) gate.reply = verdict.reply
          return { parsed: { gate }, ...(r.ok && !g ? { error: 'no verdict in the gate reply; treated as answer' } : {}) }
        },
      })
      if (!again) break
    }
    return verdict
  }

  /** A single-answer turn's one answer: that seat's last successful respond event, with its id. */
  private async onlyAnswer(turn: DocumentReference, peerId: string): Promise<(Event & { id: string }) | undefined> {
    const evs = (await turn.collection('events').where('to.peerId', '==', peerId).where('step', '==', 'respond').get()).docs
      .map((d) => ({ ...(d.data() as Event), id: d.id }))
      .filter((e) => e.status === 'ok' && (finalAnswer(e.response?.text ?? '') || e.response?.artifacts?.length))
      .sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0))
    return evs[0]
  }

  /** §13.9: store the turn's uploaded files as its artifacts, idempotently, before any seat is called. */
  private async ingestAttachments() {
    const list = [...(this.turn.attachments ?? [])]
    if (!list.some((a) => a.upload && !a.artifact)) return
    for (const [i, a] of list.entries()) {
      if (a.artifact || !a.upload) continue
      this.check()
      list[i] = { ...a, artifact: await ingestOne(this.blobs, { uid: this.uid, cid: this.cid, tid: this.tid, anonymous: this.anonymous }, a, i) }
      await this.tref.update({ attachments: list })
    }
    this.turn.attachments = list
  }

  /** The secretary's re-call after a question: original messages + the question + its answer. */
  private recallMessages(messages: ChatMessage[], question: string, reply: string | undefined): ChatMessage[] {
    return [...messages, { role: 'assistant', content: question }, { role: 'user', content: reply || DEFAULT_REPLY }]
  }

  /** §13.6: a media seat whose job is still running when respond ends (Turn.generating). */
  /** Arrivals are appended in order (one write after another). */
  private recordArrival(peerId: string) {
    this.arrivalChain = this.arrivalChain.then(() => this.tref.update({ arrivals: FieldValue.arrayUnion(peerId) }).catch((e) => logger.warn('arrival write failed', { error: (e as Error).message })))
  }

  private generatingCount = 0
  private async markGenerating(peerId: string, eventId: string) {
    this.generatingCount++
    await this.tref.update({ generating: FieldValue.arrayUnion({ peerId, eventId }) }).catch((e) => logger.warn('generating write failed', { error: (e as Error).message }))
  }

  /** Record a peer as not gradable this turn, as it happens. */
  private async drop(peerId: string, kind: 'refusal' | 'empty' | 'error', reason: string, eventId: string) {
    const entry: NonNullable<Turn['dropped']>[number] = { peerId, kind, reason: reason.slice(0, 500), eventId }
    await this.tref.update({ dropped: FieldValue.arrayUnion(entry) }).catch((e) => logger.warn('drop write failed', { error: (e as Error).message }))
  }

  // ------------------------------------------------------------ respond + grade cadence

  /**
   * §13.3 skip rule: the items of a batch this grader perceives whole. A cell it cannot
   * perceive is not asked for and is recorded as skipped (not a grade).
   */
  private perceivable(grader: Peer, items: Array<GradeItem & { retest: boolean }>): Array<GradeItem & { retest: boolean }> {
    // §14.9: per artifact: a bridge grader's count is used across the batch in order; its own
    // answer takes no place (its self-grade never counts): its pictures go as lines, never skipped.
    const counted = this.bridgeTakesOf(grader, 'grade')
    const seen = this.seenLists(grader, 'grade', items.map((it) => (counted && it.peerId === grader.id ? it.artifacts?.filter((a) => a.kind === 'text') : it.artifacts)))
    return items.filter((it, i) => {
      const reason = seen[i]?.reason
      if (!reason) return true
      if (!this.skipped.some((c) => c.graderPeerId === grader.id && c.peerId === it.peerId)) this.skipped.push({ graderPeerId: grader.id, peerId: it.peerId, reason })
      return false
    })
  }

  /**
   * §13.3 enough judges: the seats that can grade and perceive every output. With fewer than
   * two, the line the turn shows instead of a ranking; undefined when judging can go on.
   */
  private unjudgedLine(list: Arrived[]): string | undefined {
    // Surrogates count as their seats' graders (§13.8).
    const graders = list.map((a) => this.graderOf(a.peer)).filter((g): g is Peer => !!g)
    // §14.9: each output on its own (a grader's batches may hold them apart), per artifact.
    const sight = (g: Peer) => this.seenLists(g, 'grade', list.map((b) => b.artifacts), false)
    const judges = graders.filter((g) => sight(g).every((r) => !r))
    if (judges.length >= 2) return undefined
    const kinds = new Set<ArtifactKind>()
    for (const g of graders) for (const r of sight(g)) if (r) kinds.add(r.kind)
    const k = [...kinds][0]
    if (!k) return `fewer than two seats here can grade: add seats whose models answer in text`
    return `${judges.length ? 'only one seat' : 'no seat'} here can judge ${plural(k)}: add seats whose models accept ${plural(k)}`
  }

  private async respondAndGrade(): Promise<
    | { mode: 'grade'; list: Arrived[]; parsed: Array<{ grader: string; grades: ParsedGrade[] }> }
    | { mode: 'single'; only: Arrived }
    | { mode: 'unjudged'; line: string }
  > {
    const { peers, level } = this.turn.council
    const arrived = new Map<string, Arrived>()
    // Seeded so a later leg forms the same retest pairs (§14.4).
    const cadence = new Cadence(level, seeded(`${this.tid}|cadence`))
    const tasks: Array<Promise<{ grader: string; grades: ParsedGrade[] }>> = []
    // §13.9 sight rule: a grader that cannot see the prompt's files grades nothing when a grader
    // that can has arrived. Until respond ends that is not known, so its batches wait here.
    let promptRule: 'pending' | 'sighted' | 'none' = this.promptFiles().length ? 'pending' : 'none'
    const held: Array<{ grader: Peer; items: Array<GradeItem & { retest: boolean }> }> = []
    const start = (grader: Peer, raw: Array<GradeItem & { retest: boolean }>) => {
      const blind = this.unseenFiles(grader, 'grade').length > 0
      if (blind && promptRule === 'pending') return void held.push({ grader, items: raw })
      if (blind && promptRule === 'sighted') {
        for (const it of raw) if (!this.skipped.some((c) => c.graderPeerId === grader.id && c.peerId === it.peerId)) this.skipped.push({ graderPeerId: grader.id, peerId: it.peerId, reason: 'prompt' })
        return
      }
      const items = this.perceivable(grader, raw)
      if (items.length) tasks.push(this.track(this.grade(grader, items, blind)))
    }
    const launch = (batches: Batch[]) => {
      if (this.stopReason) return
      for (const b of batches) {
        const g = arrived.get(b.grader)!
        // A generator seat grades through its surrogate (§13.8); without one it answers only.
        const grader = this.graderOf(g.peer)
        if (!grader) continue
        start(
          grader,
          b.items.map((it) => {
            const a = arrived.get(it.peerId)!
            return { peerId: it.peerId, text: a.text, eventId: a.eventId, ...(a.artifacts ? { artifacts: a.artifacts } : {}), retest: !!it.retest }
          }),
        )
      }
    }
    const sec = this.turn.council.secretary

    // §17 a visitor of an approved site watches the clock: once two seats have answered, the others get as long again. An agent at work is waited for.
    const enough = this.turn.site && this.anonymous && peers.every((p) => viaOf(p) === 'cascade') ? enoughAnswers(() => this.answersIn.abort(), undefined, peers.some((p) => p.carry) ? CARRIED_LONE_MS : undefined) : undefined
    const history = this.history
    await Promise.all(
      peers.map(async (peer) => {
        // §14.4: a seat that ends without arriving releases the seats recorded after it.
        let came = false
        try {
        // §15.9 a raw turn sends the caller's messages and params as given; any other turn is unchanged.
        const { messages, params } = respondOf(this.turn, () => ({
          messages: respondMessages(this.promptIn, history, this.perceiveOf(peer), this.perceiveOf(peer, 'respond')),
          params: { ...this.grounding(peer), ...this.mediaParams(peer) },
        }))
        const ask = (from: Event['from'], msgs: ChatMessage[], attempt?: number, recall?: boolean) =>
          this.call({
            step: 'respond',
            from,
            to: peer,
            messages: msgs,
            params,
            ...(attempt ? { attempt } : {}),
            ...(recall ? { recall } : {}),
            ...(this.mediaOf(peer) ? { mediaPrompt: this.turn.prompt } : {}),
            settle: (r, _eid, arts) => (r.ok && !finalAnswer(r.text) && !stored(arts).length ? { status: 'error', error: 'empty response' } : {}),
          })
        let { eid, result, artifacts, awaiting } = await ask({ role: 'user', label: 'you' }, messages)
        let text = finalAnswer(result.text)
        let recalled = false
        for (;;) {
          // §13.6: a media job still running: not ranked, shown as still generating; the sweep fetches it.
          if (awaiting) return this.markGenerating(peer.id, eid)
          if (this.parking) throw new Parked()
          if (this.stopReason) return
          if (!result.ok) return this.drop(peer.id, 'error', result.error ?? 'the call failed', eid)
          const g = await this.gate(peer, 'respond', eid, text, undefined, { text, eventId: eid, ...(artifacts ? { artifacts } : {}) })
          const d = decide({ ok: true, text, kind: g.kind, recalled, artifacts: stored(artifacts).length })
          if (d.action === 'proceed') break
          if (d.action === 'drop') {
            const reason = recalled && g.kind === 'question' ? `asked again after the secretary's reply: ${g.reason}` : g.reason
            // chat\*@free: a refusal moves the seat to the next model, which answers afresh.
            if (d.kind === 'refusal' && viaOf(peer) === 'cascade' && (await this.substitute(peer, `refused: ${reason}`, undefined, undefined, this.entryOfEvent.get(eid)))) {
              ;({ eid, result, artifacts, awaiting } = await ask({ role: 'user', label: 'you' }, messages))
              text = finalAnswer(result.text)
              recalled = false
              continue
            }
            return this.drop(peer.id, d.kind, reason, eid)
          }
          // question: the secretary answers on the user's behalf; the peer is re-called once.
          recalled = true
          ;({ eid, result, artifacts, awaiting } = await ask({ role: 'secretary', peerId: sec.id, label: 'secretary' }, this.recallMessages(messages, text, g.reply), 2, true))
          text = finalAnswer(result.text)
        }
        // §14.4: arrive in the recorded order (a later leg forms the same grade batches).
        await this.arrivalGate.ready(peer.id)
        if (!this.arrivalGate.recordedHas(peer.id)) this.recordArrival(peer.id)
        arrived.set(peer.id, { peer, text, model: this.shownModel(peer), eventId: eid, ...(artifacts ? { artifacts } : {}) })
        this.answerOf.set(peer.id, eid)
        came = true
        this.arrivalGate.settle(peer.id)
        enough?.answered()
        launch(cadence.arrive(peer.id))
        } finally {
          if (!came) this.arrivalGate.settle(peer.id)
        }
      }),
    ).finally(() => enough?.over())
    this.check()
    // Council order, so engine input-order tie-breaks follow the chips.
    const order = peers.map((p) => p.id)
    const list = order.filter((id) => arrived.has(id)).map((id) => arrived.get(id)!)
    const next = afterRespond(list.length)
    // Every answer still generating (§13.6): the turn ends shown, its results arrive on their events.
    if (next === 'none' && this.generatingCount) return { mode: 'unjudged', line: 'still generating: the results arrive on their events when the jobs finish' }
    if (next === 'none') throw new Error('no gradable response')
    if (next === 'single') return { mode: 'single', only: list[0]! }
    this.answersOnly = list.filter((a) => !this.graderOf(a.peer)).map((a) => a.peer.id)
    // §13.9: respond is over. A sighted grader arrived: the held blind batches become skipped
    // cells ('prompt'). None did: everyone grades on the manifest lines, and the turn is partial.
    if (promptRule === 'pending') {
      const seats = list.flatMap((a) => {
        const g = this.graderOf(a.peer)
        return g ? [{ id: a.peer.id, model: a.model, unseen: this.unseenFiles(g, 'grade') }] : []
      })
      const sight = sightAfterRespond(seats)
      promptRule = sight.rule
      this.partialLines.push(...sight.lines)
      this.soleSighted = sight.sole
      for (const h of held.splice(0)) start(h.grader, h.items)
    }
    const line = this.unjudgedLine(list)
    if (line) {
      // Grade batches the cadence launched early still finish and keep their events; nothing is ranked.
      await Promise.all(tasks)
      return { mode: 'unjudged', line }
    }

    await this.tref.update({ status: 'grading' })
    launch(cadence.finish(order))
    // §17 a visitor of an approved site watches the clock: once two seats have graded, the others get a few seconds more.
    if (this.turn.site && this.anonymous) void enoughGrades(tasks, () => this.gradesIn.abort())
    const results = await Promise.all(tasks)
    return { mode: 'grade', list, parsed: results }
  }

  /**
   * One grader's batch: up to three attempts (salvage on empty or capped output), then the
   * gate on a reply that does not parse in full, then secretary extraction for what is missing.
   */
  private async grade(grader: Peer, batch: Array<GradeItem & { retest: boolean }>, promptBlind = false): Promise<{ grader: string; grades: ParsedGrade[] }> {
    // The shuffle is seeded by the batch, so a later leg sends (and recognizes) the same prompt.
    const built = gradingPrompt(this.promptIn, this.history, batch, seeded(`${this.tid}|${keyOf(grader)}|${batch.map((b) => b.peerId).join(',')}`), this.perceiveOf(grader, 'grade'))
    const { labels, partial } = built
    // §13.9: graded without seeing the prompt's files (no grader could): every cell is partial;
    // so is every cell of a grader that saw a prompt PDF only as its first pages (§13.3).
    if (promptBlind || this.promptPagesCut(grader).length) for (const b of batch) partial.add(b.peerId)
    // An agent grader has a workspace and tools: tell it this step is judging, not the task
    // (a goose grader once redid the task and wrote files on its grade event). The grading
    // template itself stays byte-identical.
    const messages: ChatMessage[] = viaOf(grader) === 'runner' || viaOf(grader) === 'hermes' || viaOf(grader) === 'agent' ? [{ role: 'system', content: AGENT_GRADER_NOTE }, ...built.messages] : built.messages
    const allLabels = Object.keys(labels)
    // A provider that rejects a response's media gets it as a line on one retry: that cell is
    // judged on a partly seen output (§13 fix), so its grade is partial.
    const peerOfEvent = new Map(batch.filter((b) => b.eventId).map((b) => [b.eventId!, b.peerId]))
    const onStripped = (parts: Array<{ eventId: string }>) => {
      for (const p of parts) {
        const peer = peerOfEvent.get(p.eventId)
        if (peer) partial.add(peer)
      }
    }
    const retest = new Set(batch.filter((b) => b.retest).map((b) => b.peerId))
    const toParsed = (found: Record<string, Judgment>): ParsedGrade[] =>
      Object.entries(found).map(([label, j]) => {
        const peerId = labels[label]!
        const g: ParsedGrade = { label, peerId, grade: j.grade, favorable: j.favorable, unfavorable: j.unfavorable }
        if (peerId === grader.id) g.selfGrade = true
        if (retest.has(peerId)) g.retest = true
        // §13.1: judged with a lost artifact in place of its bytes.
        if (partial.has(peerId)) g.partial = true
        return g
      })
    const none = { grader: grader.id, grades: [] as ParsedGrade[] }
    // A grader's reply is its text plus any text artifacts it wrote (an agent may write its
    // judgments to a file, §13.1 totality): the parser and the gate read both.
    const replyOf = (r: ChatResult, arts: Artifact[] | undefined) =>
      [r.text, ...stored(arts).filter((a) => a.kind === 'text' && a.text).map((a) => a.text!)].filter((t) => t.trim()).join('\n\n')
    const params = (attempt: number) => ({
      temperature: attempt === 1 ? 0 : SALVAGE_TEMPERATURE,
      max_tokens: GRADE_MAX_TOKENS,
      ...this.grounding(grader),
    })
    /** Settle for a grade attempt: a full parse is recorded at once; otherwise later, after the gate. */
    const settle = (attempt: number, salvage: boolean) => (r: ChatResult, _eid: string, arts: Artifact[]) => {
      if (!r.ok) return {}
      const reply = replyOf(r, arts)
      const full = parseJudgments(reply, allLabels)
      const capped = r.finish === 'length' || (r.finish === undefined && !full)
      const empty = !reply.trim()
      if (full) return { status: (capped ? 'salvaged' : 'ok') as EventStatus, parsed: { graderPeerId: grader.id, grades: toParsed(full) } }
      if (salvage && (empty || capped) && attempt < 3)
        return { status: 'error' as EventStatus, error: empty ? 'empty output; salvage retry' : r.finish === 'length' ? 'hit max_tokens; salvage retry' : 'stream ended without a finish reason and the reply does not parse; salvage retry' }
      if (empty) return { status: 'error' as EventStatus, error: salvage ? 'empty output after salvage retries' : 'empty output' }
      return { status: (capped && Object.keys(parsePartial(reply, allLabels)).length ? 'salvaged' : 'ok') as EventStatus }
    }

    let eid = ''
    let result: ChatResult = { ok: false, text: '', tries: 0 }
    let artifacts: Artifact[] | undefined
    let reply = ''
    let attempt: 1 | 2 | 3 = 1
    // What the attempts send: after a reply cut off mid-stream on a call carrying media, the
    // salvage retry goes without the media (a host failing on an image cuts its stream too).
    let sending = messages
    let stripped: CallOpts['stripped']
    for (attempt of [1, 2, 3] as const) {
      if (this.parking) throw new Parked()
      if (this.stopReason) return none
      ;({ eid, result, artifacts } = await this.call({
        step: 'grade',
        from: { role: 'council', peerId: grader.id, label: this.modelOf(grader) },
        to: grader,
        messages: sending,
        params: params(attempt),
        blind: labels,
        onStripped,
        attempt,
        ...(stripped ? { stripped } : {}),
        settle: settle(attempt, true),
      }))
      if (!result.ok) return none
      reply = replyOf(result, artifacts)
      const full = parseJudgments(reply, allLabels)
      if (full) return { grader: grader.id, grades: toParsed(full) }
      const salvageAgain = (!reply.trim() || result.finish === 'length' || result.finish === undefined) && attempt < 3
      if (!salvageAgain) break
      if (result.finish === undefined && reply.trim() && !stripped && sentKinds(sending, this.resolver).size) {
        const s = stripMedia(sending)
        if (s.stripped.length) {
          onStripped?.(s.stripped)
          logger.info('grade cut off on a call carrying media; salvaging without it', { cid: this.cid, tid: this.tid, grader: grader.id, after: eid, parts: s.stripped.length })
          sending = s.messages
          stripped = { after: eid, labels: s.stripped.map((p) => p.label) }
        }
      }
    }

    // The reply did not parse in full: is it a judgment set at all?
    let text = finalAnswer(reply) || reply
    const instruction = plainText(messages.find((m) => m.role === 'user')!.content)
    let recalled = false
    for (;;) {
      if (this.parking) throw new Parked()
      if (this.stopReason) return none
      const g = await this.gate(grader, 'grade', eid, text, instruction)
      const d = decide({ ok: true, text, kind: g.kind, recalled })
      if (d.action === 'proceed') break
      if (d.action === 'drop') {
        // chat\*@free: a grader that refuses is replaced and the batch is sent again.
        if (d.kind === 'refusal' && viaOf(grader) === 'cascade' && (await this.substitute(grader, `refused to grade: ${g.reason}`, undefined, undefined, this.entryOfEvent.get(eid)))) {
          ;({ eid, result, artifacts } = await this.call({
            step: 'grade',
            from: { role: 'council', peerId: grader.id, label: this.modelOf(grader) },
            to: grader,
            messages,
            params: params(1),
            blind: labels,
        onStripped,
            settle: settle(1, false),
          }))
          if (!result.ok) return none
          reply = replyOf(result, artifacts)
          const full = parseJudgments(reply, allLabels)
          if (full) return { grader: grader.id, grades: toParsed(full) }
          text = finalAnswer(reply) || reply
          recalled = false
          continue
        }
        return none // the gate event says why the column is empty
      }
      recalled = true
      const re: 2 | 3 = attempt < 3 ? ((attempt + 1) as 2 | 3) : 3
      ;({ eid, result, artifacts } = await this.call({
        step: 'grade',
        from: { role: 'secretary', peerId: this.turn.council.secretary.id, label: 'secretary' },
        to: grader,
        messages: this.recallMessages(messages, text, g.reply),
        recall: true,
        params: params(re),
        blind: labels,
        onStripped,
        attempt: re,
        settle: settle(re, false),
      }))
      if (!result.ok) return none
      reply = replyOf(result, artifacts)
      const full = parseJudgments(reply, allLabels)
      if (full) return { grader: grader.id, grades: toParsed(full) }
      text = finalAnswer(reply) || reply
    }

    // An answer that parsed only in part: record what parsed, then extraction for the rest.
    const found = parsePartial(reply, allLabels)
    const gradeEid = eid
    await this.tref
      .collection('events')
      .doc(gradeEid)
      .update({ parsed: { graderPeerId: grader.id, grades: toParsed(found) } })
      .catch((e) => logger.warn('parsed write failed', { error: (e as Error).message }))
    const missing = allLabels.filter((l) => !found[l])
    const sec = this.turn.council.secretary
    if (missing.length && reply.trim() && sec.model && !this.stopReason) {
      await this.call({
        step: 'extract',
        from: { role: 'secretary', peerId: sec.id, label: 'secretary' },
        to: sec,
        messages: extractionPrompt(reply, missing),
        params: { temperature: 0, max_tokens: EXTRACT_MAX_TOKENS },
        blind: labels,
        onStripped,
        parsed: { graderPeerId: grader.id, forEventId: gradeEid },
        settle: (r) => {
          if (!r.ok) return {}
          const got = parsePartial(r.text, missing)
          for (const [l, j] of Object.entries(got)) found[l] = j
          return {
            parsed: { graderPeerId: grader.id, forEventId: gradeEid, grades: toParsed(got) },
            ...(Object.keys(got).length ? {} : { error: 'extraction found no judgments' }),
          }
        },
      })
    }
    return { grader: grader.id, grades: toParsed(found) }
  }
  // ------------------------------------------------------------ synthesis by a generator seat (§13.8)

  /**
   * The rank-1 (or next) seat is a generator: its surrogate, sent every ranked response whole
   * and the shared synthesis instruction, writes the brief; the generator runs it once. Both
   * calls are audited events. A generation that outlives the step is awaited: #1 stands until
   * it arrives, and the sweep then writes `synthesis` (with this brief). True when the turn is
   * settled (written, or awaiting); false to fall down the ranking.
   */
  private async synthesizeByBrief(writer: Arrived, ranked: Arrived[], outputs: OutputRef[]): Promise<boolean> {
    const judge = this.judges.get(writer.peer.id)!
    const media = this.mediaOf(writer.peer)!
    const b = await this.call({
      step: 'synthesize',
      from: { role: 'council', peerId: writer.peer.id, label: this.modelOf(judge) },
      to: judge,
      messages: briefMessages(this.promptIn, outputs, this.history, this.perceiveOf(judge), { wire: media.wire, model: this.modelOf(writer.peer) }),
      params: { temperature: 0.7, max_tokens: SYNTH_MAX_TOKENS, ...this.grounding(judge) },
      settle: (r) => (r.ok && !finalAnswer(r.text) ? { status: 'error', error: 'empty brief' } : {}),
    })
    const briefText = finalAnswer(b.result.text)
    if (!b.result.ok || !briefText) return false
    const brief = { text: briefText, eventId: b.eid, model: this.modelOf(judge) }
    this.check()
    const g = await this.call({
      step: 'synthesize',
      from: { role: 'council', peerId: writer.peer.id, label: this.modelOf(writer.peer) },
      to: writer.peer,
      messages: [{ role: 'user', content: briefText }],
      params: {},
      // If the job outlives the step, the sweep lands it on `synthesis` with this brief.
      job: { synthesis: { writerPeerId: writer.peer.id, model: this.modelOf(writer.peer), brief } },
      settle: (r, _eid, arts) => (r.ok && !finalAnswer(r.text) && !stored(arts).length ? { status: 'error', error: 'the generation returned nothing' } : {}),
    })
    if (g.awaiting) {
      const top = ranked[0]!
      await this.tref.update({
        stands: { peerId: top.peer.id, eventId: top.eventId, reason: `the synthesis is still generating (event ${g.eid}); it replaces #1 when it arrives` },
        status: 'done',
        finishedAt: Timestamp.now(),
      })
      return true
    }
    const text = finalAnswer(g.result.text)
    if (!g.result.ok || !(text || stored(g.artifacts).length)) return false
    await this.tref.update({
      synthesis: { text, writerPeerId: writer.peer.id, model: this.modelOf(writer.peer), eventId: g.eid, ...(g.artifacts?.length ? { artifacts: g.artifacts } : {}), brief },
      status: 'done',
      finishedAt: Timestamp.now(),
    })
    return true
  }

  // ------------------------------------------------------------ rank

  private rank(arrived: Arrived[], results: Array<{ grader: string; grades: ParsedGrade[] }>): Ranking[] {
    const grades: Record<string, Record<string, Grade>> = {}
    const partial: Record<string, string[]> = {}
    for (const { grader, grades: gs } of results) {
      for (const g of gs) {
        if (g.selfGrade || g.retest) continue
        const row = (grades[g.peerId] ??= {})
        if (!row[grader]) {
          row[grader] = g.grade
          if (g.partial) (partial[g.peerId] ??= []).push(grader)
        }
      }
    }
    // A peer no one graded is left out: the engine would impute C to an empty column.
    const candidates = arrived.map((a) => a.peer.id).filter((id) => Object.keys(grades[id] ?? {}).length > 0)
    const model = new Map(arrived.map((a) => [a.peer.id, a.model]))
    // §13.9 exactly one sighted seat: ranked without grades, after every graded seat.
    const sole = this.soleSighted && model.has(this.soleSighted) ? { peerId: this.soleSighted, model: model.get(this.soleSighted)! } : undefined
    if (candidates.length === 0) {
      if (sole) return withSole([], sole)
      throw new Error('no grader graded any response')
    }
    // "Answers only" seats have a row and no column (§13.5).
    const matrix: GradingMatrix = { candidates, graders: arrived.filter((a) => this.graderOf(a.peer)).map((a) => a.peer.id), grades }
    const ranked: Ranking[] = rank(matrix).rankings.map((r) => ({
      peerId: r.candidateId,
      model: model.get(r.candidateId)!,
      rank: r.rank,
      majorityGrade: r.majorityJudgment.medianGrade,
      grades: Object.fromEntries(r.gradesReceived.map((g) => [g.graderId, g.grade])),
      ...(partial[r.candidateId]?.length ? { partial: partial[r.candidateId] } : {}),
    }))
    return withSole(ranked, sole)
  }

  // ------------------------------------------------------------ synthesize

  /**
   * §13.4: the best-ranked seat that can take the instruction and perceives every ranked
   * output writes the synthesis, sent each output whole. If none can, the rank-1 output
   * stands as the turn's answer (`stands`, no `synthesis`).
   */
  private async synthesize(arrived: Arrived[], ranking: Ranking[]) {
    const byId = new Map(arrived.map((a) => [a.peer.id, a]))
    const ranked = ranking.map((r) => byId.get(r.peerId)!)
    const outputs: OutputRef[] = ranked.map((a) => ({ text: a.text, eventId: a.eventId, ...(a.artifacts ? { artifacts: a.artifacts } : {}) }))
    // §14.9: per artifact, every ranked output in the one synthesis input (a bridge seat's count across them).
    const seesAll = (p: Peer) => this.seenLists(p, 'synthesize', ranked.map((o) => o.artifacts)).every((r) => !r)
    // A writer: a seat that takes the instruction and perceives every ranked output, or a
    // generator seat whose surrogate does (§13.8: brief, then one generation).
    let writers = ranked.filter((w) => (this.canWrite(w.peer) && seesAll(w.peer)) || (!!this.mediaOf(w.peer) && !!this.judges.get(w.peer.id) && seesAll(this.judges.get(w.peer.id)!)))
    // §13.9 sight rule: the writer must see the prompt's files when a ranked writer does (a
    // generator by its surrogate's sight): the first that does, recorded as a substitution for the
    // seat that would have written. When none does, the first writes and the turn is partial.
    if (writers.length && this.promptFiles().length) {
      const sightOf = (w: Arrived) => (this.canWrite(w.peer) ? w.peer : this.judges.get(w.peer.id)!)
      const pick = sightedWriters(writers, (w) => this.unseenFiles(sightOf(w), 'synthesize'))
      if (pick.line) this.partialLines.push(pick.line)
      if (pick.instead) {
        const sub = { seat: pick.instead.peer.id, from: pick.instead.model, to: pick.writers[0]!.model, reason: 'prompt' }
        await this.tref.update({ substitutions: FieldValue.arrayUnion(sub) }).catch((e) => logger.warn('substitution write failed', { error: (e as Error).message }))
      }
      writers = pick.writers
      // §13.3: a writer that sees a prompt PDF only as its first pages writes from part of it.
      const cut = pick.line ? [] : this.promptPagesCut(sightOf(writers[0]!))
      if (cut.length) this.partialLines.push(`the writer saw only ${cut.join(', ')}`)
      if (this.partialLines.length) await this.tref.update({ partial: this.partialLines }).catch(() => {})
    }
    if (!writers.length) {
      const top = ranked[0]!
      const why = ranked.every((w) => !this.graderOf(w.peer)) ? 'no ranked seat takes a synthesis instruction' : 'no ranked seat perceives every ranked output'
      await this.tref.update({ stands: { peerId: top.peer.id, eventId: top.eventId, reason: why }, status: 'done', finishedAt: Timestamp.now() })
      return
    }
    // §13.4: the rank-1 seat passed over for what it (or its judge) cannot see is recorded once
    // the writer is known (`outputs`); writers whose call failed before another wrote, `error`.
    const passed = passedForOutputs(
      ranked,
      (w) => (this.canWrite(w.peer) ? w.peer : this.mediaOf(w.peer) ? this.judges.get(w.peer.id) : undefined),
      (by) => this.seenLists(by, 'synthesize', ranked.map((o) => o.artifacts)).find((r) => !!r)?.kind,
    )
    const failed: Arrived[] = []
    /** Each failed writer's reason, in a few words, for the `stands` record when none writes. */
    const failures: string[] = []
    const changed = async (to: string, writerId: string) => {
      const subs = writerSubstitutions(passed, failed, writerId, to)
      if (!subs.length) return
      await this.tref.update({ substitutions: FieldValue.arrayUnion(...subs) }).catch((e) => logger.warn('substitution write failed', { error: (e as Error).message }))
    }
    for (const writer of writers) {
      this.check()
      // §14.7c: a seat that takes the instruction writes itself, an ordinary-chat bridge seat too
      // (its own mode, model, effort and making tools); a media seat's surrogate writes by a brief.
      const by = this.canWrite(writer.peer) ? writer.peer : undefined
      if (!by) {
        const done = await this.synthesizeByBrief(writer, ranked, outputs)
        if (done) return void (await changed(writer.model, writer.peer.id))
        failed.push(writer)
        failures.push(`${writer.peer.id}: its brief produced nothing`)
        continue
      }
      const { eid, result, artifacts } = await this.call({
        step: 'synthesize',
        from: { role: 'council', peerId: writer.peer.id, label: this.modelOf(by) },
        to: by,
        messages: synthesisMessages(this.promptIn, outputs, this.history, this.perceiveOf(by, 'synthesize')),
        params: { temperature: 0.7, max_tokens: SYNTH_MAX_TOKENS, ...this.grounding(by), ...this.mediaParams(by) },
        settle: (r, _eid, arts) => (r.ok && !finalAnswer(r.text) && !stored(arts).length ? { status: 'error', error: 'empty synthesis' } : {}),
      })
      const text = finalAnswer(result.text)
      if (result.ok && (text || stored(artifacts).length)) {
        // The writer changed: recorded before the turn is done, so the turn says so when it is.
        await changed(this.modelOf(by), writer.peer.id)
        await this.tref.update({
          synthesis: { text, writerPeerId: writer.peer.id, model: this.shownModel(by), eventId: eid, ...(artifacts?.length ? { artifacts } : {}) },
          status: 'done',
          finishedAt: Timestamp.now(),
        })
        return
      }
      failed.push(writer)
      failures.push(`${writer.peer.id}: ${(result.ok ? 'empty synthesis' : (result.error ?? 'the call failed')).replace(/\s+/g, ' ').slice(0, 120)}`)
    }
    // A cancel (or a park) stops here as ever: a cancelled turn stays cancelled.
    this.check()
    // §13.4 every ranked writer failed: the top-ranked answer stands (its artifacts with it), and
    // the turn is done, not an error. Each failed synthesize event stays in the audit as it is.
    const top = ranked[0]!
    this.partialLines.push(`no seat could write the synthesis (${failed.length} tried); the top-ranked answer stands`)
    await this.tref.update({
      stands: { peerId: top.peer.id, eventId: top.eventId, reason: `every writer failed: ${failures.join('; ')}`.slice(0, 600) },
      partial: this.partialLines,
      status: 'done',
      finishedAt: Timestamp.now(),
    })
  }
}
