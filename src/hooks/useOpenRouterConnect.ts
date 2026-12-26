import { useCallback, useEffect, useRef, useState } from 'react'
import { httpsCallable } from 'firebase/functions'
import { functions } from '../firebase'
import { PENDING_KEY, authUrl, challengeOf, cleanUrl, randomToken, readReturn, type Pending } from '../council/openrouter-pkce'

export type ConnectStatus = { state: 'idle' } | { state: 'connecting' } | { state: 'done'; hint: string } | { state: 'error'; message: string }

const readPending = (): Pending | null => {
  try {
    return JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? 'null') as Pending | null
  } catch {
    return null
  }
}

/**
 * "Connect OpenRouter": `connect()` sends the browser to OpenRouter; on the way back the
 * returned code is exchanged by the connectOpenRouter callable once the user is signed
 * in (the key is stored like a pasted one, and `held` updates through useSecrets).
 */
export function useOpenRouterConnect(signedIn: boolean) {
  const [status, setStatus] = useState<ConnectStatus>(() => (readReturn(location.search, readPending()) ? { state: 'connecting' } : { state: 'idle' }))
  const started = useRef(false)

  useEffect(() => {
    if (started.current) return
    const ret = readReturn(location.search, readPending())
    if (!ret) return
    // Wait for the signed-in account to come back after the redirect.
    if (!signedIn) return
    started.current = true
    sessionStorage.removeItem(PENDING_KEY)
    history.replaceState(null, '', cleanUrl(location.href))
    if ('error' in ret) {
      setStatus({ state: 'error', message: ret.error })
      return
    }
    httpsCallable<{ code: string; codeVerifier: string }, { hint: string }>(functions, 'connectOpenRouter')({ code: ret.code, codeVerifier: ret.verifier })
      .then((r) => setStatus({ state: 'done', hint: r.data.hint }))
      .catch((err: { message?: string }) => setStatus({ state: 'error', message: err.message ?? 'could not connect OpenRouter' }))
  }, [signedIn])

  const connect = useCallback(async () => {
    const verifier = randomToken()
    const state = randomToken()
    sessionStorage.setItem(PENDING_KEY, JSON.stringify({ verifier, state, at: Date.now() } satisfies Pending))
    // The callback is this page's origin (your-project-id.web.app in production); OpenRouter appends ?code=&state=.
    location.assign(authUrl(`${location.origin}/`, await challengeOf(verifier), state))
  }, [])

  return { status, connect }
}
