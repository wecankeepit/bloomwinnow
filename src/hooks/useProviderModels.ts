import { useEffect, useState, useSyncExternalStore } from 'react'
import { httpsCallable } from 'firebase/functions'
import { functions } from '../firebase'
import { findProvider } from '../../functions/src/providers'
import { findRoot, findRoute } from '../council/catalog'
import type { Peer } from '../council/council'
import { hasProviderModels, providerModelsVersion, setProviderModels, subscribeProviderModels, type ProviderModel } from '../council/provider-models'

/** Changes whenever a provider's model list arrives, so fills and pickers re-read it. */
export const useProviderModelsVersion = () => useSyncExternalStore(subscribeProviderModels, providerModelsVersion)

const inFlight = new Set<string>()

/** Fetch a provider's models with the caller's own key (providerModels callable, cached server-side 24 h). */
export async function loadProviderModels(provider: string, refresh = false): Promise<string | null> {
  const p = findProvider(provider)
  if (!p || inFlight.has(provider)) return null
  inFlight.add(provider)
  try {
    const r = await httpsCallable<{ kind: string; refresh?: boolean }, { models: ProviderModel[] }>(functions, 'providerModels')({ kind: p.kind, ...(refresh ? { refresh } : {}) })
    setProviderModels(provider, r.data.models)
    return null
  } catch (err) {
    return (err as { message?: string }).message ?? `could not list ${p.name} models`
  } finally {
    inFlight.delete(provider)
  }
}

/**
 * Load the model list of every provider a seat is routed to (direct chat seats and runner api
 * routes), once per session. Errors (no key, provider down) are kept per provider for the
 * picker to show.
 */
export function useProviderModelLoader(peers: Peer[], signedIn: boolean) {
  const [errors, setErrors] = useState<Record<string, string>>({})
  const needed = [...new Set(peers.map((p) => findRoute(findRoot(p.root), p.route)?.provider).filter((x): x is string => !!x && !hasProviderModels(x)))]
  const key = needed.join(',')
  useEffect(() => {
    if (!signedIn || !key) return
    for (const provider of key.split(','))
      void loadProviderModels(provider).then((err) => setErrors((e) => (err ? { ...e, [provider]: err } : Object.fromEntries(Object.entries(e).filter(([k]) => k !== provider)))))
  }, [key, signedIn])
  return errors
}
