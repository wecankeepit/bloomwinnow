/**
 * Static harness option tree, plus the shape of the live model catalog.
 *
 * Every tree node carries the requirement that unlocks it, so the UI can gray and
 * key-badge options the current user's secrets do not cover. The model list itself
 * comes from Firestore (see useCatalog).
 */

/**
 * The secrets registry (docs/connectors.md §2) is defined once, in functions/src/secrets.ts,
 * and re-exported here so the two sides cannot drift. That file is pure data plus the
 * verify request builder; nothing in it touches the Functions runtime.
 */
import { SECRETS, findSecret, howToAdd, normalizeRequirement, type SecretDef, type SecretKind, type SecretType } from '../../functions/src/secrets'
import { PROVIDERS, findProvider, runnerRouteId, type ProviderDef } from '../../functions/src/providers'
import { RUNNER_KEY_ONLY, RUNNER_WIRES } from '../../functions/src/runner-wires'
import { providerModelEntries } from './provider-models'
import { isMediaModel, type MediaEntry } from './media'
import { bridgeModelEntries, bridgeRoot, seatMakesFiles } from './bridge'
import type { ModelEntry as SharedModelEntry } from '../../functions/src/catalog-types'
import { freeAnywhere, freeSources, modelsFor as sharedModelsFor, openRouterFree, pickable, plain, type ModelFilter as SharedModelFilter } from '../../functions/src/pick'
export { SECRETS, findSecret, howToAdd, normalizeRequirement, type SecretDef, type SecretKind, type SecretType }

export const SECRET_LABEL = Object.fromEntries(SECRETS.map((s) => [s.kind, s.label])) as Record<SecretKind, string>

/**
 * "<label>" for a kind, else a readable name for a registry value the app holds no key
 * for: `cursor` reads "Cursor key", `kimi-account` reads "Kimi account".
 */
export function requirementLabel(raw: string): string {
  const k = normalizeRequirement(raw)
  const def = findSecret(k)
  if (def) return def.label
  const account = k.endsWith('-account')
  const base = (account ? k.slice(0, -'-account'.length) : k).split(/[-_\s]+/).filter(Boolean)
  const name = base.map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' ') || raw
  return `${name} ${account ? 'account' : 'key'}`
}

/** One place a model can be called (contract §10.1). */
export interface Source {
  /** openrouter.com, aistudio.google.com, groq.com, cloudflare.com, kilo.ai, BYOK hosts later. */
  host: string
  /** The host's own id for the model. */
  id: string
  free: boolean
  tools: boolean
  context?: number
  /** The host may use prompts to improve its products (Google AI Studio's unpaid tier). */
  trains?: boolean
  /** Free-tier requests per minute for bloomwinnow's single system key on this host; absent when unknown. */
  rpm?: number
  /** Free-tier requests per day for that key on this host; absent when unknown. */
  rpd?: number
  /**
   * What the free limit is shared across: every model on the account, this model alone, or
   * the caller's IP (keyless hosts such as OVH, where 2 RPM per model is unfit for a gate).
   * Absent when unknown.
   */
  limitShared?: 'account' | 'model' | 'ip'
  /** Plain-words caveat on the limit (e.g. Cloudflare's Neurons budget, OVH's per-IP cap). */
  limitNote?: string
  note?: string
}

/**
 * One catalog row, as written daily by the refreshCatalog Function from Artificial
 * Analysis (IQ, speed) and OpenRouter (ids, prices, tool support, usage, liveness).
 */
