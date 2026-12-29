import { DEFAULT_SUBS, nextCandidate } from './subfallback.js'
import { providerOf, type Sub } from './subseats.js'
import { DRIVER, PROGRAM_KIND, SURFACE_ALLOWANCE, SURFACE_DRIVER, driverLine, surfaceName, surfaceOf, type HeartbeatSeat, type SiteCatalog } from './bridgeseats.js'
import { HARNESS_DEFAULT } from './harnessdefault.js'
import { keptReport } from './keptreport.js'
import { FRONT_FIELDS, KEEP_NOTE, frontFieldsOf, schemaCheck, type FrontFields } from './frontdoor.js'
import { imagesOf, type ImageRef } from './askimages.js'
import type { GeneralMark } from './generalask.js'

export const CHANNELS = ['cli', 'web'] as const
export type Channel = (typeof CHANNELS)[number]
export const DEFAULT_CHANNEL: Channel = 'cli'
export const DEFAULT_PANEL = 1
/** Which §15.16 surface a channel is: never crossed, at the start or in fallback. */
export const SURFACE_OF: Readonly<Record<Channel, 'program' | 'web'>> = { cli: 'program', web: 'web' }

export interface SimpleAsk {
  prompt: string
  panel: number
  /** 1 to 5; absent: each harness's own default. */
  level?: number
  channel: Channel
  /** §15.30 the caller wrote `channel: "cli"` itself: programs only, never the Gemini app in Antigravity's place. */
  cliNamed?: true
}

type Refuse = { refuse: string }

export const PANEL_LINE = 'panel is a whole number of seats, 1 or more (default 1)'
export const LEVEL_LINE = "level is a whole number from 1 to 5; leave it out for each harness's own default"
export const CHANNEL_LINE = 'channel is cli (the command-line programs on your bridge; the default) or web (the chat sites)'

/** The three inputs read, each with its default; a refusal names what is wrong. Unknown keys are refused by name (`takes`: what the caller may send). */
export function simpleAskOf(raw: unknown, takes: readonly string[], where: string): SimpleAsk | Refuse {
  const a = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const extra = Object.keys(a).filter((k) => !takes.includes(k))
  if (extra.length) return { refuse: `${where} takes ${takes.join(', ')}; not ${extra.join(', ')}` }
  if (typeof a.prompt !== 'string' || !a.prompt.trim()) return { refuse: 'prompt is required: the question or task, as text' }
  const given = (v: unknown) => v !== undefined && v !== null
  if (given(a.panel) && !(typeof a.panel === 'number' && Number.isInteger(a.panel) && a.panel >= 1)) return { refuse: PANEL_LINE }
  if (given(a.level) && !(typeof a.level === 'number' && Number.isInteger(a.level) && a.level >= 1 && a.level <= 5)) return { refuse: LEVEL_LINE }
  if (given(a.channel) && !(CHANNELS as readonly unknown[]).includes(a.channel)) return { refuse: CHANNEL_LINE }
  return {
    prompt: a.prompt,
    panel: given(a.panel) ? (a.panel as number) : DEFAULT_PANEL,
    ...(given(a.level) ? { level: a.level as number } : {}),
    channel: given(a.channel) ? (a.channel as Channel) : DEFAULT_CHANNEL,
    ...(a.channel === 'cli' ? { cliNamed: true as const } : {}),
  }
}

/** §15.19 a simple ask with the front door's fields (each optional; none while FRONT_DOOR is off). */
export type FrontAsk = SimpleAsk & FrontFields & {
  images?: ImageRef[]
  /** §15.28 A `tools: "none"` (ASK_NO_TOOLS): every request of the ask carries no tools at all. */
  tools?: 'none'
  /** §15.28 B `keep: false` (ASK_KEEP): bloomwinnow deletes its own storage of the run after it. Absent: kept as usual. */
  keep?: false
  /** §15.22 `need.crowd: "synthesize"`: the panel is as many of the plans as can take a seat, up to this (at least 2, or refused in words); `panel` is then this ceiling. */
  crowdMax?: number
  plans?: readonly Sub[]
  /** §15.22 the ask was made with `need`: kept on the turn so a read answers in the general shape. Set by the general ask after the ask is read. */
  general?: GeneralMark
}

