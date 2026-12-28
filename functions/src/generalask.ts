import { SUBS, providerOf, type Sub } from './subseats.js'
import { PROGRAM_SEATS, parallelOf, queueLimitsOf, type SiteCatalog } from './bridgeseats.js'
import { HELD_SURFACES, isProgram } from './programseats.js'
import { DEFAULT_SUBS } from './subfallback.js'
import { capRefusal, type OwnSpend, type PaygEntry, type ResolvedScheme } from './payg.js'
import { planOrder } from './frontdoor.js'
import { AUDIO_CHANNELS, audioSeats, type AudioAsk } from './audio.js'
import { PAID_FPS_TIGHT, VIDEO_ASK_MAX_USD, paidFpsOf, timeTight, type VideoAsk } from './video.js'
import { videoSeats } from './videoweb.js'
import { FRAMES_FPS_TIGHT, framesFpsOf, imageSeats, sheetPlan } from './videoframes.js'
import { channelPlans, type FrontAsk } from './simpleask.js'

type Refuse = { refuse: string }
const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined)
const given = (v: unknown) => v !== undefined && v !== null

export const GENERAL_CROWD_MAX = 3
export const LEVEL_WORDS: Readonly<Record<string, number>> = { fast: 1, standard: 3, best: 5 }
export const NEED_INS = ['text', 'image', 'video', 'audio'] as const
export type NeedIn = (typeof NEED_INS)[number]
export const NEED_OUTS = ['text', 'json', 'transcript'] as const
export type NeedOut = (typeof NEED_OUTS)[number]
const NOT_OFFERED_OUT: readonly string[] = ['image', 'audio', 'video']
export const NEED_CROWDS = ['off', 'synthesize'] as const
export type NeedCrowd = (typeof NEED_CROWDS)[number]

export const NEED_KEYS = ['level', 'in', 'out', 'crowd', 'time'] as const
const SPEND_KEYS = ['allowPaid', 'capUsd', 'measure', 'paidOnly'] as const
/** Fields an ask made with `need` never takes beside it: `need` says it all (one way or the other, never both). */
export const OLD_BESIDE_NEED = ['kind', 'channel', 'panel', 'accept', 'level'] as const

/** What the top level takes, by the kind of ask `need` makes (the attachments say which). */
const TAKES: Readonly<Record<'text' | 'video' | 'audio', readonly string[]>> = {
  text: ['prompt', 'need', 'spend', 'images', 'outputSchema', 'requestId', 'wait', 'first', 'urgency', 'privacy'],
  video: ['prompt', 'need', 'spend', 'video', 'outputSchema', 'requestId', 'wait', 'urgency', 'avoid', 'maxOutputTokens'],
  audio: ['prompt', 'need', 'spend', 'audio', 'requestId', 'wait', 'urgency', 'retryOf', 'why', 'maxOutputTokens'],
}

/** What an ask made with `need` leaves on its job or run (so a later read can answer in the general shape). No undefined values. */
export interface GeneralMark {
  level?: number
  in: NeedIn[]
  out: NeedOut
  crowd: NeedCrowd
  time?: { precisionS?: number; frameExact?: 'required' | 'preferred' }
  allowPaid: boolean
  /** `spend.paidOnly: true`: no subscription seat is tried; the ask goes straight to the paid tier (only when true). */
  paidOnly?: true
}

export interface GeneralAsk {
  kind: 'text' | 'video' | 'audio'
  mark: GeneralMark
  /** The ask in the old fields of its kind, to be read by that kind's own parser (videoAskOf, audioAskOf, frontAskOf). */
  body: Record<string, unknown>
  /** The free walk is asked for: nothing runs. */
  measure: boolean
  capUsd?: number
  /** Said back in the answer: what was read but did not change the ask (a field of another kind, a tier not built). */
  notes: string[]
  /** `crowd: "synthesize"` on a text ask: the most seats (startAsk sits as many as the plans allow, at least 2). The scheme's `crowdMax` when it sets one, else GENERAL_CROWD_MAX. */
  crowdMax?: number
  /** §15.22 slice 3: the operator's scheme as read for this ask (`source: "built-in"` when the profile carries none). */
  scheme?: ResolvedScheme
}

export const NEED_LINE =
  'need is { level?, in?, out?, crowd?, time? }: level 1 to 5 (or fast, standard, best), in a list of text, image, video, audio (it must match what you attach), out text, json or transcript, crowd off or synthesize, time { precisionS?, frameExact? }'
export const SPEND_LINE = 'spend is { allowPaid?: true | false, capUsd?: <dollars above 0>, measure?: true | false, paidOnly?: true | false }: allowPaid true needs capUsd (the most you accept paying); paidOnly true skips your subscriptions and needs allowPaid and capUsd'

/**
 * The ask read, each refusal in words, and translated. `where` names the route in refusals. A request without `need` is not read here (the
 * caller sends it down the old way); one with `need` is the general ask whatever else it carries.
 */