export interface ModelEntry extends SharedModelEntry {
  /** OpenRouter id, vendor/name[:free]; a canonical vendor/name for models OpenRouter does not serve. */
  id: string
  /** Artificial Analysis slug when AA scores the model. */
  aaSlug?: string
  /** Every admitted source that serves this model (§10.1). */
  sources?: Source[]
  vendor: string
  name: string
  /** Artificial Analysis intelligence index; absent for untested free models. */
  iq?: number
  /** The developer's sign-up model: the one a new account gets free (secretary fallback). */
  entry?: boolean
  /** Artificial Analysis median output tokens/s (paid models). */
  speed?: number
  /** Price per 1M tokens, blended 3:1. */
  price: number
  free: boolean
  tools: boolean
  reasoning?: boolean
  /** §14.7f the effort values OpenRouter's /models `reasoning.supported_efforts` lists, lowest first, never "none"; absent: no effort choice. */
  efforts?: string[]
  /** §14.7f the provider's max completion tokens, from OpenRouter's /models `top_provider` (absent when not given). */
  maxOut?: number
  context?: number
  released?: string
  /** Weekly OpenRouter tokens when the model is in the public top 50. */
  usage?: number
  alive?: boolean
  validatedAt?: string
  measuredSpeed?: number
  /** Output modalities when not text-only. */
  out?: string[]
  /** §13.3: input modalities other than text, from the backend catalog ('file' = PDF). */
  in?: Array<'image' | 'audio' | 'video' | 'file'>
  /** Id suffix after ":" other than free: batch, thinking, nitro… */
  variant?: string
  /** OpenRouter's own routers and "~vendor/latest" aliases. */
  router?: boolean
  /**
   * What the provider wraps around the model on every call (functions/src/coupling.ts):
   * agent, a server-side multi-step loop (appears only as its harness row); search, a
   * built-in web search; router, picks or combines other models. Absent for ordinary models.
   */
  coupling?: 'agent' | 'search' | 'router'
  /** How the model behaved in real council runs over the last 7 days (only when it had calls). */
  live?: {
    /** respond + grade + synthesize calls, any status. */
    calls: number
    /** Of those, status 'error'. */
    errors: number
    /** Of those errors, the capacity failures: HTTP 429s, overloaded 503s and first-byte or stall timeouts. */
    rateLimited: number
    /** Gate verdicts of 'refusal' on this model's replies. */
    refusals: number
    /** respond calls that ended 'ok' and were not dropped by the gate. */
    okAnswers: number
    /** The median seconds from sending to the whole answer, over the okAnswers a free source gave. */
    medianAnswerS?: number
    /** ISO time of the newest event scanned. */
    asOf: string
    /** Per-host cooldown signal (§10.1): the cascade skips a host that rate-limited in the last 2 hours; rateLimited counts 429s, overloads and timeouts, as above. */
    sources?: Record<string, { calls: number; errors: number; rateLimited: number; asOf: string; lastRateLimitedAt?: string }>
  }
}

export { freeAnywhere, freeSources, openRouterFree, pickable, plain }

/** Catalog document shape at system/catalog. */
export interface CatalogDoc {
  updatedAt: string
  models: ModelEntry[]
  counts?: Record<string, number>
  attribution?: { usageAsOf?: string | null }
  /** §13.6: AA's media lists and OpenRouter's media-only models. */
  media?: MediaEntry[]
}

/** free: OpenRouter's free pool. free-anywhere: at least one admitted free source (§10). */
/** media: the catalog's media models (§13.6), routed or not; the picker grays the unrouted. */
export type ModelFilter = SharedModelFilter | 'media'

/** Where the harness sends its model calls. Hidden in the editor when a root has one route on its own host. */
export interface Route {
  id: string
  host: string
  requirement?: SecretKind
  filter: ModelFilter
  /** The harness is an agent: prefer models with tool support (the catalog's `tools` flag). */
  needTools?: boolean
  /** A fixed list instead of the catalog filter: an agent API's own agents or presets. */
  models?: string[]
  /** The route's mode when it differs from its root's: a runner root's api route on a user's key. */
  mode?: string
  /** Models come from this provider's own list on the user's key (providerModels, §12.2). */
  provider?: string
  /** §14.2a: a bridge mode; its models come from the bridge catalog, in the site's order. */
  bridge?: true
  note?: string
}

/** A root option: harness \ host [@mode]. */
export interface Root {
  id: string
  /** Empty for the bare `@free` root, which names no harness. */
  harness: string
  host: string
  mode?: string
  requirement?: SecretKind
  routes: Route[]
  /** Not served to EEA, UK or CH users (Google AI Studio's free tier, §10.3). */
  noEea?: boolean
  note?: string
  /** §13.2: false while this family cannot capture artifacts yet; the chip reads "text only". */
  artifacts?: false
}