/**
 * §15.19 the simple ask's inputs and, while the front door is on (`on`: FRONT_DOOR), its fields; while
 * off they are unknown fields, refused by name as §15.18 refuses any. `payments`: PAYMENTS_PROFILE.
 */
export function frontAskOf(raw: unknown, takes: readonly string[], where: string, o: { on: boolean; payments: boolean; images?: boolean; noTools?: boolean; keep?: boolean }): FrontAsk | Refuse {
  if (!o.on) return simpleAskOf(raw, takes, where)
  const a = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  // §15.19 D `images` is one more front-door field only while ASK_IMAGES is on.
  const fields: readonly string[] = [...FRONT_FIELDS, ...(o.images ? ['images'] : []), ...(o.noTools ? ['tools'] : []), ...(o.keep ? ['keep'] : [])]
  const all = [...takes, ...fields]
  const base: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(a)) if (!fields.includes(k)) base[k] = v
  const extra = Object.keys(a).filter((k) => !all.includes(k))
  if (extra.length) return { refuse: `${where} takes ${all.join(', ')}; not ${extra.join(', ')}` }
  const s = simpleAskOf(base, takes, where)
  if ('refuse' in s) return s
  const f = frontFieldsOf(a, { payments: o.payments })
  if ('refuse' in f) return f
  // §15.28 A `tools: "none"`: the one value taken; never with images (a program opens a still with its own read tool), never on the web channel.
  let tools: { tools?: 'none' } = {}
  // Present is present: a null (a caller's empty variable) is refused here, never read as absent, which would run the ask with tools.
  if (a.tools !== undefined) {
    if (a.tools !== 'none') return { refuse: 'tools is "none" (the only value taken): the ask runs with no tools at all; leave it out for the program\'s own tools' }
    if (a.images !== undefined && a.images !== null) return { refuse: 'tools "none" is not taken with images: a program opens a still with its own read tool' }
    if (s.channel !== 'cli') return { refuse: 'tools "none" is for the cli channel (the owner\'s programs); a web site cannot be asked to run with no tools' }
    tools = { tools: 'none' }
  }
  // §15.28 B `keep: false`: false is the only value that changes anything; true is the default and means nothing; present is present (null refused). Text asks only: never with images.
  let keep: { keep?: false } = {}
  if (a.keep !== undefined) {
    if (a.keep !== false && a.keep !== true) return { refuse: 'keep is false (bloomwinnow deletes its own storage of the run an hour after it finishes) or true (the default); leave it out to keep the run as usual' }
    if (a.keep === false) {
      if (a.images !== undefined && a.images !== null) return { refuse: 'keep false is for text asks; it is not taken with images' }
      keep = { keep: false }
    }
  }
  if (!o.images || a.images === undefined || a.images === null) return { ...s, ...f, ...tools, ...keep }
  const im = imagesOf(a.images)
  if ('refuse' in im) return im
  // A held batch ask would keep the caller's signed links in a document for hours, and they would have lapsed by its start.
  if (f.urgency === 'batch') return { refuse: 'images are not taken with urgency batch: a held ask would keep signed links that may lapse before it starts; send it interactive' }
  return { ...s, ...f, images: im.images }
}

export interface Waiting {
  kind: 'allowance' | 'down'
  until?: string
}
const isoOk = (v: unknown): string | undefined => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : undefined)
const allowance = (until: unknown): Waiting => ({ kind: 'allowance', ...(isoOk(until) ? { until: isoOk(until) } : {}) })
const DOWN: Waiting = { kind: 'down' }

/**
 * §15.18 why the heartbeat refused a surface, when that is only for a while (bridgeProblem's checks,
 * in its order): a program's own block (`driver.ok === false`: down; `allowance.out` not yet reset:
 * allowance); a web site's Chrome driver (`why: 'allowance'`: allowance, else down); the heartbeat's
 * line for the site not drivable (signed out, or the site changed): down. Anything else (the bridge
 * not taking requests, a site it does not serve): undefined. Called only on a surface the heartbeat
 * refused.
 */
