/**
 * The `auto@bloomwinnow` seat (run contract §17 "The best free harness seat", built dark under SITE_HARNESSES): an approved site's council names no harness and no
 * model; bloomwinnow walks (harness, model) pairs on the free route inside one runTurn, counted as one run of the site. Pure parts here: the order, how a call's end is
 * read, what counts as the start of a run. The walk itself is `Run.autoCall` (run.ts).
 *
 * Order, computed at run start from what the project already has (no hand-kept list of pairs):
 *   models  system/catalog's free, alive, tool-capable OpenRouter ":free" models with an Artificial Analysis score, best score first (the runner's own fallbacks
 *           list, runner/fallbacks.mjs, is built the same way);
 *   harness the runner's free-route harnesses (RUNNER_HARNESSES, never a key-only one) in HARNESS_PREFERENCE.
 * Pairs go by model score first, then harness preference, at most AUTO_MAX_PAIRS, at most AUTO_MODELS_PER_HARNESS models on one harness. Ranking from outcomes is a later build.
 */
import type { ModelEntry } from './catalog-types.js'
import { worth } from './pick.js'
import { RUNNER_KEY_ONLY } from './runner-wires.js'

/** The root a site's seat is sent as; the server replaces it at run start (never stored on a turn as sent). */
export const AUTO_ROOT = 'auto@bloomwinnow'
/** A run that shows no model call and no agent progress in its trace within this long is cancelled and the next pair tried. */
export const AUTO_START_MS = 40_000
export const AUTO_WAKE_MS = 75_000
/** The walk stops when less than this is left of the respond budget (a start needs about this much to be worth it). */
export const AUTO_MIN_LEFT_MS = 60_000
/** After progress, this many model calls in a row that ended with every free model failing (and none succeeding between) leave the pair for the next. */
export const AUTO_FAILING_CALLS = 2
export const AUTO_MAX_PAIRS = 4
export const AUTO_MODELS_PER_HARNESS = 2

export const HARNESS_PREFERENCE = ['codex', 'qwen-code', 'goose', 'pi', 'omp', 'zcode', 'cline', 'grok-build', 'letta-code', 'mimo-code', 'kilo', 'dsh', 'openhands', 'kimi-code', 'openclaw', 'nanobot'] as const

export interface AutoPair {
  harness: string
  model: string
}

/** What a seat's walk keeps on the stored council (`Peer.auto`): the order, where it stands, and every pair left behind with why. */
export interface AutoRecord {
  pairs: AutoPair[]
  /** The index of the pair the seat sits on now (the one that answered, once it has). */
  at: number
  tried: Array<AutoPair & { why: string; kind: AutoKind; secs: number; eid?: string }>
}

const usable = (e: ModelEntry): boolean => e.free && e.tools && e.alive !== false && !e.router && typeof e.iq === 'number' && e.id.endsWith(':free')

/** The models the order draws on: usable ones, best worth first (pick.ts: the score and how often it answered; ties by id, so the order is stable). */
export const autoModels = (models: readonly ModelEntry[]): string[] =>
  models
    .filter(usable)
    .sort((a, b) => worth(b) - worth(a) || (a.id < b.id ? -1 : 1))
    .map((m) => m.id)

/** The order of pairs for a catalog. `harnesses` defaults to HARNESS_PREFERENCE without a key-only one; empty when no model or harness is usable. */
export function autoOrder(models: readonly ModelEntry[], o: { harnesses?: readonly string[]; maxPairs?: number; perHarness?: number } = {}): AutoPair[] {
  const harnesses = (o.harnesses ?? HARNESS_PREFERENCE).filter((h) => !RUNNER_KEY_ONLY[h])
  const maxPairs = o.maxPairs ?? AUTO_MAX_PAIRS
  const perHarness = o.perHarness ?? AUTO_MODELS_PER_HARNESS
  const used = new Map<string, number>()
  const out: AutoPair[] = []
  for (const model of autoModels(models))
    for (const harness of harnesses) {
      if (out.length >= maxPairs) return out
      if ((used.get(harness) ?? 0) >= perHarness) continue
      used.set(harness, (used.get(harness) ?? 0) + 1)
      out.push({ harness, model })
    }
  return out
}

/** The runner seat a pair is: its root and the free route, as a page seat on that harness carries them. */
export const pairSeat = (p: AutoPair): { root: string; route: string; model: string } => ({ root: `${p.harness}@bloomwinnow`, route: 'openrouter.com', model: p.model })

// ---------------------------------------------------------------- a run's start, from its trace

interface Item {
  kind: string
  text: string
}

