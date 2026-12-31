/**
 * A question that brings everything its answer needs (run contract §19, `answer` with `tools: 'none'`): one model call made by the page, with no harness, no computer and
 * no web. No DOM here.
 */
import { endRelay, modelCall, newRelay, type Relay, type Served } from './relay'
import { WorkFailed } from './work'

export const BESIDE_MS = 60_000
/** How long one model gets in all. With three of them the last ends after 7 minutes, before wikiware.me's own limit of 9. */
export const EACH_MS = 300_000
/** How many models may take the question. One that refuses it at once doesn't count. */
const MOST_TRIES = 3

/** The text of a chat completion, streamed or whole. `cut`: it ran into the model's own length limit, or the stream broke off before its end. */
export async function read(res: Response): Promise<{ text: string; cut: boolean }> {
  const body = await res.text()
  const whole = body.trimStart().startsWith('{')
  const parts = whole ? [body] : body.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5))
  let text = ''
  let end: unknown
  for (const p of parts) {
    try {
      const c = JSON.parse(p).choices?.[0]
      text += (whole ? c?.message : c?.delta)?.content ?? ''
      end = c?.finish_reason ?? end
    } catch {
      /* "[DONE]", a comment, or half a line */
    }
  }
  return { text, cut: end !== 'stop' }
}

/**
 * The first whole answer of up to three models. The next one is asked as soon as one has failed, and beside one that takes long; a cut answer stands only when no whole one came.
 * What a model had said when its time ran out is not given: wikiware.me takes any answer for a whole one. `using` hears of each call, so that a stop reaches it.
 */
export async function alone(prompt: string, models: readonly Served[], using: (r: Relay) => void, { send, each = EACH_MS, beside = BESIDE_MS }: { send?: typeof fetch; each?: number; beside?: number } = {}): Promise<{ reply: string; model: string; cut: boolean }> {
  const body = JSON.stringify({ messages: [{ role: 'user', content: prompt }], stream: true })
  let left = [...models]
  let half: { reply: string; model: string; cut: boolean } | undefined
  /** Models that took the question and are done with it. */
  let taken = 0
  /** Places where a model said that this address's allowance is used up. A second one there has to say it too (`answer` in relay.ts). */
  const limited = new Set<string>()
  let spent = false
  let failed = false
  const running = new Map<Relay, Promise<{ relay: Relay; by: Served; got?: { text: string; cut: boolean } }>>()
  const begin = (by: Served) => {
    const relay = newRelay([by])
    using(relay)
    const timer = setTimeout(() => endRelay(relay, 'limit'), each)
    const work = async () => {
      const res = await modelCall(relay, body, 1, send)
      // With `over` set this early there is no answer in it, only the words that end a harness.
      const got = relay.over ? undefined : await read(res).catch(() => undefined)
      clearTimeout(timer)
      return { relay, by, got: relay.over ? undefined : got }
    }
    running.set(relay, work())
  }
  try {
    for (let next = true; ; ) {
      const more = left.length > 0 && taken + running.size < MOST_TRIES
      if (more && next) {
        next = false
        begin(left.shift()!)
        continue
      }
      if (!running.size) break
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<undefined>((go) => more && (timer = setTimeout(() => go(undefined), beside)))
      const end = await Promise.race([...running.values(), late])
      clearTimeout(timer)
      next = true
      if (!end) continue
      const { relay, by, got } = end
      running.delete(relay)
      if (relay.over === 'stopped') throw new WorkFailed('stopped', 'Stopped.')
      if (relay.calls || relay.over === 'limit') taken++
      if (relay.over === 'allowance') {
        if (limited.has(by.at)) {
          left = left.filter((m) => m.at !== by.at)
          spent = true
        }
        limited.add(by.at)
      } else if (relay.over === 'models') failed = true
      if (got?.text.trim()) {
        const said = { reply: got.text, model: by.model, cut: got.cut }
        if (!got.cut) return said
        half ??= said
      }
    }
  } finally {
    for (const relay of running.keys()) endRelay(relay, 'limit')
  }
  if (half) return half
  if (limited.size && !failed && (spent || !taken)) throw new WorkFailed('allowance', 'The free AI allowance of your internet address is used up for now. It comes back within the hour.')
  throw new WorkFailed('failed', 'No free AI model is answering right now.')
}
