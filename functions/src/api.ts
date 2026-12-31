/**
 * The HTTP API (§15): what the app does through runTurn and its Firestore listeners, for a
 * program holding a bloomwinnow API key (apikeys.ts).
 *
 *   GET  /v1/key                       which key this is, its daily ceiling and today's runs (spends nothing)
 *   POST /v1/runs                      start a turn: { prompt, council, cid?, attachments?, region?, wait? }
 *   GET  /v1/runs/{cid}/{tid}          the run; ?wait=<seconds> holds until it finishes; ?events=1 adds the audit trail
 *   POST /v1/runs/{cid}/{tid}/cancel   cancel it
 *   POST /v1/ask                       §15.18 the simple ask: { prompt, panel?, level?, channel?, wait? }
 *   GET  /v1/ask/{cid}/{tid}           §15.18 its run, in the simple ask's shape; ?wait=<seconds>
 *   POST /v1/chat/completions          §15.10 OpenAI's shape, one seat as given (switched off: API_CHAT)
 *   GET  /v1/models                    §15.10 the model strings it takes (switched off)
 *   POST /mcp, /direct/mcp             §15.17 the MCP server (mcp.ts; switched off: API_MCP)
 *
 * Served at https://your-project-id.web.app/v1/** (a Hosting rewrite). A turn is started by
 * startTurn, runTurn's own body, so it passes the same checks, draws on the same quota and
 * the same account's secrets, and is stored where the app reads it: an API run shows in the
 * owner's history with its whole audit trail. Errors: { error: { code, message } }.
 */
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { logger } from 'firebase-functions'
import { HttpsError, onRequest } from 'firebase-functions/v2/https'
import { callerOf, shortId, withKeyActing, withKeyRun, type ApiCaller } from './apikeys.js'
import { API_ACTING, actingKindsProblem, actingRefusal, asksActing } from './acting.js'
import { withBridgeState, MAX_WAIT_S, READ_MARGIN_MS, REQUEST_DEADLINE_MS, councilOf, finished, routeOf, runView, waitSeconds, type Route, type StoredEvent } from './apiview.js'
import { STREAM_NOT_YET, bareRoot, completionOf, modelList, notYet, pickIds, pickProblem, rawOfChat, oaError, targetOf } from './chat.js'
import { API_STREAM, DIRECT_DEADLINE_MS, DIRECT_MAX_WAIT_S, STREAM_END_MS, STREAM_ONLY_DIRECT, directPath, streamChat, streamEvents, watchRun, type StreamRes, type Watch } from './stream.js'
import { findEntry } from './catalog-sources.js'
import { API_FILL, listsWithin, modelsView, shapeCouncil, stopOf } from './apiseats.js'
import { GEMINI_SITE, NOT_PAIRED, PROGRAM_KIND, PROGRAM_SEATS, bridgeProblem, geminiPictureTurn, limitsOf, siteOfRoot, surfaceName, type SiteCatalog } from './bridgeseats.js'
import { dbReader, readCatalog, readCatalogs, readHeartbeat } from './bridgemerge.js'
import { HELD_SURFACES, NO_TOOLS_AT_ALL, asCatalog, isProgram, listsNone, noToolsSurface, noToolsWhy } from './programseats.js'
import { siteOwnToolsOn } from './clientsites.js'
import { SURFACE_OF, channelPlans, frontAskOf, simpleCouncil, simpleView, waitingOf, type FrontAsk, type NotCounted, type Waiting } from './simpleask.js'
import { deleteHeld, deleteRun, keepDeps, type KeepDeps } from './keepdelete.js'
import { keepMarkerPath } from './keepruns.js'
import { ASK_AUDIO, ASK_IMAGES, ASK_KEEP, ASK_NO_TOOLS, ASK_VIDEO, FRONT_DOOR, KEEP_GONE_LINE, VIDEO_FREE, GENERAL_ASK, MAKE, MAKE_SUB, PICTURE, SPEAK, NOT_CONFIRMED_WHY, allowanceConfirmed, restrictPlans, asksNoSpend, firstLine, firstSpendLine, frontProblem, schemaPrompt, spendOrder, vendorOf, type Privacy } from './frontdoor.js'
import { makeAskOf, isMakeBody } from './makeask.js'
import { makeDeps, readMake, startMake, viewOf, type MakeDeps } from './makejob.js'
import { NO_SUB_SPEECH, isSpeakBody, speakAskOf } from './speak.js'
import { listVoices, readSpeak, speakDeps, startSpeak, type SpeakDeps } from './speakjob.js'
import { isPlanMakeBody, isPlanMakeRun, planMakeAskOf, planMakePrompt, planMakeSeatAt, planMakeView, planVideoOf, type PlanMakeAsk } from './planmake.js'
import { PICTURE_WORDS, isPictureBody, isPictureRun, pictureAskOf, pictureOf, pictureOrder, pictureSeatAt, pictureSites, pictureView, type PictureSeat } from './picture.js'
import { ImagesError, fetchImages, filesNotTaken, imagesProblem, needOf, noPlanTakesLine, type FetchedImage, type FileFacts, type ImageFetch, type ImageNeed } from './askimages.js'
import { storageBlobs, type Blobs } from './artifacts.js'
import { UPLOAD_ID, uploadPath } from './uploads.js'
import { randomBytes } from 'node:crypto'
import { videoAskOf } from './video.js'
import { applyPlans, applyScheme, audioGeneral, generalMeasure, generalOf, textGeneral, videoGeneral, type GeneralAsk, type GeneralWorld } from './generalask.js'
import { audioAskOf, audioView } from './audio.js'
import { freeVideoAskOf, freeVideoView, isFreeVideoBody, startFree } from './freevideo.js'
import { measureAudioAsk, readAudio, startAudio } from './audiojob.js'
import { readVideo, startVideo, videoDeps, videoView, type VideoDeps } from './videojob.js'
import { claimRequestId, heldView, holdAsk, markInteractive, recordRequestId, releaseRequestId, requestPathOf } from './frontstore.js'
import { HARNESS_DEFAULT } from './harnessdefault.js'
import { spareFirstOn, spareScheme } from './spareorder.js'
import { ownerPlansOf, schemeEverywhereOn, schemeFields, type OwnerPlans } from './ownerplans.js'
import type { ModelEntry } from './catalog-types.js'
import { FILL_PAID, fillSeats, type FillSeat } from './fill.js'
import { defaultValue } from './keyring.js'
import { poolFor, providerOfSeat, routesOf, type ProviderRow } from './pool.js'
import { PROVIDERS, findProvider } from './providers.js'
import { providerModelsFor } from './provider-store.js'
import { PAYMENTS_PROFILE, heldKinds, resolveScheme, type ResolvedScheme } from './payg.js'
import { readOwnSpend, sealSecretOpt } from './paidkey.js'
import { readProfile } from './sealed.js'
import { API_FALLBACK, API_SUB, councilPriority, isSubSeat, providerOf, resolveSub, type Asked as SubAsked, type Sub } from './subseats.js'
import { DEFAULT_SUBS, isSubsSeat, resolveSubs, dealPlans, seatProblem, sitOn, type SubsAsked } from './subfallback.js'
import { MAX_PEERS, RUNNER_HARNESSES, rootVia, startTurn, stopTurn } from './run.js'
import { API_MCP, API_TIMEOUT_S, MCP_TIMEOUT_S, mcpBaseOf } from './mcpwire.js'
// §15.17 used only inside the handler: mcp.ts imports this module back (startRun, readRun, waitFor).
import { serveMcp } from './mcp.js'
import type { Peer, RunTurnRequest, Turn } from './run-types.js'

/** What a seat resolved by the server was asked as: one sub (§15.14) or several (§15.16). */
type Asked = SubAsked | SubsAsked

const POLL_MS = 1000

export function apiRefusal(raw: unknown): string | undefined {
  const c = (raw && typeof raw === 'object' ? raw : {}) as { peers?: unknown }
  const peers = (Array.isArray(c.peers) ? c.peers : []).filter((p): p is Record<string, unknown> => !!p && typeof p === 'object')
  if (peers.some((p) => p.acting === true)) return 'acting for you is not available through the API yet'
  return undefined
}

const catalogOf = async (db: Firestore): Promise<ModelEntry[]> => ((await db.doc('system/catalog').get()).get('models') as ModelEntry[] | undefined) ?? []

/** A provider's list for this request: the providerModels cache or one refresh (once a provider a request); refused when it fails or is empty. */
function providerLists(db: Firestore, uid: string) {
  const got = new Map<string, Promise<ProviderRow[]>>()
  return (id: string) => {
    let p = got.get(id)
    if (!p) {
      const def = findProvider(id)
      p = def ? providerModelsFor(db, uid, def).then((r) => r.models) : Promise.resolve([])
      got.set(id, p)
    }
    return p
  }
}

/**
 * §15.7: fill the seats a program left without a model, as the app fills a new chip
 * (fill.ts), before startTurn. Nothing is read when no seat needs filling.
 */
async function fillRequest(db: Firestore, uid: string, council: Record<string, unknown>, stop: { stop: number; named: boolean }): Promise<{ council: Record<string, unknown>; picked: Set<string> }> {
  const peers = (Array.isArray(council.peers) ? council.peers : []).map((p) => ({ ...(p as object), role: 'council' as const })) as FillSeat[]
  const secretary = { ...((council.secretary ?? {}) as object), role: 'secretary' as const } as FillSeat
  const open = [...peers, secretary].filter((s) => s && typeof s === 'object' && !s.model && (s.role !== 'secretary' || !!s.root))
  if (!open.length) return { council, picked: new Set<string>() }
  const catalog = await catalogOf(db)
  // §14.7: a Gemini picture seat in the turn: no seat the server fills is a Google model.
  const gemini = peers.some((p) => p.root === `${GEMINI_SITE}@bridge`)
    ? ((await readCatalog(dbReader(db), uid, GEMINI_SITE)) as SiteCatalog | undefined)
    : undefined
  const noGoogle = !!gemini && geminiPictureTurn(peers as unknown as Peer[], (site) => (site === GEMINI_SITE ? gemini : undefined))
  // A paid pick reads the provider's list only when it would be made (FILL_PAID and a named stop).
  const providerModels: Record<string, ProviderRow[]> = {}
  if (FILL_PAID && stop.named) {
    // Each provider once, all at once, within LISTS_WITHIN_MS; a list that fails or is late refuses its seat.
    const want = new Map<string, FillSeat>()
    for (const s of open) {
      const id = providerOfSeat(s.root, s.route)
      if (id && !want.has(id)) want.set(id, s)
    }
    const got = await listsWithin([...want.keys()], providerLists(db, uid))
    for (const [id, s] of want) {
      const x = got[id]!
      if (!Array.isArray(x)) throw new HttpsError('invalid-argument', `${s.role === 'secretary' ? 'the secretary' : `peer ${s.id}`}: could not get ${findProvider(id)?.name ?? id}'s model list to pick from (${x.error})`)
      providerModels[id] = x
    }
  }
  const out = fillSeats(secretary, peers, catalog, { stop: stop.stop as 0 | 1 | 2 | 3, stopNamed: stop.named, providerModels, noGoogle })
  if ('refuse' in out) throw new HttpsError('invalid-argument', `${out.seat === secretary.id ? 'the secretary' : `peer ${out.seat}`}: ${out.refuse}`)
  return { council: { ...council, peers: out.peers, secretary: out.secretary }, picked: new Set(out.picked) }
}

/**
 * The council a POST /v1/runs hands startTurn, and the seats the server filled. With `fill` off
 * (API_FILL), slice 1's path exactly: councilOf, nothing read, nothing filled, no `picked`.
 */
