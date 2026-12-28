
/** The council's field (frozen name): 1 to 5, absent when none is chosen. */
export const THINKING_FIELD = 'thinking' as const
export type Thinking = 1 | 2 | 3 | 4 | 5

export const EFFORT_AS_FOUND = true

/** What a call records (Event.thinking, frozen names): the level asked, the value named, and why none was named. */
export interface ThinkingRecord {
  asked?: number
  sent?: string
  why?: string
}

/** The page's sentence for a seat whose model the site gives no thinking control (the card and the server agree). */
export const NO_CONTROL_WHY = 'this model has no thinking control at the site'
/** A seat not at a bridge: our catalog does not say which models take OpenRouter's `reasoning`, so nothing is sent. */
export const NOT_KNOWN_WHY = 'our catalog does not say whether this model takes a thinking level, so none is sent'
export const PINNED_WHY = 'pinned to what this seat’s answer ran at'
/** EFFORT_AS_FOUND on: the seat's answer did not say an effort its mode lists, so the later steps name none either. */
export const NOT_PINNED_WHY = 'no thinking level chosen, and this seat’s answer named no effort its mode lists: left as found'

/**
 * §14.7f the effort a bridge seat's answer ran at (`by.effort` on its respond), when it names one;
 * undefined otherwise. Whether it is one of the mode's values is effortFor's check.
 */
export const ranAt = (by: unknown): string | undefined => {
  const v = by && typeof by === 'object' ? (by as { effort?: unknown }).effort : undefined
  return typeof v === 'string' && v ? v : undefined
}

/**
 * §14.7f which of a bridge seat's calls take the pinned value: every call but its first respond
 * (a re-call follows it; the first respond, and the one more try of it, go with none).
 */
export const pinsFor = (step: string, recall: boolean): boolean => step !== 'respond' || recall

/** EFFORT_AS_FOUND on, nothing chosen: the site's control is left as it is. */
export const AS_FOUND_WHY = 'no thinking level chosen: the site’s own control is left as found'

/** The council's `thinking` as sent: undefined when absent or null; 'bad' when anything but a whole number 1 to 5. */
export function thinkingOf(v: unknown): Thinking | undefined | 'bad' {
  if (v === undefined || v === null) return undefined
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 5 ? (v as Thinking) : 'bad'
}

/** The effort list's value for level n: index round((n − 1) × (len − 1) / 4), first for 1, last for 5. */
export function thinkingValue(n: Thinking, values: readonly string[]): string | undefined {
  if (!values.length) return undefined
  return values[Math.round(((n - 1) * (values.length - 1)) / 4)]
}


// ------------------------------------------------------------ seats called through OpenRouter

export const OPENROUTER_EFFORTS = ['max', 'xhigh', 'high', 'medium', 'low', 'minimal', 'none'] as const

/**
 * A catalog row's `efforts` from OpenRouter's /models `reasoning` object, lowest first and
 * without "none": `supported_efforts` as listed (highest first in the docs); null means "all
 * gateway effort values are accepted"; omitted means the model "does not expose effort
 * selection" (undefined: nothing is ever sent). Unknown words are dropped.
 */
export function effortsFromOpenRouter(r: { supported_efforts?: unknown } | null | undefined): string[] | undefined {
  if (!r || typeof r !== 'object' || !('supported_efforts' in r)) return undefined
  const v = r.supported_efforts
  const known = (OPENROUTER_EFFORTS as readonly string[]).filter((e) => e !== 'none')
  const listed = v === null ? known : Array.isArray(v) ? known.filter((e) => v.includes(e)) : []
  return listed.length ? [...listed].reverse() : undefined
}

/** A row OpenRouter lists as taking no effort level (no `reasoning`, or no effort selection). */
export const NO_LEVEL_WHY = 'this model takes no thinking level'
/** A seat neither at a bridge nor called through OpenRouter (a provider key, a harness, a media wire). */
export const OTHER_SEAT_WHY = 'bloomwinnow sends no thinking level to this kind of seat yet'
/** A free seat whose call ran on another host than OpenRouter. */
export const hostWhy = (host: string) => `this call ran on ${host}, which bloomwinnow sends no thinking level to`
/** The one trace line when a provider refused the effort and the call went again without it. */
export const REJECTED_LINE = 'bloomwinnow: the provider refused the thinking level, so this call was sent again without it'
export const REJECTED_WHY = 'the provider refused the thinking level; sent again without it'

/**
 * §14.7f a seat called through OpenRouter: what `reasoning` to send for level n, and the record.
 * No level: nothing, no record. A row from before the flag (no `reasoning` key): NOT_KNOWN_WHY.
 * A row that takes no effort level: NO_LEVEL_WHY. Else efforts[round((n − 1) × (len − 1) / 4)].
 */
