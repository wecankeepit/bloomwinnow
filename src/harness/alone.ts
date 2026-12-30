/**
 * A question that brings everything its answer needs (run contract §19, `answer` with `tools: 'none'`): one model call made by the page, with no harness, no computer and
 * no web. No DOM here.
 */
import { endRelay, modelCall, newRelay, type Relay, type Served } from './relay'
import { WorkFailed } from './work'

/** How long one model gets for a long question and a long answer before the next is asked, and how many are asked. */
export const EACH_MS = 180_000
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

/** Asks one model after the other until one has given a whole answer; a cut one stands only when no other came. `using` hears of each call, so that a stop reaches it. */
export async function alone(prompt: string, models: readonly Served[], using: (r: Relay) => void, { send, each = EACH_MS }: { send?: typeof fetch; each?: number } = {}): Promise<{ reply: string; model: string; cut: boolean }> {
  let left = [...models]
  let half: { reply: string; model: string; cut: boolean } | undefined
  for (let n = 0; n < MOST_TRIES && left.length; n++) {
    const relay = newRelay(left)
    using(relay)
    const timer = setTimeout(() => endRelay(relay, 'limit'), each)
    const res = await modelCall(relay, JSON.stringify({ messages: [{ role: 'user', content: prompt }], stream: true }), 1, send)
    // With `over` set this early there is no answer in it, only the words that end a harness.
    const got = relay.over ? undefined : await read(res).catch(() => undefined)
    clearTimeout(timer)
    if (relay.over === 'stopped') throw new WorkFailed('stopped', 'Stopped.')
    if (relay.over === 'allowance' && !half) throw new WorkFailed('allowance', 'The free AI allowance of your internet address is used up for now. It comes back within the hour.')
    const by = relay.models[0]
    if (got?.text.trim() && by) {
      const said = { reply: got.text, model: by.model, cut: got.cut }
      if (!got.cut) return said
      half ??= said
    }
    left = relay.models.slice(1)
  }
  if (half) return half
  throw new WorkFailed('failed', 'No free AI model is answering right now.')
}
