/**
 * providerModels (run contract §12.2): a provider's model list, fetched with the caller's own
 * default key, reduced to chat models and matched to catalog entries (for AA rank and
 * vendor), cached per user for 24 h in users/{uid}/private/models.
 *
 * Pure: the callable (index.ts) supplies the provider definition, the key and the catalog.
 */
import { modelIds, modelsHeaders, type ProviderDef } from './providers.js'

export interface CatalogLike {
  id: string
  vendor: string
  iq?: number
  free?: boolean
}

export interface ProviderModel {
  /** The provider's own model id: what a seat on this provider sends. */
  id: string
  /** The catalog entry it matched, when one did. */
  entry?: string
  vendor?: string
  iq?: number
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

/** Cache lifetime (§12.2). */
export const MODELS_TTL_MS = 24 * 60 * 60_000

/**
 * Not chat: embeddings, speech, transcription, images, moderation, reranking, OCR. Matched on
 * id words, since providers' lists rarely say what a model does.
 */
const NON_CHAT = /(^|[-_/.:])(embed(ding)?s?|text-embedding|tts|whisper|transcribe|speech|audio|dall-e|dalle|image|imagen|flux|sdxl|stable-diffusion|moderation|rerank|ocr|guard|clip|bge|e5|vision-embed|realtime)([-_/.:]|\d|$)/i

export const isChatModel = (id: string) => !NON_CHAT.test(id)

/** Lowercase, vendor prefix dropped, dots and underscores read as dashes. */
const key = (id: string) => id.toLowerCase().replace(/^[^/]*\//, '').replace(/[._]/g, '-').replace(/:free$/, '')

/**
 * The catalog entry a provider's model id names: the same id; the provider's vendor plus the
 * id ("gpt-6-astra" → "openai/gpt-6-astra"); else one paid entry whose name part reads the
 * same once dots and dashes are evened out ("claude-opus-5-5" ↔ "anthropic/claude-opus-5.5").
 */
export function matchEntry(modelId: string, catalog: CatalogLike[], vendor?: string): CatalogLike | undefined {
  const byId = new Map(catalog.map((c) => [c.id, c]))
  const direct = byId.get(modelId) ?? (vendor ? byId.get(`${vendor}/${modelId}`) : undefined)
  if (direct) return direct
  const k = key(modelId)
  const same = catalog.filter((c) => !c.free && key(c.id) === k && (!vendor || c.vendor === vendor))
  return same.length === 1 ? same[0] : same.find((c) => !vendor || c.vendor === vendor)
}

/**
 * The list a picker shows: chat models only, catalog-matched first by AA rank, then the
 * rest by id. Duplicates dropped.
 */
export function chatModels(ids: string[], catalog: CatalogLike[], vendor?: string): ProviderModel[] {
  const seen = new Set<string>()
  const out: ProviderModel[] = []
  for (const id of ids) {
    if (!id || seen.has(id) || !isChatModel(id)) continue
    seen.add(id)
    const e = matchEntry(id, catalog, vendor)
    out.push({ id, ...(e ? { entry: e.id, vendor: e.vendor, ...(e.iq != null ? { iq: e.iq } : {}) } : {}) })
  }
  return out.sort((a, b) => Number(!!b.entry) - Number(!!a.entry) || (b.iq ?? -1) - (a.iq ?? -1) || a.id.localeCompare(b.id))
}

/** The provider's model ids, from its authenticated list call (providers.ts models). */
export async function listModelIds(p: ProviderDef, apiKey: string, fetchFn: FetchLike = fetch): Promise<{ ok: true; ids: string[] } | { ok: false; message: string }> {
  let r: Response
  try {
    r = await fetchFn(p.models.list, { headers: modelsHeaders(p, apiKey), signal: AbortSignal.timeout(15_000) })
  } catch (e) {
    return { ok: false, message: `could not reach ${p.name}: ${(e as Error).message}` }
  }
  if (!r.ok) return { ok: false, message: `${p.name} refused the model list (${r.status})` }
  // Google's lists name models "models/gemini-…"; the chat wire takes the bare id.
  return { ok: true, ids: modelIds(p, await r.json().catch(() => ({}))).map((id) => id.replace(/^models\//, '')) }
}

/** A cached list is fresh for MODELS_TTL_MS. */
export const fresh = (cached: { at?: number } | undefined, now = Date.now()) => !!cached?.at && now - cached.at < MODELS_TTL_MS