/** The runner says one status line per finished model call: `model call 3 (chat, <label>): HTTP 200 · …`. */
const CALL_OK = /^model call \d+ \([^)]*\): HTTP 2\d\d/
/** The proxy gave up on every free model, or says it is waiting to start over. */
const ALL_FAILED = /no free model left to try|\(every free fallback too\)|; gave up/

/** True once the agent has shown life: any item that is not a status line (a message, reasoning, a tool call or its output), or a finished model call. */
export const autoProgress = (items: readonly Item[]): boolean => items.some((i) => i.kind !== 'status' || CALL_OK.test(i.text))
/** True when the proxy has reported every model failing (checked only while there has been no progress). */
export const autoAllFailed = (items: readonly Item[]): boolean => items.some((i) => i.kind === 'status' && ALL_FAILED.test(i.text))

/**
 * The proxy's last word on one model call that failed for good, one status line a call: `model call 7: <model> failed upstream (HTTP 503); no free model left to try`
 * (runner/proxy.mjs). The "retrying … in 3 s" lines before it are not calls that ended, and the `model call 7 (responses, <model>): HTTP 503 · …` line after it repeats the
 * same call: neither is counted.
 */
const EXHAUSTED = /^model call (\d+): .*; no free model left to try$/

/** Counts, over a trace read in order, the model calls that ended exhausted with no successful call (`HTTP 2xx`) between them. Feed each status line to `note`. */
export class ExhaustedCalls {
  private calls = new Set<string>()
  note(text: string): void {
    const t = text.trim()
    if (CALL_OK.test(t)) this.calls = new Set()
    else {
      const m = EXHAUSTED.exec(t)
      if (m) this.calls.add(m[1]!)
    }
  }
  get streak(): number {
    return this.calls.size
  }
}

/** The model calls in a row that ended exhausted at the end of a whole trace (a success resets the count). */
export function exhaustedStreak(items: readonly Item[]): number {
  const c = new ExhaustedCalls()
  for (const i of items) if (i.kind === 'status') c.note(i.text)
  return c.streak
}

/**
 * The start watch of one pair on trial: `fire(why)` once, when `startMs` pass with no progress, or the proxy reports every model failing before any. Progress seen
 * (`see`) disarms both. With `failing`, the watch goes on after progress: `AUTO_FAILING_CALLS` model calls in a row that ended with every free model failing, no call
 * succeeding between, fire `modelFailingError` when `failing.canMove()` says another pair can still be started in time (else the run goes on; it may recover). With `wakeMs` the clock has two phases: until the runner's first trace item (it has accepted the run, so it is awake) only `wakeMs` runs, from
 * the call's start, and its expiry is `runner_wake`'s words; the first item starts the `startMs` clock. Timers are injectable so a test runs on a stubbed clock.
 */
export class StartWatch {
  progressed = false
  fired: string | undefined
  /** True once the runner's first line has shown (always, when no wake allowance is given). */
  awake: boolean
  private timer: unknown
  /** Model calls that ended exhausted, read incrementally once the pair has progressed. */
  private exhausted = new ExhaustedCalls()
  private scanned = 0
  constructor(
    private o: { startMs: number; wakeMs?: number; failing?: { canMove: () => boolean; calls?: number }; fire: (why: string) => void; set?: (fn: () => void, ms: number) => unknown; clear?: (t: unknown) => void },
  ) {
    this.awake = o.wakeMs === undefined
    this.timer = this.set(
      () => {
        if (!this.progressed && !this.fired) this.go(this.awake ? startDeadlineError(o.startMs) : wakeDeadlineError(o.wakeMs!))
      },
      o.wakeMs ?? o.startMs,
    )
  }
  private set(fn: () => void, ms: number): unknown {
    return (this.o.set ?? ((f, m) => setTimeout(f, m)))(fn, ms)
  }
  private clear(): void {
    ;(this.o.clear ?? ((t) => clearTimeout(t as NodeJS.Timeout)))(this.timer)
  }
  private go(why: string) {
    this.fired = why
    this.o.fire(why)
  }
  /** The call's trace as it stands (called at every change). */
  see(items: readonly Item[]): void {
    if (this.fired) return
    if (this.progressed) return this.watchModels(items)
    if (!this.awake && items.length) {
      // The runner has accepted the run: the start clock begins now.
      this.awake = true
      this.clear()
      this.timer = this.set(() => {
        if (!this.progressed && !this.fired) this.go(startDeadlineError(this.o.startMs))
      }, this.o.startMs)
    }
    if (autoProgress(items)) {
      this.progressed = true
      this.watchModels(items)
    } else if (autoAllFailed(items)) this.go(ALL_FAILED_ERROR)
  }
  /** After progress (auto seat only): leave a pair whose model keeps failing. */
  private watchModels(items: readonly Item[]): void {
    const f = this.o.failing
    if (!f || this.fired) return
    for (; this.scanned < items.length; this.scanned++) {
      const i = items[this.scanned]!
      if (i.kind === 'status') this.exhausted.note(i.text)
    }
    const calls = f.calls ?? AUTO_FAILING_CALLS
    if (this.exhausted.streak >= calls && f.canMove()) this.go(modelFailingError(this.exhausted.streak))
  }
  /** The call ended: the timer is cleared. */
  stop(): void {
    this.clear()
  }
}