export function generalOf(raw: unknown, where: string, scheme?: ResolvedScheme): GeneralAsk | Refuse {
  const a = obj(raw)
  if (!a) return { refuse: `${where} takes a JSON object` }
  const n = obj(a.need)
  if (!n) return { refuse: NEED_LINE }
  const old = OLD_BESIDE_NEED.filter((k) => given(a[k]))
  if (old.length) return { refuse: `${where}: need says what the ask is for, so ${old.join(', ')} cannot go beside it: send need, or the old fields, not both` }

  // What it carries decides what it is.
  const carries = { image: given(a.images), video: given(a.video), audio: given(a.audio) }
  if (Object.values(carries).filter(Boolean).length > 1) return { refuse: `${where} with need takes one kind of attachment: images, a video, or audio; not several` }
  const kind: GeneralAsk['kind'] = carries.video ? 'video' : carries.audio ? 'audio' : 'text'
  // §15.28 A `tools: "none"` is for a text or json ask; the words say so, whichever attachment or output the ask names. Present is present: null is refused, never read as absent.
  if (a.tools !== undefined && a.tools !== 'none') return { refuse: `${where} with need: tools is "none" (the only value taken): the ask runs with no tools at all; leave it out for the program's own tools` }
  if (a.tools !== undefined && (kind !== 'text' || given(a.images) || (Array.isArray(n.in) ? n.in : []).some((x) => x !== 'text'))) return { refuse: `${where} with need: tools "none" is for text and json asks only (no images, video or audio)` }
  // §15.28 B `keep: false` is for a text or json ask too (false or true; null refused: present is present).
  if (a.keep !== undefined && a.keep !== false && a.keep !== true) return { refuse: `${where} with need: keep is false (bloomwinnow deletes its own storage of the run an hour after it finishes) or true (the default)` }
  if (a.keep === false && (kind !== 'text' || given(a.images) || (Array.isArray(n.in) ? n.in : []).some((x) => x !== 'text'))) return { refuse: `${where} with need: keep false is for text and json asks only (no images, video or audio)` }
  const takes = TAKES[kind]
  // `tools` (§15.28 A) is read by the text ask's own parser, which refuses it by name while ASK_NO_TOOLS is off: it is not in the list the refusals quote.
  const extra = Object.keys(a).filter((k) => !takes.includes(k) && !((k === 'tools' || k === 'keep') && kind === 'text'))
  if (extra.length) {
    const spendKeys = extra.filter((k) => (SPEND_KEYS as readonly string[]).includes(k))
    const where2 = spendKeys.length ? `; ${spendKeys.join(', ')} ${spendKeys.length > 1 ? 'go' : 'goes'} inside spend, as in spend: { ${spendKeys[0]}: ${spendKeys[0] === 'capUsd' ? '<dollars>' : 'true'} }` : ''
    return { refuse: `${where} with need and ${kind === 'text' ? 'no media (or images)' : kind} takes ${takes.join(', ')}; not ${extra.slice(0, 5).join(', ')}${where2}` }
  }
  const extraNeed = Object.keys(n).filter((k) => !(NEED_KEYS as readonly string[]).includes(k))
  if (extraNeed.length) return { refuse: `need takes ${NEED_KEYS.join(', ')}; not ${extraNeed.slice(0, 5).join(', ')}` }
  const notes: string[] = []

  // level
  let level: number | undefined
  if (given(n.level)) {
    if (typeof n.level === 'string' && Object.hasOwn(LEVEL_WORDS, n.level)) level = LEVEL_WORDS[n.level]!
    else if (typeof n.level === 'number' && Number.isInteger(n.level) && n.level >= 1 && n.level <= 5) level = n.level
    else return { refuse: 'need.level is 1 to 5 (the owner\'s levels table), or fast (1), standard (3) or best (5); leave it out for each harness\'s own default' }
  }

  // in: what the request carries, checked against the attachments (text is always there)
  const have: NeedIn[] = ['text', ...(carries.image ? (['image'] as const) : []), ...(carries.video ? (['video'] as const) : []), ...(carries.audio ? (['audio'] as const) : [])]
  let inn: NeedIn[] = have
  if (given(n.in)) {
    if (!Array.isArray(n.in) || !n.in.length || n.in.some((x) => !(NEED_INS as readonly unknown[]).includes(x)) || new Set(n.in).size !== n.in.length) return { refuse: `need.in is a list of ${NEED_INS.join(', ')}, each once` }
    const said = NEED_INS.filter((x) => (n.in as unknown[]).includes(x) || x === 'text')
    if (said.join() !== have.join()) return { refuse: `need.in says ${said.join(', ')} but the request carries ${have.join(', ')}: the two must match (text is always there; add images, video or audio as an attachment, or leave in out)` }
    inn = have
  }

  // out
  let out: NeedOut
  if (given(n.out)) {
    if (typeof n.out === 'string' && NOT_OFFERED_OUT.includes(n.out)) return { refuse: `need.out ${n.out} is not offered yet; out is ${NEED_OUTS.join(', ')}` }
    if (typeof n.out !== 'string' || !(NEED_OUTS as readonly string[]).includes(n.out)) return { refuse: `need.out is ${NEED_OUTS.join(', ')}` }
    out = n.out as NeedOut
  } else out = given(a.outputSchema) ? 'json' : kind === 'audio' ? 'transcript' : 'text'
  if (out === 'json' && !given(a.outputSchema)) return { refuse: 'need.out json needs outputSchema: the JSON Schema the answer is checked against' }
  if (out !== 'json' && given(a.outputSchema)) return { refuse: 'outputSchema goes with need.out json' }
  if (out === 'json' && kind === 'audio') return { refuse: 'need.out json is not served for audio: an audio ask answers with a transcript (segments)' }
  if (out === 'transcript' && !inn.includes('audio') && !inn.includes('video')) return { refuse: 'need.out transcript is for audio, or the speech in a video: attach one' }
  if (out === 'transcript' && kind === 'video') notes.push('out transcript on a video is answered as text from your prompt: timed segments are built for audio only')

  // crowd
  let crowd: NeedCrowd = 'off'
  if (given(n.crowd)) {
    if (n.crowd === 'judge') return { refuse: 'need.crowd judge is not built yet; crowd is off (one answer, the default) or synthesize' }
    if (typeof n.crowd !== 'string' || !(NEED_CROWDS as readonly string[]).includes(n.crowd)) return { refuse: `need.crowd is ${NEED_CROWDS.join(' or ')}` }
    crowd = n.crowd as NeedCrowd
  }
  if (crowd === 'synthesize' && kind !== 'text') return { refuse: `need.crowd synthesize is for a text ask (or one with images): a ${kind} ask has one answer` }
  const ceiling = scheme?.crowdMax ?? GENERAL_CROWD_MAX
  if (crowd === 'synthesize' && ceiling < 2) return { refuse: `need.crowd synthesize needs at least 2 seats, and the crowdMax in your scheme (set in onebrowser) is ${ceiling}: raise it there, or send crowd off` }

  // time
  let time: GeneralMark['time']
  if (given(n.time)) {
    const t = obj(n.time)
    if (!t) return { refuse: 'need.time is { precisionS?: <seconds above 0>, frameExact?: "required" | "preferred" }' }
    const badT = Object.keys(t).filter((k) => k !== 'precisionS' && k !== 'frameExact')
    if (badT.length) return { refuse: `need.time takes precisionS and frameExact; not ${badT.slice(0, 5).join(', ')}` }
    if (given(t.precisionS) && !(typeof t.precisionS === 'number' && Number.isFinite(t.precisionS) && t.precisionS > 0)) return { refuse: 'need.time.precisionS is a number of seconds above 0' }
    if (given(t.frameExact) && t.frameExact !== 'required' && t.frameExact !== 'preferred') return { refuse: 'need.time.frameExact is "required" or "preferred"' }
    time = { ...(given(t.precisionS) ? { precisionS: t.precisionS as number } : {}), ...(given(t.frameExact) ? { frameExact: t.frameExact as 'required' | 'preferred' } : {}) }
    if (kind !== 'video') notes.push(`need.time is read for a video ask only; it was not used for a ${kind === 'text' ? 'text' : kind} ask`)
  }
  if (level !== undefined && kind !== 'text') notes.push(`need.level is read for a text ask (which model); a ${kind} ask goes to its fixed seats and was not changed by it`)

  // spend
  let allowPaid = false
  let capUsd: number | undefined
  let measure = false
  let paidOnly = false
  if (given(a.spend)) {
    const s = obj(a.spend)
    if (!s) return { refuse: SPEND_LINE }
    const badS = Object.keys(s).filter((k) => !(SPEND_KEYS as readonly string[]).includes(k))
    if (badS.length) return { refuse: `spend takes ${SPEND_KEYS.join(', ')}; not ${badS.slice(0, 5).join(', ')}` }
    if (given(s.allowPaid) && typeof s.allowPaid !== 'boolean') return { refuse: SPEND_LINE }
    if (given(s.measure) && typeof s.measure !== 'boolean') return { refuse: 'spend.measure is true or false' }
    if (given(s.paidOnly) && typeof s.paidOnly !== 'boolean') return { refuse: 'spend.paidOnly is true or false' }
    if (given(s.capUsd) && !(typeof s.capUsd === 'number' && Number.isFinite(s.capUsd) && s.capUsd > 0)) return { refuse: 'spend.capUsd is a number of dollars above 0' }
    allowPaid = s.allowPaid === true
    measure = s.measure === true
    paidOnly = s.paidOnly === true
    if (given(s.capUsd)) capUsd = s.capUsd as number
  }
  if (paidOnly) {
    if (kind === 'text') return { refuse: 'spend.paidOnly is not served for a text ask: no paid tier serves text yet (it runs on your subscriptions); a video or audio ask has one' }
    if (!allowPaid) return { refuse: 'spend.paidOnly true needs spend.allowPaid: true and spend.capUsd: the paid tier is the only thing it uses, so it must be allowed, and capped' }
    if (capUsd === undefined && !measure) return { refuse: 'spend.paidOnly true needs spend.capUsd: the most you accept paying for this ask, in dollars. To see the price first, send spend.measure: true' }
  }
  if (capUsd !== undefined && !allowPaid) return { refuse: 'spend.capUsd goes with spend.allowPaid: true (without it nothing is paid: your subscriptions only)' }
  if (allowPaid && capUsd === undefined && !measure) return { refuse: `spend.allowPaid true needs spend.capUsd: the most you accept paying for this ask, in dollars. To see the price first, send spend.measure: true` }
  if (allowPaid && kind === 'text') notes.push('no paid tier serves a text ask yet: it runs on your subscriptions only (spend.allowPaid changed nothing)')

  if (scheme) notes.push(...scheme.notes.map((x) => `scheme: ${x}`))
  const mark: GeneralMark = { ...(level !== undefined ? { level } : {}), in: inn, out, crowd, ...(time ? { time } : {}), allowPaid, ...(paidOnly ? { paidOnly: true as const } : {}) }
  const copy = (keys: readonly string[]): Record<string, unknown> => Object.fromEntries(keys.filter((k) => given(a[k])).map((k) => [k, a[k]]))

  if (kind === 'text') {
    return {
      kind,
      mark,
      measure,
      notes,
      ...(capUsd !== undefined ? { capUsd } : {}),
      ...(scheme ? { scheme } : {}),
      ...(crowd === 'synthesize' ? { crowdMax: ceiling } : {}),
      body: { prompt: a.prompt, channel: 'cli', panel: crowd === 'synthesize' ? ceiling : 1, ...(level !== undefined ? { level } : {}), ...copy(['images', 'outputSchema', 'requestId', 'wait', 'first', 'urgency', 'privacy']), ...(a.tools !== undefined ? { tools: a.tools } : {}), ...(a.keep !== undefined ? { keep: a.keep } : {}) },
    }
  }
  // A paid step needs its cap to be read; a measure with none asks only for the price, so the largest an ask may carry stands in (the walk reads it, nothing runs).
  const cap = allowPaid ? (capUsd ?? VIDEO_ASK_MAX_USD) : undefined
  if (kind === 'video') {
    // Subscriptions are `web` (program surfaces first, then the chat sites); the paid call follows only when allowed.
    const fileOnly = time?.frameExact === 'required' || (time?.precisionS !== undefined && time.precisionS < 1)
    return {
      kind,
      mark,
      measure,
      notes,
      ...(scheme ? { scheme } : {}),
      ...(capUsd !== undefined ? { capUsd } : {}),
      body: {
        kind: 'video',
        prompt: a.prompt,
        channel: paidOnly ? ['api'] : allowPaid ? ['web', 'api'] : ['web'],
        ...(fileOnly && !paidOnly ? { accept: ['file'] } : {}),
        ...(cap !== undefined ? { spend: { capUsd: cap } } : {}),
        ...copy(['video', 'outputSchema', 'requestId', 'wait', 'urgency', 'avoid', 'maxOutputTokens']),
      },
    }
  }
  return {
    kind,
    mark,
    measure,
    notes,
    ...(scheme ? { scheme } : {}),
    ...(capUsd !== undefined ? { capUsd } : {}),
    body: {
      kind: 'audio',
      channel: paidOnly ? ['api'] : allowPaid ? [...AUDIO_CHANNELS, 'api'] : [...AUDIO_CHANNELS],
      ...(cap !== undefined ? { spend: { capUsd: cap } } : {}),
      ...copy(['prompt', 'audio', 'requestId', 'wait', 'urgency', 'retryOf', 'why', 'maxOutputTokens']),
    },
  }
}

