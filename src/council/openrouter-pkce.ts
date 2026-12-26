
export const OPENROUTER_AUTH = 'https://openrouter.ai/auth'
/** sessionStorage slot for the pending connect: verifier and state. */
export const PENDING_KEY = 'bloomwinnow.openrouter-pkce'

export interface Pending {
  verifier: string
  state: string
  /** ms since epoch; OpenRouter codes expire after 10 minutes. */
  at: number
}

export const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/** A random RFC 7636 verifier or state: 32 random bytes, 43 base64url characters. */
export const randomToken = () => base64url(crypto.getRandomValues(new Uint8Array(32)))

/** S256 challenge: base64url(SHA-256(verifier)). */
export async function challengeOf(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return base64url(new Uint8Array(digest))
}

/** The URL that sends the user to OpenRouter to approve a key for bloomwinnow. */
export function authUrl(callback: string, challenge: string, state: string): string {
  const q = new URLSearchParams({ callback_url: callback, code_challenge: challenge, code_challenge_method: 'S256', state })
  return `${OPENROUTER_AUTH}?${q}`
}

/**
 * Read a return from OpenRouter: the `code` and `state` it appended to the callback URL,
 * matched against the pending connect. Anything else (no pending connect, wrong state,
 * older than 10 minutes) is not ours to finish.
 */
export function readReturn(
  search: string,
  pending: Pending | null,
  now = Date.now(),
  { issuer, what = 'OpenRouter' }: { issuer?: string; what?: string } = {},
): { code: string; verifier: string } | { error: string } | null {
  const q = new URLSearchParams(search)
  const code = q.get('code')
  // A state that is not this flow's belongs to another connect in flight (OpenRouter vs Perplexity).
  if (!code || !pending || q.get('state') !== pending.state) return null
  // RFC 9207: a server that names its issuer must name the one we sent the user to.
  if (issuer && q.has('iss') && q.get('iss') !== issuer) return { error: `the ${what} connect came back from the wrong server; connect again` }
  if (now - pending.at > 10 * 60_000) return { error: `the ${what} connect expired; connect again` }
  return { code, verifier: pending.verifier }
}

/** The callback URL with the returned code and state removed. */
export function cleanUrl(href: string): string {
  const u = new URL(href)
  u.searchParams.delete('code')
  u.searchParams.delete('state')
  u.searchParams.delete('iss')
  return u.toString()
}

/**
 * "Connect Perplexity" (Perplexity Computer MCP OAuth, functions/src/pplxcomputer.ts): the
 * authorize URL for the client the server registered for this redirect.
 */
export const PERPLEXITY_ISSUER = 'https://www.perplexity.ai/rest/computer/mcp'
export const PERPLEXITY_PENDING_KEY = 'bloomwinnow.perplexity-pkce'
export function perplexityAuthUrl(clientId: string, redirect: string, challenge: string, state: string): string {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirect,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    scope: 'asi:query',
    resource: PERPLEXITY_ISSUER,
  })
  return `${PERPLEXITY_ISSUER}/authorize?${q}`
}
