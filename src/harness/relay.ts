/**
 * The harness's model calls on their way out of the pod (run contract §19). The page makes them, from the visitor's own address, to Kilo's keyless free tier,
 * and before that to bloomwinnow's own free models when the site brought a ticket. No key is anywhere. Pure but for `fetch`.
 */

/** The address the harness is told; the pod's network hands it to `modelCall`. */
export const MODEL_HOST = 'http://model.bloomwinnow'
/** The model name the harness is told; which one answers is decided here, call by call. */
export const MODEL_NAME = 'bloomwinnow'
export const KILO = 'https://ai-gateway.kilo.ai/api/v1/chat/completions'

/** bloomwinnow's side of it (functions/src/work.ts): the ranking, and its own free models for a page that brings a ticket. */
export const WORK = 'https://us-central1-your-project-id.cloudfunctions.net/work'

/** A model and the address that serves it to a page. */
export interface Served {
  at: string
  model: string
  /** The catalog's name of it, for the site to show. */
  name?: string
  ticket?: string
}
/** How often a job waits for a busy model or a limit per minute, one time after the other, before it goes on with another model. */
const MOST_WAITS = 6

export interface Relay {
  /** The models still in play, best first. */
  models: Served[]
  calls: number
  /** The most calls, when this run has a limit of its own. */
  most?: number
  waits: number
  /** How often a model kept the harness waiting, or answered with nothing. */
  strikes?: Map<Served, number>
  /** A model was passed over for another reason than a used-up allowance. */
  failed?: boolean
  /** The place where one model said that this address's allowance is used up. */
  limited?: string
  /** The place whose allowance for this address is used up. */
  spent?: string
  /** The models that answered, the last one last. */
  answered: Served[]
  /** Why the harness is being brought to its end: it gets one last answer that asks for nothing. */
  over?: 'limit' | 'stopped' | 'allowance' | 'models'
  /** Calls the harness is waiting for right now. */
  calling: number
  /** Told when a call comes in: until it is answered the harness does nothing else. */
  onCall?: () => void
  /** The harness was left in the middle of something it doesn't come back from. */
  left?: boolean
  /** The harness's last step, as shown to the visitor. */
  last?: string
  /** Settles when the harness has really ended, also after it was left. */
  ending?: Promise<unknown>
  /** Aborts a call under way when `over` is set from outside. */
  cut: AbortController
}

export const newRelay = (models: Served[]): Relay => ({ models: [...models], calls: 0, calling: 0, waits: 0, answered: [], cut: new AbortController() })

export function endRelay(r: Relay, why: NonNullable<Relay['over']>): void {
  r.over ??= why
  r.cut.abort()
}

/** An ordinary answer without a tool call: a harness that gets it has nothing left to do and ends by itself, its files as they are. */
export function lastAnswer(): Response {
  const chunk = (choice: object) => `data: ${JSON.stringify({ id: 'end', object: 'chat.completion.chunk', created: 0, model: MODEL_NAME, choices: [{ index: 0, ...choice }] })}\n\n`
  return new Response(chunk({ delta: { role: 'assistant', content: 'Stopped here.' }, finish_reason: null }) + chunk({ delta: {}, finish_reason: 'stop' }) + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
}

const pause = (seconds: number, cut: AbortSignal) =>
  new Promise<void>((go) => {
    const t = setTimeout(go, seconds * 1000)
    cut.addEventListener('abort', () => (clearTimeout(t), go()), { once: true })
  })

/** Models whose own budget for the day is spent, for everybody, until the time their place named ("resets 2026-12-30T00:00:00.000Z"). Kept in the visitor's browser, so that the next run begins with another one. */
const SPENT = 'bw-spent'
const spentModels = (): Record<string, number> => {
  try {
    return JSON.parse(localStorage.getItem(SPENT) ?? '{}') as Record<string, number>
  } catch {
    return {}
  }
}
const keyOf = (m: Served) => `${m.at} ${m.model}`
export function noteSpent(m: Served, text: string, now = Date.now()): void {
  const until = Date.parse(/\bresets? (?:at )?(\d{4}-\d\d-\d\dT[\d:.]+Z)/.exec(text)?.[1] ?? '')
  if (!(until > now)) return
  try {
    localStorage.setItem(SPENT, JSON.stringify({ ...Object.fromEntries(Object.entries(spentModels()).filter(([, t]) => t > now)), [keyOf(m)]: Math.min(until, now + 86_400_000) }))
  } catch {
    /* a browser that keeps nothing */
  }
}
/** The same models, those with a spent budget last. */
export function spentLast(models: readonly Served[], now = Date.now()): Served[] {
  const spent = spentModels()
  const out = (m: Served) => (spent[keyOf(m)] ?? 0) > now
  return [...models.filter((m) => !out(m)), ...models.filter(out)]
}

function pass(r: Relay, model: Served): void {
  r.models = r.models.filter((m) => m !== model)
  r.failed = true
}

/** One request to one model. */
const ask = ({ at, model, ticket }: Served, body: string, send: typeof fetch, signal: AbortSignal): Promise<Response> =>
  send(at, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(ticket ? { Authorization: `Bearer ${ticket}` } : {}) }, body: JSON.stringify({ ...JSON.parse(body), model }), signal })

