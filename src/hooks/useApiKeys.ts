/**
 * bloomwinnow API keys (backend api/slice1 bffd9c3, §15.15 acting e3612c2): the held keys, live
 * from users/{uid}.apiKeys (owner-readable), and the callables. Signed-in accounts only; undefined otherwise. The new
 * key is returned to the caller and never kept here: the panel holds it while open.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { doc, onSnapshot } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { db, functions } from '../firebase'
import { NOT_YET_ACTING, actingProbe, heldKeys, keyError, type ActingKind, type HeldKey } from '../council/api-keys'

export interface ApiKeysControl {
  keys: HeldKey[]
  /** The new key (shown once) or a plain line why not. */
  create: (label: string) => Promise<{ key: string; hint: string; label: string } | { error: string }>
  /** null, or a plain line why not. */
  revoke: (id: string) => Promise<string | null>
  /** Set a key's daily ceiling (a whole number 1..MAX_DAILY_LIMIT, checked by the caller): null, or a plain line why not. */
  setLimit: (id: string, dailyLimit: number) => Promise<string | null>
  /**
   * §15.15 whether a key's acting can be set: 'checking' until the one probe answers, 'on', or
   * the line the rows say instead (acting through the API switched off, or the callable missing).
   */
  acting: 'checking' | 'on' | { off: string }
  /** Set what a key may switch on when a seat acts, and its acting turns a day (checked by the caller): null, or a plain line why not. */
  setActing: (id: string, kinds: ActingKind[], actingLimit: number) => Promise<string | null>
}

/**
 * Dev only: `?apikeys=fixture` fakes two held keys (one made before the ceiling, so without a
 * dailyLimit) and the three callables (no Firebase), to see the block's states as a signed-in
 * account (whatever the page's own account); `?apikeys=missing` fakes callables that do not
 * exist yet; `?apikeys=nolimit` fakes live keys with setApiKeyLimit (and setApiKeyActing) not
 * deployed yet; `?apikeys=acting` is the fixture with acting through the API switched on (one key
 * already allowed browser), where `?apikeys=fixture` has it switched off as it is today;
 * `?apikeys=anon` shows the anonymous block.
 */
const FIXTURE = import.meta.env.DEV ? new URLSearchParams(location.search).get('apikeys') : null

export function useApiKeys(uid: string | undefined, anonymous: boolean): ApiKeysControl | undefined {
  // FIXTURE is fixed for the page's life (a constant in a production build), so the hook order never changes.
  const fixture = FIXTURE ? useApiKeysFixture(FIXTURE !== 'anon') : undefined // eslint-disable-line react-hooks/rules-of-hooks
  const live = useApiKeysLive(FIXTURE ? undefined : uid, anonymous)
  return FIXTURE ? fixture : live
}

function useApiKeysLive(uid: string | undefined, anonymous: boolean): ApiKeysControl | undefined {
  const [keys, setKeys] = useState<HeldKey[]>([])
  const on = !!uid && !anonymous
  useEffect(() => {
    setKeys([])
    if (!on) return
    return onSnapshot(
      doc(db, 'users', uid!),
      (s) => setKeys(heldKeys(s.data()?.apiKeys)),
      () => setKeys([]),
    )
  }, [uid, on])
  const create = useCallback(async (label: string) => {
    try {
      const r = await httpsCallable<{ label?: string }, { id: string; key: string; label: string; hint: string }>(functions, 'createApiKey')(label.trim() ? { label: label.trim() } : {})
      return { key: r.data.key, hint: r.data.hint, label: r.data.label }
    } catch (e) {
      return { error: keyError(e, 'create', navigator.onLine) }
    }
  }, [])
  const revoke = useCallback(async (id: string) => {
    try {
      await httpsCallable<{ id: string }, { ok: true }>(functions, 'revokeApiKey')({ id })
      return null
    } catch (e) {
      return keyError(e, 'revoke', navigator.onLine)
    }
  }, [])
  const setLimit = useCallback(async (id: string, dailyLimit: number) => {
    try {
      await httpsCallable<{ id: string; dailyLimit: number }, { id: string; dailyLimit: number }>(functions, 'setApiKeyLimit')({ id, dailyLimit })
      return null
    } catch (e) {
      return keyError(e, 'limit', navigator.onLine)
    }
  }, [])
  const [acting, setActingState] = useState<ApiKeysControl['acting']>('checking')
  useEffect(() => {
    setActingState('checking')
    if (!on) return
    let live = true
    // The probe: no key, so it is refused before anything is read (see actingProbe).
    httpsCallable(functions, 'setApiKeyActing')({ id: '', acting: [] }).then(
      () => live && setActingState('on'),
      (e) => live && setActingState(actingProbe(e)),
    )
    return () => {
      live = false
    }
  }, [on, uid])
  const setActing = useCallback(async (id: string, kinds: ActingKind[], actingLimit: number) => {
    try {
      await httpsCallable<{ id: string; acting: ActingKind[]; actingLimit: number }, { id: string; acting: string[]; actingLimit: number }>(functions, 'setApiKeyActing')({ id, acting: kinds, actingLimit })
      return null
    } catch (e) {
      const line = keyError(e, 'acting', navigator.onLine)
      if (line === NOT_YET_ACTING) setActingState({ off: line })
      return line
    }
  }, [])
  return useMemo(() => (on ? { keys, create, revoke, setLimit, acting, setActing } : undefined), [on, keys, create, revoke, setLimit, acting, setActing])
}

