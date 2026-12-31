/**
 * §15.25 makers: the ask read. `need: { out: "video" }` with a required `maker`, `shape`, `prompt`, `spend` and (unless it is only a measure) `requestId`, on POST /v1/ask and MCP `ask`.
 * Pure: every refusal is in words and names what it refused and what is offered. `need.out video` is an OUTPUT; `video` (an attachment, §15.20) is an input and is never read here.
 */
import { REQUEST_ID, REQUEST_ID_LINE } from './frontdoor.js'
import { SECONDS_MAX, shapeOf, type Shape } from './make.js'
import { safeText } from './video.js'

export const MAKE_PROMPT_MAX = 10_000
/** What the top level of a make takes. */
export const MAKE_FIELDS = ['need', 'maker', 'shape', 'prompt', 'spend', 'requestId'] as const
const SPEND_KEYS = ['allowPaid', 'capUsd', 'measure'] as const

export type MakerRef = { provider: 'openrouter'; model: string; id: string } | { provider: 'fal'; endpoint: string; id: string } | { provider: 'heygen'; id: 'heygen/video-agent' }

export interface MakeAsk {
  maker: MakerRef
  shape: Shape
  prompt: string
  allowPaid: boolean
  capUsd?: number
  measure: boolean
  requestId?: string
}

const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined)
const given = (v: unknown) => v !== undefined && v !== null

export const MAKER_LINE = 'maker is "openrouter/<model>" (a video model OpenRouter lists), "fal/<endpoint>" (an endpoint with a dated price: see the answer to a refused maker) or "heygen/video-agent"'

/** The raw body is a make: `need` is an object that asks for a video as its output. */
export const isMakeBody = (raw: unknown): boolean => obj(obj(raw)?.need)?.out === 'video'

/** `openrouter/google/gemini-omni-1.2-flash`, `fal/kling/v4/text-to-video`, `heygen/video-agent`. Whether the model or endpoint exists is checked against what is offered. */
export function makerOf(raw: unknown): MakerRef | { refuse: string } {
  if (typeof raw !== 'string' || !raw) return { refuse: `maker is required: ${MAKER_LINE}. bloomwinnow never picks one` }
  if (raw === 'heygen/video-agent') return { provider: 'heygen', id: raw }
  const m = /^(openrouter|fal)\/([A-Za-z0-9][A-Za-z0-9._:-]*(?:\/[A-Za-z0-9][A-Za-z0-9._:-]*)+)$/.exec(raw)
  if (!m || raw.length > 160) return { refuse: `maker ${safeText(raw, 60)} is not one of the forms: ${MAKER_LINE}` }
  return m[1] === 'openrouter' ? { provider: 'openrouter', model: m[2]!, id: raw } : { provider: 'fal', endpoint: m[2]!, id: raw }
}

/** The ask read, or the refusal in words. `where` names the route. */
export function makeAskOf(raw: unknown, where: string): MakeAsk | { refuse: string } {
  const a = obj(raw)
  if (!a) return { refuse: `${where} takes a JSON object` }
  const extra = Object.keys(a).filter((k) => !(MAKE_FIELDS as readonly string[]).includes(k))
  if (extra.length) {
    // `video` is an input and `wait` has no meaning: a make takes minutes and is read by its id.
    const note = extra.includes('video') ? ' (`video` is an attachment to read; need.out "video" is the output, and one ask does not do both)' : extra.includes('wait') ? ' (a make takes minutes: read it by its id, not by waiting)' : ''
    return { refuse: `${where} with need.out video takes ${MAKE_FIELDS.join(', ')}; not ${safeText(extra.slice(0, 5).join(', '), 100)}${note}` }
  }
  const n = obj(a.need)!
  const extraNeed = Object.keys(n).filter((k) => k !== 'out')
  if (extraNeed.length) return { refuse: `need takes only out ("video") with a maker; ${safeText(extraNeed.slice(0, 5).join(', '), 60)} is read for the other kinds of ask, not for a make, where the maker is named` }
  const maker = makerOf(a.maker)
  if ('refuse' in maker) return maker
  if (typeof a.prompt !== 'string' || !a.prompt.trim() || a.prompt.length > MAKE_PROMPT_MAX) return { refuse: `prompt is required: the brief for the video, 1 to ${MAKE_PROMPT_MAX} characters` }
  if (!given(a.shape)) return { refuse: `shape is required: { seconds, aspect?, resolution?, sound? }, seconds a whole number from 1 to ${SECONDS_MAX} (send {} to take the model's own, and be told the price cannot be held to a cap)` }
  const shape = shapeOf(a.shape)
  if ('refuse' in shape) return shape
  if (!given(a.spend)) return { refuse: 'spend is required: { allowPaid: true, capUsd: <dollars> }, or { measure: true } to see the price first. A video costs money; nothing is made without both' }
  const s = obj(a.spend)
  if (!s) return { refuse: 'spend is { allowPaid?: true | false, capUsd?: <dollars above 0>, measure?: true | false }' }
  const bad = Object.keys(s).filter((k) => !(SPEND_KEYS as readonly string[]).includes(k))
  if (bad.length) return { refuse: `spend takes ${SPEND_KEYS.join(', ')}; not ${safeText(bad.slice(0, 5).join(', '), 60)} (a make has no subscription seat to try first, so paidOnly means nothing here)` }
  if (given(s.allowPaid) && typeof s.allowPaid !== 'boolean') return { refuse: 'spend.allowPaid is true or false' }
  if (given(s.measure) && typeof s.measure !== 'boolean') return { refuse: 'spend.measure is true or false' }
  if (given(s.capUsd) && !(typeof s.capUsd === 'number' && Number.isFinite(s.capUsd) && s.capUsd > 0)) return { refuse: 'spend.capUsd is a number of dollars above 0' }
  const measure = s.measure === true
  const allowPaid = s.allowPaid === true
  if (!measure && !allowPaid) return { refuse: 'this maker costs money per video: send spend.allowPaid true and spend.capUsd (or spend.measure true to see the price first)' }
  if (!measure && !given(s.capUsd)) return { refuse: 'spend.capUsd is required with spend.allowPaid true: the most you accept paying for this video, in dollars' }
  let requestId: string | undefined
  if (given(a.requestId)) {
    if (typeof a.requestId !== 'string' || !REQUEST_ID.test(a.requestId)) return { refuse: REQUEST_ID_LINE }
    requestId = a.requestId
  } else if (!measure) return { refuse: 'requestId is required: a make is never sent twice, and the same requestId returns the same job. Send one of your own (up to 128 characters of letters, digits and . _ : -)' }
  return { maker, shape: shape.shape, prompt: a.prompt, allowPaid, ...(given(s.capUsd) ? { capUsd: s.capUsd as number } : {}), measure, ...(requestId ? { requestId } : {}) }
}
