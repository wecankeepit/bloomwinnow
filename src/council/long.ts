import type { RunEvent, Stamp } from './run-types'

const ms = (s: Stamp | undefined | null): number | undefined =>
  s == null ? undefined : typeof s === 'number' ? s : typeof (s as { toMillis?: unknown }).toMillis === 'function' ? (s as { toMillis(): number }).toMillis() : undefined

/** "14:07", the local time of day (no seconds: the checks are minutes apart). */
export const hhmm = (t: number) => {
  const d = new Date(t)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export interface Researching {
  site: string
  startedAt?: number
  nextCheckAt?: number
  checks: number
}

/** The seat is researching: its respond is out, answered `running`, with the run recorded. */
export function researching(e: Pick<RunEvent, 'status' | 'bridge'> | undefined): Researching | undefined {
  const b = e?.bridge
  if (e?.status !== 'awaiting' || b?.status !== 'running' || !b.long) return undefined
  const startedAt = ms(b.long.startedAt)
  const nextCheckAt = ms(b.long.nextCheckAt)
  return { site: b.site, ...(startedAt != null ? { startedAt } : {}), ...(nextCheckAt != null ? { nextCheckAt } : {}), checks: typeof b.long.checks === 'number' && b.long.checks > 0 ? b.long.checks : 0 }
}

/** "researching at gemini.google.com since 14:02; next check no sooner than 14:12; 1 check so far". No promise beyond those times. */
export function researchingText(r: Researching): string {
  return [
    `researching at ${r.site}${r.startedAt != null ? ` since ${hhmm(r.startedAt)}` : ''}`,
    r.nextCheckAt != null ? `next check no sooner than ${hhmm(r.nextCheckAt)}` : '',
    r.checks ? `${r.checks} ${r.checks === 1 ? 'check' : 'checks'} so far` : 'no check yet',
  ]
    .filter(Boolean)
    .join('; ')
}

export const FIXED_LINE = 'Proceed with your best reading of the request; ask nothing further.'
export const ASKED_PLAN = 'the site showed its research plan; the bridge started it as offered'
export const ASKED_QUESTION = `the site asked a question; the bridge answered once with: ${FIXED_LINE}`

export function askedText(a: { asked?: string; answered?: string }): string {
  if (a.asked === 'plan' && a.answered === 'start') return ASKED_PLAN
  if (a.asked === 'question' && a.answered === 'line') return ASKED_QUESTION
  // Not a pair the contract names: said as recorded, never dropped.
  return `the site asked (${a.asked ?? '?'}); the bridge answered (${a.answered ?? '?'})`
}

/** `bridge.long.asked` in order, each with its time (ms; undefined when unrecorded). */
export function askedRows(e: Pick<RunEvent, 'bridge'> | undefined): { at?: number; text: string }[] {
  const asked = e?.bridge?.long?.asked
  if (!Array.isArray(asked)) return []
  return asked.filter((a) => !!a && typeof a === 'object').map((a) => ({ ...(ms(a.at) != null ? { at: ms(a.at) } : {}), text: askedText(a) }))
}

/** Under the cancel control while a research seat runs. */
export const RESEARCH_CANCEL = "cancelling stops bloomwinnow's checks; the research itself continues in your history at the site"