/** One model call; `quit` ends it alone, when another model was quicker. A model that can't answer is passed over for the rest of the job; when the address has used up its allowance, or no model is left, the harness is ended. */
export async function modelCall(r: Relay, body: string, maxCalls: number, send: typeof fetch = fetch, quit?: AbortSignal): Promise<Response> {
  r.onCall?.()
  r.calling++
  try {
    return await answer(r, body, maxCalls, send, quit)
  } finally {
    r.calling--
  }
}

async function answer(r: Relay, body: string, maxCalls: number, send: typeof fetch, quit?: AbortSignal): Promise<Response> {
  if (!r.over && r.calls >= (r.most ?? maxCalls)) r.over = 'limit'
  while (!r.over && !quit?.aborted && r.models.length) {
    const now = r.models[0]!
    const { at, model, ticket } = now
    let res: Response
    try {
      res = await ask(now, body, send, quit ? AbortSignal.any([r.cut.signal, quit]) : r.cut.signal)
    } catch {
      if (!r.over && !quit?.aborted) pass(r, now)
      continue
    }
    if (res.ok) {
      r.calls++
      r.waits = 0
      r.answered = [...r.answered.filter((s) => s !== now), now]
      return res
    }
    const text = await res.text().catch(() => '')
    console.warn(`${model} answered ${res.status}: ${text.slice(0, 500)}`)
    noteSpent(now, text)
    const again = ticket && res.status === 429 ? Number(/"again":(\d+)/.exec(text)?.[1] ?? 0) : 0
    if (again && r.waits < MOST_WAITS) {
      r.waits++
      await pause(again, r.cut.signal)
      continue
    }
    // This code is the address's own allowance, for every model at that place. But it was seen once with the place answering again seconds later, so a second model there has to say it too.
    if (text.includes('PROMOTION_MODEL_LIMIT_REACHED')) {
      r.models = r.models.filter((m) => m !== now)
      if (r.limited === at || !r.models.some((m) => m.at === at)) {
        r.models = r.models.filter((m) => m.at !== at)
        r.spent = at
      }
      r.limited = at
      if (!r.models.length) r.over = r.failed ? 'models' : 'allowance'
    } else pass(r, now)
  }
  if (!quit?.aborted) r.over ??= 'models'
  return lastAnswer()
}

/** Whether a chat completion says or asks for anything, and came to its end. A model now and then thinks and then stops, and a harness takes that for the end of its work. */
export function hasTurn(body: string): boolean {
  const whole = body.trimStart().startsWith('{')
  let some = false
  let ended = whole
  for (const line of whole ? [body] : body.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim())) {
    if (line === '[DONE]') ended = true
    try {
      const c = JSON.parse(line).choices?.[0]
      const said = whole ? c?.message : c?.delta
      some ||= !!said?.content?.trim?.() || !!said?.tool_calls?.length
      ended ||= !!c?.finish_reason
    } catch {
      /* a comment */
    }
  }
  return some && ended
}