export const ROOTS: Root[] = [
  {
    id: 'free',
    // No harness segment: the same free models can run under other harnesses (hermes@free...).
    harness: '',
    host: '*',
    mode: 'free',
    routes: [{ id: '*', host: '*', filter: 'free-anywhere', needTools: true }],
    note:
      'the smartest models anyone serves free; calls try every free source for the chosen model before substituting the next one; some sources (Google) use prompts to improve their products',
  },
  {
    id: 'openrouter@api',
    harness: 'openrouter',
    host: 'openrouter.com',
    mode: 'api',
    requirement: 'openrouter',
    routes: [{ id: 'openrouter.com', host: 'openrouter.com', filter: 'all' }],
    note: 'your OpenRouter key, your bill',
  },
  {
    id: 'hermes@nous',
    harness: 'hermes-agent',
    host: 'nous.com',
    requirement: 'nous',
    routes: [{ id: 'nous.com', host: 'nous.com', filter: 'paid' }],
    note: 'Hermes Cloud on your Nous account',
  },
  {
    id: 'hermes@bloomwinnow',
    harness: 'hermes-agent',
    host: 'bloomwinnow.com',
    mode: 'free',
    routes: [{ id: 'openrouter.com', host: 'openrouter.com', filter: 'free', needTools: true }],
    note: 'Hermes Agent run by bloomwinnow on free OpenRouter models: web search, browser, terminal, code',
  },
  // Agent-api roots (functions/src/agentapi.ts, docs/connectors.md §3b): vendor-hosted agents.
  {
    id: 'antigravity@free',
    harness: 'antigravity',
    host: 'google.com',
    mode: 'free',
    noEea: true,
    routes: [{ id: 'google.com', host: 'google.com', filter: 'all', models: ['google/antigravity-preview-09-2026'] }],
    note: "Google's Antigravity agent on bloomwinnow's free Google AI Studio key: web search and code in a sandbox. Google uses free-tier prompts to improve its products; not served in the EEA, UK or Switzerland",
  },
  {
    id: 'antigravity@google.com',
    harness: 'antigravity',
    host: 'google.com',
    mode: 'api',
    requirement: 'google',
    routes: [{ id: 'google.com', host: 'google.com', filter: 'all', models: ['google/antigravity-preview-09-2026'] }],
    note: "Google's Antigravity agent on your Google AI Studio key",
  },
  {
    id: 'deep-research@google.com',
    harness: 'deep-research',
    host: 'google.com',
    mode: 'api',
    requirement: 'google',
    routes: [{ id: 'google.com', host: 'google.com', filter: 'all', models: ['google/deep-research-preview-04-2026', 'google/deep-research-max-preview-04-2026'] }],
    note: 'Gemini Deep Research on your Google key (paid tier; minutes per run, about $1-3 each)',
  },
  {
    id: 'agent-tools@x.ai',
    harness: 'agent-tools',
    host: 'x.ai',
    mode: 'api',
    requirement: 'xai',
    routes: [{ id: 'x.ai', host: 'x.ai', filter: 'vendor:x-ai' }],
    note: 'Grok with web search, X search and code execution on your xAI key',
  },
  {
    id: 'agent@perplexity.ai',
    harness: 'agent',
    host: 'perplexity.ai',
    mode: 'api',
    requirement: 'perplexity',
    routes: [
      {
        id: 'perplexity.ai',
        host: 'perplexity.ai',
        filter: 'all',
        models: ['perplexity/agent-fast', 'perplexity/agent-low', 'perplexity/agent-medium', 'perplexity/agent-high', 'perplexity/agent-xhigh', 'perplexity/agent-ultra'],
      },
    ],
    note: "Perplexity's Agent API on your Perplexity key; the model is the effort level",
  },
  {
    id: 'managed-agents@anthropic.com',
    harness: 'managed-agents',
    host: 'anthropic.com',
    mode: 'api',
    requirement: 'anthropic',
    routes: [{ id: 'anthropic.com', host: 'anthropic.com', filter: 'vendor:anthropic' }],
    note: 'Claude Managed Agents on your Anthropic key: a cloud sandbox with web and code tools',
  },
  {
    id: 'manus@manus.im',
    harness: 'manus',
    host: 'manus.im',
    mode: 'api',
    requirement: 'manus',
    routes: [{ id: 'manus.im', host: 'manus.im', filter: 'all', models: ['manus/lite', 'manus/standard', 'manus/max'] }],
    note: 'Manus on your Manus key; the model is the agent profile (free plans run lite)',
  },
  {
    id: 'agents@openai.com',
    harness: 'agents',
    host: 'openai.com',
    mode: 'api',
    requirement: 'openai',
    routes: [{ id: 'openai.com', host: 'openai.com', filter: 'vendor:openai' }],
    note: "OpenAI's Agents API (beta) on your OpenAI key",
  },
  {
    id: 'computer@perplexity.ai',
    harness: 'computer',
    host: 'perplexity.ai',
    mode: 'api',
    requirement: 'perplexity-computer',
    routes: [
      {
        id: 'perplexity.ai',
        host: 'perplexity.ai',
        filter: 'all',
        models: ['perplexity/computer-light', 'perplexity/computer-standard', 'perplexity/computer-high', 'perplexity/computer-ultra'],
      },
    ],
    note: "Perplexity Computer on your Perplexity account (connect Perplexity); bills your account's credits; the model is the mode",
  },
  {
    id: 'model-studio@alibabacloud.com',
    harness: 'model-studio',
    host: 'alibabacloud.com',
    mode: 'api',
    requirement: 'alibaba',
    routes: [
      {
        id: 'alibabacloud.com',
        host: 'alibabacloud.com',
        filter: 'all',
        // Models Alibaba lists with the full agent tool loop (web search, page reading, code).
        models: ['qwen/qwen3.8-flash', 'qwen/qwen3.8-max', 'qwen/qwen3.8-27b', 'qwen/qwen3.7-plus', 'qwen/qwen3.7-max'],
      },
    ],
    note: "Qwen with Alibaba Model Studio's hosted tools (web search, page reading, code) on your Alibaba key, Singapore region",
  },
  {
    id: 'letta@letta.com',
    harness: 'letta',
    host: 'letta.com',
    mode: 'api',
    requirement: 'letta',
    routes: [{ id: 'letta.com', host: 'letta.com', filter: 'all', models: ['letta/auto'] }],
    note: 'A Letta agent with web search, page fetch and code on your Letta key; created for each answer and deleted after',
  },
  {
    id: 'hosted-agents@kimi.com',
    harness: 'hosted-agents',
    host: 'kimi.com',
    mode: 'api',
    requirement: 'moonshot-cn',
    routes: [{ id: 'kimi.com', host: 'kimi.com', filter: 'all', models: ['moonshotai/kimi-k3.1-pro'] }],
    note: "Kimi Hosted Agents (shell, files, web search, saved artifacts in a cloud sandbox) on your Kimi China-platform key; created for each answer and removed after",
  },
  // §13.6 media route on fal.ai (provisional id until the backend names the media root grammar).
  {
    id: 'fal@api',
    harness: 'fal',
    host: 'fal.ai',
    mode: 'api',
    requirement: 'fal',
    routes: [{ id: 'fal.ai', host: 'fal.ai', filter: 'media' }],
    note: 'image, video, speech and music models on your fal.ai key, billed per call by fal',
  },
]