// ---------------------------------------------------------------- the free measure

/**
 * A frames step in the walk: the rate the sheets would run at for this window and this seat's image limit (a 16:9 video is assumed: the shape is read
 * from the file when the ask runs), and the sheets that takes. Without both ends of the window only the rate asked is known.
 */
function framesStep(time: GeneralMark['time'] | undefined, video: { startS?: number; endS?: number }, count: number): Pick<WalkStep, 'fps' | 'sheets' | 'meetsTime'> {
  const asked = framesFpsOf(time)
  let fps = asked
  let sheets: number | undefined
  if (video.startS !== undefined && video.endS !== undefined && video.endS > video.startS) {
    const p = sheetPlan({ seconds: video.endS - video.startS, aspect: 9 / 16, maxSheets: count, fps: asked })
    fps = p.fps
    sheets = p.sheets
  }
  const meet = meetsTimeOf(time, { tier: 'sub', way: 'frames', fps })
  return { fps: Number(fps.toFixed(3)), ...(sheets !== undefined ? { sheets } : {}), ...(meet !== undefined ? { meetsTime: meet } : {}) }
}

/** What the walk reads: the bridge's catalogs and heartbeat (read, never written), and the price of a paid step (the old measure, which counts tokens and calls no model). */
export interface GeneralWorld {
  catalogs(uid: string): Promise<SiteCatalog[]>
  heartbeat(uid: string): Promise<Record<string, unknown> | undefined>
  /** The paid step's price as the old measure gives it (`budgetUsd`, `estimatedCostUsd`, `model`), or why it cannot be counted. */
  /** Our own count of what was spent through a paid entry (paidkey.ts readOwnSpend), read only for a period it has a cap for; absent: the profile's figures alone. */
  own?(uid: string, e: PaygEntry): Promise<OwnSpend | undefined>
  paid(kind: 'video' | 'audio'): Promise<{ ok: true; budgetUsd: number; estimatedCostUsd?: number; model?: string } | { ok: false; why: string; model?: string }>
}

