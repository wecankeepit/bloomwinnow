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

function pass(r: Relay): void {
  r.models.shift()
  r.failed = true
}

/** One model call. A model that can't answer is passed over for the rest of the job; when the address has used up its allowance, or no model is left, the harness is ended. */
export async function modelCall(r: Relay, body: string, maxCalls: number, send: typeof fetch = fetch): Promise<Response> {
  r.onCall?.()
  r.calling++
  try {
    return await answer(r, body, maxCalls, send)
  } finally {
    r.calling--
  }
}

async function answer(r: Relay, body: string, maxCalls: number, send: typeof fetch): Promise<Response> {
  if (!r.over && r.calls >= (r.most ?? maxCalls)) r.over = 'limit'
  while (!r.over && r.models.length) {
    const now = r.models[0]!
    const { at, model, ticket } = now
    let res: Response
    try {
      res = await send(at, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(ticket ? { Authorization: `Bearer ${ticket}` } : {}) }, body: JSON.stringify({ ...JSON.parse(body), model }), signal: r.cut.signal })
    } catch {
      if (!r.over) pass(r)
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
    const again = ticket && res.status === 429 ? Number(/"again":(\d+)/.exec(text)?.[1] ?? 0) : 0
    if (again && r.waits < MOST_WAITS) {
      r.waits++
      await pause(again, r.cut.signal)
      continue
    }
    // This code is the address's own allowance, for every model at that place. But it was seen once with the place answering again seconds later, so a second model there has to say it too.
    if (text.includes('PROMOTION_MODEL_LIMIT_REACHED')) {
      r.models.shift()
      if (r.limited === at || !r.models.some((m) => m.at === at)) {
        r.models = r.models.filter((m) => m.at !== at)
        r.spent = at
      }
      r.limited = at
      if (!r.models.length) r.over = r.failed ? 'models' : 'allowance'
    } else pass(r)
  }
  r.over ??= 'models'
  return lastAnswer()
}