export function waitingOf(hb: Record<string, unknown> | undefined, cat: Pick<SiteCatalog, 'site' | 'kind' | 'drivable'>, now = Date.now(), o: { front?: boolean } = {}): Waiting | undefined {
  if (cat.drivable === false) return DOWN
  if (cat.kind === PROGRAM_KIND) {
    const s = surfaceOf(hb, cat.site)
    if (s) {
      const d = s[SURFACE_DRIVER] as { ok?: unknown; why?: unknown; until?: unknown } | undefined
      // §15.19 (§12.1) under the front door a driver that says `why: "allowance"` waits on the plan's reset, not on a fix.
      if (d && typeof d === 'object' && d.ok === false) return o.front && d.why === 'allowance' ? allowance(d.until) : DOWN
      const a = s[SURFACE_ALLOWANCE] as { out?: unknown; until?: unknown } | undefined
      const reset = typeof a?.until === 'string' && Date.parse(a.until) <= now
      return a && typeof a === 'object' && a.out === true && !reset ? allowance(a.until) : undefined
    }
  } else {
    const d = hb?.[DRIVER] as { ok?: unknown; why?: unknown; until?: unknown } | undefined
    if (driverLine(d)) return d!.why === 'allowance' ? allowance(d!.until) : DOWN
    if (hb?.taking === false) return undefined
  }
  const line = ((Array.isArray(hb?.seats) ? hb!.seats : []) as HeartbeatSeat[]).find((x) => x?.site === cat.site)
  return line && line.drivable !== true ? DOWN : undefined
}

export interface Plan {
  sub: Sub
  /** Its surfaces on the channel that can take a seat now, each by id and name. */
  surfaces: Array<{ site: string; name: string }>
}

export function channelPlans(
  channel: Channel,
  catalogs: SiteCatalog[],
  hb: Record<string, unknown> | undefined,
  o: { programs: boolean; held: ReadonlySet<string>; order?: readonly Sub[] },
): { plans: Plan[]; out: NotCounted[] } {
  const plans: Plan[] = []
  const out: NotCounted[] = []
  const seats = (Array.isArray(hb?.seats) ? hb!.seats : []) as HeartbeatSeat[]
  const chrome = driverLine(hb?.[DRIVER])
  for (const sub of o.order ?? DEFAULT_SUBS) {
    const mine = catalogs
      .filter((c) => providerOf(c)?.sub === sub && (c.kind === PROGRAM_KIND) === (channel === 'cli'))
      .sort((a, b) => a.site.localeCompare(b.site))
    const ok: Plan['surfaces'] = []
    for (const c of mine) {
      const name = surfaceName(c.site, c.label)
      // Why it is not counted, and (§15.18) whether that is only for a while (down, or out of allowance).
      const why = ((): [string, Waiting?] | undefined => {
        if (channel === 'cli' && !o.programs) return ['program seats are switched off']
        if (o.held.has(c.site)) return ['held by your bridge until its next fix']
        if (c.drivable === false) return ['your bridge cannot drive it right now', DOWN]
        if (channel === 'cli') {
          const d = surfaceOf(hb, c.site)?.[SURFACE_DRIVER] as { ok?: unknown; why?: unknown } | undefined
          return d && typeof d === 'object' && d.ok === false ? [`not available on your bridge${typeof d.why === 'string' && d.why ? `: ${d.why}` : ''}`, DOWN] : undefined
        }
        if (chrome) return [chrome.replace(/^the bridge cannot run/, 'the browser driver cannot run'), waitingOf(hb, { site: c.site })]
        const line = seats.find((x) => x?.site === c.site)
        if (!line) return ['the bridge does not serve it']
        return line.drivable === true ? undefined : ['your bridge cannot drive it right now', DOWN]
      })()
      if (why) out.push({ sub, site: c.site, name, why: why[0], ...(why[1] ? { wait: why[1] } : {}) })
      else ok.push({ site: c.site, name })
    }
    if (ok.length) plans.push({ sub, surfaces: ok })
  }
  return { plans, out }
}

/** A surface (or a plan's surfaces) not counted on a channel, and why; `wait` when only for a while (§15.18). */
export interface NotCounted {
  sub: Sub
  site: string
  name: string
  why: string
  wait?: Waiting
  /** §15.19 passed over before sending because the caller asked for spend on_sub_only and its plan is not confirmed to cost nothing: never "only for a while". */
  excluded?: true
}

/**
 * §15.18 why no seat can start now when that is only for a while: no plan was counted, every plan
 * not counted was left out only because its allowance is out or its program is down or signed out
 * (every surface of it so), and the panel would fit once they come back. `reason`: `allowance` when
 * any is out of allowance (mixed included), else `down`; `until`: the earliest reset time stated
 * among those out of allowance. Undefined otherwise (a panel simply too big, or another reason).
 */