/** One step of the walk: where the ask would go, and how. */
export interface WalkStep {
  step: number
  tier: 'sub' | 'paid'
  plan?: string
  surface: string
  name?: string
  channel: 'cli' | 'web' | 'api'
  way: 'text' | 'file' | 'frames'
  /** The frames per second a frames step would send; null where fps does not apply. */
  fps: number | null
  /** A frames step: the contact sheets the window would need at the rate planned (only when the ask names both ends of its window). */
  sheets?: number
  /** When `need.time` was asked: whether this step's way and rate can promise it. */
  meetsTime?: boolean
  /** A paid step: the account of the operator's scheme that would pay. */
  account?: string
  /** A paid step the scheme or an entry's cap would refuse: `why` says which. */
  blocked?: boolean
  /** A paid step: what the cap and the month are checked against (null when it could not be counted: `why` says why). */
  budgetUsd?: number | null
  estimatedCostUsd?: number
  model?: string
  why?: string
}

const planOfSite = (cats: readonly SiteCatalog[], site: string): string | undefined => {
  const c = cats.find((x) => x.site === site)
  return c ? providerOf(c)?.sub : undefined
}

export async function generalMeasure(w: GeneralWorld, uid: string, g: GeneralAsk, parsed: { text?: FrontAsk; video?: VideoAsk; audio?: AudioAsk }): Promise<Record<string, unknown>> {
  const [cats, hb] = await Promise.all([w.catalogs(uid), w.heartbeat(uid)])
  const steps: Omit<WalkStep, 'step'>[] = []
  const notes = [...g.notes]
  let crowd: { seats: number } | undefined
  if (g.kind === 'text') {
    const ask = parsed.text!
    const order = planOrder(ask.first, (g.scheme?.plans as Sub[] | undefined) ?? DEFAULT_SUBS)
    const found = channelPlans('cli', cats, hb, { programs: PROGRAM_SEATS, held: HELD_SURFACES, order })
    for (const p of found.plans) for (const s of p.surfaces) steps.push({ tier: 'sub', plan: p.sub, surface: s.site, name: s.name, channel: 'cli', way: 'text', fps: null })
    if (g.mark.crowd === 'synthesize') {
      const seats = Math.min(g.crowdMax ?? GENERAL_CROWD_MAX, found.plans.length)
      crowd = { seats }
      if (seats < 2) notes.push(`crowd synthesize needs at least 2 plans that can take a seat; ${found.plans.length} can now, so this ask would be refused`)
    }
    if (!found.plans.length) notes.push('no plan on the command-line channel can take a seat now')
  } else if (g.kind === 'video') {
    const ask = parsed.video!
    const avoid = new Set<string>(ask.avoid ?? [])
    const accept = ask.accept ?? []
    const out = (site: string) => (planOfSite(cats, site) && avoid.has(planOfSite(cats, site)!) ? false : inScheme(g, cats, site))
    if (!g.mark.paidOnly && accept.includes('file')) for (const s of videoSeats(cats).filter((x) => out(x.site))) steps.push({ tier: 'sub', ...(planOfSite(cats, s.site) ? { plan: planOfSite(cats, s.site) } : {}), surface: s.site, name: s.name, channel: s.program ? 'cli' : 'web', way: 'file', fps: null })
    if (!g.mark.paidOnly && accept.includes('frames')) {
      const seats = imageSeats(cats).filter((x) => out(x.site))
      for (const ch of ['cli', 'web'] as const) for (const s of seats.filter((x) => x.channel === ch)) steps.push({ tier: 'sub', ...(s.sub ? { plan: s.sub } : {}), surface: s.site, name: s.name, channel: ch, way: 'frames', ...framesStep(g.mark.time, ask.video, s.count) })
    }
    if (ask.channels.includes('api')) steps.push(await schemePaid(w, uid, g, await paidStep(w, 'video', ask.model, paidFpsOf({ video: ask.video, general: g.mark }) ?? (ask.video.processing === 'static' ? 1 : null), g.mark.time)))
  } else {
    const ask = parsed.audio!
    for (const s of audioSeats(cats).filter((x) => ask.channels.includes(x.channel) && inScheme(g, cats, x.site))) steps.push({ tier: 'sub', ...(planOfSite(cats, s.site) ? { plan: planOfSite(cats, s.site) } : {}), surface: s.site, name: s.name, channel: s.channel, way: 'file', fps: null })
    if (ask.paid) steps.push(await schemePaid(w, uid, g, await paidStep(w, 'audio', ask.model, null)))
  }
  const walk: WalkStep[] = steps.map((s, i) => ({ step: i + 1, ...s }))
  if (!walk.length) notes.push('no seat on your bridge takes this ask now: nothing would be tried')
  const sites = [...new Set(walk.filter((s) => s.tier === 'sub').map((s) => s.surface))]
  return {
    measure: true,
    kind: g.kind,
    need: g.mark,
    walk,
    concurrency: {
      limits: queueLimitsOf(hb),
      surfaces: sites.map((site) => {
        const cat = cats.find((c) => c.site === site)
        return { surface: site, channel: isProgram(cat) ? 'cli' : 'web', parallel: parallelOf(cat) }
      }),
    },
    ...(crowd ? { crowd } : {}),
    scheme: { source: g.scheme?.source ?? 'built-in', ...(g.scheme?.setAt ? { setAt: g.scheme.setAt } : {}), ...(g.scheme?.crowdMax !== undefined ? { crowdMax: g.scheme.crowdMax } : {}) },
    costUsd: 0,
    ...(notes.length ? { notes } : {}),
  }
}