export const wakeDeadlineError = (ms: number): string => `runner wake: the runner sent nothing in ${Math.round(ms / 1000)} s (it was asleep or unreachable); the run was cancelled, not the harness's fault`
export const startDeadlineError = (ms: number): string => `start deadline: no model call or agent progress in ${Math.round(ms / 1000)} s; the run was cancelled`
/** Words avoid "cancel", "deadline" and "time limit": a site reads its `errorKind` from them (failureKindOf), and this is the model's failure, so `other`. */
export const modelFailingError = (n: number): string => `model failing: ${n} model calls in a row ended with no free model left to try and none succeeded between; the run was left for the next pair, not the harness's fault`
export const ALL_FAILED_ERROR = 'the runner reported every free model failing; the run was cancelled'

// ---------------------------------------------------------------- a run cut off while working

/** The words of a call that was stopped at its step's deadline while the agent was still working (no answer). */
export const CUT_OFF_ERROR = 'stopped at its time limit while still working'
/** The runner's own note when it stops a run at the step's deadline and keeps the last message: `stopped at the respond step's deadline (182 s); last message kept`. */
const DEADLINE_KEPT = /^stopped at the (?:\S+ step's )?deadline \(\d+ s\); last message kept$/

/**
 * True when a runner call ended at its deadline with the agent still working: the runner kept its last message (status line) AND a tool call came after the last
 * non-empty message. That message was narration ("Let me read the saved output…") and no answer. Judged by the trace's shape, not by what the message says: a run that
 * finished by itself with a trailing tool call, and a deadline stop with no tool call after the last message, are both answers.
 */
export function cutOffWhileWorking(items: readonly Item[] | undefined): boolean {
  if (!items?.some((i) => i.kind === 'status' && DEADLINE_KEPT.test(i.text.trim()))) return false
  let lastMessage = -1
  items.forEach((i, n) => {
    if (i.kind === 'message' && i.text.trim()) lastMessage = n
  })
  return lastMessage >= 0 && items.some((i, n) => n > lastMessage && i.kind === 'call')
}

// ---------------------------------------------------------------- how a call ended

export type AutoKind = 'answered' | 'stopped' | 'start_refused' | 'busy' | 'crash' | 'all_models_failed' | 'start_deadline' | 'runner_wake' | 'cut_off' | 'model_failing' | 'no_answer'

/**
 * Whether a finished call is the end of the walk and why not if it is not. A call that produced text is final, and so is one the turn itself stopped (cancel, parking,
 * the step out of time: `stopped`); anything else leaves for the next pair at once: a refusal at the start (the runner's HTTP error, its 429 busy), a harness that
 * crashed before its first model call, the proxy giving up on every model, the start deadline, an agent that ended with no answer.
 */
export function autoOutcome(r: { ok: boolean; error?: string; usage?: { calls?: number } | undefined }, o: { hasText: boolean; stopped: boolean }): { leave: false; kind: 'answered' | 'stopped' } | { leave: true; kind: Exclude<AutoKind, 'answered' | 'stopped'>; why: string } {
  if (r.ok && o.hasText) return { leave: false, kind: 'answered' }
  if (o.stopped) return { leave: false, kind: 'stopped' }
  const e = r.error ?? 'no answer'
  if (/^runner wake:/.test(e)) return { leave: true, kind: 'runner_wake', why: e }
  if (e === CUT_OFF_ERROR) return { leave: true, kind: 'cut_off', why: e }
  if (/^model failing:/.test(e)) return { leave: true, kind: 'model_failing', why: e }
  if (/^start deadline:/.test(e)) return { leave: true, kind: 'start_deadline', why: e }
  if (e === ALL_FAILED_ERROR) return { leave: true, kind: 'all_models_failed', why: e }
  if (/HTTP 429|runner is busy/i.test(e)) return { leave: true, kind: 'busy', why: e }
  if (/^HTTP \d{3}|^network:|ID token/i.test(e)) return { leave: true, kind: 'start_refused', why: e }
  if (/could not start|finished without an answer/i.test(e) && !(r.usage?.calls && r.usage.calls > 0)) return { leave: true, kind: 'crash', why: e }
  if (r.ok) return { leave: true, kind: 'no_answer', why: 'the run ended with an empty answer' }
  return { leave: true, kind: 'no_answer', why: e }
}
