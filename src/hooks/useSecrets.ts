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

  /** Remove one key, or every key of the kind when no id is given. */
  const removeSecret = useCallback(async (kind: SecretKind, id?: string) => {
    await call('removeSecret', { kind, ...(id ? { id } : {}) })
  }, [])

  const setDefaultSecret = useCallback(async (kind: SecretKind, id: string) => {
    await call('setDefaultSecret', { kind, id })
  }, [])

  const setSubscriptions = useCallback(async (next: Subscriptions) => {
    await call('setSubscriptions', { subscriptions: next })
  }, [])

  return { held, subscriptions, removeSecret, setDefaultSecret, setSubscriptions }
}
