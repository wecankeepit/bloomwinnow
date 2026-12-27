import type { Firestore } from 'firebase-admin/firestore'
import type { Event, Turn } from './run-types.js'

export const API_STREAM = false
/** Where streaming works (and anything that may run past a minute). */
export const STREAM_BASE = 'https://us-central1-your-project-id.cloudfunctions.net/api/direct/v1'
/** The prefix the Hosting rewrite does not cover. */
export const DIRECT_PREFIX = '/direct'
/** On /direct/v1 every response is answered within this long of the request's arrival (the function's timeout is 90 s). */
export const DIRECT_DEADLINE_MS = 85_000
/** On /direct/v1 a hold may last this long (shortened to fit the deadline). */
export const DIRECT_MAX_WAIT_S = 80
/** A stream ends this long after the request arrived, with a final event pointing at GET /v1/runs. */
export const STREAM_END_MS = 80_000

/** The /v1 path a /direct/v1 request names, or undefined when it is not one. */
export function directPath(path: string): string | undefined {
  if (path === `${DIRECT_PREFIX}/v1` || path.startsWith(`${DIRECT_PREFIX}/v1/`)) return path.slice(DIRECT_PREFIX.length)
  return undefined
}

/** The 400 a stream asked for on /v1 answers. */
export const STREAM_ONLY_DIRECT = `streaming works only at ${STREAM_BASE} (the function's own URL): https://your-project-id.web.app holds a response until it ends and loses one that runs past a minute`

// ---------------------------------------------------------------- the text, as deltas

/**
 * The text sent so far, and what a new reading of it adds. A reading that extends what was
 * sent gives the new part; one that is still catching up (a prefix of it) gives nothing; one
 * that contradicts it (a retry or another host wrote different text) is a conflict: the
 * stream ends with an error rather than send text that does not follow what it sent.
 */
export class Deltas {
  sent = ''
  next(text: string): { delta: string } | { conflict: true } {
    if (text.startsWith(this.sent)) {
      const delta = text.slice(this.sent.length)
      this.sent = text
      return { delta }
    }
    if (this.sent.startsWith(text)) return { delta: '' }
    return { conflict: true }
  }
}

/** The respond event a single seat's stream follows: the latest (by seq) that has text, else none yet. */
export function followed<E extends Pick<Event, 'seq' | 'step' | 'response'>>(events: E[]): E | undefined {
  return [...events]
    .filter((e) => e.step === 'respond' && !!e.response?.text)
    .sort((a, b) => a.seq - b.seq)
    .at(-1)
}

// ---------------------------------------------------------------- what is written

/** One server-sent event (`name` adds an `event:` line). */
export const sse = (data: unknown, name?: string) => `${name ? `event: ${name}\n` : ''}data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`

/** OpenAI's chat.completion.chunk. */
export function chunk(o: { id: string; created: number; model: string; delta: Record<string, unknown>; finish?: string | null; usage?: unknown; includeUsage?: boolean; noChoices?: boolean }) {
  return {
    id: o.id,
    object: 'chat.completion.chunk',
    created: o.created,
    model: o.model,
    choices: o.noChoices ? [] : [{ index: 0, delta: o.delta, finish_reason: o.finish ?? null, logprobs: null }],
    ...(o.includeUsage ? { usage: o.usage ?? null } : {}),
  }
}

// ---------------------------------------------------------------- watching a run

export type WatchedEvent = Event & { id: string }
export interface RunSnapshot {
  turn?: Turn
  events: WatchedEvent[]
}
/** Calls `on` with the run as it changes (the turn and its events, or its respond events only); returns how to stop. */
export type Watch = (db: Firestore, cid: string, tid: string, o: { respondOnly: boolean }, on: (s: RunSnapshot) => void, failed: (e: Error) => void) => () => void