async function resolveSubSeats(db: Firestore, uid: string, raw: unknown, sub: boolean, o: CouncilOpts): Promise<{ raw: unknown; asked: Map<number, Asked> }> {
  const asked = new Map<number, Asked>()
  const c = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : undefined
  const peers = Array.isArray(c?.peers) ? (c!.peers as unknown[]) : []
  const fallback = o.fallback ?? API_FALLBACK
  // A seat carrying `subs` is §15.16's while it is on (one that also names `sub` is refused there, not resolved as one sub).
  const many = (p: unknown) => fallback && isSubsSeat(p)
  const one = (p: unknown) => sub && !many(p) && isSubSeat(p)
  if (!peers.some((p) => many(p) || one(p))) return { raw, asked }
  const cp = councilPriority(c?.priority)
  if ('refuse' in cp) throw new HttpsError('invalid-argument', cp.refuse)
  const [all, catalog] = await Promise.all([
    readCatalogs(dbReader(db), uid).then((s) => s.map((d) => asCatalog(d.data, d.id)).filter((x): x is SiteCatalog => !!x)),
    catalogOf(db),
  ])
  // §14.11 a single sub is never put on a program surface: web sites only, as before §15.16.
  const cats = all.filter((x) => !isProgram(x))
  if (peers.some(many)) {
    // What startTurn would refuse for the whole bridge (no pairing, not seen, not taking) refuses here as it would there.
    const whole = await bridgeProblem(db, uid, false, Date.now(), [])
    // §17 a site tells its visitor what onebrowser is, or that theirs is off, without reading words.
    if (whole) throw new HttpsError('failed-precondition', whole, o.ownAccount ? { kind: whole === NOT_PAIRED ? 'not_paired' : 'bridge_off' } : undefined)
  }
  const thinking = typeof c?.thinking === 'number' && [1, 2, 3, 4, 5].includes(c.thinking) ? (c.thinking as 1 | 2 | 3 | 4 | 5) : undefined
  const programs = o.programsOn ?? PROGRAM_SEATS
  // §15.19 the front door's own passing-over reads the heartbeat's windows (read once here).
  const frontHb = o.front ? await readHeartbeat(dbReader(db), uid) : undefined
  const defaultOrder = peers.some((p) => many(p) && (p as { subs?: unknown }).subs === 'default') ? (await ownerPlans(db, { scheme: o.scheme }, uid))?.plans : undefined
  const out: unknown[] = []
  for (const [i, p] of peers.entries()) {
    const id = p && typeof p === 'object' && typeof (p as { id?: unknown }).id === 'string' && (p as { id: string }).id ? (p as { id: string }).id : `s${i + 1}`
    if (many(p)) {
      const r = await resolveSubs(p as Record<string, unknown>, all, catalog, cp.priority, { programs, ...(defaultOrder ? { defaultOrder } : {}), vendors: !!o.front || !!o.grades, ...(o.front?.images ? { files: true as const } : {}), ...(o.front?.backup ? { backup: true as const } : {}), skip: subsSkip(db, uid, { programs, thinking, alone: peers.length === 1 && !o.grades, later: !!o.later, ...(o.ownAccount ? { ownAccount: true as const, promptChars: o.promptChars, ...(o.attached ? { attached: o.attached } : {}) } : {}), ...(o.front ? { front: { ...o.front, hb: frontHb } } : {}) }) })
      if ('refuse' in r) throw new HttpsError('invalid-argument', `peer ${id}: ${r.refuse}`)
      asked.set(i, r.asked)
      out.push(r.seat)
      continue
    }
    if (!one(p)) {
      out.push(p)
      continue
    }
    const r = resolveSub(p as Record<string, unknown>, cats, catalog, cp.priority)
    if ('refuse' in r) throw new HttpsError('invalid-argument', `peer ${id}: ${r.refuse}`)
    asked.set(i, r.asked)
    out.push(r.seat)
  }
  return { raw: { ...c, peers: out }, asked }
}

/**
 * §15.16 why a candidate surface cannot take a `subs` seat now: startTurn's own checks for the seat
 * (seatProblem), then the heartbeat's for that surface alone (bridgeProblem). Undefined: it can.
 */
function subsSkip(db: Firestore, uid: string, o: { programs: boolean; thinking?: 1 | 2 | 3 | 4 | 5; alone: boolean; later: boolean; /** §17 an approved site's signed-in visitor: a program is a candidate only where its catalog lists a true `none` tool (the turn then sends it). */ ownAccount?: true; promptChars?: number; attached?: FileFacts[]; heartbeat?: (cat: SiteCatalog) => void; front?: FrontOpts & { hb?: Record<string, unknown> }; full?: (cat: SiteCatalog, until: string) => void }) {
  return async (seat: Peer, cat: SiteCatalog): Promise<string | undefined> => {
    const own = seatProblem(seat, cat, o)
    if (own) return own
    // §17 SITE_OWN_ACCOUNT: a site's visitor's program seat runs with no tools at all (run.ts sends `none`), so only a program that truly has none.
    // SITE_OWN_TOOLS on: any program, with its own default tools, as at the machine.
    if (o.ownAccount && !siteOwnToolsOn() && isProgram(cat) && !(NO_TOOLS_AT_ALL.has(cat.site) && listsNone(cat, seat.route))) return `${surfaceName(cat.site, cat.label)} cannot run with no tools at all, which a seat of an approved site's page needs`
    // §17 ... and a chat site only when the prompt fits what it takes (a site's page may carry its whole library in it): passed over here, not failed mid-turn.
    const most = o.ownAccount && !isProgram(cat) ? limitsOf(cat, seat.route ?? '').inputChars : undefined
    if (typeof most === 'number' && most > 0 && (o.promptChars ?? 0) > most) return `this prompt is ${o.promptChars} characters, more than the ${most} ${surfaceName(cat.site, cat.label)} takes`
    // §17 ... and its attached files: every one, or the candidate is passed over in words, never sent a line about a file it cannot open.
    const cannot = o.ownAccount && o.attached?.length ? filesNotTaken(cat, seat, o.attached) : undefined
    if (cannot) return cannot
    // §15.28 A `tools: "none"`: only a program that lists `none` (codex included); never a web site.
    if (o.front?.tools === 'none' && !noToolsSurface(cat, seat.route)) return noToolsWhy(cat)
    // §15.19 D an ask with images: a candidate takes every one of them or is passed over (never lines).
    const im = o.front?.images ? imagesProblem(cat, seat, o.front.images, { alone: o.alone }) : undefined
    if (im) return im
    // §15.19 the front door: a kind not taken, or no_train where the surface may train, before the heartbeat (they do not pass with time).
    const f = o.front ? frontProblem(cat, o.front.hb, { privacy: o.front.privacy }) : undefined
    if (f && !f.until) return f.why
    const hb = await bridgeProblem(db, uid, false, Date.now(), [cat.site], undefined, isProgram(cat) ? new Map([[cat.site, cat.label]]) : new Map())
    // §15.18 the heartbeat refused it (not the seat's own shape): the simple ask asks whether only for a while.
    if (hb) o.heartbeat?.(cat)
    if (hb) return hb
    if (f?.until) o.full?.(cat, f.until)
    return f?.why
  }
}

/** §15.19 what the front door adds to a council's resolution (only for a front-door ask). */
export interface FrontOpts {
  privacy?: Privacy
  /** §15.19 D the ask's images (their number, types and largest size): a candidate that does not take all of them is passed over. */
  images?: ImageNeed
  /** §15.20 the contact sheets after a Google content refusal: Hermes is asked at backuppick.ts's model, in this resolution too. */
  backup?: true
  /** §15.28 A `tools: "none"`: a candidate is a program whose catalog lists `none` (noToolsSurface), or it is passed over in words. */
  tools?: 'none'
}

/** startCouncil's options beyond the switches: §15.16 API_FALLBACK and PROGRAM_SEATS as a test wants them, and whether the turn joins a conversation (`cid`). */
export interface CouncilOpts {
  fallback?: boolean
  programsOn?: boolean
  later?: boolean
  /** §15.19 a front-door ask: its privacy passes surfaces over, a full window counts as out, and each candidate records its vendor. */
  front?: FrontOpts
  /** The operator's scheme (tests; absent: read from the payments profile): what `subs: 'default'` means while SCHEME_EVERYWHERE is on. */
  scheme?: ApiDeps['scheme']
  /** §17 SITE_OWN_ACCOUNT: the council is an approved site's signed-in visitor's (see subsSkip). */
  ownAccount?: boolean
  /** §17 ... and the length of its prompt, so a chat site it does not fit is passed over. */
  promptChars?: number
  /** §17 the window for a site: the seat will sit on a council, so its plan must be able to grade, and its candidates carry their vendors. */
  grades?: true
  /** §17 SITE_OWN_TOOLS: ... and its attached files that are not text; a candidate that cannot take all of them is passed over. */
  attached?: FileFacts[]
}

/**
 * §17 SITE_OWN_ACCOUNT: the one seat over the signed-in visitor's own subscriptions (`subs: 'default'`) of an approved site's council, resolved as a POST /v1/runs
 * seat is (§15.16: the saved order, candidates, fallback across subscriptions only) onto its first candidate; the council with it in place and, by seat id, what it
 * was asked as (startTurn's `picked`). The seat's priority is the harness's own default unless it or the council names one. Refused in the §15.16 words.
 */
export async function resolveOwnSubs(db: Firestore, uid: string, raw: unknown, o: CouncilOpts = {}): Promise<{ council: unknown; picked: Map<string, Asked> }> {
  const c = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const peers = Array.isArray(c.peers) ? (c.peers as unknown[]) : []
  const seats = peers.map((p) => (isSubsSeat(p) && (p as { priority?: unknown }).priority === undefined && c.priority === undefined ? { ...(p as object), priority: HARNESS_DEFAULT } : p))
  const { raw: out, asked } = await resolveSubSeats(db, uid, { ...c, peers: seats }, false, { ...o, ownAccount: true })
  const ids = ((out as { peers?: Array<{ id?: string }> }).peers ?? []).map((p) => p?.id ?? '')
  const picked = new Map<string, Asked>()
  for (const [i, a] of asked) if (ids[i]) picked.set(ids[i]!, a)
  return { council: out, picked }
}

/**
 * §17 the window for a site: a council over the signed-in person's own subscriptions, every seat `subs: 'default'`. The saved order is resolved once and dealt
 * (dealPlans), so each seat sits on a plan of its own; the seats there is no plan for are left out. With one plan it is that one seat.
 */
export async function resolveOwnCouncil(db: Firestore, uid: string, raw: { peers: Array<Record<string, unknown>> }, o: CouncilOpts = {}): Promise<{ council: unknown; picked: Map<string, Asked> }> {
  const [first] = raw.peers
  const one = { ...raw, peers: [first!] }
  if (raw.peers.length === 1) return resolveOwnSubs(db, uid, one, o)
  // Plans that answer but can't grade are no council; the one seat alone may still take them, and refuses in its own words.
  const found = await resolveOwnSubs(db, uid, one, { ...o, grades: true }).catch((e: unknown) => {
    if (e instanceof HttpsError && e.code === 'invalid-argument') return undefined
    throw e
  })
  const asked = [...(found?.picked.values() ?? [])][0] as SubsAsked | undefined
  const lists = dealPlans(asked?.candidates ?? [], raw.peers.length)
  if (lists.length < 2) return resolveOwnSubs(db, uid, one, o)
  const picked = new Map<string, Asked>()
  const peers = lists.map((candidates, i) => {
    const { subs: _s, surface: _f, priority: _p, ...rest } = raw.peers[i]!
    const seat = { ...rest, asked: { ...asked!, candidates } } as unknown as Peer
    sitOn(seat, candidates[0]!)
    picked.set(seat.id, seat.asked as SubsAsked)
    return seat
  })
  return { council: { ...raw, peers }, picked }
}

export async function startCouncil(db: Firestore, uid: string, raw0: unknown, fill = API_FILL, sub = API_SUB, o: CouncilOpts = {}): Promise<{ council: unknown; picked?: Set<string> | Map<string, Asked | true> }> {
  const { raw, asked } = sub || (o.fallback ?? API_FALLBACK) ? await resolveSubSeats(db, uid, raw0, sub, o) : { raw: raw0, asked: new Map<number, Asked>() }
  const withAsked = (council: unknown, picked?: Set<string>) => {
    if (!asked.size) return { council, ...(picked ? { picked } : {}) }
    const ids = ((council as { peers?: Array<{ id?: string }> }).peers ?? []).map((p) => p?.id ?? '')
    const m = new Map<string, Asked | true>([...(picked ?? [])].map((id) => [id, true as const]))
    for (const [i, a] of asked) if (ids[i]) m.set(ids[i]!, a)
    return { council, picked: m }
  }
  if (!fill) return withAsked(councilOf(raw))
  // §15.7: the shorthand and stop names, then the seats left without a model are filled.
  const shaped = shapeCouncil(raw, MAX_PEERS)
  if ('refuse' in shaped) throw new HttpsError('invalid-argument', shaped.refuse)
  const stop = stopOf((raw as Record<string, unknown> | undefined)?.stop)
  if ('refuse' in stop) throw new HttpsError('invalid-argument', stop.refuse)
  const base = councilOf(shaped.council)
  const filled =
    base && typeof base === 'object' && Array.isArray((base as Record<string, unknown>).peers)
      ? await fillRequest(db, uid, { ...(base as Record<string, unknown>), stop: stop.stop }, stop)
      : { council: base, picked: new Set<string>() }
  return withAsked(filled.council, filled.picked)
}

/**
 * §16 B2: the kinds this caller holds (payg.ts heldKinds, the one function the page uses too): its
 * stored keys and, while PAYMENTS_PROFILE is on, the offered entries of its onebrowser profile.
 */
async function holdsOf(db: Firestore, uid: string, stored: Record<string, unknown>): Promise<Set<string>> {
  const kinds = Object.keys(stored).filter((k) => defaultValue(stored[k]))
  return heldKinds(kinds, PAYMENTS_PROFILE ? (await readProfile(db, uid))?.payg : undefined)
}