export const WORDLESS_MS = 40_000
/** The last model left is asked a second time only after so many times that. */
const ALONE = 3
/** How many models are asked for one step of a harness, one after the other. */
const MOST_ASKED = 4
/** After so many slow or empty answers in a run a model only goes last. */
const MOST_STRIKES = 2
const WORD = /"content":\s*"[^"\\\s]|"tool_calls":\s*\[\s*\{/

/** The whole text of an answer; `word` hears of the first word or step in it and of all that follows. Broken off, it is no answer. */
async function heard(res: Response, word: () => void): Promise<string> {
  if (!res.body) return ''
  const from = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let text = ''
  let said = false
  try {
    for (;;) {
      const { done, value } = await from.read()
      if (done) return text
      text += value
      // Only the new end is read, as a model may think for long.
      if ((said ||= WORD.test(text.slice(-value.length - 100)))) word()
    }
  } catch {
    return ''
  }
}

/**
 * A harness's model call. It gets each answer in one piece, and only one with something in it, as long as there is another to be had: an empty one is asked for again at the next
 * model, and when a model says nothing for long, or stops in the middle, the next one is asked beside it and the first good answer counts. `gone`: the harness waits no more (Pi gives up after five minutes).
 */
export async function harnessCall(r: Relay, body: string, maxCalls: number, send: typeof fetch = fetch, gone?: AbortSignal, wordless = WORDLESS_MS): Promise<Response> {
  r.calling++
  const strikes = (r.strikes ??= new Map())
  const order = r.models
  const tried: Served[] = []
  /** Behind all others for this step. */
  const later = (m: Served) => {
    tried.push(m)
    strikes.set(m, (strikes.get(m) ?? 0) + 1)
    if (r.models.includes(m)) r.models = [...r.models.filter((o) => o !== m), m]
  }
  const give = (text: string) => new Response(text, { headers: { 'Content-Type': text.trimStart().startsWith('{') ? 'application/json' : 'text/event-stream' } })
  try {
    for (;;) {
      const quit = new AbortController()
      const lonely = !r.models.some((m, i) => i && !tried.includes(m))
      const patience = wordless * (lonely ? ALONE : 1)
      let wait: ReturnType<typeof setTimeout> | undefined
      let word = () => {}
      const silent = new Promise<true>((go) => (word = () => (clearTimeout(wait), (wait = setTimeout(() => go(true), patience))))())
      const first = modelCall(r, body, maxCalls, send, AbortSignal.any([quit.signal, ...(gone ? [gone] : [])])).then(async (res) => (r.over ? '' : { text: await heard(res, word), by: r.answered.at(-1)! }))
      const slow = await Promise.race([first.then(() => false), silent])
      clearTimeout(wait)
      const lead = r.models[0]
      const next = r.models.find((m) => m !== lead && !tried.includes(m)) ?? (tried.includes(lead!) ? undefined : lead)
      if (slow && !r.over && !gone?.aborted && lead && next && r.calls + 1 < (r.most ?? maxCalls)) {
        console.warn(`${lead.model} has said nothing for ${patience / 1000} seconds, so ${next.model} is asked ${next === lead ? 'again' : 'too'}`)
        const beside = new AbortController()
        const second = ask(next, body, send, AbortSignal.any([r.cut.signal, beside.signal, ...(gone ? [gone] : [])])).then(async (res) => (res.ok ? (r.calls++, heard(res, () => {})) : '')).catch(() => '')
        const good = await Promise.race([
          second.then((text) => (hasTurn(text) ? text : first.then(() => undefined))),
          first.then((a) => (a && hasTurn(a.text) ? undefined : second.then((text) => (hasTurn(text) ? text : undefined)))),
        ])
        if (good && !r.over) {
          quit.abort()
          later(lead)
          r.answered = [...r.answered.filter((s) => s !== next), next]
          return give(good)
        }
        beside.abort()
        tried.push(next)
      }
      const got = await first
      if (!got || r.over || gone?.aborted) return lastAnswer()
      if (hasTurn(got.text)) return give(got.text)
      console.warn(`${got.by.model} answered with nothing`)
      later(got.by)
      if (tried.length >= MOST_ASKED || (tried.length > 1 && !r.models.some((m) => !tried.includes(m)))) return give(got.text)
    }
  } finally {
    // The best model leads again at the next step, unless it keeps doing this.
    const left = order.filter((m) => r.models.includes(m))
    const tired = (m: Served) => (strikes.get(m) ?? 0) >= MOST_STRIKES
    r.models = [...left.filter((m) => !tired(m)), ...left.filter(tired)]
    r.calling--
  }
}