/** Firestore listeners on the turn and its events (a read per change, not per poll). */
export const watchRun: Watch = (db, cid, tid, o, on, failed) => {
  const tref = db.doc(`conversations/${cid}/turns/${tid}`)
  const q = o.respondOnly ? tref.collection('events').where('step', '==', 'respond') : tref.collection('events')
  const snap: RunSnapshot = { events: [] }
  let haveTurn = false
  let haveEvents = false
  const emit = () => haveTurn && haveEvents && on({ turn: snap.turn, events: snap.events })
  const a = tref.onSnapshot((s) => {
    snap.turn = s.data() as Turn | undefined
    haveTurn = true
    emit()
  }, failed)
  const b = q.onSnapshot((s) => {
    snap.events = s.docs.map((d) => ({ ...(d.data() as Event), id: d.id }))
    haveEvents = true
    emit()
  }, failed)
  return () => {
    a()
    b()
  }
}

// ---------------------------------------------------------------- the two streams

export interface StreamRes {
  status(n: number): unknown
  setHeader(k: string, v: string): unknown
  flushHeaders(): void
  write(s: string): unknown
  end(): void
}

const FINISHED = new Set(['done', 'error'])

function open(res: StreamRes, headers: Record<string, string>) {
  res.status(200)
  res.setHeader('Content-Type', 'text/event-stream')
  res.setHeader('Cache-Control', 'no-store')
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v)
  res.flushHeaders()
}

/** Runs until `stop` is called by one of the callbacks, the client leaves, or `until`; resolves when the stream has ended. */
function drive(o: {
  until: number
  closed: { on(ev: 'close', f: () => void): unknown }
  watch: (on: (s: RunSnapshot) => void, failed: (e: Error) => void) => () => void
  step: (s: RunSnapshot, end: () => void) => void
  timeout: () => void
  failed: (e: Error) => void
}): Promise<void> {
  return new Promise((resolve) => {
    let over = false
    let unsub: (() => void) | undefined
    const end = () => {
      if (over) return
      over = true
      clearTimeout(timer)
      unsub?.()
      resolve()
    }
    const timer = setTimeout(() => {
      if (over) return
      o.timeout()
      end()
    }, Math.max(0, o.until - Date.now()))
    o.closed.on('close', end)
    unsub = o.watch(
      (s) => {
        if (!over) o.step(s, end)
      },
      (e) => {
        if (over) return
        o.failed(e)
        end()
      },
    )
    if (over) unsub()
  })
}

/**
 * POST /direct/v1/chat/completions with stream: true, once the turn exists: the first chunk
 * (the role) at once, then each new piece of the seat's text as a delta, the last with
 * finish_reason, a usage chunk when asked for and reported, then `[DONE]`. A failed turn, or
 * text that contradicts what was sent, ends with an OpenAI-style error event (no `[DONE]`).
 */
export async function streamChat(
  res: StreamRes,
  closed: { on(ev: 'close', f: () => void): unknown },
  o: {
    cid: string
    tid: string
    model: string
    created: number
    includeUsage: boolean
    until: number
    watch: (on: (s: RunSnapshot) => void, failed: (e: Error) => void) => () => void
    /** chat.ts completionOf: the finished turn's answer or its error. */
    complete: (turn: Turn, events: WatchedEvent[]) => { status: number; body: Record<string, unknown> }
  },
): Promise<void> {
  const run = `${o.cid}/${o.tid}`
  const base = { id: run, created: o.created, includeUsage: o.includeUsage }
  let model = o.model
  const send = (x: unknown) => res.write(sse(x))
  const error = (message: string, code: string, status = 'server_error') => send({ error: { message, type: status, code, run } })
  open(res, { 'x-bloomwinnow-run': run })
  send(chunk({ ...base, model, delta: { role: 'assistant', content: '' } }))
  const text = new Deltas()
  await drive({
    until: o.until,
    closed,
    watch: o.watch,
    step: (s, end) => {
      const ev = followed(s.events)
      if (ev) {
        model = ev.to?.entry ?? ev.response?.model ?? ev.to?.model ?? model
        const d = text.next(ev.response.text)
        if ('conflict' in d) {
          error(`the answer's text was rewritten after part of it was sent (a retry or another host); read the whole answer with GET /v1/runs/${run}`, 'text-rewritten')
          res.end()
          return end()
        }
        if (d.delta) send(chunk({ ...base, model, delta: { content: d.delta } }))
      }
      if (!s.turn || !FINISHED.has(s.turn.status)) return
      const done = o.complete(s.turn, s.events)
      if (done.status !== 200) {
        send(done.body)
        res.end()
        return end()
      }
      const body = done.body as { model: string; choices: Array<{ message: { content: string }; finish_reason: string }>; usage?: unknown }
      model = body.model
      const rest = text.next(body.choices[0]!.message.content)
      if ('conflict' in rest) {
        error(`the answer's final text does not follow what was sent; read the whole answer with GET /v1/runs/${run}`, 'text-rewritten')
        res.end()
        return end()
      }
      if (rest.delta) send(chunk({ ...base, model, delta: { content: rest.delta } }))
      send(chunk({ ...base, model, delta: {}, finish: body.choices[0]!.finish_reason }))
      if (o.includeUsage && body.usage) send(chunk({ ...base, model, delta: {}, noChoices: true, usage: body.usage }))
      res.write(sse('[DONE]'))
      res.end()
      end()
    },
    timeout: () => {
      error(`the run is still going; this stream ends here, before the function's time runs out: read it with GET /v1/runs/${run}?wait=45`, 'still-running')
      res.end()
    },
    failed: (e) => {
      error(`watching the run failed (${e.message}); read it with GET /v1/runs/${run}`, 'watch-failed')
      res.end()
    },
  })
}

