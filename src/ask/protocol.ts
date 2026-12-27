/**
 * Run contract §17 "The window for a site": what bloomwinnow's page /ask-for.html and the site that opened it say to each other, and what the window makes of
 * a turn. Pure, so it is tested without a browser or Firebase.
 *
 *   site → window   { type: 'bw-hello' } until answered; { type: 'bw-ask', id, prompt }; { type: 'bw-stop', id }
 *   window → site   { type: 'bw-ready' }; { type: 'bw-progress', id, plan, state }; { type: 'bw-answer', id, text, by }; { type: 'bw-failed', id?, kind, say }
 *
 * `bw-failed` without an id answers a hello: there is nothing to be ready for.
 */

/** The sites that may open the window: this page itself, for its prompt box, and every approved site (functions/src/sites.ts) that offers it. */
export const ASK_SITES: readonly string[] = ['https://your-project-id.web.app']

/** SHA-256 of the address of an approved site that this page, which anyone can read, should not name. */
export const UNNAMED_SITES: readonly string[] = []

export const sha256 = async (text: string): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('')

const LOCAL = /^http:\/\/localhost(:\d+)?$/

/** Whether a page at `origin` may talk to this window. `dev`: the window itself runs on a development server. */
export const mayAsk = async (origin: string, dev = false): Promise<boolean> =>
  ASK_SITES.includes(origin) || (dev && LOCAL.test(origin)) || UNNAMED_SITES.includes(await sha256(origin))

export const siteLabel = (origin: string): string => origin.replace(/^https?:\/\//, '')

/** The server's own limit for a prompt (functions/src/run.ts MAX_PROMPT). */
export const MAX_ASK = 400_000

export type FailKind = 'not_paired' | 'bridge_off' | 'allowance' | 'busy' | 'denied' | 'stopped' | 'failed'
export type FromSite = { type: 'bw-hello' } | { type: 'bw-ask'; id: string; prompt: string } | { type: 'bw-stop'; id: string }
export type ToSite =
  | { type: 'bw-ready' }
  | { type: 'bw-progress'; id: string; plan: string; state: string }
  | { type: 'bw-answer'; id: string; text: string; by: string }
  | { type: 'bw-failed'; id?: string; kind: FailKind; say: string }

/** A site's message, or undefined for anything that is not one of the three. */
export function readFromSite(data: unknown): FromSite | undefined {
  if (!data || typeof data !== 'object') return undefined
  const d = data as Record<string, unknown>
  if (d.type === 'bw-hello') return { type: 'bw-hello' }
  if (typeof d.id !== 'string' || !d.id || d.id.length > 100) return undefined
  if (d.type === 'bw-stop') return { type: 'bw-stop', id: d.id }
  if (d.type === 'bw-ask' && typeof d.prompt === 'string') return { type: 'bw-ask', id: d.id, prompt: d.prompt }
  return undefined
}

/** Why a prompt can't be sent at all, or undefined. */
export const promptProblem = (prompt: string): string | undefined =>
  !prompt.trim() ? 'The question was empty.' : prompt.length > MAX_ASK ? `The question is too long: ${prompt.length.toLocaleString('en-US')} characters, and ${MAX_ASK.toLocaleString('en-US')} is the most.` : undefined

/** The council of one question: one seat over the person's own subscriptions, in their saved order, on a program of their own machine. */
export const askCouncil = () => ({
  peers: [{ id: 'own', role: 'council', color: '#888888', subs: 'default', surface: 'program', priority: 4 }],
  secretary: { id: 'secretary', role: 'secretary', color: '' },
  stop: 0,
  grounding: 'off',
})

/** What a failure of runTurn or of the turn is to the site. */
export function failureOf(err: { message?: string; details?: unknown } | undefined): { kind: FailKind; say: string } {
  const why = (err?.message ?? '').trim()
  const kind = (err?.details as { kind?: unknown } | undefined)?.kind
  if (kind === 'not_paired') return { kind, say: 'No computer with onebrowser is connected to this account.' }
  if (kind === 'bridge_off') return { kind, say: 'Your computer with onebrowser is off or not taking questions right now.' }
  if (why === 'cancelled') return { kind: 'stopped', say: 'Stopped.' }
  if (/\ballowance\b/i.test(why)) return { kind: 'allowance', say: 'Your plans have no allowance left right now, or none can take this question.' }
  return { kind: 'failed', say: why ? `Your subscriptions did not answer: ${why.slice(0, 300)}` : 'Your subscriptions did not answer.' }
}

interface SeenEvent {
  seq?: number
  step?: string
  status?: string
  error?: string
  to?: { root?: string; model?: string }
  response?: { text?: string }
}

const siteOf = (root: string | undefined): string => (root ?? '').replace(/@bridge$/, '')

/**
 * Where a question stands, from its turn and the turn's events: still running and on which plan, answered, or failed. `nameOf` gives a surface's name
 * ("Codex").
 */
export function standing(turn: { status?: string; error?: string } | undefined, events: SeenEvent[], nameOf: (site: string) => string): { at: 'running'; plan: string; state: string } | { at: 'answered'; text: string; by: string } | { at: 'failed'; kind: FailKind; say: string } {
  const answers = events.filter((e) => e.step === 'respond').sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
  const last = answers.at(-1)
  const plan = last ? nameOf(siteOf(last.to?.root)) : ''
  if (turn?.status === 'error') return { at: 'failed', ...failureOf({ message: turn.error || last?.error }) }
  if (turn?.status !== 'done') return { at: 'running', plan, state: last ? (last.status === 'streaming' ? 'answering' : 'asked') : 'starting' }
  const good = answers.filter((e) => (e.status === 'ok' || e.status === 'salvaged') && e.response?.text?.trim()).at(-1)
  if (!good) return { at: 'failed', ...failureOf({ message: last?.error }) }
  const model = good.to?.model && good.to.model !== 'default' ? good.to.model.split('/').pop() : ''
  return { at: 'answered', text: good.response!.text!, by: [nameOf(siteOf(good.to?.root)), model].filter(Boolean).join(', ') }
}

/** A failed Google sign-in in plain words. Google can turn a browser away in its own window; then this page only learns that the window was closed. */
export function signInProblem(err: unknown): string {
  const code = String((err as { code?: unknown } | undefined)?.code ?? '')
  if (/popup-closed-by-user|cancelled-popup-request|user-cancelled/.test(code)) return 'Google’s window closed before you were signed in. You can try again. If Google said that this browser may not be secure, try an ordinary window instead of a private one, or another browser.'
  if (/popup-blocked/.test(code)) return 'Your browser kept Google’s window from opening. Allow pop-up windows for this page and try again.'
  if (/network-request-failed|timeout/.test(code)) return 'Google could not be reached. Check your connection and try again.'
  return 'The sign-in did not work. Try again, or in another browser.'
}
