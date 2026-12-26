import { useCallback, useEffect, useState } from 'react'
import { doc, onSnapshot } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { db, functions } from '../firebase'
import type { SecretKind } from '../council/catalog'

/** One stored key as the client sees it (functions/src/keyring.ts HeldView): never its value. */
export interface HeldKey {
  id: string
  label: string
  hint: string
  isDefault: boolean
}

/** A kind the user holds: the default key's hint, and every key (older docs have hint only). */
export interface Held {
  hint: string
  keys?: HeldKey[]
}

/** Consumer plans the account holds (users/{uid}.subscriptions); no secrets. */
export type SubscriptionKind = 'google' | 'openai' | 'anthropic' | 'nous' | 'opencode'
export type Subscriptions = Partial<Record<SubscriptionKind, true>>

/** One line of a paste-all report: a label and last-4 hint, never the key. */
export interface PasteLine {
  line: number
  label: string
  kind?: SecretKind
  status: 'stored' | 'failed' | 'unrecognized'
  reason?: string
  last4?: string
}

const call = async <T,>(name: string, data: unknown): Promise<T> => (await httpsCallable<unknown, T>(functions, name)(data)).data

export function useSecrets(uid: string | undefined) {
  const [held, setHeld] = useState<Partial<Record<SecretKind, Held>>>({})
  const [subscriptions, setSubs] = useState<Subscriptions>({})

  useEffect(() => {
    setHeld({})
    setSubs({})
    if (!uid) return
    return onSnapshot(
      doc(db, 'users', uid),
      (snap) => {
        setHeld((snap.data()?.held as Partial<Record<SecretKind, Held>>) ?? {})
        setSubs((snap.data()?.subscriptions as Subscriptions) ?? {})
      },
      (err) => console.error('secrets snapshot', err),
    )
  }, [uid])

  /** Verifies against the provider and stores server-side. Resolves to an error message, or null on success. */
  const addSecret = useCallback(async (kind: SecretKind, value: string, label?: string): Promise<string | null> => {
    try {
      await call('storeSecret', { kind, value, ...(label ? { label } : {}) })
      return null
    } catch (err) {
      return (err as { message?: string }).message ?? 'verification failed'
    }
  }, [])

  /** Remove one key, or every key of the kind when no id is given. */
  const removeSecret = useCallback(async (kind: SecretKind, id?: string) => {
    await call('removeSecret', { kind, ...(id ? { id } : {}) })
  }, [])

  const setDefaultSecret = useCallback(async (kind: SecretKind, id: string) => {
    await call('setDefaultSecret', { kind, id })
  }, [])

  /** Paste-all: parsed, verified and stored server-side; the report has labels and last-4 only. */
  const pasteSecrets = useCallback(async (text: string): Promise<{ report: PasteLine[] } | { error: string }> => {
    try {
      return await call<{ report: PasteLine[] }>('pasteSecrets', { text })
    } catch (err) {
      return { error: (err as { message?: string }).message ?? 'could not read the paste' }
    }
  }, [])

  const setSubscriptions = useCallback(async (next: Subscriptions) => {
    await call('setSubscriptions', { subscriptions: next })
  }, [])

  return { held, subscriptions, addSecret, removeSecret, setDefaultSecret, pasteSecrets, setSubscriptions }
}