// §13.2: Hermes (until its adapter moves to the runner's stream) and the agent-api roots whose
// adapter does not fetch its vendor's files yet capture text only. The chat roots capture
// inline media; runner and provider roots are built on demand and capture too.
/** Agent-api roots whose adapters bring the vendor's files back (`source.how 'file-api'`, backend 9c9a745). */
export const FILE_API_ROOTS: readonly string[] = ['antigravity@free', 'antigravity@google.com', 'agent-tools@x.ai', 'agent@perplexity.ai', 'managed-agents@anthropic.com', 'manus@manus.im', 'hosted-agents@kimi.com']
for (const r of ROOTS) if (r.id !== 'free' && r.id !== 'openrouter@api' && r.id !== 'fal@api' && !FILE_API_ROOTS.includes(r.id)) r.artifacts = false

/** §13.2: a seat on this root returns text only for now ("text only" on its chip). */
export const textOnlyRoot = (id?: string) => findRoot(canonicalRootId(id))?.artifacts === false
/** A seat that returns text only: its root's flag, lifted for a bridge seat with a making tool on (§14.7). */
export const textOnlySeat = (p: { root?: string; route?: string; tools?: string[] }) => textOnlyRoot(p.root) && !seatMakesFiles(p)

/**
 * §13.3 perception: the wire can carry a non-text artifact to the model. Only the chat
 * wires (the @free cascade, openrouter@api, direct provider seats) can at first; the runner,
 * Hermes and agent-api wires carry only `text` artifacts.
 */
export const wireCarriesMedia = (id?: string) => {
  const root = canonicalRootId(id)
  return root === 'free' || root === 'openrouter@api' || !!(root && providerRoot(root))
}

/** harness \ host [@mode]; a root with no harness on every host reads just `@mode` (`@free`). */
export const rootLabel = (r: Root) =>
  `${r.harness ? `${r.harness}\\${r.host}` : r.host === '*' ? '' : r.host}${r.mode ? `@${r.mode}` : ''}`

