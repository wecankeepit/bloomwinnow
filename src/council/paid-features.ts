/**
 * §15.30 the keys screen's "Paid features" in words and numbers: pure, so it is tested without React. The switch, the bounds and the settings' shape are the server's own
 * (functions/src/paidself.ts).
 */
import { LIMIT_MAX, limitFor, limitValue, type LimitName, type PaidKind, type PaidSettings } from '../../functions/src/paidself'

export const PAID_LINE = 'Each of these is paid by you, on your own accounts, and stays off until you set a monthly limit and switch it on for a key.'
export const KIND_NAME: Record<PaidKind, string> = { speak: 'voices', make: 'videos', decide: 'decisions' }

export interface LimitRow {
  name: LimitName
  title: string
  what: string
  kinds: PaidKind[]
  /** What a limit cannot stop, said beside it. */
  caution: string
}
export const LIMIT_ROWS: LimitRow[] = [
  {
    name: 'makeUsd',
    title: 'Voices and videos',
    what: 'Read a text aloud, or make a video.',
    kinds: ['speak', 'make'],
    caution: 'The expected cost is set aside before anything is sent, and nothing is sent past the limit. A video already being made will finish and be billed. HeyGen can make a video longer than you asked: only your prepaid balance there stops that.',
  },
  {
    name: 'decideUsd',
    title: 'Decisions',
    what: 'Yes or no, a choice or a score about a document. They use up your OpenCode Go plan, counted here at list price.',
    kinds: ['decide'],
    caution: 'Turn "Use balance" off at OpenCode. bloomwinnow can\'t see that setting, and with it on, calls past your plan cost money.',
  },
]

export const usd = (n: number): string => (n > 0 && n < 0.01 ? 'under $0.01' : `$${n.toFixed(2)}`)

/** "$1.24 of $10.00 used this month, $0.30 of it set aside for work under way". */
export function usedText(s: PaidSettings, name: LimitName): string {
  const limit = s.limits[name]
  if (limit === null) return 'No limit set, so nothing can run.'
  if (limit === 0) return 'The limit is $0, so nothing new can run.'
  const used = name === 'makeUsd' ? s.month.makeUsd : s.month.decideUsd
  const held = name === 'makeUsd' ? s.month.makeHeldUsd : 0
  return `${usd(used)} of ${usd(limit)} used this month${held > 0 ? `, ${usd(held)} of it set aside for work under way` : ''}.`
}

/** The field's text → dollars, or the line why not. */
export function limitText(text: string, name: LimitName): { usd: number } | { error: string } {
  const t = text.trim().replace(/^\$\s*/, '')
  const v = /^\d{1,4}([.,]\d{1,2})?$/.test(t) ? limitValue(Number(t.replace(',', '.')), name) : undefined
  return v === undefined ? { error: `dollars from 0 to ${LIMIT_MAX[name]}` } : { usd: v }
}

/** Whether a kind may be switched on for a key now, or what comes first. Switching off is always open. */
export const mayTurnOn = (s: PaidSettings, kind: PaidKind): boolean => (s.limits[limitFor(kind)] ?? 0) > 0

const orList = (names: string[]): string => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`)

/** Which of the person's accounts pay for a kind, or what to add. */
export function accountText(s: PaidSettings, kind: PaidKind): { ok: boolean; text: string } {
  const a = s.accounts[kind]
  return a.ready.length ? { ok: true, text: `paid by your ${orList(a.ready)} account` } : { ok: false, text: `no account yet: ${a.add}` }
}