export function openRouterThinking(
  thinking: Thinking | undefined,
  row: { reasoning?: boolean; efforts?: string[] } | undefined,
): { reasoning?: { effort: string }; record?: ThinkingRecord } {
  if (!thinking) return {}
  if (!row || typeof row.reasoning !== 'boolean') return { record: { asked: thinking, why: NOT_KNOWN_WHY } }
  const effort = row.reasoning ? thinkingValue(thinking, row.efforts ?? []) : undefined
  return effort ? { reasoning: { effort }, record: { asked: thinking, sent: effort } } : { record: { asked: thinking, why: NO_LEVEL_WHY } }
}

export const QUICK_WHY = 'a visitor is waiting: grades and combined answers are asked for with little thinking'
/**
 * §17 "Not waiting for a slow grader": a free seat's grade or combined answer for an approved site's visitor, who chose no thinking level. The hosts that take a level are asked
 * for `low`, or the model's lowest. A host that refuses it gets the call once more without (reasoningRejected).
 */
export function quickThinking(host: string, row: { reasoning?: boolean; efforts?: string[] } | undefined): { reasoning?: { effort: string }; extra?: { reasoning_effort: string }; record?: ThinkingRecord } {
  const says = row?.reasoning
  const effort = !row?.efforts?.length || row.efforts.includes('low') ? 'low' : row.efforts[0]!
  const record: ThinkingRecord = { sent: effort, why: QUICK_WHY }
  if (host === 'openrouter.com' && says) return { reasoning: { effort }, record }
  if ((host === 'kilo.ai' && says) || (host === 'aistudio.google.com' && says !== false)) return { extra: { reasoning_effort: effort }, record }
  return {}
}

/**
 * A call refused for its thinking control (a 400 naming it: OpenRouter's `reasoning`, a provider's
 * `reasoning_effort`, Anthropic's `thinking`): sent once more without it.
 */
export function reasoningRejected(r: { ok: boolean; status?: number; error?: string; raw?: string }): boolean {
  if (r.ok) return false
  const bad = r.status === 400 || /\b(HTTP|upstream) 400\b/.test(r.error ?? '')
  return bad && /reasoning|effort|thinking/i.test(`${r.error ?? ''} ${r.raw ?? ''}`)
}

// ------------------------------------------------------------ room for the reply (OpenRouter seats)

/**
 * The share of a call's output limit each effort may spend on reasoning, as OpenRouter's
 * reasoning-tokens page gives it ("approximately 95% … 80% … 50% … 20% … 10% of the limit").
 */
export const EFFORT_SHARE: Readonly<Record<string, number>> = { max: 0.95, xhigh: 0.95, high: 0.8, medium: 0.5, low: 0.2, minimal: 0.1 }
/** The least a grade or a synthesis keeps for its visible reply once reasoning has its share. */
export const REPLY_FLOOR: Readonly<Partial<Record<string, number>>> = { grade: 4_000, synthesize: 8_000 }
/** We never raise a call's max_tokens past this. */
export const MAX_TOKENS_CEILING = 64_000
export const loweredWhy = (from: string) => `lowered from ${from} so the reply keeps room within its length limit`

/**
 * §14.7f a call with an output limit (`base`) and an effort: raise max_tokens to
 * ceil(base / (1 − share)), never past min(64,000, maxOut) and never past base when maxOut is
 * unknown (and never below base); if the reply's room, max_tokens × (1 − share), is under `floor`,
 * step the effort down one value of the row's own list (lowest first) and try again; at the end of
 * the list, no reasoning and max_tokens as it was.
 */
export function fitEffort(o: { effort: string; efforts: readonly string[]; base: number; floor: number; maxOut?: number }): { effort?: string; maxTokens: number; lowered: boolean } {
  const cap = typeof o.maxOut === 'number' && o.maxOut > 0 ? Math.min(MAX_TOKENS_CEILING, o.maxOut) : o.base
  let i = o.efforts.indexOf(o.effort)
  if (i < 0) i = o.efforts.length - 1
  for (; i >= 0; i--) {
    const effort = o.efforts[i]!
    const share = EFFORT_SHARE[effort] ?? 0.95
    const maxTokens = Math.max(o.base, Math.min(Math.ceil(o.base / (1 - share)), cap))
    if (maxTokens * (1 - share) >= o.floor) return { effort, maxTokens, lowered: effort !== o.effort }
  }
  return { maxTokens: o.base, lowered: true }
}

// ------------------------------------------------------------ seats on a provider's own key (§12.3)

