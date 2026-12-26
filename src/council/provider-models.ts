/**
 * The models each provider offers a signed-in user (providerModels callable, run contract
 * §12.2), kept for the session: a provider route's model picker and fill read them here. Pure
 * store plus subscription; the hook that loads them lives in hooks/useProviderModels.
 */
import type { ModelEntry } from './catalog'

/** One provider model as the callable returns it (functions/src/provider-models.ts). */
export interface ProviderModel {
  id: string
  entry?: string
  vendor?: string
  iq?: number
}

const store = new Map<string, ProviderModel[]>()
const listeners = new Set<() => void>()
let version = 0

export const providerModelsVersion = () => version
export const subscribeProviderModels = (f: () => void) => {
  listeners.add(f)
  return () => void listeners.delete(f)
}

export function setProviderModels(provider: string, models: ProviderModel[]) {
  store.set(provider, models)
  version++
  for (const f of listeners) f()
}

export const hasProviderModels = (provider: string) => store.has(provider)

/**
 * A provider's models as catalog-shaped rows, in the callable's order (catalog-matched first by
 * AA rank). The id is the provider's own, which is what a seat on that route sends.
 */
export function providerModelEntries(provider: string, fallbackVendor?: string): ModelEntry[] {
  return (store.get(provider) ?? []).map((m) => ({
    id: m.id,
    vendor: m.vendor ?? fallbackVendor ?? provider,
    name: m.id,
    price: 0,
    free: false,
    tools: true,
    ...(m.iq != null ? { iq: m.iq } : {}),
  }))
}

/** The catalog vendor of a provider-route model, for chips and diversity. */
export const providerModelVendor = (provider: string, model?: string) => store.get(provider)?.find((m) => m.id === model)?.vendor