/** GET /v1/picks: the caller's roots and their fill orders (no model call; nothing about a key beyond the root being listed). */
async function picks(db: Firestore, uid: string, root: string | undefined) {
  const held = (await db.doc(`users/${uid}/private/secrets`).get()).data() ?? {}
  const holds = await holdsOf(db, uid, held)
  // Every held provider's list at once, the whole step within LISTS_WITHIN_MS; one that fails or is late is a plain error.
  const held_ = PROVIDERS.filter((p) => routesOf(`${p.id}@api`)?.length && holds.has(p.kind) && (!root || root === `${p.id}@api`))
  const got = await listsWithin(held_.map((p) => p.id), providerLists(db, uid))
  const providers: Record<string, ProviderRow[] | { error: string }> = Object.fromEntries(
    held_.map((p) => [p.id, Array.isArray(got[p.id]) ? got[p.id]! : { error: `${p.name}'s model list could not be fetched just now` }]),
  )
  return modelsView(await catalogOf(db), { openrouter: !!defaultValue(held.openrouter), providers, runners: RUNNER_HARNESSES, root })
}

/** A root's chat models (every route of it, or the provider's list), for GET /v1/models. */
const poolOf = (root: string, catalog: ModelEntry[], providerModels?: ProviderRow[]): ModelEntry[] =>
  (routesOf(root) ?? []).flatMap((r) => {
    const p = poolFor(root, r.id, catalog, providerModels ? { providerModels } : {})
    return 'refuse' in p ? [] : p.pool
  })

/** GET /v1/models (§15.10): what this caller could send as `model` now; the same visibility as GET /v1/picks. */
async function chatModels(db: Firestore, uid: string) {
  const held = (await db.doc(`users/${uid}/private/secrets`).get()).data() ?? {}
  const catalog = await catalogOf(db)
  const holds = await holdsOf(db, uid, held)
  const providers = PROVIDERS.filter((p) => routesOf(`${p.id}@api`)?.length && holds.has(p.kind))
  const got = await listsWithin(providers.map((p) => p.id), providerLists(db, uid))
  const pools = [
    { root: 'free', models: poolOf('free', catalog) },
    ...(defaultValue(held.openrouter) ? [{ root: 'openrouter@api', models: poolOf('openrouter@api', catalog) }] : []),
    // A provider whose list could not be had is left out (GET /v1/picks says why).
    ...providers.filter((p) => Array.isArray(got[p.id])).map((p) => ({ root: `${p.id}@api`, models: poolOf(`${p.id}@api`, catalog, got[p.id] as ProviderRow[]) })),
  ]
  return modelList(pools, pickIds({ fill: API_FILL, fillPaid: FILL_PAID, paidRoots: pools.slice(1).map((x) => x.root) }))
}

/**
 * POST /v1/chat/completions (§15.10): a raw turn (§15.9) on the seat `model` names, held up to
 * MAX_WAIT_S within the request's deadline, answered as OpenAI's chat.completion (or its error shape).
 */
async function chatCompletion(db: Firestore, who: ApiCaller, body: unknown, d: ApiDeps, p: Progress): Promise<Answer> {
  // §15.12 streams only at /direct/v1, and only with API_STREAM.
  const asked = rawOfChat(body, !d.stream ? STREAM_NOT_YET : !p.direct ? STREAM_ONLY_DIRECT : false)
  if ('status' in asked) return asked
  const { uid } = who
  const catalog = await catalogOf(db)
  const freePool = new Map(poolOf('free', catalog).filter((e) => !e.gen).map((e) => [e.id, e]))
  let openrouter: boolean | undefined
  const model = (body as { model?: unknown }).model
  // A bare id: the account's OpenRouter key decides (read only for a bare id).
  const bareNeedsKey = typeof model === 'string' && !/^(free|pick|council|[^:]*@[^:]*):/.test(model.trim())
  if (bareNeedsKey) openrouter = !!defaultValue((await db.doc(`users/${uid}/private/secrets`).get()).get('openrouter'))
  const target = targetOf(model, rootVia, (id) => bareRoot(id, { openrouter: !!openrouter, freeAnywhere: !!findEntry(freePool, id) }))
  if ('status' in target) return target
  let council: unknown
  let picked: Set<string> | Map<string, Asked | true> | undefined
  if ('pick' in target) {
    // A paid root named without its stop: say where the stop goes (the model string), before the fill.
    const why = pickProblem(target.pick, catalog, { fill: API_FILL, fillPaid: FILL_PAID })
    if (why) return why
    ;({ council, picked } = await startCouncil(db, uid, { peers: [{ root: target.pick.root }], secretary: 'none', ...(target.pick.stop ? { stop: target.pick.stop } : {}) }))
  } else council = councilOf({ peers: [target.seat], secretary: {} })
  const api = { key: shortId(who.id), label: who.label }
  // §15.1 the key's ceiling and the account's cap, as POST /v1/runs.
  p.starting = true
  const { cid, tid } = await d.keyRun(db, who.id, () => d.startTurn({ uid, anonymous: false }, { council } as Partial<RunTurnRequest>, { api, picked, raw: asked.raw }))
  p.starting = false
  p.run = { uid, cid, tid, status: 'queued' }
  if (p.late) d.warn('api: a run started after the request had been answered at its deadline', { key: api.key, cid, tid })
  const headers = { 'x-bloomwinnow-run': `${cid}/${tid}` }
  if (asked.stream) {
    const seat = ((council as { peers?: Array<{ model?: string }> }).peers ?? [])[0]?.model ?? ''
    return {
      status: 200,
      body: null,
      stream: (res) =>
        streamChat(res, res, {
          cid,
          tid,
          model: seat,
          created: Math.floor(Date.now() / 1000),
          includeUsage: asked.includeUsage,
          until: p.arrival + d.streamEndMs,
          watch: (on, f) => d.watch(db, cid, tid, { respondOnly: true }, on, f),
          complete: (turn, events) => completionOf(cid, tid, turn, events),
        }),
    }
  }
  const hold = holdFor(holdCap(p), p, d)
  if (hold) await d.waitFor(db, cid, tid, hold, (s) => (p.run!.status = s))
  const tref = db.doc(`conversations/${cid}/turns/${tid}`)
  const turn = (await tref.get()).data() as Turn
  if (!finished(turn.status)) return { ...notYet(cid, tid, Math.round(hold)), headers }
  const events = (await tref.collection('events').where('step', '==', 'respond').get()).docs.map((x) => ({ ...(x.data() as StoredEvent), id: x.id }))
  return { ...completionOf(cid, tid, turn, events), headers }
}

/**
 * The caller's own turn, or not-found (another account's run is not told apart from a missing
 * one, and nothing else is read first). §15.3: a seat waiting on the bridge is described from
 * its request's status and times (withBridgeState).
 */
/** The not-found of a run read: §15.28 B in words ("this run was deleted") when the same account's keep: false marker still stands, else the ordinary one. One read, on this path only. */
async function noSuchRun(db: Firestore, uid: string, cid: string, tid: string): Promise<HttpsError> {
  const m = /^[A-Za-z0-9_-]{1,64}$/.test(cid) && /^[A-Za-z0-9_-]{1,64}$/.test(tid) ? await db.doc(keepMarkerPath(cid, tid)).get().catch(() => undefined) : undefined
  return new HttpsError('not-found', m?.exists && m.get('uid') === uid ? KEEP_GONE_LINE : 'no such run')
}

export async function readRun(db: Firestore, uid: string, cid: string, tid: string, withEvents: boolean) {
  const c = await db.doc(`conversations/${cid}`).get()
  // (Another account's conversation is the plain 404 with no further read; only a conversation that is gone looks for a keep: false marker.)
  if (c.exists && c.get('uid') !== uid) throw new HttpsError('not-found', 'no such run')
  if (!c.exists) throw await noSuchRun(db, uid, cid, tid)
  const tref = db.doc(`conversations/${cid}/turns/${tid}`)
  const t = await tref.get()
  if (!t.exists) throw await noSuchRun(db, uid, cid, tid)
  const turn = t.data() as Turn
  // The answer needs the respond events; the audit trail is every event.
  const q = withEvents ? tref.collection('events') : tref.collection('events').where('step', '==', 'respond')
  const events = (await q.get()).docs.map((d) => ({ ...(d.data() as StoredEvent), id: d.id }))
  // §14.3 a writer that asked for links: its synthesis event, read only then (one read).
  const sid = turn.synthesis?.eventId
  const writer = turn.council?.peers?.find((p) => p.id === turn.synthesis?.writerPeerId)
  const synth =
    sid && writer?.links === true && !events.some((e) => e.id === sid)
      ? await tref.collection('events').doc(sid).get().then((d) => (d.exists ? ({ ...(d.data() as StoredEvent), id: d.id }) : undefined))
      : undefined
  return withBridgeState(runView(cid, tid, turn, events, withEvents, synth), turn, events, (rid) => db.doc(`users/${uid}/bridge/v1/requests/${rid}`).get().then((s) => s.data()))
}

/** Hold until the turn finishes or `seconds` pass, reading only the turn document meanwhile; `seen` hears each status read. */
export async function waitFor(db: Firestore, cid: string, tid: string, seconds: number, seen: (status: string) => void = () => {}): Promise<void> {
  const until = Date.now() + seconds * 1000
  const tref = db.doc(`conversations/${cid}/turns/${tid}`)
  while (Date.now() < until) {
    const status = (await tref.get()).get('status') as Turn['status'] | undefined
    if (status) seen(status)
    if (finished(status)) return
    await new Promise((r) => setTimeout(r, Math.min(POLL_MS, Math.max(0, until - Date.now()))))
  }
}

/** What starting a run needs (ApiDeps' part of it; §15.17's MCP server passes its own). */
export type StartDeps = Pick<ApiDeps, 'startTurn' | 'keyRun' | 'acting' | 'keyActing'> & Partial<Pick<ApiDeps, 'scheme'>>

/**
 * POST /v1/runs' start, shared with §15.17's MCP server: the acting checks, the council (seats by
 * provider and over subscriptions resolved, seats filled), the key's ceiling (and an acting turn's),
 * then startTurn. `starting` hears the moment startTurn is about to be called (for the deadline's
 * answer). Every refusal is an HttpsError in the API's own words.
 */
export async function startRun(db: Firestore, who: ApiCaller, body: Record<string, unknown>, d: StartDeps, starting: () => void = () => {}, o: { front?: FrontOpts; ask?: Record<string, unknown> } = {}): Promise<{ cid: string; tid: string }> {
  const { uid } = who
  // §15.15 a seat asked to act: the switch, this key's permission and the turn's bounds, before anything is read or counted.
  const refused = actingRefusal({ on: d.acting, keyKinds: who.acting, council: body.council, prompt: body.prompt, attachments: body.attachments, cid: body.cid })
  if (refused) throw new HttpsError('invalid-argument', refused)
  // §15.16 a turn joining a conversation (`cid`): a candidate whose mode acts is refused on a later turn, so it is passed over.
  const { council, picked } = await startCouncil(db, uid, body.council, API_FILL, API_SUB, { later: body.cid !== undefined && body.cid !== null && body.cid !== '', front: o.front, scheme: d.scheme })
  // §15.15 the kinds of acting tool each acting seat's mode lists (on or not), against what the key allows (seats by provider resolved first).
  const acting = asksActing(council)
  if (acting) {
    const peers = ((council as { peers?: Array<{ id: string; root?: string; route?: string; acting?: unknown }> }).peers ?? []).filter((x) => x && typeof x === 'object')
    const sites = [...new Set(peers.filter((x) => x.acting === true).map((x) => siteOfRoot(x.root)).filter((x): x is string => !!x))]
    const catalogs = new Map(await Promise.all(sites.map(async (s) => [s, (await readCatalog(dbReader(db), uid, s)) as SiteCatalog | undefined] as const)))
    const kinds = actingKindsProblem(peers, catalogs, who.acting)
    if (kinds) throw new HttpsError('failed-precondition', kinds)
  }
  const data = { cid: body.cid, region: body.region, prompt: body.prompt, attachments: body.attachments, council } as Partial<RunTurnRequest>
  starting()
  // §15.1 the key's daily ceiling: one run reserved, given back if startTurn refuses (its own cap included);
  // §15.15 an acting turn also takes one of the key's acting turns, given back the same way.
  // §15.19 a front-door ask keeps what it asked on the turn (`api.ask`): the schema its answer is checked against, and the rest for the record.
  const api = { key: shortId(who.id), label: who.label, ...(acting ? { acting: true as const, actingKinds: [...who.acting] } : {}), ...(o.ask ? { ask: o.ask } : {}) }
  const start = () => d.startTurn({ uid, anonymous: false }, data, { api, picked })
  return d.keyRun(db, who.id, acting ? () => d.keyActing(db, who.id, start) : start)
}

/** §15.18 what POST /v1/ask takes (§15.19 adds FRONT_FIELDS while FRONT_DOOR is on). */
export const ASK_TAKES = ['prompt', 'panel', 'level', 'channel', 'wait'] as const