const ROOT_ALIASES: Record<string, string> = { 'chat@free': 'free', 'openrouter@free': 'free' }
export const canonicalRootId = <T extends string | undefined>(id: T): T => ((id && ROOT_ALIASES[id]) ?? id) as T

/**
 * Runner roots (run contract §11.3): one `<harness>@bloomwinnow` per adapter in the runner
 * image, e.g. `codex@bloomwinnow`, running the CLI on bloomwinnow's free OpenRouter models.
 * The adapter list lives in the harness registry (an entry's `connector`), not here, so a
 * runner root is built from its id on first use. hermes@bloomwinnow is its own service and
 * stays in ROOTS.
 */
const RUNNER_ID = /^([a-z0-9][a-z0-9-]{0,39})@bloomwinnow$/
const runnerRoots = new Map<string, Root>()
export function runnerRoot(id: string): Root | undefined {
  const m = RUNNER_ID.exec(id)
  if (!m || ROOTS.some((r) => r.id === id)) return undefined
  let root = runnerRoots.get(id)
  if (!root) {
    root = {
      id,
      harness: m[1]!,
      host: 'bloomwinnow.com',
      mode: 'free',
      // Claude Code and Gemini CLI have no free route: only the user's own key (§12.4).
      routes: [...(RUNNER_KEY_ONLY[m[1]!] ? [] : [{ id: 'openrouter.com', host: 'openrouter.com', filter: 'free' as const, needTools: true }]), ...runnerApiRoutes(m[1]!)],
      note: RUNNER_KEY_ONLY[m[1]!] ? `${m[1]} run by bloomwinnow on your own key` : `${m[1]} run by bloomwinnow on free OpenRouter models`,
    }
    runnerRoots.set(id, root)
  }
  return root
}
export const isRunnerRoot = (id?: string) => !!id && !!runnerRoot(canonicalRootId(id))

/** A route to one provider on the user's own key (§12.3, §12.4): models from that provider's list. */
const providerRoute = (p: ProviderDef, requirement: boolean): Route => ({
  id: p.host,
  host: p.host,
  filter: 'all',
  mode: 'api',
  provider: p.id,
  ...(requirement ? { requirement: p.kind } : {}),
})

/**
 * A runner harness's api routes (§12.4): one per text provider that speaks any of the adapter's
 * wires (runner-wires.ts), each on the user's key for that provider.
 */
export function runnerApiRoutes(harness: string): Route[] {
  const only = RUNNER_KEY_ONLY[harness]
  const wires = RUNNER_WIRES[harness] ?? []
  const fit = only?.providers ? PROVIDERS.filter((p) => only.providers!.includes(p.id)) : PROVIDERS.filter((p) => !p.media && p.wires.some((w) => wires.includes(w)))
  // A runner's OpenRouter route is 'openrouter.com@api' (the bare host is its free route).
  return fit.map((p) => ({ ...providerRoute(p, true), id: runnerRouteId(p) }))
}

/**
 * Direct chat seats (§12.3): `<provider>@api` for every text provider with a chat wire, built
 * from the provider registry on first use. openrouter@api stays a fixed root (it is advertised
 * to everyone); the others are listed only to users who hold that provider's key.
 */
const providerRoots = new Map<string, Root>()
export function providerRoot(id: string): Root | undefined {
  const m = /^([a-z0-9-]+)@api$/.exec(id)
  const p = m ? findProvider(m[1]) : undefined
  if (!p || p.media || p.id === 'openrouter' || !p.wires.includes('chat')) return undefined
  let root = providerRoots.get(id)
  if (!root) {
    root = { id, harness: p.id, host: p.host, mode: 'api', requirement: p.kind, routes: [providerRoute(p, false)], note: `${p.name} chat on your own key` }
    providerRoots.set(id, root)
  }
  return root
}
/** Every direct chat root the registry defines. */
export const providerRootIds = () => PROVIDERS.map((p) => `${p.id}@api`).filter((id) => !!providerRoot(id))

export const findRoot = (id?: string) => {
  const c = canonicalRootId(id)
  return ROOTS.find((r) => r.id === c) ?? (c ? (runnerRoot(c) ?? providerRoot(c) ?? bridgeRoot(c)) : undefined)
}
export const findRoute = (root?: Root, id?: string) => root?.routes.find((r) => r.id === id)
export const findModel = (catalog: ModelEntry[], id?: string) => catalog.find((x) => x.id === id)

