/**
 * What a harness in the pod reaches of the web (run contract §19): a public search service with a tool server of its own, asked by the page from the visitor's own address, without
 * a key. The harness speaks to it as to any tool server; nothing of ours searches. Only what the harness asks goes there.
 */
export const SEARCH = 'https://search.parallel.ai/mcp'
/** Of a request in the pod only these go out. */
const PASSED = ['accept', 'content-type', 'mcp-session-id', 'mcp-protocol-version']

export async function searchCall(init: RequestInit, send: typeof fetch = fetch): Promise<Response> {
  const from = new Headers(init.headers)
  const headers = Object.fromEntries(PASSED.flatMap((k) => (from.get(k) ? [[k, from.get(k)!]] : [])))
  const body = init.body == null ? undefined : await new Response(init.body).text()
  try {
    return await send(SEARCH, { method: init.method ?? 'GET', headers, body, credentials: 'omit', referrerPolicy: 'no-referrer' })
  } catch {
    return new Response('the search service does not answer', { status: 502 })
  }
}