export function applyScheme(g: GeneralAsk, ask: unknown): void {
  applyPlans(g.kind, g.scheme?.plans as Sub[] | undefined, ask)
}

export function applyPlans(kind: GeneralAsk['kind'], plans: readonly Sub[] | undefined, ask: unknown): void {
  if (!plans) return
  if (kind === 'text') (ask as FrontAsk).plans = plans
  else if (kind === 'audio') (ask as AudioAsk).plans = plans
  else {
    const v = ask as VideoAsk
    const out = SUBS.filter((x) => !plans.includes(x))
    if (out.length) v.avoid = [...new Set([...(v.avoid ?? []), ...out])]
  }
}

/** §15.22 slice 3: a seat is in when the scheme lists its plan (no scheme, or none that lists plans: every plan, as before). */
const inScheme = (g: GeneralAsk, cats: readonly SiteCatalog[], site: string): boolean => {
  const plans = g.scheme?.plans
  const p = planOfSite(cats, site)
  return !plans || (!!p && plans.includes(p))
}

/**
 * §15.22 slice 3: the paid step as the scheme would run it. The scheme naming no paid tier: as it was (today's fixed account). Naming some: only they pay, in
 * the operator's order, so a step with none that can pay Google, or whose caps (per day, per month, beside our own) the budget would pass, is blocked in words.
 */
