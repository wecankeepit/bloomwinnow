/**
 * How a web request of the harness gets from its worker to the page and back (run contract §19, `box.ts`): over a port of their own, the answer piece by piece, because not
 * every browser can hand a stream to another thread. No DOM here.
 */
export interface Wire {
  postMessage(message: unknown): void
  onmessage: ((e: MessageEvent) => void) | null
}
export type Out = (url: string, init: RequestInit) => Promise<Response>

type Ask = { id: number; url: string; method: string; headers: Array<[string, string]>; body?: ArrayBuffer }
type Said = { id: number; status: number; headers: Array<[string, string]> } | { id: number; part: Uint8Array } | { id: number; end: true } | { id: number; failed: string }

/** The page's side: `out` answers. */
export function serveFetch(port: Wire, out: Out): void {
  const open = new Map<number, AbortController>()
  port.onmessage = async (e: MessageEvent) => {
    if ('off' in e.data) return open.get(e.data.off)?.abort()
    const { id, url, method, headers, body } = e.data as Ask
    const cut = new AbortController()
    open.set(id, cut)
    const say = (m: Said) => port.postMessage(m)
    try {
      const r = await out(url, { method, headers, signal: cut.signal, ...(body ? { body } : {}) })
      say({ id, status: r.status, headers: [...r.headers] })
      if (r.body) for (const from = r.body.getReader(); ; ) {
        const { done, value } = await from.read()
        if (done) break
        say({ id, part: value })
      }
      say({ id, end: true })
    } catch (error) {
      say({ id, failed: String((error as Error)?.message ?? error) })
    } finally {
      open.delete(id)
    }
  }
}

/** A status that may have no body. */
const BARE = [204, 205, 304]

/** The worker's side: a `fetch` whose every request goes to the page. */
export function fetchOver(port: Wire): typeof fetch {
  let n = 0
  const open = new Map<number, (m: Said) => void>()
  port.onmessage = (e: MessageEvent) => open.get((e.data as Said).id)?.(e.data as Said)
  return async (input, init) => {
    const r = new Request(input, init)
    const body = ['GET', 'HEAD'].includes(r.method) ? undefined : await r.arrayBuffer()
    const id = ++n
    return new Promise<Response>((yes, no) => {
      let into: ReadableStreamDefaultController<Uint8Array> | undefined
      const fail = (error: unknown) => {
        open.delete(id)
        no(error)
        try {
          into?.error(error)
        } catch {
          /* it had ended */
        }
      }
      if (r.signal.aborted) return fail(r.signal.reason)
      r.signal.addEventListener('abort', () => (open.has(id) && port.postMessage({ off: id }), fail(r.signal.reason)), { once: true })
      open.set(id, (m) => {
        if ('status' in m) {
          const stream = new ReadableStream<Uint8Array>({ start: (c) => void (into = c), cancel: () => void open.delete(id) })
          yes(new Response(BARE.includes(m.status) ? null : stream, { status: m.status, headers: m.headers }))
        } else if ('part' in m) into?.enqueue(m.part)
        else if ('failed' in m) fail(new TypeError(m.failed))
        else {
          open.delete(id)
          into?.close()
        }
      })
      port.postMessage({ id, url: r.url, method: r.method, headers: [...r.headers], ...(body?.byteLength ? { body } : {}) } satisfies Ask)
    })
  }
}