export async function startAsk(
  db: Firestore,
  who: ApiCaller,
  ask: FrontAsk,
  d: StartDeps,
  starting: () => void = () => {},
  o: { programsOn?: boolean; front?: boolean; imagesOn?: boolean; /** §15.28 A ASK_NO_TOOLS (tests pass their own). */ noToolsOn?: boolean; /** §15.28 B ASK_KEEP (tests pass their own). */ keepOn?: boolean; fetchFn?: ImageFetch; blobs?: Blobs; confirmed?: ReadonlySet<Sub>; /** §15.20 images already in hand (a video's contact sheets, made here): not fetched from links, and checked as fetched ones are. */ fetched?: FetchedImage[]; /** §15.20 a video's contact sheets: only these plans, in this order. */ only?: readonly Sub[]; /** §15.20 a video ask's `avoid`: these plans are left out. */ avoid?: readonly Sub[]; /** §15.20 the contact sheets after a Google content refusal: Hermes is asked at backuppick.ts's model. */ backup?: boolean; /** §15.20 a video's contact sheets: the plans not counted now, and why, are kept on the turn (`leftOut`), so the job can say why a plan was not asked. */ noteOut?: boolean } = {},
): Promise<{ cid: string; tid: string }> {
  const { uid } = who
  const front = o.front ?? FRONT_DOOR
  const imagesOn = front && (o.imagesOn ?? ASK_IMAGES)
  // §15.28 A a held ask started after the switch went off is refused, never sent with tools.
  if (ask.tools && !(front && (o.noToolsOn ?? ASK_NO_TOOLS))) throw new HttpsError('invalid-argument', 'tools is not taken')
  // §15.28 B the same for keep: false: a held ask started after the switch went off is refused, never run as one that is kept.
  if (ask.keep === false && !(front && (o.keepOn ?? ASK_KEEP))) throw new HttpsError('invalid-argument', 'keep is not taken')
  if (ask.keep === false && (ask.images?.length || o.fetched?.length)) throw new HttpsError('invalid-argument', 'keep false is for text asks; it is not taken with images')
  if (ask.tools && (ask.images?.length || o.fetched?.length || ask.channel !== 'cli')) throw new HttpsError('invalid-argument', 'tools "none" is not taken with images or on the web channel')
  if ((ask.images?.length || o.fetched?.length) && !imagesOn) throw new HttpsError('invalid-argument', 'images are not taken')
  // §15.19 spend on_sub_only (named, or left out: the same): a `first` whose plan is not confirmed to cost nothing is refused in one line, before anything is fetched or started.
  const noSpend = front && asksNoSpend(ask.spend)
  if (noSpend && ask.first && !allowanceConfirmed(ask.first, o.confirmed)) throw new HttpsError('invalid-argument', firstSpendLine(ask.firstWord ?? ask.first, ask.channel))
  // The seats are §15.16's: without fallback across subscriptions there is no simple ask.
  if (!API_FALLBACK) throw new HttpsError('failed-precondition', 'the simple ask needs fallback across subscriptions, which is switched off')
  const programs = o.programsOn ?? PROGRAM_SEATS
  // What would refuse the whole bridge (not paired, not seen) refuses first, in startTurn's words.
  const whole = await bridgeProblem(db, uid, false, Date.now(), [])
  if (whole) throw new HttpsError('failed-precondition', whole)
  const [catalogs, hb] = await Promise.all([
    readCatalogs(dbReader(db), uid).then((s) => s.map((x) => asCatalog(x.data, x.id)).filter((x): x is SiteCatalog => !!x)),
    readHeartbeat(dbReader(db), uid),
  ])
  // §15.19 D the images, fetched once and checked (type by signature, size, total, sha256); each link's host only is logged.
  let fetched: Awaited<ReturnType<typeof fetchImages>> = o.fetched ?? []
  if (!o.fetched && ask.images?.length) {
    try {
      fetched = await fetchImages(ask.images, o.fetchFn ? { fetchFn: o.fetchFn } : {})
    } catch (e) {
      if (e instanceof ImagesError) throw new HttpsError('invalid-argument', e.message)
      throw e
    }
    logger.info('ask: images fetched', { key: shortId(who.id), n: fetched.length, hosts: [...new Set(ask.images.map((x) => new URL(x.url).hostname))], bytes: fetched.reduce((a, x) => a + x.size, 0) })
  }
  const need = fetched.length ? needOf(fetched) : undefined
  const spent = spendOrder(front ? ask.first : undefined, noSpend, ask.plans ?? DEFAULT_SUBS, o.confirmed)
  // §15.20 a video's contact sheets name the plans they may use (`only`, in that order) and those they leave out (`avoid`).
  const kept = restrictPlans(spent.order, { ...(o.only ? { only: o.only } : {}), ...(o.avoid ? { avoid: o.avoid } : {}) })
  const left = spent.left.filter((x) => !o.avoid?.includes(x) && (!o.only || o.only.includes(x)))
  const order = [...kept, ...left]
  const found = channelPlans(ask.channel, catalogs, hb, { programs, held: HELD_SURFACES, order: kept })
  // A plan counts only when it can take its seat now, by §15.16's own resolution of that one plan at
  // this level (its levels table or its harness default; startTurn's checks, grading on a panel of more
  // than one; its surface's heartbeat): so the seats start on distinct subscriptions.
  const models = await catalogOf(db)
  // §15.18 the surfaces the heartbeat refused only for a while (allowance out, or down), by site.
  const waiting = new Map<string, Waiting | undefined>()
  const frontOpts: FrontOpts | undefined = front ? { ...(ask.privacy ? { privacy: ask.privacy } : {}), ...(ask.tools ? { tools: ask.tools } : {}), ...(need ? { images: need } : {}), ...(o.backup ? { backup: true as const } : {}) } : undefined
  const skip = subsSkip(db, uid, {
    programs,
    alone: ask.panel === 1,
    later: false,
    heartbeat: (cat) => waiting.set(cat.site, waitingOf(hb, cat, Date.now(), { front })),
    ...(frontOpts ? { front: { ...frontOpts, hb }, full: (cat: SiteCatalog, until: string) => waiting.set(cat.site, { kind: 'allowance', until }) } : {}),
  })
  const plans: typeof found.plans = []
  const firstOf = new Map<string, { site: string }>()
  const out: NotCounted[] = [...found.out]
  // The plans left out for spend, each surface of the channel the bridge publishes for them, in words (a refusal names them; the answer's passedOver carries them).
  const leftOut: Array<{ site: string; reason: string }> = []
  for (const sub of left) {
    for (const c of catalogs.filter((x) => providerOf(x)?.sub === sub && (x.kind === PROGRAM_KIND) === (ask.channel === 'cli')).sort((a, b) => a.site.localeCompare(b.site))) {
      out.push({ sub, site: c.site, name: surfaceName(c.site, c.label), why: NOT_CONFIRMED_WHY, excluded: true })
      leftOut.push({ site: c.site, reason: NOT_CONFIRMED_WHY })
    }
  }
  for (const plan of found.plans) {
    const r = await resolveSubs({ subs: [plan.sub], surface: SURFACE_OF[ask.channel], priority: ask.level ?? HARNESS_DEFAULT }, catalogs, models, undefined, { programs, skip, ...(need ? { files: true as const } : {}), ...(o.backup ? { backup: true as const } : {}) })
    if (!('refuse' in r)) {
      plans.push(plan)
      firstOf.set(plan.sub, r.asked.candidates[0]!)
      continue
    }
    // The refusal's own reasons, without its opening and, for a plan of one surface, without naming it again.
    let why = r.refuse.replace(/^none of your subscriptions can take this seat at [^:]+ now: /, '')
    if (plan.surfaces.length === 1) why = why.replace(/^[^:(]+ \([a-z]+, (program|web)\): /, '')
    // A site passed over always has words (§15.20: "claude.ai (anthropic): ;" was a reason cut to nothing): the unstripped refusal, else a plain line.
    if (!why.trim()) why = r.refuse.trim() || 'it cannot take this ask now'
    // Only for a while when every surface of the plan was refused so: allowance when any is out of allowance, its earliest reset.
    const ws = plan.surfaces.map((x) => waiting.get(x.site))
    const until = ws.flatMap((w) => (w?.kind === 'allowance' && w.until ? [w.until] : [])).sort((a, b) => Date.parse(a) - Date.parse(b))[0]
    const wait: Waiting | undefined = ws.every((w) => w) ? { kind: ws.some((w) => w!.kind === 'allowance') ? 'allowance' : 'down', ...(until ? { until } : {}) } : undefined
    out.push({ sub: plan.sub, site: plan.surfaces.map((x) => x.site).join(', '), name: plan.surfaces.map((x) => x.name).join(' or '), why, ...(wait ? { wait } : {}) })
  }
  if (front) {
    const byVendor = new Map<string, string>()
    for (const plan of [...plans]) {
      const c = firstOf.get(plan.sub)!
      const v = vendorOf(catalogs.find((x) => x.site === c.site), plan.sub, ask.level)
      const had = v ? byVendor.get(v) : undefined
      if (had) {
        plans.splice(plans.indexOf(plan), 1)
        out.push({ sub: plan.sub, site: c.site, name: plan.surfaces.map((x) => x.name).join(' or '), why: `its model's vendor (${v}) is already counted for ${had}` })
      } else if (v) byVendor.set(v, plan.surfaces.map((x) => x.name).join(' or '))
    }
  }
  // What was not counted, in the order asked.
  out.sort((a, b) => order.indexOf(a.sub) - order.indexOf(b.sub))
  // §15.19 `first` names the plan to start from: when it cannot take a seat now it is refused in words, never another plan.
  if (front && ask.first && plans[0]?.sub !== ask.first) {
    const mine = out.filter((x) => x.sub === ask.first)
    const why = mine.length ? mine.map((x) => `${x.name}: ${x.why}`).join('; ') : `your bridge publishes no ${ask.channel === 'cli' ? 'program surface' : 'web site'} for it`
    const line = firstLine(ask.firstWord ?? ask.first, ask.channel, why)
    // Only for a while (every surface of it out of allowance, or down): the 503, as §15.18's, with its reason and reset.
    if (mine.length && mine.every((x) => x.wait)) {
      const until = mine.flatMap((x) => (x.wait!.kind === 'allowance' && x.wait!.until ? [x.wait!.until] : [])).sort((a, b) => Date.parse(a) - Date.parse(b))[0]
      throw new HttpsError('unavailable', line, { reason: mine.some((x) => x.wait!.kind === 'allowance') ? 'allowance' : 'down', ...(until ? { until } : {}) })
    }
    throw new HttpsError('invalid-argument', line)
  }
  // §15.22 `need.crowd: "synthesize"`: as many plans as can take a seat, up to the ceiling; one plan is no crowd, refused in words (none is the refusal below, with its 503 when only for a while).
  if (ask.crowdMax !== undefined && plans.length === 1) {
    const left1 = out.length ? `; not counted now: ${out.map((x) => `${x.name} (${x.sub}): ${x.why}`).join('; ')}` : ''
    throw new HttpsError('invalid-argument', `crowd synthesize needs at least 2 of your plans on the ${ask.channel} channel that can take a seat now; only ${plans[0]!.sub} can${left1}`)
  }
  const c = simpleCouncil(ask.crowdMax !== undefined ? { ...ask, panel: Math.min(ask.crowdMax, plans.length || ask.crowdMax) } : ask, plans, out)
  // §15.18 no plan now, only for a while (allowance out, or down): 503 `unavailable`, with the reason and the earliest reset.
  if ('refuse' in c && c.wait) throw new HttpsError('unavailable', c.refuse, c.wait)
  // §15.19 D no plan takes every image: refused in words before any request, with why each was left out.
  if ('refuse' in c) throw new HttpsError('invalid-argument', need && !plans.length ? noPlanTakesLine(ask.channel, need.n, out.map((x) => `${x.name} (${x.sub}): ${x.why}`)) : c.refuse)
  if (!front) return startRun(db, who, { prompt: ask.prompt, council: c.council }, d, starting)
  const meta = {
    ...(ask.outputSchema ? { outputSchema: ask.outputSchema } : {}),
    ...(ask.first ? { first: ask.first } : {}),
    privacy: ask.privacy ?? 'may_train',
    ...(ask.tools ? { tools: ask.tools } : {}),
    // §15.28 B keep: false: the turn carries the flag (the pass deletes only when the marker and this agree), and the requestId record to flag when the run is deleted.
    ...(ask.keep === false ? { keep: false as const, ...(ask.requestId ? { requestPath: requestPathOf(who.id, ask.requestId) } : {}) } : {}),
    urgency: ask.urgency ?? 'interactive',
    kind: 'text',
    channel: ask.channel,
    ...(ask.general ? { need: ask.general as unknown as Record<string, unknown> } : {}),
    ...(ask.requestId ? { requestId: ask.requestId } : {}),
    distinct: true as const,
    ...(noSpend ? { spend: 'on_sub_only' as const } : {}),
    ...(leftOut.length || (o.noteOut && out.some((x) => !x.excluded)) ? { leftOut: [...leftOut, ...(o.noteOut ? out.filter((x) => !x.excluded).slice(0, 8).map((x) => ({ site: x.site, reason: x.why.slice(0, 300) })) : [])] } : {}),
    ...(fetched.length ? { images: { n: fetched.length, sha256: fetched.map((x) => x.sha256) } } : {}),
  }
  const prompt = ask.outputSchema ? schemaPrompt(ask.prompt, ask.outputSchema) : ask.prompt
  // §15.19 "interactive work always goes first": a held batch ask of this account waits a pass after an interactive one.
  if ((ask.urgency ?? 'interactive') === 'interactive') await markInteractive(db, uid).catch(() => {})
  if (!fetched.length) return startRun(db, who, { prompt, council: c.council }, d, starting, { front: frontOpts!, ask: meta })
  // §15.19 D the images go where a page upload goes (§13.9: uploads/{uid}/{uploadId}, then the first leg stores them as the turn's
  // attachments and §14.9 copies them to the outbox), in the caller's order; removed again when the run does not start.
  const blobs = o.blobs ?? storageBlobs()
  const ids = fetched.map(() => `img${randomBytes(14).toString('hex')}`)
  if (!ids.every((id) => UPLOAD_ID.test(id))) throw new Error('image upload id is malformed')
  const drop = () => Promise.all(ids.map((id) => blobs.remove(uploadPath(uid, id)).catch(() => {})))
  try {
    for (const [i, img] of fetched.entries()) await blobs.save(uploadPath(uid, ids[i]!), img.bytes, img.mime)
    const attachments = fetched.map((img, i) => ({ name: img.name, type: img.mime, size: img.size, upload: ids[i]! }))
    return await startRun(db, who, { prompt, council: c.council, attachments }, d, starting, { front: frontOpts!, ask: meta })
  } catch (e) {
    await drop()
    throw e
  }
}

/**
 * §15.19 an ask's start through the front door, shared by POST /v1/ask and MCP `ask`: with a requestId,
 * the same key's earlier run (or held ask) within 24 h is returned (`again`) and nothing starts; else the
 * ask starts (`start`), and a batch ask that would have had the 503 is held instead (`held`: its view).
 * With the front door off (`front` false), only `start`.
 */
export async function frontStart(
  db: Firestore,
  who: ApiCaller,
  ask: FrontAsk,
  start: (ask: FrontAsk) => Promise<{ cid: string; tid: string }>,
  front: boolean,
  warn: (m: string, d: Record<string, unknown>) => void = () => {},
  /** §15.19 spend: the plans confirmed to spend only their plan allowance (default ALLOWANCE_CONFIRMED); a test names its own. */
  confirmed?: ReadonlySet<Sub>,
): Promise<{ run: { cid: string; tid: string }; again?: true } | { held: Record<string, unknown> }> {
  if (!front) return { run: await start(ask) }
  const rid = ask.requestId
  if (rid) {
    const prior = await claimRequestId(db, who.id, rid)
    if (prior !== 'claimed') return 'held' in prior ? { held: await heldView(db, who.uid, prior.held) } : { run: prior.run, again: true }
  }
  let run: { cid: string; tid: string }
  try {
    run = await start(ask)
  } catch (err) {
    // §15.19 batch: where an interactive ask gets the 503 (every plan out only for a while), the ask is held and started later.
    const w = ask.urgency === 'batch' && err instanceof HttpsError ? waitOfError(err) : {}
    if (w.reason) {
      const id = await holdAsk(db, who, ask, spendOrder(ask.first, asksNoSpend(ask.spend), ask.plans ?? DEFAULT_SUBS, confirmed).order, { reason: w.reason, ...(w.until ? { until: w.until } : {}) }, (err as HttpsError).message)
      if (rid) await recordRequestId(db, who.id, rid, { held: id })
      return { held: await heldView(db, who.uid, id) }
    }
    if (rid) await releaseRequestId(db, who.id, rid).catch(() => {})
    throw err
  }
  if (rid) await recordRequestId(db, who.id, rid, { run }).catch((e) => warn('api: requestId not recorded', { key: shortId(who.id), error: (e as Error).message }))
  return { run }
}

/** What the handler reads and calls; tests pass their own. */
export interface ApiDeps {
  db: () => Firestore
  callerOf: typeof callerOf
  startTurn: typeof startTurn
  stopTurn: typeof stopTurn
  readRun: typeof readRun
  waitFor: typeof waitFor
  keyRun: typeof withKeyRun
  /** §15.18 the simple ask's start (startAsk when absent); tests pass their own. */
  startAsk?: (db: Firestore, who: ApiCaller, ask: FrontAsk, d: StartDeps, starting: () => void) => Promise<{ cid: string; tid: string }>
  /** §15.19 FRONT_DOOR (tests pass their own): the ask's new fields, requestId, held batch asks. */
  front?: boolean
  /** §15.19 D ASK_IMAGES (tests pass their own): POST /v1/ask takes `images`. */
  images?: boolean
  /** §15.28 A ASK_NO_TOOLS (tests pass their own): POST /v1/ask takes `tools: "none"`. */
  noTools?: boolean
  /** §15.28 B ASK_KEEP (tests pass their own): POST /v1/ask takes `keep: false`. */
  keep?: boolean
  /** §15.28 B the parts of a deletion (tests pass stand-ins: the store, the cancel). */
  keepDeps?: () => KeepDeps
  /** §15.20 ASK_VIDEO (tests pass their own): POST /v1/ask takes kind video. */
  video?: boolean
  /** §15.20 the video job's parts (tests pass stubs: Google's fetch, the store, the key). */
  videoDeps?: (db: Firestore) => VideoDeps
  /** §15.20 VIDEO_SUB (tests pass their own): a video ask's `channel` may be a list, and `web` is taken. */
  videoSub?: boolean
  /** §15.31 VIDEO_FREE (tests pass their own): a video ask may name channel free. */
  videoFree?: boolean
  /** §15.21 ASK_AUDIO (tests pass their own): POST /v1/ask takes kind audio, and GET /v1/ask/audio/{id} reads its job. */
  audio?: boolean
  /** §15.22 GENERAL_ASK (tests pass their own): POST /v1/ask takes `need`. */
  general?: boolean
  /** §15.25 MAKE (tests pass their own): POST /v1/ask takes need.out video with a maker, and GET /v1/ask/make/{id} reads its job. */
  make?: boolean
  /** §15.25 the make job's parts (tests pass stubs: the provider's fetch, the store, the keys, the blobs). */
  makeDeps?: (db: Firestore) => MakeDeps
  /** §15.29 MAKE_SUB (tests pass their own): POST /v1/ask takes need.out video with a plan/ maker. */
  makeSub?: boolean
  /** §15.26 SPEAK (tests pass their own): POST /v1/ask takes need.out audio, and GET /v1/voices and /v1/ask/speech/{id} answer. */
  speak?: boolean
  /** §15.26 the speech job's parts (tests pass stubs). */
  speakDeps?: (db: Firestore) => SpeakDeps
  /** §15.27 PICTURE (tests pass their own): POST /v1/ask takes need.out image. */
  picture?: boolean
  /** §15.27 the start of a picture's run, and the store its file is read from (tests pass their own). */
  startPicture?: typeof startPicture
  blobs?: Pick<Blobs, 'grantRead' | 'readUrl' | 'stat'>
  /** §15.22 what the free measure reads (the bridge's catalogs and heartbeat) and how it prices a paid step; tests pass stubs. */
  generalWorld?: (db: Firestore, who: ApiCaller, g: GeneralAsk) => GeneralWorld
  /** §15.22 slice 3: the operator's scheme (tests); absent: read from the payments profile. */
  scheme?: (db: Firestore, uid: string) => Promise<ResolvedScheme>
  /** §15.15 API_ACTING, and the acting turns' own daily ceiling (withKeyActing). */
  acting: boolean
  keyActing: typeof withKeyActing
  /** routeOf with this build's switches (tests turn the chat paths on). */
  route: (method: string, path: string) => Route | undefined
  /** §15.12 API_STREAM: streams, and the /direct/v1 prefix with them. */
  stream: boolean
  watch: Watch
  deadlineMs: number
  /** On /direct/v1: the deadline, and when a stream ends (from the request's arrival). */
  directDeadlineMs: number
  streamEndMs: number
  readMarginMs: number
  warn: (message: string, data: Record<string, unknown>) => void
}
const DEPS: ApiDeps = { db: getFirestore, callerOf, startTurn, stopTurn, readRun, waitFor, keyRun: withKeyRun, acting: API_ACTING, keyActing: withKeyActing, route: (m, path) => routeOf(m, path), stream: API_STREAM, watch: watchRun, deadlineMs: REQUEST_DEADLINE_MS, directDeadlineMs: DIRECT_DEADLINE_MS, streamEndMs: STREAM_END_MS, readMarginMs: READ_MARGIN_MS, warn: (m, d) => logger.warn(m, d) }

type StreamTo = StreamRes & { on(ev: 'close', f: () => void): unknown }

interface Answer {
  status: number
  body: unknown
  headers?: Record<string, string>
  /** §15.12 a stream: written once the answer is chosen, outside the deadline's race (it ends by streamEndMs). */
  stream?: (res: StreamTo) => Promise<void>
}

/** What one request has got to, for the deadline's answer. */
interface Progress {
  /** When the request arrived, its deadline, and the deadline's length. */
  arrival: number
  deadline: number
  deadlineMs: number
  /** §15.12 it came under /direct/v1 (by one of the function's own URLs). */
  direct: boolean
  route?: Route
  who?: ApiCaller
  /** startTurn has been called and has not returned. */
  starting?: boolean
  /** The run this request started or reads, once known, and its last status seen. */
  run?: { uid: string; cid: string; tid: string; status?: string }
  /** The deadline's answer has gone. */
  late?: boolean
}

/** The most a hold may be asked for on this request's base. */
const holdCap = (p: Progress) => (p.direct ? DIRECT_MAX_WAIT_S : MAX_WAIT_S)

/** Seconds a hold may take now: what the caller asked (already at most holdCap), shortened to end before the deadline with room to read. */
const holdFor = (asked: number, p: Progress, d: ApiDeps): number => Math.max(0, Math.min(asked, (p.deadline - Date.now() - d.readMarginMs) / 1000))

async function handle(req: { method: string; path: string; route: string; headers: Parameters<typeof callerOf>[1]; query: Record<string, unknown>; body: unknown }, d: ApiDeps, p: Progress): Promise<Answer> {
  const route = d.route(req.method, req.route)
  if (!route) throw new HttpsError('not-found', `no such endpoint: ${req.method} ${req.path}`)
  p.route = route
  const db = d.db()
  const who = await d.callerOf(db, req.headers)
  p.who = who
  const { uid } = who
  if (route.name === 'key')
    return {
      status: 200,
      body: {
        key: shortId(who.id),
        label: who.label,
        dailyLimit: who.dailyLimit,
        usedToday: who.usedToday,
        // §15.15 what this key may switch on when a seat acts (shown only while acting through the API is on).
        ...(d.acting ? { acting: who.acting, actingLimit: who.actingLimit, actingUsedToday: who.actingUsedToday } : {}),
      },
    }
  if (route.name === 'models') return { status: 200, body: await chatModels(db, uid) }
  if (route.name === 'chat') return chatCompletion(db, who, req.body, d, p)
  if (route.name === 'picks') return { status: 200, body: await picks(db, uid, typeof req.query.root === 'string' && req.query.root ? req.query.root : undefined) }
  if (route.name === 'start') {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>
    const { cid, tid } = await startRun(db, who, body, d, () => (p.starting = true))
    p.starting = false
    p.run = { uid, cid, tid, status: 'queued' }
    // Started after the deadline answered: not orphaned silently (it is in the account's history).
    if (p.late) d.warn('api: a run started after the request had been answered at its deadline', { key: shortId(who.id), cid, tid })
    const wait = waitSeconds(body.wait ?? req.query.wait, holdCap(p))
    const hold = holdFor(wait, p, d)
    if (hold) await d.waitFor(db, cid, tid, hold, (s) => (p.run!.status = s))
    return { status: wait ? 200 : 202, body: await d.readRun(db, uid, cid, tid, false) }
  }
  if (route.name === 'askVideo') {
    const wait = waitSeconds(req.query.wait, holdCap(p))
    const view = await readVideo((d.videoDeps ?? videoDeps)(db), uid, route.id, holdFor(wait, p, d))
    // §15.22 a job made with `need` is read in the general shape.
    return { status: 200, body: view.need ? videoGeneral(view) : view }
  }
  if (route.name === 'askAudio') {
    const wait = waitSeconds(req.query.wait, holdCap(p))
    const view = await readAudio((d.videoDeps ?? videoDeps)(db), uid, route.id, holdFor(wait, p, d))
    return { status: 200, body: view.need ? audioGeneral(view) : view }
  }
  if (route.name === 'voices') return { status: 200, body: await listVoices((d.speakDeps ?? speakDeps)(db), who) }
  if (route.name === 'askSpeech') return { status: 200, body: await readSpeak((d.speakDeps ?? speakDeps)(db), uid, route.id, holdFor(waitSeconds(req.query.wait, holdCap(p)), p, d)) }
  if (route.name === 'askMake') return { status: 200, body: await readMake((d.makeDeps ?? makeDeps)(db), uid, route.id) }
  if (route.name === 'ask') {
    // §15.18 the simple ask: refused before anything is read when an input is wrong.
    const front = d.front ?? FRONT_DOOR
    // §15.29 a video on a subscription: a maker that begins with plan/. While MAKE_SUB is off it is read as any other make, which refuses the name as it always did.
    if (front && (d.makeSub ?? MAKE_SUB) && isPlanMakeBody(req.body)) return planMakeAsk(db, who, req, d, p)
    // §15.25 a make: need.out video with a maker. While MAKE is off this line is not reached and the ask is read by the general ask, which refuses it as it always did.
    if (front && (d.make ?? MAKE) && isMakeBody(req.body)) return makeAsk(db, who, req, d)
    // §15.22 the general ask: `need` is the whole ask. While GENERAL_ASK is off this line is not reached and `need` is an unknown field, refused by name below.
    // §15.26, §15.27 a text read aloud, or a picture: while its switch is off the ask is read by the general ask, which refuses it as it always did.
    if (front && (d.speak ?? SPEAK) && isSpeakBody(req.body)) return speakAsk(db, who, req, d, p)
    if (front && (d.picture ?? PICTURE) && isPictureBody(req.body)) return pictureAsk(db, who, req, d, p)
    if (front && (d.general ?? GENERAL_ASK) && req.body && typeof req.body === 'object' && !Array.isArray(req.body) && Object.hasOwn(req.body, 'need')) return generalAsk(db, who, req, d, p, front)
    // §15.31 a YouTube link on Google's free tier. While VIDEO_FREE is off, `free` is refused below as any unknown channel is.
    if (front && (d.video ?? ASK_VIDEO) && (d.videoFree ?? VIDEO_FREE) && isFreeVideoBody(req.body)) return freeVideoAsk(db, who, req, d, p)
    // §15.20 kind video: a direct, paid Google call on the account's own key, as a job (not a council run).
    if (front && (d.video ?? ASK_VIDEO) && (req.body as { kind?: unknown } | null | undefined)?.kind === 'video') return videoAsk(db, who, req, d, p)
    if ((req.body as { kind?: unknown } | null | undefined)?.kind === 'audio') {
      if (front && (d.audio ?? ASK_AUDIO)) return audioAsk(db, who, req, d, p)
      throw new HttpsError('invalid-argument', 'kind audio is not built yet; only text')
    }
    return textAsk(db, who, req, d, p, front)
  }
  if (route.name === 'askHeld') return { status: 200, body: await heldView(db, uid, route.id) }
  // §15.28 B a keep: false ask taken back, in any state: the same account's key only; 200 when it is gone, 202 while it is being ended.
  if (route.name === 'askDelete' || route.name === 'askHeldDelete') {
    const kd = (d.keepDeps ?? keepDeps)()
    const r = route.name === 'askDelete' ? await deleteRun(db, kd, uid, route.cid, route.tid) : await deleteHeld(db, kd, uid, route.id)
    if (route.name === 'askDelete') p.run = { uid, cid: route.cid, tid: route.tid }
    return { status: 'deleted' in r ? 200 : 202, body: r }
  }
  if (route.name === 'askGet') {
    const wait = waitSeconds(req.query.wait, holdCap(p))
    // Another account's run is refused before holding the request open.
    // §15.18 with its events, for the usage the answer carries.
    const v = await d.readRun(db, uid, route.cid, route.tid, true)
    p.run = { uid, cid: route.cid, tid: route.tid, status: String(v.status ?? '') || undefined }
    const hold = v.finished === true ? 0 : holdFor(wait, p, d)
    if (!hold) return { status: 200, body: await askShape(v, d) }
    await d.waitFor(db, route.cid, route.tid, hold, (s) => (p.run!.status = s))
    return { status: 200, body: await askShape(await d.readRun(db, uid, route.cid, route.tid, true), d) }
  }
  if (route.name === 'cancel') {
    await d.stopTurn(uid, route.cid, route.tid)
    p.run = { uid, cid: route.cid, tid: route.tid }
    return { status: 200, body: await d.readRun(db, uid, route.cid, route.tid, false) }
  }
  if (route.name === 'events') {
    // §15.12 /v1 never streams; another account's run is the plain GET's 404, before any stream starts.
    if (!p.direct) throw new HttpsError('invalid-argument', STREAM_ONLY_DIRECT)
    await d.readRun(db, uid, route.cid, route.tid, false)
    p.run = { uid, cid: route.cid, tid: route.tid }
    const { cid, tid } = route
    return {
      status: 200,
      body: null,
      stream: (res) => streamEvents(res, res, { cid, tid, until: p.arrival + d.streamEndMs, watch: (on, f) => d.watch(db, cid, tid, { respondOnly: false }, on, f), view: () => d.readRun(db, uid, cid, tid, false) }),
    }
  }
  const wait = waitSeconds(req.query.wait, holdCap(p))
  const withEvents = req.query.events === '1' || req.query.events === 'true'
  if (wait) {
    // Refuse another account's run before holding the request open.
    const v = await d.readRun(db, uid, route.cid, route.tid, false)
    p.run = { uid, cid: route.cid, tid: route.tid, status: String(v.status ?? '') || undefined }
    const hold = holdFor(wait, p, d)
    if (hold) await d.waitFor(db, route.cid, route.tid, hold, (s) => (p.run!.status = s))
  }
  return { status: 200, body: await d.readRun(db, uid, route.cid, route.tid, withEvents) }
}

/**
 * §15.18/§15.19 the text ask (POST /v1/ask without a kind): read, started and read back as the simple ask answers. §15.22 with `g` it is the general ask's
 * text kind: `g.body` is the ask in these fields, its answer is the general shape, and its `notes` ride on the POST's answer.
 */
async function textAsk(db: Firestore, who: ApiCaller, req: { body: unknown; query: Record<string, unknown> }, d: ApiDeps, p: Progress, front: boolean, g?: GeneralAsk): Promise<Answer> {
  const { uid } = who
  const ask = frontAskOf(g ? g.body : req.body, ASK_TAKES, 'POST /v1/ask', { on: front, payments: PAYMENTS_PROFILE, images: front && (d.images ?? ASK_IMAGES), noTools: front && (d.noTools ?? ASK_NO_TOOLS), keep: front && (d.keep ?? ASK_KEEP) })
  if ('refuse' in ask) throw new HttpsError('invalid-argument', ask.refuse)
  const op = g ? undefined : await ownerPlans(db, d, uid)
  if (op?.listed) applyPlans('text', op.plans, ask)
  const shape = (v: ReturnType<typeof simpleView>): Record<string, unknown> => (g ? { ...textGeneral(v as unknown as Record<string, unknown>), ...(g.notes.length ? { notes: g.notes } : {}) } : { ...(v as unknown as Record<string, unknown>), ...schemeFields(op) })
  // §15.22 an ask made with `need`: what it said goes on the turn, and a crowd's ceiling on the ask; `spend.measure` answers the walk and starts nothing.
  if (g) {
    ask.general = g.mark
    applyScheme(g, ask)
    if (g.crowdMax !== undefined) ask.crowdMax = g.crowdMax
    if (g.measure) return { status: 200, body: await generalMeasure(generalWorld(db, d, who, g), uid, g, { text: ask }) }
  }
  const body = (g ? g.body : req.body ?? {}) as Record<string, unknown>
  const wait = waitSeconds(body.wait ?? req.query.wait, holdCap(p))
  const got = await frontStart(db, who, ask, (a) => (d.startAsk ?? ((db2, w, a2, dd, st) => startAsk(db2, w, a2, dd, st, { front, ...(d.noTools !== undefined ? { noToolsOn: d.noTools } : {}), ...(d.keep !== undefined ? { keepOn: d.keep } : {}) })))(db, who, a, d, () => (p.starting = true)), front, d.warn)
  if ('held' in got) return { status: 202, body: got.held }
  const { cid, tid } = got.run
  if (got.again) {
    // §15.19 the same requestId: the run it started, read as GET /v1/ask reads it (nothing started, nothing counted).
    p.run = { uid, cid, tid }
    const v = await d.readRun(db, uid, cid, tid, true)
    const hold = v.finished === true ? 0 : holdFor(wait, p, d)
    if (hold) await d.waitFor(db, cid, tid, hold, (s) => (p.run!.status = s))
    return { status: wait ? 200 : 202, body: shape(simpleView(hold ? await d.readRun(db, uid, cid, tid, true) : v)) }
  }
  p.starting = false
  p.run = { uid, cid, tid, status: 'queued' }
  if (p.late) d.warn('api: a run started after the request had been answered at its deadline', { key: shortId(who.id), cid, tid })
  const hold = holdFor(wait, p, d)
  if (hold) await d.waitFor(db, cid, tid, hold, (s) => (p.run!.status = s))
  return { status: wait ? 200 : 202, body: shape(simpleView(await d.readRun(db, uid, cid, tid, true))) }
}

/**
 * §15.25 POST /v1/ask with need.out video and a maker: read (every refusal in words), measured (200, free, nothing started) or written as a job with its
 * reservation and sent once. 202 while the job is open, 200 once it has ended; the same requestId is the same job (`again`).
 */
async function makeAsk(db: Firestore, who: ApiCaller, req: { body: unknown }, d: ApiDeps): Promise<Answer> {
  const ask = makeAskOf(req.body, 'POST /v1/ask')
  if ('refuse' in ask) throw new HttpsError('invalid-argument', ask.refuse)
  const got = await startMake((d.makeDeps ?? makeDeps)(db), who, ask)
  if ('measure' in got) return { status: 200, body: got.measure }
  const view = viewOf(got.id, got.job)
  return { status: view.finished === true ? 200 : 202, body: got.again ? { ...view, again: true } : view }
}

/**
 * §15.26 POST /v1/ask with need.out audio: refused in words (with `reason: "no_sub_speech"` when no voice is named), or written as a job the trigger runs. Held up to SPEAK_WAIT_S unless the
 * caller names its own `wait`, since most texts are read in well under that: 200 with the audio once done, else 202 with where to read it.
 */
export const SPEAK_WAIT_S = 40
async function speakAsk(db: Firestore, who: ApiCaller, req: { body: unknown; query: Record<string, unknown> }, d: ApiDeps, p: Progress): Promise<Answer> {
  const ask = speakAskOf(req.body, 'POST /v1/ask')
  if ('refuse' in ask) throw new HttpsError('invalid-argument', ask.refuse, ask.reason ? { reason: ask.reason } : undefined)
  const sd = (d.speakDeps ?? speakDeps)(db)
  const got = await startSpeak(sd, who, ask)
  const view = await readSpeak(sd, who.uid, got.id, holdFor(waitSeconds((req.body as { wait?: unknown }).wait ?? req.query.wait ?? SPEAK_WAIT_S, holdCap(p)), p, d))
  return { status: view.finished === true ? 200 : 202, body: got.again ? { ...view, again: true } : view }
}

/** §15.27 the start of a picture's run: the first site, in the order, that can draw now; none, and the ask is refused with each site's reason (503 when only for a while). */
export async function startPicture(db: Firestore, who: ApiCaller, ask: { prompt: string; requestId?: string }, order: readonly Sub[], d: StartDeps, starting: () => void): Promise<{ cid: string; tid: string }> {
  const { uid } = who
  const whole = await bridgeProblem(db, uid, false, Date.now(), [])
  if (whole) throw new HttpsError('failed-precondition', whole)
  const [catalogs, hb] = await Promise.all([
    readCatalogs(dbReader(db), uid).then((s) => s.map((x) => asCatalog(x.data, x.id)).filter((x): x is SiteCatalog => !!x)),
    readHeartbeat(dbReader(db), uid),
  ])
  const waiting = new Map<string, Waiting | undefined>()
  const skip = subsSkip(db, uid, { programs: false, alone: true, later: false, heartbeat: (cat) => waiting.set(cat.site, waitingOf(hb, cat, Date.now(), { front: true })), front: { hb }, full: (cat, until) => waiting.set(cat.site, { kind: 'allowance', until }) })
  const passedOver: Array<{ site: string; reason: string }> = []
  let found: { seat: PictureSeat; sub: Sub } | undefined
  for (const sub of order) {
    const sites = pictureSites(catalogs, sub)
    if (!sites.length) passedOver.push({ site: sub, reason: 'your bridge publishes no web site for it' })
    for (const cat of sites) {
      if (found) break
      const s = pictureSeatAt(cat)
      const why = 'refuse' in s ? s.refuse : await skip({ ...s.seat, role: 'council', color: '' } as Peer, cat)
      if (why || 'refuse' in s) passedOver.push({ site: cat.site, reason: (why ?? '').slice(0, 300) })
      else found = { seat: s.seat, sub }
    }
    if (found) break
  }
  if (!found) {
    const line = `none of your subscriptions can draw a picture now: ${passedOver.map((x) => `${x.site}: ${x.reason}`).join('; ')}`
    const ws = passedOver.map((x) => waiting.get(x.site))
    if (ws.length && ws.every((w) => w)) {
      const until = ws.flatMap((w) => (w!.kind === 'allowance' && w!.until ? [w!.until] : [])).sort((a, b) => Date.parse(a) - Date.parse(b))[0]
      throw new HttpsError('unavailable', line, { reason: ws.some((w) => w!.kind === 'allowance') ? 'allowance' : 'down', ...(until ? { until } : {}) })
    }
    throw new HttpsError('failed-precondition', line)
  }
  const meta = { kind: 'image', channel: 'web', sub: found.sub, spend: 'on_sub_only', ...(ask.requestId ? { requestId: ask.requestId } : {}), ...(passedOver.length ? { passedOver } : {}) }
  await markInteractive(db, uid).catch(() => {})
  return startRun(db, who, { prompt: found.seat.tools ? ask.prompt : PICTURE_WORDS + ask.prompt, council: { peers: [found.seat] } }, d, starting, { ask: meta })
}

async function pictureAsk(db: Firestore, who: ApiCaller, req: { body: unknown; query: Record<string, unknown> }, d: ApiDeps, p: Progress): Promise<Answer> {
  const { uid } = who
  const ask = pictureAskOf(req.body, 'POST /v1/ask')
  if ('refuse' in ask) throw new HttpsError('invalid-argument', ask.refuse)
  const wait = waitSeconds((req.body as { wait?: unknown }).wait ?? req.query.wait, holdCap(p))
  const op = await ownerPlans(db, d, uid)
  const order = pictureOrder(ask.first, op?.listed ? op.plans : undefined)
  if (!order.length) throw new HttpsError('failed-precondition', "the order saved on onebrowser's payments page lists neither ChatGPT nor Gemini, the subscriptions whose sites draw pictures; name one as first")
  // The front door's own requestId record: the same one within 24 hours is the same run.
  const got = await frontStart(db, who, { ...(ask.requestId ? { requestId: ask.requestId } : {}) } as FrontAsk, () => (d.startPicture ?? startPicture)(db, who, ask, order, d, () => (p.starting = true)), true, d.warn)
  if ('held' in got) return { status: 202, body: got.held }
  const { cid, tid } = got.run
  p.starting = false
  p.run = { uid, cid, tid, status: 'queued' }
  if (p.late) d.warn('api: a run started after the request had been answered at its deadline', { key: shortId(who.id), cid, tid })
  const hold = holdFor(wait, p, d)
  if (hold) await d.waitFor(db, cid, tid, hold, (s) => (p.run!.status = s))
  const v = await d.readRun(db, uid, cid, tid, false)
  // The requestId named a run of another kind: that run, in its own shape.
  const body = await askShape(v, d)
  return { status: v.finished === true ? 200 : 202, body: got.again ? { ...body, again: true } : body }
}

/** §15.29 the start of a video on a subscription: the one maker named, on its own surface, or a refusal in words (503 when only for a while). Never another maker. */
export async function startPlanMake(db: Firestore, who: ApiCaller, ask: PlanMakeAsk, d: StartDeps, starting: () => void, programs: boolean = PROGRAM_SEATS): Promise<{ cid: string; tid: string }> {
  const { uid } = who
  const { maker } = ask
  const whole = await bridgeProblem(db, uid, false, Date.now(), [])
  if (whole) throw new HttpsError('failed-precondition', whole)
  const [stored, hb] = await Promise.all([readCatalogs(dbReader(db), uid), readHeartbeat(dbReader(db), uid)])
  const cat = stored.map((x) => asCatalog(x.data, x.id)).find((x) => x?.site === maker.site)
  if (!cat) throw new HttpsError('failed-precondition', `${maker.id} cannot make a video now: your bridge publishes no ${maker.site}`)
  let waiting: Waiting | undefined
  const skip = subsSkip(db, uid, { programs, alone: true, later: false, heartbeat: (c) => (waiting = waitingOf(hb, c, Date.now(), { front: true })), front: { hb }, full: (_c, until) => (waiting = { kind: 'allowance', until }) })
  const s = planMakeSeatAt(cat, maker)
  const why = 'refuse' in s ? s.refuse : await skip({ ...s.seat, role: 'council', color: '' } as Peer, cat)
  if ('refuse' in s || why) {
    const line = `${maker.id} cannot make a video now: ${(why ?? '').slice(0, 300)}`
    if (waiting) throw new HttpsError('unavailable', line, { reason: waiting.kind === 'allowance' ? 'allowance' : 'down', ...(waiting.kind === 'allowance' && waiting.until ? { until: waiting.until } : {}) })
    throw new HttpsError('failed-precondition', line)
  }
  const meta = { kind: 'make', maker: maker.id, channel: maker.how === 'tool' ? 'web' : 'cli', sub: maker.sub, spend: 'on_sub_only', requestId: ask.requestId }
  await markInteractive(db, uid).catch(() => {})
  return startRun(db, who, { prompt: planMakePrompt(ask), council: { peers: [s.seat] } }, d, starting, { ask: meta })
}

/** §15.29 POST /v1/ask with need.out video and a plan/ maker: one run of one seat. 202 with where to read it, or 200 when `wait` saw it finish. */
async function planMakeAsk(db: Firestore, who: ApiCaller, req: { body: unknown; query: Record<string, unknown> }, d: ApiDeps, p: Progress): Promise<Answer> {
  const { uid } = who
  const ask = planMakeAskOf(req.body, 'POST /v1/ask')
  if ('refuse' in ask) throw new HttpsError('invalid-argument', ask.refuse)
  const wait = waitSeconds((req.body as { wait?: unknown }).wait ?? req.query.wait, holdCap(p))
  const got = await frontStart(db, who, { requestId: ask.requestId } as FrontAsk, () => startPlanMake(db, who, ask, d, () => (p.starting = true)), true, d.warn)
  if ('held' in got) return { status: 202, body: got.held }
  const { cid, tid } = got.run
  p.starting = false
  p.run = { uid, cid, tid, status: 'queued' }
  if (p.late) d.warn('api: a run started after the request had been answered at its deadline', { key: shortId(who.id), cid, tid })
  const hold = holdFor(wait, p, d)
  if (hold) await d.waitFor(db, cid, tid, hold, (s) => (p.run!.status = s))
  const v = await d.readRun(db, uid, cid, tid, false)
  const body = await askShape(v, d)
  return { status: v.finished === true ? 200 : 202, body: got.again ? { ...body, again: true } : body }
}

/** §15.27, §15.29 a run read by GET /v1/ask: a picture's or a video's with a link to its file (the object's own read address, made when it has none, good while the file is kept), any other as readShape has it. */
async function askShape(v: Record<string, unknown>, d: Pick<ApiDeps, 'blobs'>): Promise<Record<string, unknown>> {
  const film = isPlanMakeRun(v)
  if (!film && !isPictureRun(v)) return readShape(v)
  const view = film ? planMakeView : pictureView
  const file = v.finished === true ? (film ? planVideoOf(v) : pictureOf(v)) : undefined
  if (!file) return view(v, undefined)
  const blobs = d.blobs ?? storageBlobs()
  let link: { url: string } | 'gone' | undefined
  try {
    if (!(await blobs.stat(file.path))) link = 'gone'
    else {
      const url = (await blobs.readUrl?.(file.path)) ?? (await blobs.grantRead?.(file.path))?.url
      if (url) link = { url }
    }
  } catch {
    link = undefined
  }
  return view(v, link)
}

/**
 * §15.22 POST /v1/ask with `need`: read and translated into the old fields of its kind (generalOf: every refusal in words), then sent down that kind's own
 * path (text: textAsk; video: videoAsk; audio: audioAsk), which reads it again with its own parser, so every old check still runs. A kind whose switch
 * is off is refused in words (as `kind` is), not read as text.
 */
async function generalAsk(db: Firestore, who: ApiCaller, req: { body: unknown; query: Record<string, unknown> }, d: ApiDeps, p: Progress, front: boolean): Promise<Answer> {
  const g = generalOf(req.body, 'POST /v1/ask', await generalScheme(db, d, who.uid))
  if ('refuse' in g) throw new HttpsError('invalid-argument', g.refuse)
  if (g.kind === 'video' && !(d.video ?? ASK_VIDEO)) throw new HttpsError('invalid-argument', 'a video ask is not built yet; need takes text, or images')
  if (g.kind === 'audio' && !(d.audio ?? ASK_AUDIO)) throw new HttpsError('invalid-argument', 'an audio ask is not built yet; need takes text, or images')
  if (g.kind === 'video') return videoAsk(db, who, req, d, p, g)
  if (g.kind === 'audio') return audioAsk(db, who, req, d, p, g)
  return textAsk(db, who, req, d, p, front, g)
}

/**
 * §15.22 slice 3: the operator's scheme for this account (payments-profile §12): `resolveScheme` of the profile onebrowser writes. No profile, a stale one, no scheme,
 * or a profile that could not be read: the built-in order and caps (`source: "built-in"`), the last said in words in `notes`.
 */
export async function generalScheme(db: Firestore, d: { scheme?: (db: Firestore, uid: string) => Promise<ResolvedScheme> }, uid: string): Promise<ResolvedScheme> {
  try {
    const s = d.scheme ? await d.scheme(db, uid) : resolveScheme(PAYMENTS_PROFILE ? await readProfile(db, uid) : undefined)
    return spareFirstOn() ? await bySpare(db, uid, s) : s
  } catch {
    return { source: 'built-in', paidNamed: false, paid: [], notes: ['the onebrowser profile could not be read just now: the built-in order and caps are used'] }
  }
}

/** SPARE_FIRST: the scheme's plans, the one with the most left first (spareorder.ts); the scheme as it is when the bridge can't be read. */
async function bySpare(db: Firestore, uid: string, s: ResolvedScheme): Promise<ResolvedScheme> {
  try {
    const [cats, hb] = await Promise.all([readCatalogs(dbReader(db), uid), readHeartbeat(dbReader(db), uid)])
    return spareScheme(s, cats.map((x) => asCatalog(x.data, x.id)).filter((x): x is SiteCatalog => !!x), hb, Date.now())
  } catch {
    return s
  }
}

export async function ownerPlans(db: Firestore, d: { scheme?: (db: Firestore, uid: string) => Promise<ResolvedScheme> }, uid: string): Promise<OwnerPlans | undefined> {
  if (!schemeEverywhereOn()) return undefined
  return ownerPlansOf(await generalScheme(db, d, uid))
}

/** §15.22 what the free measure reads: the bridge's catalogs and heartbeat, and a paid step's price by the old measure (which counts tokens and calls no model). */
export function generalWorld(db: Firestore, d: Pick<ApiDeps, 'videoDeps' | 'videoSub' | 'generalWorld'>, who: ApiCaller, g: GeneralAsk): GeneralWorld {
  if (d.generalWorld) return d.generalWorld(db, who, g)
  const vd = (d.videoDeps ?? videoDeps)(db)
  const caller = { uid: who.uid, id: who.id, label: who.label }
  return {
    catalogs: async (uid) => (await readCatalogs(dbReader(db), uid)).map((x) => asCatalog(x.data, x.id)).filter((x): x is SiteCatalog => !!x),
    heartbeat: async (uid) => readHeartbeat(dbReader(db), uid),
    own: (uid, e) => readOwnSpend(db, uid, e),
    paid: async (kind) => {
      try {
        if (kind === 'video') {
          // The paid step alone, as a measure: the subscription-only fields of the list are left off it.
          const { accept: _a, avoid: _v, ...rest } = g.body
          const one = videoAskOf({ ...rest, channel: 'api', measure: true }, 'POST /v1/ask', d.videoSub !== undefined ? { sub: d.videoSub } : {})
          if ('refuse' in one) return { ok: false, why: one.refuse }
          if (one.video.source === 'file') return { ok: false, why: 'a video file is counted when the ask runs (it needs an upload, which can outlast a request); a YouTube link is counted here' }
          // The mark rides along: a tight `need.time` sends the paid call at its own rate, and the budget is the one for that rate.
          const got = await startVideo(vd, caller, { ...one, general: g.mark })
          if (!('measure' in got)) return { ok: false, why: 'the paid step could not be counted' }
          return { ok: true, budgetUsd: Number(got.measure.budgetUsd), estimatedCostUsd: Number(got.measure.estimatedCostUsd), model: String(got.measure.model) }
        }
        const one = audioAskOf({ ...g.body, channel: 'api', measure: true, spend: undefined }, 'POST /v1/ask')
        if ('refuse' in one) return { ok: false, why: one.refuse }
        const m = await measureAudioAsk(vd, caller, one)
        return { ok: true, budgetUsd: Number(m.budgetUsd), estimatedCostUsd: Number(m.estimatedCostUsd), model: String(m.model) }
      } catch (e) {
        return { ok: false, why: String((e as Error)?.message ?? e).slice(0, 300) }
      }
    },
  }
}

/** §15.18 a read of a text run: in the simple ask's shape, or, when it was made with `need`, in the general shape (§15.22). */
export function readShape(v: Record<string, unknown>): Record<string, unknown> {
  const simple = simpleView(v) as unknown as Record<string, unknown>
  const need = (v.api as { ask?: { need?: unknown } } | undefined)?.ask?.need
  return need ? textGeneral(simple) : simple
}

/**
 * §15.20 POST /v1/ask with kind video: read, refused in words or measured (200, in this request) or written
 * as a job (202; 200 when `wait` saw it finish). A file's measure is not built: it needs an upload, which can
 * outlast a request.
 */
async function videoAsk(db: Firestore, who: ApiCaller, req: { body: unknown; query: Record<string, unknown> }, d: ApiDeps, p: Progress, g?: GeneralAsk): Promise<Answer> {
  const ask = videoAskOf(g ? g.body : req.body, 'POST /v1/ask', d.videoSub !== undefined ? { sub: d.videoSub } : {})
  if ('refuse' in ask) throw new HttpsError('invalid-argument', ask.refuse)
  const op = g ? undefined : await ownerPlans(db, d, who.uid)
  if (op?.listed) applyPlans('video', op.plans, ask)
  // §15.22 an ask made with `need`: its mark rides on the job; `spend.measure` answers the walk (the paid step priced by the old measure) and starts nothing.
  if (g) {
    ask.general = g.mark
    applyScheme(g, ask)
    if (g.measure) return { status: 200, body: await generalMeasure(generalWorld(db, d, who, g), who.uid, g, { video: ask }) }
  }
  if (ask.measure && ask.video.source === 'file') throw new HttpsError('invalid-argument', 'measure is for a YouTube link; a file needs an upload before it can be counted, which can outlast a request: send the ask with spend.capUsd and read `measured` from the job')
  const vd = (d.videoDeps ?? videoDeps)(db)
  const got = await startVideo(vd, { uid: who.uid, id: who.id, label: who.label }, ask)
  if ('measure' in got) return { status: 200, body: op ? { ...got.measure, ...schemeFields(op) } : got.measure }
  const wait = waitSeconds((req.body as { wait?: unknown }).wait ?? req.query.wait, holdCap(p))
  const hold = holdFor(wait, p, d)
  const view = hold && !got.again ? await readVideo(vd, who.uid, got.job.id, hold) : videoView(got.job.id, got.job.job)
  return { status: wait || view.finished === true ? 200 : 202, body: g ? { ...videoGeneral(view), ...(g.notes.length ? { notes: g.notes } : {}) } : op ? { ...view, ...schemeFields(op) } : view }
}

/** §15.31 POST /v1/ask with kind video on channel free: read, refused in words, or written as a job (one of the key's daily asks). */
async function freeVideoAsk(db: Firestore, who: ApiCaller, req: { body: unknown; query: Record<string, unknown> }, d: ApiDeps, p: Progress): Promise<Answer> {
  const ask = freeVideoAskOf(req.body, 'POST /v1/ask')
  if ('refuse' in ask) throw new HttpsError('invalid-argument', ask.refuse)
  const wait = waitSeconds((req.body as { wait?: unknown }).wait ?? req.query.wait, holdCap(p))
  const vd = (d.videoDeps ?? videoDeps)(db)
  const got = await startFree(vd, { uid: who.uid, id: who.id, label: who.label }, ask, (start) => d.keyRun(db, who.id, start))
  const hold = holdFor(wait, p, d)
  const view = hold ? await readVideo(vd, who.uid, got.id, hold) : freeVideoView(got.id, got.job)
  return { status: wait || view.finished === true ? 200 : 202, body: view }
}

/** §15.21 POST /v1/ask with kind audio: read, refused in words, or written as a job (202; 200 when `wait` saw it finish). */
async function audioAsk(db: Firestore, who: ApiCaller, req: { body: unknown; query: Record<string, unknown> }, d: ApiDeps, p: Progress, g?: GeneralAsk): Promise<Answer> {
  const ask = audioAskOf(g ? g.body : req.body, 'POST /v1/ask')
  if ('refuse' in ask) throw new HttpsError('invalid-argument', ask.refuse)
  const op = g ? undefined : await ownerPlans(db, d, who.uid)
  if (op?.listed) applyPlans('audio', op.plans, ask)
  const vd = (d.videoDeps ?? videoDeps)(db)
  // §15.22 an ask made with `need`: its mark rides on the job; `spend.measure` answers the walk (the paid step priced by the old measure) and starts nothing.
  if (g) {
    ask.general = g.mark
    applyScheme(g, ask)
    if (g.measure) return { status: 200, body: await generalMeasure(generalWorld(db, d, who, g), who.uid, g, { audio: ask }) }
  }
  // §15.21 `measure: true` with api: the paid call counted and priced, free (200, in this request); no job.
  if (ask.measure) {
    const m = await measureAudioAsk(vd, { uid: who.uid, id: who.id, label: who.label }, ask)
    return { status: 200, body: op ? { ...m, ...schemeFields(op) } : m }
  }
  const got = await startAudio(vd, { uid: who.uid, id: who.id, label: who.label }, ask)
  const wait = waitSeconds((req.body as { wait?: unknown }).wait ?? req.query.wait, holdCap(p))
  const hold = holdFor(wait, p, d)
  const view = hold && !got.again ? await readAudio(vd, who.uid, got.job.id, hold) : audioView(got.job.id, got.job.job)
  return { status: wait || view.finished === true ? 200 : 202, body: g ? { ...audioGeneral(view), ...(g.notes.length ? { notes: g.notes } : {}) } : op ? { ...view, ...schemeFields(op) } : view }
}

/** §15.18 a refusal only for a while (startAsk's 503): its `reason` and `until`, and nothing else of its details. */
export function waitOfError(err: HttpsError): { reason?: 'allowance' | 'down'; until?: string } {
  const d = err.details as { reason?: unknown; until?: unknown } | undefined
  if (err.code !== 'unavailable' || !d || (d.reason !== 'allowance' && d.reason !== 'down')) return {}
  return { reason: d.reason, ...(typeof d.until === 'string' && d.until ? { until: d.until } : {}) }
}

/** §15.26 the one refusal of a speech ask a caller branches on: no voice was named, and no subscription gives speech. */
const noSpeechOf = (err: HttpsError): { reason?: typeof NO_SUB_SPEECH } => ((err.details as { reason?: unknown } | undefined)?.reason === NO_SUB_SPEECH ? { reason: NO_SUB_SPEECH } : {})

/** §15.10 the OpenAI-compatible paths answer in OpenAI's error shape (with our code). */
const openaiPath = (p: Progress) => p.route?.name === 'chat' || p.route?.name === 'models'

function failed(err: unknown, path: string, p: Progress): Answer {
  const run = p.route?.name === 'chat' && p.run ? { headers: { 'x-bloomwinnow-run': `${p.run.cid}/${p.run.tid}` } } : {}
  if (err instanceof HttpsError) return { status: err.httpErrorCode.status, body: openaiPath(p) ? oaError(err.httpErrorCode.status, err.message, err.code).body : { error: { code: err.code, message: err.message, ...waitOfError(err), ...noSpeechOf(err) } }, ...run }
  logger.error('api failed', { path, key: p.who ? shortId(p.who.id) : undefined, error: String((err as Error)?.stack ?? err) })
  return { status: 500, body: openaiPath(p) ? oaError(500, 'something went wrong on our side', 'internal').body : { error: { code: 'internal', message: 'something went wrong on our side' } }, ...run }
}

/**
 * The answer when the deadline comes first. A run already started (or read): what a run not
 * finished yet answers (202 on POST /v1/runs, the view on a GET or cancel), read within the
 * margin, else its id and last status seen. None yet: 504, saying whether one may still start.
 */
async function lateAnswer(p: Progress, d: ApiDeps): Promise<Answer> {
  const seconds = Math.round(p.deadlineMs / 1000)
  const run = p.run
  // §15.10 a chat request: its own 504 in OpenAI's shape, with the run when there is one.
  if (p.route?.name === 'chat') {
    if (run) return { ...notYet(run.cid, run.tid, seconds), headers: { 'x-bloomwinnow-run': `${run.cid}/${run.tid}` } }
    const x = oaError(504, p.starting ? `the request took longer than ${seconds} s and no run had been started when it was answered; if one starts after this answer it is in your account's history in the app, marked with this key` : `the request took longer than ${seconds} s; nothing was started`, 'deadline-exceeded')
    return x
  }
  if (run) {
    const status = p.route?.name === 'start' || p.route?.name === 'ask' ? 202 : 200
    const simple = p.route?.name === 'ask' || p.route?.name === 'askGet'
    const view = await Promise.race([
      d.readRun(d.db(), run.uid, run.cid, run.tid, simple).catch(() => undefined),
      new Promise<undefined>((r) => setTimeout(r, d.readMarginMs)),
    ])
    const body = view ?? { id: `${run.cid}/${run.tid}`, cid: run.cid, tid: run.tid, status: run.status ?? 'queued', finished: false }
    // §15.18 the simple ask answers in its own shape, late or not.
    return { status, body: simple ? readShape(body as Record<string, unknown>) : body }
  }
  const message = p.starting
    ? `the request took longer than ${seconds} s and no run had been started when it was answered; if one starts after this answer it is in your account's history in the app, marked with this key`
    : `the request took longer than ${seconds} s; nothing was started`
  return { status: 504, body: { error: { code: 'deadline-exceeded', message } } }
}

/**
 * §15.12 the path a request is routed on: as received (req.url, never decoded or normalised;
 * Express's req.path is the same string). Any dot segment, encoded slash, dot or backslash,
 * raw backslash or doubled slash is no path at all (the unknown-path 404 on both prefixes), so
 * nothing sent through the rewrite as /v1/... can be read here as /direct/v1/....
 */
export const unsafePath = (raw: string): boolean => /%2[ef]|%5c|\\|\/\//i.test(raw) || raw.split('/').some((x) => x === '.' || x === '..')

/** The handler: one answer per request, always within the deadline (§15.3), or a stream that ends by streamEndMs (§15.12). */
export async function serveApi(
  req: Omit<Parameters<typeof handle>[0], 'route'> & { url?: string },
  res: { set(k: string, v: string): unknown; status(n: number): { json(b: unknown): unknown } },
  d: ApiDeps = DEPS,
): Promise<void> {
  const arrival = Date.now()
  res.set('Cache-Control', 'no-store')
  const raw = (req.url ?? req.path).split('?')[0]!
  // With API_STREAM off the /direct prefix does not exist: it is routed as received (an unknown path).
  const direct = d.stream && !unsafePath(raw) ? directPath(raw) : undefined
  const deadlineMs = direct ? d.directDeadlineMs : d.deadlineMs
  const p: Progress = { arrival, deadline: arrival + deadlineMs, deadlineMs, direct: direct !== undefined }
  const work = (unsafePath(raw) ? Promise.reject(new HttpsError('not-found', `no such endpoint: ${req.method} ${req.path}`)) : handle({ method: req.method, path: req.path, route: direct ?? raw, headers: req.headers, query: req.query, body: req.body }, d, p)).catch((err) => failed(err, req.path, p))
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<'late'>((r) => (timer = setTimeout(() => r('late'), deadlineMs)))
  const first = await Promise.race([work, late])
  clearTimeout(timer)
  const answer = first === 'late' ? ((p.late = true), await lateAnswer(p, d)) : first
  for (const [k, v] of Object.entries(answer.headers ?? {})) res.set(k, v)
  if (answer.stream) return answer.stream(res as unknown as StreamTo)
  res.status(answer.status).json(answer.body)
}

/**
 * The function: /v1/** (and /direct/v1/**) is the API; /mcp and /direct/mcp are §15.17's MCP server
 * (mcp.ts; a plain 404 line while API_MCP is off). Its timeout is 90 s, and 330 s only while the MCP
 * server is on (its holds at /direct/mcp run to 290 s); every /v1 answer keeps its own deadline.
 */
// §16 B2: SEAL_PRIVATE_KEY only while PAYMENTS_PROFILE is on (a provider held only through the profile lists with its sealed key).
export const api = onRequest({ cors: true, region: 'us-central1', timeoutSeconds: API_MCP ? MCP_TIMEOUT_S : API_TIMEOUT_S, memory: '512MiB', ...sealSecretOpt() }, (req, res) => {
  const base = mcpBaseOf((req.url ?? req.path).split('?')[0]!)
  return base ? serveMcp(req as never, res as never, base) : serveApi(req as never, res)
})