export function waitingFor(panel: number, plans: Plan[], out: Array<Pick<NotCounted, 'sub' | 'wait'> & { excluded?: true }>): { reason: 'allowance' | 'down'; until?: string } | undefined {
  // A plan passed over for spend (excluded) never comes back with time: it does not make the others' wait a refusal, and is not one of them.
  out = out.filter((x) => !x.excluded)
  if (plans.length || !out.length) return undefined
  const subs = new Set(out.map((x) => x.sub))
  if (out.some((x) => !x.wait) || panel > subs.size) return undefined
  const waits = out.map((x) => x.wait!)
  const until = waits.flatMap((w) => (w.kind === 'allowance' && w.until ? [w.until] : [])).sort((a, b) => Date.parse(a) - Date.parse(b))[0]
  return { reason: waits.some((w) => w.kind === 'allowance') ? 'allowance' : 'down', ...(until ? { until } : {}) }
}

const planName = (p: Plan) => `${p.surfaces.map((s) => s.name).join(' or ')} (${p.sub})`

/**
 * The council a simple ask runs: `panel` seats, seat i on the i-th plan, each a §15.16 `subs` seat on
 * the channel's surface whose fallback is the plans not seated, in order; the level as each seat's
 * `priority`, or `'default'` (each harness's own). No secretary (nothing gated, as MCP `ask`). Refused,
 * naming the plans, when the panel is larger than the plans available.
 */
export function simpleCouncil(
  ask: SimpleAsk,
  plans: Plan[],
  out: Array<Omit<NotCounted, 'site'>> = [],
): { council: Record<string, unknown> } | (Refuse & { wait?: { reason: 'allowance' | 'down'; until?: string } }) {
  if (ask.panel > plans.length) {
    const notCounted = out.length ? `; not counted now: ${out.map((x) => `${x.name} (${x.sub}): ${x.why}`).join('; ')}` : ''
    if (!plans.length) {
      // §15.18 callers match "no plan on the <channel> channel": the same line for the 400 and the 503 (`wait`).
      const wait = waitingFor(ask.panel, plans, out)
      return { refuse: `you have no plan on the ${ask.channel} channel that can take a seat now${notCounted}`, ...(wait ? { wait } : {}) }
    }
    const n = plans.length
    return { refuse: `panel ${ask.panel} is more than your ${n} plan${n === 1 ? '' : 's'} on the ${ask.channel} channel now (${plans.map(planName).join(', ')}); ask for a panel of at most ${n}${notCounted}` }
  }
  const spare = plans.slice(ask.panel).map((p) => p.sub)
  const peers = plans.slice(0, ask.panel).map((p, i) => ({ id: `s${i + 1}`, subs: [p.sub, ...spare], surface: SURFACE_OF[ask.channel], priority: ask.level ?? HARNESS_DEFAULT }))
  return { council: { peers } }
}

// ---------------------------------------------------------------- the answer

type View = Record<string, unknown>
type Cand = { sub: string; site: string; surface: 'program' | 'web'; route?: string; model?: string; by?: string; instead?: string; byCode?: { why?: string } }
type SeatView = { id: string; root?: string; model?: string; asked?: { sub?: string; site?: string; surface?: string; priority?: number; harnessDefault?: true; by?: string; candidates?: Cand[]; attempts?: Array<{ site: string; outcome: string; until?: string; reason?: string }> } }
type Resp = { peerId: string; eventId?: string; model?: string; status?: string; error?: string; sub?: { sub: string; site: string; surface: 'program' | 'web'; fellBack: boolean } }
type Ev = { id?: string; seq?: number; step?: string; to?: { peerId?: string }; bridge?: { usage?: unknown } }
/** §15.18 the steps whose usage the answer lists (a panel of more than one). */
const USAGE_STEPS: ReadonlySet<string> = new Set(['respond', 'grade', 'synthesize'])
/** A program's `usage` as it reported it (§14.11, the event's `bridge.usage`), or undefined: never summed, never made up. */
const usageOf = (e: Ev | undefined): Record<string, unknown> | undefined => {
  const u = e?.bridge?.usage
  return u && typeof u === 'object' && !Array.isArray(u) ? (u as Record<string, unknown>) : undefined
}