async function schemePaid(w: GeneralWorld, uid: string, g: GeneralAsk, step: Omit<WalkStep, 'step'>): Promise<Omit<WalkStep, 'step'>> {
  const s = g.scheme
  if (!s?.paidNamed) return step
  const entries = s.paid.filter((e) => e.provider === 'google')
  if (!entries.length) return { ...step, blocked: true, budgetUsd: null, why: `no paid tier in your scheme can pay for Google${s.notes.length ? ` (${s.notes.join('; ')})` : ''}` }
  const budget = typeof step.budgetUsd === 'number' ? step.budgetUsd : undefined
  const refused = new Map<string, string>()
  let ok: PaygEntry | undefined
  for (const e of entries) {
    const why = capRefusal(e, budget, await w.own?.(uid, e))
    if (!why) {
      ok = e
      break
    }
    refused.set(e.id, why)
  }
  if (!ok) return { ...step, blocked: true, why: refused.get(entries[0]!.id)! }
  return { ...step, account: ok.label ?? ok.id }
}

async function paidStep(w: GeneralWorld, kind: 'video' | 'audio', model: string | undefined, fps: number | null, time?: GeneralMark['time']): Promise<Omit<WalkStep, 'step'>> {
  const meet = meetsTimeOf(time, { tier: 'paid', way: 'file', fps })
  const base = { tier: 'paid' as const, plan: 'google', surface: 'api', channel: 'api' as const, way: 'file' as const, fps, ...(meet !== undefined ? { meetsTime: meet } : {}) }
  try {
    const p = await w.paid(kind)
    if (p.ok) return { ...base, ...(p.model ?? model ? { model: p.model ?? model } : {}), budgetUsd: p.budgetUsd, ...(p.estimatedCostUsd !== undefined ? { estimatedCostUsd: p.estimatedCostUsd } : {}) }
    return { ...base, ...(p.model ?? model ? { model: p.model ?? model } : {}), budgetUsd: null, why: p.why }
  } catch (e) {
    return { ...base, ...(model ? { model } : {}), budgetUsd: null, why: String((e as Error)?.message ?? e).slice(0, 300) }
  }
}

// ---------------------------------------------------------------- the answer

