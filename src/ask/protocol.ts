/**
 * Run contract §17 "The window for a site": what bloomwinnow's page /ask-for.html and the site that opened it say to each other, and what the window makes of
 * a turn. Pure, so it is tested without a browser or Firebase.
 *
 *   site → window   { type: 'bw-hello' } until answered; { type: 'bw-ask', id, prompt, ais? }; { type: 'bw-stop', id }
 *   window → site   { type: 'bw-ready' }; { type: 'bw-progress', id, plan, state, council? }; { type: 'bw-answer', id, text, by, council? }; { type: 'bw-failed', id?, kind, say }
 *
 * `ais` (2 or 3) asks for as many of the person's plans as there are, up to that number: each answers, they grade each other without knowing who wrote what, and
 * the best one writes `text`, the combined answer. `council` then says who sits, their answers and their grades, as they come.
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
/** The most plans one question is put to (functions/src/run.ts WINDOW_SEATS). */
export const MAX_AIS = 3

/** A council as far as it has come. `seat` names a place in it; `writer` is the one whose combined answer stands. */
export interface Council {
  stage: 'answering' | 'grading' | 'combining' | 'done'
  seats: Array<{ seat: string; name: string; model: string }>
  answers: Array<{ seat: string; text: string }>
  grades: Array<{ by: string; of: string; grade: string }>
  writer?: string
}

export type FromSite = { type: 'bw-hello' } | { type: 'bw-ask'; id: string; prompt: string; ais: number } | { type: 'bw-stop'; id: string }
export type ToSite =
  | { type: 'bw-ready' }
  | { type: 'bw-progress'; id: string; plan: string; state: string; council?: Council }
  | { type: 'bw-answer'; id: string; text: string; by: string; council?: Council }
  | { type: 'bw-failed'; id?: string; kind: FailKind; say: string }

/** A site's message, or undefined for anything that is not one of the three. */
export function readFromSite(data: unknown): FromSite | undefined {
  if (!data || typeof data !== 'object') return undefined
  const d = data as Record<string, unknown>
  if (d.type === 'bw-hello') return { type: 'bw-hello' }
  if (typeof d.id !== 'string' || !d.id || d.id.length > 100) return undefined
  if (d.type === 'bw-stop') return { type: 'bw-stop', id: d.id }
  if (d.type === 'bw-ask' && typeof d.prompt === 'string') return { type: 'bw-ask', id: d.id, prompt: d.prompt, ais: Number.isInteger(d.ais) ? Math.min(MAX_AIS, Math.max(1, d.ais as number)) : 1 }
  return undefined
}

/** Why a prompt can't be sent at all, or undefined. */
export const promptProblem = (prompt: string): string | undefined =>
  !prompt.trim() ? 'The question was empty.' : prompt.length > MAX_ASK ? `The question is too long: ${prompt.length.toLocaleString('en-US')} characters, and ${MAX_ASK.toLocaleString('en-US')} is the most.` : undefined

/**
 * The council of one question: seats over the person's own subscriptions, in their saved order, on programs of their own machine. The server gives each seat a
 * plan of its own. More than one grade each other in one call each, once. `levels`: whether their computer says which model is meant by a level; a fresh onebrowser
 * doesn't, and each program then takes its own default.
 */