/** One seat of a simple ask, as the answer says it: which plan and harness answered (or would), how its model was chosen, and any fallback. */
export interface AskSeat {
  seat: string
  sub?: string
  harness?: string
  site?: string
  surface?: 'program' | 'web'
  /** The model that answered: read back from the answer (`by.model`), else the one asked for; absent when neither says (a harness default on codex). */
  model?: string
  /** How the model was chosen: the harness's own default, the site's levels table, or our ranking. */
  by?: string
  /** Asked at its default on a surface that does not take one yet: why level 3 was used. */
  instead?: string
  /** §15.30 answered by the Gemini app in Antigravity's place: why. */
  why?: string
  fellBack: boolean
  status?: string
  error?: string
  /** §15.18 the program's `usage` on the answer that stands for this seat (its respond event's `bridge.usage`), as reported; absent when it gave none. */
  usage?: Record<string, unknown>
  passedOver?: Array<{ site: string; reason: string }>
}

/** §15.18 one step's usage, on a panel of more than one: the seat, the step, and the program's `usage` as reported. */
export interface AskUsage {
  seat: string
  step: 'respond' | 'grade' | 'synthesize'
  usage: Record<string, unknown>
}

export interface AskFallback {
  seat: string
  from: string
  to?: string
  outcome: string
  until?: string
}

/**
 * A run view (apiview.ts runView) as the simple ask answers it. Works on any run; the panel, channel
 * and level are read from its seats. §15.18 usage is read from the view's `events` (the ask's routes
 * read the run with them): each seat's from its answer's respond event, and, on a panel of more than
 * one, every respond, grade and synthesize event that carries one, in order. A view without events has
 * no usage.
 */
