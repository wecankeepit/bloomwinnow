/**
 * The verifier's proof for a runner root that runs only on a user's key (RUNNER_KEY_ONLY:
 * claude-code, gemini-cli, hermes-agent). They have no free route, so no live test; the proof
 * is the unit tests plus this probe:
 *   1. the runner image lists the harness (GET {RUNNER_URL}/v1/harnesses, Cloud Run auth);
 *   2. the provider endpoint the harness would call answers a keyless probe (classifyProbe):
 *      its own providers, or, for "any provider with the wire", OpenRouter's endpoint for it.
 */
import { classifyProbe, probeEndpoint, type FetchLike } from './harnesses.js'
import { endpointUrl, findProvider, PROVIDERS, type ProviderDef, type Wire } from './providers.js'

export interface KeyOnly {
  providers?: string[]
  wire: Wire | 'gemini'
}

export interface RunnerProbeDeps {
  fetch: FetchLike
  runnerUrl: string
  /** RUNNER_API_KEY and a Cloud Run ID token for the runner. */
  runnerKey: string
  idToken: string
}

/** The endpoints a key-only harness would call: one per allowed provider (or OpenRouter). */
export function keyOnlyEndpoints(only: KeyOnly): { provider: ProviderDef; url: string }[] {
  const providers = only.providers ? only.providers.map((id) => findProvider(id)).filter((p): p is ProviderDef => !!p) : PROVIDERS.filter((p) => p.id === 'openrouter')
  return providers
    .map((p) => ({ provider: p, url: only.wire === 'gemini' ? (p.geminiBase ? `${p.geminiBase}/v1beta/models` : undefined) : endpointUrl(p, only.wire) }))
    .filter((x): x is { provider: ProviderDef; url: string } => !!x.url)
}

export async function probeKeyOnlyRunner(harness: string, only: KeyOnly, deps: RunnerProbeDeps): Promise<{ ok: boolean; note: string }> {
  let listed: { id: string; installed?: string | null }[] = []
  try {
    const r = await deps.fetch(`${deps.runnerUrl.replace(/\/$/, '')}/v1/harnesses`, {
      headers: { Authorization: `Bearer ${deps.runnerKey}`, 'X-Serverless-Authorization': `Bearer ${deps.idToken}` },
      signal: AbortSignal.timeout(60_000),
    })
    if (!r.ok) return { ok: false, note: `runner /v1/harnesses: HTTP ${r.status}` }
    listed = ((await r.json()) as { harnesses?: typeof listed }).harnesses ?? []
  } catch (e) {
    return { ok: false, note: `runner /v1/harnesses: ${(e as Error).message}` }
  }
  const h = listed.find((x) => x.id === harness)
  if (!h) return { ok: false, note: `the runner image does not list ${harness}` }
  if (!h.installed) return { ok: false, note: `${harness} is listed but its CLI did not report a version` }
  const notes = [`runner lists ${harness} ${h.installed}`]
  for (const { provider, url } of keyOnlyEndpoints(only)) {
    const p = await probeEndpoint(deps.fetch, url)
    if (classifyProbe(p.status) !== 'pass') return { ok: false, note: `${notes[0]}; ${provider.name} endpoint ${url}: ${p.note ?? `HTTP ${p.status}`}` }
    notes.push(`${provider.host} answers (${p.note ?? p.status})`)
  }
  return { ok: true, note: notes.join('; ') }
}