/** A refusal that is the model's judgment of the content (not our own check, not an error at a seat). */
export const contentRefusalOf = (v: Record<string, unknown>): boolean => {
  const r = obj(v.refusal)
  if (r && r.kind !== 'seat_error' && r.detail !== 'the answer had no text') return true
  return v.reason === 'refused'
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

/** The old fields that the general shape replaces (their words live in `answeredBy`, `status`, `costUsd`), left out of the rest. */
const REPLACED = ['paidFps', 'answeredBy', 'usage', 'seat', 'model', 'channel', 'channels', 'saw', 'way', 'fps', 'fellOver', 'fingerprint', 'status', 'reason', 'costUsd', 'overCap', 'need', 'payment', 'ratio'] as const

/**
 * The status and reason a finished job ends with, in the one vocabulary: `refused` is a content refusal and nothing else;
 * every other end without an answer is `failed` with a code (our own checks' codes pass through: over_cap, month_cap, bad_file, …).
 */
export function endOf(v: Record<string, unknown>): { status: 'done' | 'refused' | 'failed'; reason?: string } {
  if (v.status === 'done') return { status: 'done' }
  if (contentRefusalOf(v)) return { status: 'refused', reason: 'content' }
  const reason = typeof v.reason === 'string' && v.reason ? v.reason : undefined
  if (reason && reason !== 'refused') return { status: 'failed', reason }
  const passed = Array.isArray(v.passedOver) ? v.passedOver.length : 0
  return { status: 'failed', reason: passed || (Array.isArray(v.errors) && v.errors.length) ? 'order_exhausted' : 'error' }
}

/** The one `answeredBy` for a finished answer: who, where, how, at what cost. */
export interface AnsweredBy {
  tier: 'sub' | 'paid'
  plan?: string
  surface?: string
  channel: 'cli' | 'web' | 'api'
  model?: string
  way: 'text' | 'file' | 'frames' | null
  fps: number | null
  costUsd: number
  usage: Record<string, unknown> | null
  costComplete: boolean
}

const planName = (sub: unknown): string | undefined => (typeof sub === 'string' && sub ? sub : undefined)

/** Our own checks end an ask before any call is made: whatever they say, a paid leg that ended on one cost nothing, exactly. */
const BEFORE_THE_CALL: ReadonlySet<string> = new Set(['over_cap', 'month_cap', 'unknown_price', 'no_key', 'key_unusable', 'bad_file', 'bad_mime', 'link_unreadable', 'unknown_length', 'part_too_long', 'file_refused', 'expired_link', 'not_on'])

/**
 * The totals every answer carries, finished or not (a paid step that ran is reported on every outcome). `costComplete` is false when the cost is only a
 * best reading: a paid call that ended with no usage reported (a deadline after the call began, a call cancelled mid-way: Google reports no usage while it runs).
 */
function totals(v: Record<string, unknown>, paid: boolean, end: ReturnType<typeof endOf> | undefined): { costUsd: number; costComplete: boolean; overCap: boolean } {
  const cost = num(v.costUsd) ?? 0
  const stopped = end?.reason === 'over_cap_stopped' || v.reason === 'over_cap_stopped'
  const reported = cost > 0
  const unknown = paid && !reported && (end ? end.status === 'done' || !BEFORE_THE_CALL.has(end.reason ?? '') : false)
  return { costUsd: cost, costComplete: !(stopped || unknown), overCap: v.overCap === true || stopped }
}

function rest(v: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(v).filter(([k]) => !(REPLACED as readonly string[]).includes(k)))
}

/**
 * §15.22 `meetsTime`: whether the way and rate that answered can promise the timing `need.time` asked, so the client can label a window it cannot trust.
 * Absent when no `time` was asked. The file way, watched by the seat itself, is true. A tight time (1 s or less, or frameExact) needs the frames way at
 * FRAMES_FPS_TIGHT or more and the paid call at PAID_FPS_TIGHT or more; a looser precision needs a frame at least every `precisionS` seconds.
 */
export function meetsTimeOf(time: { precisionS?: number; frameExact?: string } | undefined, by: { way: string | null; fps: number | null; tier: string }): boolean | undefined {
  if (!time || (time.precisionS === undefined && time.frameExact === undefined)) return undefined
  if (by.tier === 'sub' && by.way === 'file') return true
  const tight = timeTight(time as never)
  const fps = by.fps ?? 1
  if (tight) return fps >= (by.tier === 'paid' ? PAID_FPS_TIGHT : FRAMES_FPS_TIGHT)
  return fps * (time.precisionS ?? 1) >= 1
}
const meets = (time: Record<string, unknown> | undefined, by: AnsweredBy): { meetsTime?: boolean } => {
  const m = meetsTimeOf(time as never, by)
  return m === undefined ? {} : { meetsTime: m }
}

/** A video job's view (videoView) in the general shape. */
export function videoGeneral(v: Record<string, unknown>): Record<string, unknown> {
  const finished = v.finished === true
  const end = finished ? endOf(v) : undefined
  const paid = v.channel === 'api' || (typeof v.costUsd === 'number' && v.costUsd > 0)
  const t = totals(v, paid, end)
  const seat = obj(v.seat)
  const old = v.answeredBy
  const channel: AnsweredBy['channel'] = old === 'api' ? 'api' : old === 'cli' || obj(seat)?.surface === 'program' ? 'cli' : 'web'
  const by: AnsweredBy | undefined =
    v.status === 'done'
      ? {
          tier: channel === 'api' ? 'paid' : 'sub',
          plan: channel === 'api' ? 'google' : planName(seat?.sub),
          surface: channel === 'api' ? 'api' : typeof seat?.site === 'string' ? seat.site : undefined,
          channel,
          ...(typeof v.model === 'string' && v.model ? { model: v.model } : {}),
          way: channel === 'api' ? 'file' : v.saw === 'frames' ? 'frames' : 'file',
          // The rate actually sent: the frames way's (after any lowering), the paid call's (video.fps, else the tight rate, else Google's own 1), null for a file a seat watches itself.
          fps: channel === 'api' ? (num(v.paidFps) ?? null) : v.saw === 'frames' ? (num(v.fps) ?? null) : null,
          costUsd: t.costUsd,
          usage: obj(v.usage) ?? null,
          costComplete: t.costComplete,
        }
      : undefined
  return {
    ...rest(v),
    ...(end ? { status: end.status, ...(end.reason ? { reason: end.reason } : {}) } : { status: v.status }),
    ...(by ? { answeredBy: clean(by) } : {}),
    ...(by ? meets(obj(obj(v.need)?.time), by) : {}),
    ...t,
  }
}