/** What a missing callable gives in the browser (the 404 page has no CORS headers; the SDK's status 0). */
const MISSING = { code: 'functions/internal', message: 'internal [0]' }
/** What setApiKeyActing says while acting through the API is switched off (today). */
const ACTING_OFF = { code: 'functions/failed-precondition', message: `${NOT_YET_ACTING} [400]` }

function useApiKeysFixture(on: boolean): ApiKeysControl | undefined {
  // Read through heldKeys as the live list is: the first key has no dailyLimit (made before the ceiling).
  const [keys, setKeys] = useState<HeldKey[]>(() =>
    heldKeys({
      ['a'.repeat(64)]: { label: 'sample program', hint: '…Qx7k', createdAt: Date.now() - 3 * 86_400_000 },
      ['b'.repeat(64)]: { label: '', hint: '…m2Pz', createdAt: Date.now() - 40 * 60_000, dailyLimit: 120, ...(FIXTURE === 'acting' ? { acting: ['browser'], actingLimit: 10 } : {}) },
    }),
  )
  const create = useCallback(async (label: string) => {
    await new Promise((r) => setTimeout(r, 300))
    if (FIXTURE === 'missing') return { error: keyError(MISSING, 'create') }
    const rand = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[b % 64]).join('')
    const key = `bw_${rand(43)}`
    const hint = `…${key.slice(-4)}`
    const id = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('')
    setKeys((k) => [...heldKeys({ [id]: { label: label.trim().slice(0, 80), hint, createdAt: Date.now(), dailyLimit: 40 } }), ...k])
    return { key, hint, label: label.trim().slice(0, 80) }
  }, [])
  const revoke = useCallback(async (id: string) => {
    await new Promise((r) => setTimeout(r, 300))
    if (FIXTURE === 'missing') return keyError(MISSING, 'revoke')
    setKeys((k) => k.filter((x) => x.id !== id))
    return null
  }, [])
  const setLimit = useCallback(async (id: string, dailyLimit: number) => {
    await new Promise((r) => setTimeout(r, 300))
    if (FIXTURE === 'missing' || FIXTURE === 'nolimit') return keyError(MISSING, 'limit')
    setKeys((k) => k.map((x) => (x.id === id ? { ...x, dailyLimit } : x)))
    return null
  }, [])
  const actingError = FIXTURE === 'missing' || FIXTURE === 'nolimit' ? MISSING : FIXTURE === 'acting' ? null : ACTING_OFF
  const [acting, setActingState] = useState<ApiKeysControl['acting']>('checking')
  useEffect(() => {
    const t = setTimeout(() => setActingState(actingError ? actingProbe(actingError) : 'on'), 400)
    return () => clearTimeout(t)
  }, [actingError])
  const setActing = useCallback(
    async (id: string, kinds: ActingKind[], actingLimit: number) => {
      await new Promise((r) => setTimeout(r, 300))
      if (actingError) return keyError(actingError, 'acting')
      setKeys((k) => k.map((x) => (x.id === id ? { ...x, acting: kinds, actingLimit } : x)))
      return null
    },
    [actingError],
  )
  return useMemo(() => (on ? { keys, create, revoke, setLimit, acting, setActing } : undefined), [on, keys, create, revoke, setLimit, acting, setActing])
}