export function simpleView(view: View) {
  const peers = (((view.council as { peers?: SeatView[] } | undefined)?.peers ?? []) as SeatView[]).filter((p) => p && typeof p === 'object')
  const responses = (view.responses as Resp[] | undefined) ?? []
  const events = (Array.isArray(view.events) ? (view.events as Ev[]) : []).filter((e) => e && typeof e === 'object')
  const first = peers[0]?.asked
  const leftRaw = (view.api as { ask?: { leftOut?: unknown } } | undefined)?.ask?.leftOut
  const leftOut = (Array.isArray(leftRaw) ? leftRaw : []).flatMap((x) => (x && typeof x === 'object' && typeof (x as { site?: unknown }).site === 'string' && typeof (x as { reason?: unknown }).reason === 'string' ? [{ site: (x as { site: string }).site, reason: (x as { reason: string }).reason }] : []))
  const channel: Channel | undefined = first?.surface === 'program' ? 'cli' : first?.surface === 'web' ? 'web' : undefined
  const level: number | 'default' | undefined = first?.harnessDefault ? 'default' : first?.priority
  const seats: AskSeat[] = peers.map((p) => {
    const r = responses.find((x) => x.peerId === p.id)
    const site = r?.sub?.site ?? p.asked?.site
    const cand = p.asked?.candidates?.find((c) => c.site === site)
    const model = [r?.model, cand?.model ?? p.model].find((m) => typeof m === 'string' && m && m !== HARNESS_DEFAULT)
    const usage = r?.eventId ? usageOf(events.find((e) => e.id === r.eventId)) : undefined
    const passedOver = [...leftOut, ...(p.asked?.attempts ?? []).flatMap((a) => (a.reason ? [{ site: a.site, reason: a.reason }] : []))]
    return {
      seat: p.id,
      ...((r?.sub?.sub ?? p.asked?.sub) ? { sub: r?.sub?.sub ?? p.asked?.sub } : {}),
      ...(site ? { harness: surfaceName(site), site } : {}),
      ...((r?.sub?.surface ?? cand?.surface) ? { surface: r?.sub?.surface ?? cand?.surface } : {}),
      ...(model ? { model } : {}),
      ...((cand?.by ?? p.asked?.by) ? { by: cand?.by ?? p.asked?.by } : {}),
      ...(cand?.instead ? { instead: cand.instead } : {}),
      ...(cand?.byCode?.why ? { why: cand.byCode.why } : {}),
      fellBack: !!r?.sub?.fellBack,
      ...(r?.status ? { status: r.status } : {}),
      ...(r?.error ? { error: r.error } : {}),
      ...(usage ? { usage } : {}),
      ...(passedOver.length ? { passedOver } : {}),
    }
  })
  const fallbacks: AskFallback[] = peers.flatMap((p) => {
    const tries = p.asked?.attempts ?? []
    return tries.filter((a) => a.outcome === 'allowance' || a.outcome === 'node_lost').map((a) => ({ seat: p.id, from: a.site, ...(tries[tries.indexOf(a) + 1] ? { to: tries[tries.indexOf(a) + 1]!.site } : {}), outcome: a.outcome, ...(a.until ? { until: a.until } : {}) }))
  })
  // §15.18 a seat whose last attempt found its plan's allowance out, with no candidate after it: the
  // run carries `reason: 'allowance'` and the earliest reset stated among that seat's plans, as the 503 does.
  const spent = peers.filter((p) => {
    const last = p.asked?.attempts?.at(-1)
    return last?.outcome === 'allowance' && !nextCandidate(p as never, last.site)
  })
  const until = spent
    .flatMap((p) => (p.asked?.attempts ?? []).flatMap((a) => (a.outcome === 'allowance' && a.until && Number.isFinite(Date.parse(a.until)) ? [a.until] : [])))
    .sort((a, b) => Date.parse(a) - Date.parse(b))[0]
  // §15.18 usage: for a panel of one, that seat's; for more, each step's that carries one.
  const steps: AskUsage[] = [...events]
    .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
    .flatMap((e) => {
      const u = usageOf(e)
      return u && e.step && USAGE_STEPS.has(e.step) && e.to?.peerId ? [{ seat: e.to.peerId, step: e.step as AskUsage['step'], usage: u }] : []
    })
  const usage = peers.length === 1 ? seats[0]?.usage : steps.length ? steps : undefined
  const out = view.output as { from?: string; text?: string; peerId?: string } | null | undefined
  const errors = [...(typeof view.error === 'string' && view.error ? [view.error] : []), ...responses.filter((r) => r.error).map((r) => `${r.peerId}: ${r.error}`)]
  const id = String(view.id ?? `${view.cid}/${view.tid}`)
  // §15.19 an ask that named an outputSchema (kept on the turn's `api.ask`): the answer checked against it, once finished.
  const schema = (view.api as { ask?: { outputSchema?: unknown } } | undefined)?.ask?.outputSchema
  // §15.28 A the ask ran with no tools at all: said in the answer, read from the turn, so a caller can check it.
  const noTools = (view.api as { ask?: { tools?: unknown } } | undefined)?.ask?.tools === 'none'
  // §15.28 B the run was asked with keep: false: said in the answer, with what that covers and what it does not.
  const keepFalse = (view.api as { ask?: { keep?: unknown } } | undefined)?.ask?.keep === false
  const checked = typeof schema === 'string' && view.finished === true && out?.text ? schemaCheck(out.text, schema) : undefined
  return {
    run_id: id,
    status: String(view.status ?? ''),
    finished: view.finished === true,
    ...(out?.text ? { answer: out.text, from: out.from, writer: out.peerId } : {}),
    panel: peers.length,
    ...(channel ? { channel } : {}),
    ...(level !== undefined ? { level } : {}),
    seats,
    fallbacks,
    ...(usage ? { usage } : {}),
    ...(spent.length ? { reason: 'allowance' as const, ...(until ? { until } : {}) } : {}),
    ...(checked ?? {}),
    ...(noTools ? { tools: 'none' as const } : {}),
    ...(keepFalse ? { keep: false as const, keepNote: KEEP_NOTE, keptReport: keptReport(events) } : {}),
    errors,
  }
}

/** The seats in plain lines: "s1: Codex (openai, cli) at its own default; model gpt-6.1-sol", with any level-3 note and fallback. */
export function seatLines(v: ReturnType<typeof simpleView>): string[] {
  return v.seats.map((s) => {
    const how = s.by === 'default' ? 'at its own default' : s.by ? `by ${s.by}` : undefined
    const where = s.harness ? `${s.harness} (${[s.sub, s.surface === 'program' ? 'cli' : s.surface].filter(Boolean).join(', ')})` : 'not seated'
    const fb = v.fallbacks.filter((f) => f.seat === s.seat).map((f) => `after ${f.from}: allowance used up`)
    return [`${s.seat}: ${where}${how ? ` ${how}` : ''}`, s.model ? `model ${s.model}` : undefined, s.instead, ...fb, s.error ? `error: ${s.error}` : undefined].filter(Boolean).join('; ')
  })
}