/** An audio job's view (audioView) in the general shape. */
export function audioGeneral(v: Record<string, unknown>): Record<string, unknown> {
  const finished = v.finished === true
  const end = finished ? endOf(v) : undefined
  const old = obj(v.answeredBy)
  const paid = v.channel === 'api' || old?.channel === 'api' || (typeof v.costUsd === 'number' && v.costUsd > 0)
  const t = totals(v, paid, end)
  const seat = obj(v.seat)
  const channel: AnsweredBy['channel'] = old?.channel === 'api' ? 'api' : v.answeredBy === 'cli' || seat?.surface === 'program' ? 'cli' : 'web'
  const by: AnsweredBy | undefined =
    v.status === 'done'
      ? {
          tier: channel === 'api' ? 'paid' : 'sub',
          plan: channel === 'api' ? 'google' : planName(seat?.sub),
          surface: channel === 'api' ? 'api' : typeof seat?.site === 'string' ? seat.site : undefined,
          channel,
          ...(typeof v.model === 'string' && v.model ? { model: v.model } : typeof old?.model === 'string' ? { model: old.model } : typeof seat?.model === 'string' ? { model: seat.model } : {}),
          way: 'file',
          fps: null,
          costUsd: t.costUsd,
          usage: obj(v.usage) ?? null,
          costComplete: t.costComplete,
        }
      : undefined
  return {
    ...rest(v),
    ...(end ? { status: end.status, ...(end.reason ? { reason: end.reason } : {}) } : { status: v.status }),
    ...(by ? { answeredBy: clean(by) } : {}),
    ...t,
  }
}

/** A text run's simple view (simpleView) in the general shape. One seat: that seat's `answeredBy`; a crowd: the seat that wrote, and every seat's own under `crowd.members`. */
export function textGeneral(v: Record<string, unknown>): Record<string, unknown> {
  const finished = v.finished === true
  const seats = (Array.isArray(v.seats) ? v.seats : []) as Array<Record<string, unknown>>
  const panel = num(v.panel) ?? seats.length
  const answered = typeof v.answer === 'string' && v.answer !== ''
  const errors = Array.isArray(v.errors) ? v.errors : []
  const status: 'running' | 'done' | 'failed' = !finished ? 'running' : answered ? 'done' : 'failed'
  const reason = status === 'failed' ? (errors.length || seats.length ? 'order_exhausted' : 'error') : undefined
  const byOf = (s: Record<string, unknown>, usage: Record<string, unknown> | null): AnsweredBy =>
    clean({
      tier: 'sub' as const,
      plan: planName(s.sub),
      surface: typeof s.site === 'string' ? s.site : undefined,
      channel: (s.surface === 'program' ? 'cli' : 'web') as AnsweredBy['channel'],
      ...(typeof s.model === 'string' ? { model: s.model } : {}),
      way: 'text' as const,
      fps: null,
      costUsd: 0,
      usage,
      costComplete: true,
    })
  const writer = seats.find((s) => s.seat === v.writer) ?? seats[0]
  const by = status === 'done' && writer ? byOf(writer, panel === 1 ? (obj(writer.usage) ?? null) : null) : undefined
  const { answer: _a, from: _f, writer: _w, seats: _s, usage: _u, fallbacks: _fb, panel: _p, channel: _c, level: _l, status: _st, errors: _e, reason: _r, ...others } = v
  return {
    ...others,
    kind: 'text',
    status,
    finished,
    ...(reason ? { reason } : {}),
    ...(status === 'done' ? { answer: v.answer } : {}),
    ...(by ? { answeredBy: by } : {}),
    ...(errors.length ? { errors } : {}),
    costUsd: 0,
    costComplete: true,
    overCap: false,
    crowd: { seats: panel, ...(panel > 1 ? { members: seats.map((s) => ({ seat: s.seat, answeredBy: byOf(s, null) })) } : {}) },
    ...(panel > 1 ? { ...(Array.isArray(v.usage) ? { usage: v.usage } : {}), ...(v.writer ? { writer: v.writer } : {}), ...(typeof v.from === 'string' ? { from: v.from } : {}) } : {}),
    ...(Array.isArray(v.fallbacks) && v.fallbacks.length ? { fallbacks: v.fallbacks } : {}),
  }
}

/** An object without its undefined values (Firestore and JSON both prefer it). */
function clean<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, x]) => x !== undefined)) as T
}