export const askCouncil = (ais = 1, levels = true) => ({
  peers: Array.from({ length: ais }, (_, i) => ({ id: ais === 1 ? 'own' : `s${i + 1}`, role: 'council', color: '#888888', subs: 'default', surface: 'program', priority: levels ? 4 : 'default' })),
  secretary: { id: 'secretary', role: 'secretary', color: '' },
  ...(ais === 1 ? { stop: 0 } : { stop: 1, level: 2 }),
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
  to?: { peerId?: string; root?: string; model?: string }
  response?: { text?: string }
  parsed?: { graderPeerId?: string; grades?: Array<{ peerId?: string; grade?: string }> }
}
interface SeenTurn {
  status?: string
  error?: string
  synthesis?: { text?: string; writerPeerId?: string }
}

const siteOf = (root: string | undefined): string => (root ?? '').replace(/@bridge$/, '')
const modelOf = (to: SeenEvent['to']): string => (to?.model && to.model !== 'default' ? to.model.split('/').pop()! : '')
const answered = (e: SeenEvent): boolean => (e.status === 'ok' || e.status === 'salvaged') && !!e.response?.text?.trim()

/** How far a council has come. A seat that moved to another plan is the plan it sits on now. */
export function councilOf(turn: SeenTurn | undefined, events: SeenEvent[], nameOf: (site: string) => string): Council {
  const inOrder = [...events].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
  const seats = new Map<string, SeenEvent>()
  const grades = new Map<string, Council['grades'][number]>()
  for (const e of inOrder) {
    const seat = e.to?.peerId
    if (e.step === 'respond' && seat && !(seats.has(seat) && answered(seats.get(seat)!))) seats.set(seat, e)
    const by = e.parsed?.graderPeerId
    if (by) for (const g of e.parsed!.grades ?? []) if (g.peerId && g.grade && !grades.has(`${by} ${g.peerId}`)) grades.set(`${by} ${g.peerId}`, { by, of: g.peerId, grade: g.grade })
  }
  const answers = [...seats].filter(([, e]) => answered(e)).map(([seat, e]) => ({ seat, text: e.response!.text! }))
  const over = turn?.status === 'done' || turn?.status === 'error'
  const combining = inOrder.some((e) => e.step === 'synthesize')
  const grading = inOrder.some((e) => e.step === 'grade')
  const writer = turn?.synthesis?.text?.trim() ? turn.synthesis.writerPeerId : undefined
  return {
    stage: over ? 'done' : combining ? 'combining' : grading ? 'grading' : 'answering',
    seats: [...seats].map(([seat, e]) => ({ seat, name: nameOf(siteOf(e.to?.root)), model: modelOf(e.to) })),
    answers,
    grades: [...grades.values()],
    ...(writer ? { writer } : {}),
  }
}

/**
 * Where a question stands, from its turn and the turn's events: still running and on which plan, answered, or failed. `nameOf` gives a surface's name
 * ("Codex").
 */
export function standing(turn: SeenTurn | undefined, events: SeenEvent[], nameOf: (site: string) => string): { at: 'running'; plan: string; state: string } | { at: 'answered'; text: string; by: string } | { at: 'failed'; kind: FailKind; say: string } {
  const answers = events.filter((e) => e.step === 'respond').sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
  const last = answers.at(-1)
  const plan = last ? nameOf(siteOf(last.to?.root)) : ''
  if (turn?.status === 'error') return { at: 'failed', ...failureOf({ message: turn.error || last?.error }) }
  if (turn?.status !== 'done') return { at: 'running', plan, state: last ? (last.status === 'streaming' ? 'answering' : 'asked') : 'starting' }
  const combined = turn.synthesis?.text?.trim() ? turn.synthesis : undefined
  const good = (combined && answers.filter((e) => answered(e) && e.to?.peerId === combined.writerPeerId).at(-1)) || answers.filter(answered).at(-1)
  if (!good) return { at: 'failed', ...failureOf({ message: last?.error }) }
  return { at: 'answered', text: combined?.text ?? good.response!.text!, by: [nameOf(siteOf(good.to?.root)), modelOf(good.to)].filter(Boolean).join(', ') }
}

/** A failed Google sign-in in plain words. Google can turn a browser away in its own window; then this page only learns that the window was closed. */
export function signInProblem(err: unknown): string {
  const code = String((err as { code?: unknown } | undefined)?.code ?? '')
  if (/popup-closed-by-user|cancelled-popup-request|user-cancelled/.test(code)) return 'Google’s window closed before you were signed in. You can try again. If Google said that this browser may not be secure, try an ordinary window instead of a private one, or another browser.'
  if (/popup-blocked/.test(code)) return 'Your browser kept Google’s window from opening. Allow pop-up windows for this page and try again.'
  if (/network-request-failed|timeout/.test(code)) return 'Google could not be reached. Check your connection and try again.'
  return 'The sign-in did not work. Try again, or in another browser.'
}

/** Why this device can't run onebrowser, or undefined: it is for a Mac or a Linux computer. An iPad says that it is a Mac, but has a touch screen. */
export function wrongDevice(agent: string, touchPoints = 0): string | undefined {
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(agent) || (/Macintosh/.test(agent) && touchPoints > 1)) return 'onebrowser runs on a Mac or Linux computer, not on a phone or tablet. Open this page there to set it up.'
  if (/Windows/i.test(agent)) return 'onebrowser runs on a Mac or Linux computer. A version for Windows is in the works.'
  return undefined
}

/** Whether every program of the person's computers can only read the web: no files, no commands. False while that isn't known. */
export function webOnly(catalogs: ReadonlyArray<{ kind?: string | null; tools?: ReadonlyArray<{ label: string }> | null }>): boolean {
  const programs = catalogs.filter((c) => c.kind === 'program')
  return !!programs.length && programs.every((c) => !!c.tools?.length && c.tools.every((t) => /^(none|web( ?(search|fetch))?)$/i.test(t.label)))
}

/** Whether any of their programs has a table of levels. True while no program is known. */
export function hasLevels(catalogs: ReadonlyArray<{ kind?: string | null; levels?: unknown }>): boolean {
  const programs = catalogs.filter((c) => c.kind === 'program')
  return !programs.length || programs.some((c) => !!c.levels && typeof c.levels === 'object' && Object.keys(c.levels).length > 0)
}

/** Where a person sets onebrowser up. */
export const START = 'https://wecankeepit.org/onebrowser/start'