/** A route's models: its fixed list (an agent API's agents or presets, as catalog-like rows), else the catalog filter. */
export function routeModels(catalog: ModelEntry[], route: Route): ModelEntry[] {
  if (route.bridge) return bridgeModelEntries(`${route.host}@bridge`, route.id, catalog)
  if (route.provider) return providerModelEntries(route.provider, findProvider(route.provider)?.vendor)
  if (!route.models) return modelsFor(catalog, route.filter)
  return route.models.map(
    (id) => findModel(catalog, id) ?? { id, vendor: id.split('/')[0]!, name: id.slice(id.indexOf('/') + 1), price: 0, free: false, tools: true },
  )
}

/**
 * Registry entries this build can run although the registry has not wired them yet: the
 * connector each maps to (and the agent, when the entry is one model of the root). The
 * weekly job's verify catches up by live-testing the root's connector.
 */
export const BUILT_CONNECTORS: Record<string, { root: string; model?: string }> = {
  'google/antigravity-agent': { root: 'antigravity@free' },
  'google/deep-research': { root: 'deep-research@google.com', model: 'google/deep-research-preview-04-2026' },
  'google/deep-research-max': { root: 'deep-research@google.com', model: 'google/deep-research-max-preview-04-2026' },
  'x-ai/agent-tools': { root: 'agent-tools@x.ai' },
  'perplexity/agent-api': { root: 'agent@perplexity.ai' },
  'anthropic/managed-agents': { root: 'managed-agents@anthropic.com' },
  'manus/manus': { root: 'manus@manus.im' },
  'openai/agents-api': { root: 'agents@openai.com' },
  'perplexity/computer': { root: 'computer@perplexity.ai' },
  'qwen/model-studio-responses-agent': { root: 'model-studio@alibabacloud.com' },
  'letta/api': { root: 'letta@letta.com' },
  'moonshotai/kimi-hosted-agents': { root: 'hosted-agents@kimi.com' },
  // Key-only runner adapters: the registry names the connector but marks it needs-connector
  // until its verifier can probe a key-only root.
  'anthropic/claude-code': { root: 'claude-code@bloomwinnow' },
  'google/gemini-cli': { root: 'gemini-cli@bloomwinnow' },
}

/**
 * Runnable in this build: live, or still needs-connector in the registry while this build has
 * the connector (unwired, or wired to the very root built here).
 */
export const builtRunnable = (e: { id: string; status: string; connector: string | null }) => {
  const b = BUILT_CONNECTORS[e.id]
  return e.status === 'live' || (e.status === 'needs-connector' && !!b && (!e.connector || e.connector === b.root))
}

/** The shared filters (functions/src/pick.ts); 'media' stays here, with the page's media table. */
export function modelsFor(catalog: ModelEntry[], filter: ModelFilter): ModelEntry[] {
  if (filter === 'media') return catalog.filter(isMediaModel)
  return sharedModelsFor(catalog, filter)
}

// openRouterFree, freeSources, freeAnywhere, plain and pickable live in functions/src/pick.ts
// (shared with the server, slice 2) and are re-exported above.

/** One selectable harness line: a root, plus the route when the root offers more than its own host. */
export interface HarnessOption {
  id: string
  rootId: string
  routeId: string
  label: string
  requirements: SecretKind[]
  note?: string
}

const routeShown = (r: Root) => r.routes.length > 1 || r.routes[0]!.host !== r.host

/** A harness line as the picker names it: `codex\bloomwinnow.com@free/openrouter.com`, `@free`. */
export const harnessLine = (root: Root, route: Route) =>
  routeShown(root) ? `${rootLabel(route.mode ? { ...root, mode: route.mode } : root)}/${route.host}` : rootLabel(root)

export const HARNESSES: HarnessOption[] = ROOTS.flatMap((root) =>
  root.routes.map((route) => {
    const requirements: SecretKind[] = []
    if (root.requirement) requirements.push(root.requirement)
    if (route.requirement && !requirements.includes(route.requirement)) requirements.push(route.requirement)
    return {
      id: routeShown(root) ? `${root.id}|${route.id}` : root.id,
      rootId: root.id,
      routeId: route.id,
      label: harnessLine(root, route),
      requirements,
      note: route.note ?? root.note,
    }
  }),
)

export const harnessOf = (rootId?: string, routeId?: string) =>
  HARNESSES.find((h) => h.rootId === canonicalRootId(rootId) && h.routeId === routeId)
