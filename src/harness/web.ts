/**
 * What a harness in the pod reaches of the web (run contract §19): a public search service with a tool server of its own, asked by the page from the visitor's own address, without
 * a key. The harness speaks to it as to any tool server; nothing of ours searches. Only what the harness asks goes there.
 */
export const SEARCH = 'https://search.parallel.ai/mcp'
/** How long a request the search service could not take waits before it goes out again. */
const AGAIN_MS = [500, 1500]
/** Of a request in the pod only these go out. */
const PASSED = ['accept', 'content-type', 'mcp-session-id', 'mcp-protocol-version']

export async function searchCall(init: RequestInit, send: typeof fetch = fetch): Promise<Response> {
  const from = new Headers(init.headers)
  const headers = Object.fromEntries(PASSED.flatMap((k) => (from.get(k) ? [[k, from.get(k)!]] : [])))
  const body = init.body == null ? undefined : await new Response(init.body).text()
  const method = init.method ?? 'GET'
  for (let round = 0; ; round++) {
    const res = await send(SEARCH, { method, headers, body, credentials: 'omit', referrerPolicy: 'no-referrer' }).catch(() => undefined)
    if (res && res.status !== 429 && res.status < 500) return res
    // A harness asks for its tools once, at its start: without an answer then, its AI has no web for the whole question and says so.
    if (method !== 'POST' || round === AGAIN_MS.length) return res ?? new Response('the search service does not answer', { status: 502 })
    console.warn(`the search service ${res ? `answered ${res.status}` : 'did not answer'}, so it is asked again`)
    await new Promise((go) => setTimeout(go, AGAIN_MS[round]))
  }
}