/**
 * GET /direct/v1/runs/{cid}/{tid}/events, once the run is known to be the caller's: `turn`
 * events for the turn's status, `event` events per event id (new: its fields and text; then
 * status changes and text deltas; text that was rewritten rather than extended: the whole
 * text with `replaced: true`), and, when the run ends, `run` with the run's view, then `done`.
 */
export async function streamEvents(
  res: StreamRes,
  closed: { on(ev: 'close', f: () => void): unknown },
  o: {
    cid: string
    tid: string
    until: number
    watch: (on: (s: RunSnapshot) => void, failed: (e: Error) => void) => () => void
    view: () => Promise<unknown>
  },
): Promise<void> {
  const run = `${o.cid}/${o.tid}`
  open(res, { 'x-bloomwinnow-run': run })
  let status: string | undefined
  const seen = new Map<string, { status: string; text: Deltas }>()
  let finishing = false
  await drive({
    until: o.until,
    closed,
    watch: o.watch,
    step: (s, end) => {
      if (finishing) return
      for (const e of [...s.events].sort((a, b) => a.seq - b.seq)) {
        const text = e.response?.text ?? ''
        const had = seen.get(e.id)
        if (!had) {
          const t = new Deltas()
          t.next(text)
          seen.set(e.id, { status: e.status, text: t })
          res.write(sse({ id: e.id, seq: e.seq, step: e.step, peerId: e.to?.peerId, model: e.to?.entry ?? e.to?.model, host: e.to?.host, status: e.status, delta: text, ...(e.error ? { error: e.error } : {}) }, 'event'))
          continue
        }
        const d = had.text.next(text)
        const changed = e.status !== had.status
        if ('conflict' in d) {
          had.text = new Deltas()
          had.text.next(text)
          had.status = e.status
          res.write(sse({ id: e.id, status: e.status, text, replaced: true, ...(e.error ? { error: e.error } : {}) }, 'event'))
        } else if (d.delta || changed) {
          had.status = e.status
          res.write(sse({ id: e.id, ...(changed ? { status: e.status } : {}), ...(d.delta ? { delta: d.delta } : {}), ...(changed && e.error ? { error: e.error } : {}) }, 'event'))
        }
      }
      const now = s.turn?.status
      if (now && now !== status) {
        status = now
        res.write(sse({ status: now }, 'turn'))
      }
      if (now && FINISHED.has(now)) {
        finishing = true
        o.view()
          .then((v) => res.write(sse(v, 'run')))
          .catch(() => res.write(sse({ id: run, status: now, finished: true }, 'run')))
          .finally(() => {
            res.write(sse('[DONE]', 'done'))
            res.end()
            end()
          })
      }
    },
    timeout: () => {
      res.write(sse({ message: `the run is still going; this stream ends here: read it with GET /v1/runs/${run}?wait=45`, run }, 'timeout'))
      res.end()
    },
    failed: (e) => {
      res.write(sse({ message: `watching the run failed (${e.message}); read it with GET /v1/runs/${run}`, run }, 'error'))
      res.end()
    },
  })
}