export const PROVIDER_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh'] as const
/** The list used when our catalog has no row for the model, or its row lists no effort these wires take. */
export const DEFAULT_PROVIDER_EFFORTS: readonly string[] = ['minimal', 'low', 'medium', 'high']
/** Anthropic thinking budgets for levels 1 to 5 (the docs' minimum, 1,024, at level 1). */
export const ANTHROPIC_BUDGETS: readonly number[] = [1_024, 2_048, 4_096, 8_192, 16_384]
/** Room a respond (which names no max_tokens) keeps for its reply above the thinking budget. */
export const ANTHROPIC_RESPOND_ROOM = 16_000
const BUDGET_MODELS = new Set(['claude-opus-4-6', 'claude-sonnet-4-6', 'claude-opus-4-5', 'claude-sonnet-4-5', 'claude-haiku-4-5', 'claude-opus-4-1', 'claude-opus-4', 'claude-sonnet-4', 'claude-3-7-sonnet'])
/** Whether a model id (dated, `-latest` or bare) is one that takes a thinking budget. */
export const takesBudget = (model: string): boolean => BUDGET_MODELS.has(model.replace(/-(\d{8}|latest)$/, ''))
export const samplingRefused = (model: string): boolean => {
  const bare = model.replace(/^anthropic\//, '').replace(/-(\d{8}|latest)$/, '')
  return /^claude-/.test(bare) && !BUDGET_MODELS.has(bare) && !/^claude-3/.test(bare)
}
export const COMPAT_NO_LEVEL_WHY = 'Anthropic’s OpenAI-compatible endpoint, which this seat uses, takes no thinking level for this model (its effort control is on the Messages API, which bloomwinnow does not call yet)'
/** The extra body fields a provider call carries for a thinking level (ChatParams). */
export interface ProviderReasoning {
  reasoning_effort?: string
  thinking?: { type: 'enabled'; budget_tokens: number }
}

/**
 * §14.7f a seat on a provider's own key: what its call sends for level n, and the record. No level:
 * nothing. `base`: the call's max_tokens (grade, synthesize; absent on respond); `floor`:
 * REPLY_FLOOR for the step. `dropSampling`: the call goes without temperature and top_p (Anthropic
 * takes neither with thinking on).
 */
export function providerThinking(
  provider: string,
  thinking: Thinking | undefined,
  o: { model: string; row?: { reasoning?: boolean; efforts?: string[]; maxOut?: number }; base?: number; floor?: number },
): { extra?: ProviderReasoning; maxTokens?: number; dropSampling?: boolean; record?: ThinkingRecord } {
  if (!thinking) return {}
  if (provider === 'openai' || provider === 'google') {
    if (o.row?.reasoning === false) return { record: { asked: thinking, why: NO_LEVEL_WHY } }
    const known = (o.row?.efforts ?? []).filter((e) => (PROVIDER_EFFORTS as readonly string[]).includes(e))
    const efforts = known.length ? known : DEFAULT_PROVIDER_EFFORTS
    const asked = thinkingValue(thinking, efforts)!
    // Reasoning spends the reply's output limit: a call with one (grade, synthesize) is fitted, as on OpenRouter.
    if (typeof o.base !== 'number' || o.floor === undefined) return { extra: { reasoning_effort: asked }, record: { asked: thinking, sent: asked } }
    const fit = fitEffort({ effort: asked, efforts, base: o.base, floor: o.floor, ...(o.row?.maxOut ? { maxOut: o.row.maxOut } : {}) })
    const record: ThinkingRecord = { asked: thinking, ...(fit.effort ? { sent: fit.effort } : {}), ...(fit.lowered ? { why: loweredWhy(asked) } : {}) }
    return { ...(fit.effort ? { extra: { reasoning_effort: fit.effort } } : {}), ...(fit.effort && fit.maxTokens !== o.base ? { maxTokens: fit.maxTokens } : {}), record }
  }
  if (provider === 'anthropic') {
    if (!takesBudget(o.model)) return { record: { asked: thinking, why: COMPAT_NO_LEVEL_WHY } }
    // budget_tokens must be under max_tokens: max_tokens is the reply's own room plus the budget,
    // never past min(64,000, maxOut); the budget steps down while the reply would keep under its floor.
    const cap = Math.min(MAX_TOKENS_CEILING, o.row?.maxOut ?? MAX_TOKENS_CEILING)
    const room = o.base ?? ANTHROPIC_RESPOND_ROOM
    const floor = Math.min(room, o.floor ?? room)
    const want = Math.round(((thinking - 1) * (ANTHROPIC_BUDGETS.length - 1)) / 4)
    for (let i = want; i >= 0; i--) {
      const budget = ANTHROPIC_BUDGETS[i]!
      if (budget + floor > cap) continue
      const sent = `${budget} thinking tokens`
      return { extra: { thinking: { type: 'enabled', budget_tokens: budget } }, maxTokens: Math.min(budget + room, cap), dropSampling: true, record: { asked: thinking, sent, ...(i < want ? { why: loweredWhy(`${ANTHROPIC_BUDGETS[want]} thinking tokens`) } : {}) } }
    }
    return { record: { asked: thinking, why: loweredWhy(`${ANTHROPIC_BUDGETS[want]} thinking tokens`) } }
  }
  return { record: { asked: thinking, why: OTHER_SEAT_WHY } }
}
