import { useCallback, useEffect, useRef, useState } from 'react'
import { httpsCallable } from 'firebase/functions'
import { functions } from '../firebase'
import { PERPLEXITY_ISSUER, PERPLEXITY_PENDING_KEY, challengeOf, cleanUrl, perplexityAuthUrl, randomToken, readReturn, type Pending } from '../council/openrouter-pkce'
import type { ConnectStatus } from './useOpenRouterConnect'

type PerplexityPending = Pending & { clientId: string; redirect: string }

const readPending = (): PerplexityPending | null => {
  try {
    return JSON.parse(sessionStorage.getItem(PERPLEXITY_PENDING_KEY) ?? 'null') as PerplexityPending | null
  } catch {
    return null
  }
}
const ours = () => readReturn(location.search, readPending(), Date.now(), { issuer: PERPLEXITY_ISSUER, what: 'Perplexity' })

/**
 * "Connect Perplexity" (Perplexity Computer's MCP OAuth): `connect()` has the server
 * register a client for this page's origin, then sends the browser to Perplexity with a
 * PKCE challenge. On the way back the connectPerplexity callable trades the code for tokens
 * server-side once the user is signed in; `held` updates through useSecrets.
 */
export function usePerplexityConnect(signedIn: boolean) {
  const [status, setStatus] = useState<ConnectStatus>(() => (ours() ? { state: 'connecting' } : { state: 'idle' }))
  const started = useRef(false)

  useEffect(() => {
    if (started.current) return
    const ret = ours()
    const pending = readPending()
    if (!ret || !pending || !signedIn) return
    started.current = true
    sessionStorage.removeItem(PERPLEXITY_PENDING_KEY)
    history.replaceState(null, '', cleanUrl(location.href))
    if ('error' in ret) {
      setStatus({ state: 'error', message: ret.error })
      return
    }
    httpsCallable<{ code: string; codeVerifier: string; clientId: string; redirectUri: string }, { hint: string }>(functions, 'connectPerplexity')({
      code: ret.code,
      codeVerifier: ret.verifier,
      clientId: pending.clientId,
      redirectUri: pending.redirect,
    })
      .then((r) => setStatus({ state: 'done', hint: r.data.hint }))
      .catch((err: { message?: string }) => setStatus({ state: 'error', message: err.message ?? 'could not connect Perplexity' }))
  }, [signedIn])

  const connect = useCallback(async () => {
    const redirect = `${location.origin}/`
    try {
      setStatus({ state: 'connecting' })
      const { data } = await httpsCallable<{ redirectUri: string }, { clientId: string }>(functions, 'perplexityConnectStart')({ redirectUri: redirect })
      const verifier = randomToken()
      const state = randomToken()
      sessionStorage.setItem(PERPLEXITY_PENDING_KEY, JSON.stringify({ verifier, state, at: Date.now(), clientId: data.clientId, redirect } satisfies PerplexityPending))
      location.assign(perplexityAuthUrl(data.clientId, redirect, await challengeOf(verifier), state))
    } catch (err) {
      setStatus({ state: 'error', message: (err as { message?: string }).message ?? 'could not start the Perplexity connect' })
    }
  }, [])

  return { status, connect }
}
