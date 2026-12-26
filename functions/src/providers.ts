import type { SecretKind } from './secrets.js'

/** OpenAI chat completions, OpenAI Responses, Anthropic messages. */
export type Wire = 'chat' | 'responses' | 'messages'
export const WIRES: readonly Wire[] = ['chat', 'responses', 'messages']

export interface ProviderDef {
  /** 'openai', 'deepseek', …; equals the SecretKind whose key pays. */
  id: string
  /** Shown in paths: `openai.com@api/<model>`. */
  host: string
  /** Whose key pays. */
  kind: SecretKind
  /** The display name. */
  name: string
  /** OpenAI-style API root: chat is `${baseUrl}/chat/completions`, Responses `${baseUrl}/responses`. */
  baseUrl: string
  /** The wires the provider serves. */
  wires: Wire[]
  /**
   * Where a wire lives when not under baseUrl, as the root an SDK is pointed at:
   * Anthropic messages is `${messagesBase}/v1/messages` (the Anthropic SDK appends /v1/messages).
   */
  messagesBase?: string
  /** Responses root when it differs from baseUrl (`${responsesBase}/responses`). */
  responsesBase?: string
  /** How the key is sent on the chat and Responses wires. Messages also always gets x-api-key. */
  auth: 'bearer' | { header: string; prefix?: string }
  /** Fixed extra headers on every call (OpenCode asks for a client user agent). */
  headers?: Record<string, string>
  /**
   * Per-conversation header the provider asks for (OpenCode: x-opencode-session); the
   * caller sets a stable value per run or turn.
   */
  sessionHeader?: string
  /** Authenticated GET that lists the model ids; idField defaults to 'id' in `data[]`. */
  models: { list: string; idField?: string; auth?: ProviderDef['auth']; headers?: Record<string, string> }
  /** The catalog vendor id (OpenRouter's prefix), when the provider serves its own models. */
  vendor?: string
  /** Image/video provider (fal): not offered to text seats yet. */
  media?: boolean
  /** Google's native Gemini API root (gemini-cli speaks it): `${geminiBase}/v1beta/models/<m>:streamGenerateContent`. */
  geminiBase?: string
}

/** The User-Agent bloomwinnow sends where a provider asks clients to identify themselves. */
export const CLIENT_USER_AGENT = 'bloomwinnow/1.0 (+https://bloomwinnow.com)'

export const PROVIDERS: ProviderDef[] = [
  {
    id: 'openrouter',
    host: 'openrouter.com',
    kind: 'openrouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    wires: ['chat', 'responses', 'messages'],
    messagesBase: 'https://openrouter.ai/api',
    auth: 'bearer',
    headers: { 'HTTP-Referer': 'https://bloomwinnow.com', 'X-Title': 'bloomwinnow' },
    models: { list: 'https://openrouter.ai/api/v1/models' },
  },
  {
    id: 'openai',
    host: 'openai.com',
    kind: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    wires: ['chat', 'responses'],
    auth: 'bearer',
    models: { list: 'https://api.openai.com/v1/models' },
    vendor: 'openai',
  },
  {
    id: 'anthropic',
    host: 'anthropic.com',
    kind: 'anthropic',
    name: 'Anthropic',
    // Chat is Anthropic's OpenAI SDK compatibility layer (docs: "OpenAI SDK compatibility").
    baseUrl: 'https://api.anthropic.com/v1',
    wires: ['messages', 'chat'],
    messagesBase: 'https://api.anthropic.com',
    auth: { header: 'x-api-key' },
    headers: { 'anthropic-version': '2023-06-01' },
    models: { list: 'https://api.anthropic.com/v1/models', auth: { header: 'x-api-key' }, headers: { 'anthropic-version': '2023-06-01' } },
    vendor: 'anthropic',
  },
  {
    id: 'google',
    host: 'google.com',
    kind: 'google',
    name: 'Google AI Studio',
    // Gemini's OpenAI compatibility layer; the native API is geminiBase.
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    wires: ['chat'],
    auth: 'bearer',
    models: { list: 'https://generativelanguage.googleapis.com/v1beta/openai/models' },
    vendor: 'google',
    geminiBase: 'https://generativelanguage.googleapis.com',
  },
  {
    id: 'xai',
    host: 'x.ai',
    kind: 'xai',
    name: 'xAI',
    baseUrl: 'https://api.x.ai/v1',
    wires: ['chat', 'responses', 'messages'],
    messagesBase: 'https://api.x.ai',
    auth: 'bearer',
    models: { list: 'https://api.x.ai/v1/models' },
    vendor: 'x-ai',
  },
  {
    id: 'moonshot',
    host: 'moonshot.ai',
    kind: 'moonshot',
    name: 'Moonshot AI',
    baseUrl: 'https://api.moonshot.ai/v1',
    wires: ['chat', 'messages'],
    messagesBase: 'https://api.moonshot.ai/anthropic',
    auth: 'bearer',
    models: { list: 'https://api.moonshot.ai/v1/models' },
    vendor: 'moonshotai',
  },
  {
    id: 'zai',
    host: 'z.ai',
    kind: 'zai',
    name: 'Z.ai',
    // International (Singapore) API; the Anthropic-compatible root is documented for Claude Code.
    baseUrl: 'https://api.z.ai/api/paas/v4',
    wires: ['chat', 'messages'],
    messagesBase: 'https://api.z.ai/api/anthropic',
    auth: 'bearer',
    models: { list: 'https://api.z.ai/api/paas/v4/models' },
    vendor: 'z-ai',
  },
  {
    id: 'alibaba',
    host: 'alibabacloud.com',
    kind: 'alibaba',
    name: 'Alibaba Model Studio',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    wires: ['chat', 'responses', 'messages'],
    messagesBase: 'https://dashscope-intl.aliyuncs.com/apps/anthropic',
    auth: 'bearer',
    models: { list: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models' },
    vendor: 'qwen',
  },
  {
    id: 'fireworks',
    host: 'fireworks.ai',
    kind: 'fireworks',
    name: 'Fireworks AI',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    wires: ['chat', 'responses', 'messages'],
    messagesBase: 'https://api.fireworks.ai/inference',
    auth: 'bearer',
    models: { list: 'https://api.fireworks.ai/inference/v1/models' },
  },
  {
    id: 'deepseek',
    host: 'deepseek.com',
    kind: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    wires: ['chat', 'messages'],
    messagesBase: 'https://api.deepseek.com/anthropic',
    auth: 'bearer',
    models: { list: 'https://api.deepseek.com/models' },
    vendor: 'deepseek',
  },
  {
    id: 'mistral',
    host: 'mistral.ai',
    kind: 'mistral',
    name: 'Mistral AI',
    baseUrl: 'https://api.mistral.ai/v1',
    wires: ['chat'],
    auth: 'bearer',
    models: { list: 'https://api.mistral.ai/v1/models' },
    vendor: 'mistralai',
  },
  {
    id: 'deepinfra',
    host: 'deepinfra.com',
    kind: 'deepinfra',
    name: 'DeepInfra',
    baseUrl: 'https://api.deepinfra.com/v1/openai',
    wires: ['chat', 'responses', 'messages'],
    messagesBase: 'https://api.deepinfra.com/anthropic',
    auth: 'bearer',
    models: { list: 'https://api.deepinfra.com/v1/openai/models' },
  },
  {
    id: 'nous',
    host: 'nousresearch.com',
    kind: 'nous',
    name: 'Nous Portal',
    baseUrl: 'https://inference-api.nousresearch.com/v1',
    wires: ['chat', 'responses', 'messages'],
    messagesBase: 'https://inference-api.nousresearch.com',
    auth: 'bearer',
    models: { list: 'https://inference-api.nousresearch.com/v1/models' },
  },
  {
    id: 'opencode',
    host: 'opencode.ai',
    kind: 'opencode',
    name: 'OpenCode',
    // OpenCode Zen: "every text model also works through the other APIs, which Console translates".
    baseUrl: 'https://opencode.ai/inference/openai/v1',
    wires: ['chat', 'responses', 'messages'],
    messagesBase: 'https://opencode.ai/inference/anthropic',
    auth: 'bearer',
    // OpenCode asks clients for their own user agent and a stable x-opencode-session per conversation.
    headers: { 'User-Agent': CLIENT_USER_AGENT },
    sessionHeader: 'x-opencode-session',
    models: { list: 'https://opencode.ai/inference/v1/models' },
  },
  {
    id: 'fal',
    host: 'fal.ai',
    kind: 'fal',
    name: 'fal',
    baseUrl: 'https://queue.fal.run',
    wires: [],
    auth: { header: 'Authorization', prefix: 'Key ' },
    models: { list: 'https://api.fal.ai/v1/models', auth: { header: 'Authorization', prefix: 'Key ' } },
    media: true,
  },
]

export const findProvider = (id: string | undefined): ProviderDef | undefined => PROVIDERS.find((p) => p.id === id)
export const providerByHost = (host: string | undefined): ProviderDef | undefined => PROVIDERS.find((p) => p.host === host)
export const providerForKind = (kind: string | undefined): ProviderDef | undefined => PROVIDERS.find((p) => p.kind === kind)
/** Text providers: everything but media providers. */
export const textProviders = (): ProviderDef[] => PROVIDERS.filter((p) => !p.media)

/** The full URL of one wire's endpoint, or undefined when the provider does not serve it. */
export function endpointUrl(p: ProviderDef, wire: Wire): string | undefined {
  if (!p.wires.includes(wire)) return undefined
  if (wire === 'chat') return `${p.baseUrl}/chat/completions`
  if (wire === 'responses') return `${p.responsesBase ?? p.baseUrl}/responses`
  return `${p.messagesBase ?? p.baseUrl.replace(/\/v1$/, '')}/v1/messages`
}

/** The root an SDK for this wire is pointed at (OpenAI SDKs: …/v1; the Anthropic SDK: without /v1). */
export function sdkBase(p: ProviderDef, wire: Wire): string | undefined {
  if (!p.wires.includes(wire)) return undefined
  if (wire === 'messages') return p.messagesBase ?? p.baseUrl.replace(/\/v1$/, '')
  return wire === 'responses' ? p.responsesBase ?? p.baseUrl : p.baseUrl
}

/** The headers one call carries: the key in the provider's form, its fixed extras, the session header. */
export function authHeaders(p: ProviderDef, key: string, wire: Wire, session?: string): Record<string, string> {
  const h: Record<string, string> = { ...(p.headers ?? {}) }
  const put = (auth: ProviderDef['auth']) => {
    if (auth === 'bearer') h.Authorization = `Bearer ${key}`
    else h[auth.header] = `${auth.prefix ?? ''}${key}`
  }
  if (wire === 'chat' && typeof p.auth === 'object' && p.auth.header === 'x-api-key') h.Authorization = `Bearer ${key}` // OpenAI-SDK compatibility layers take a bearer
  else put(p.auth)
  if (wire === 'messages') {
    // Anthropic-compatible endpoints take x-api-key (the Anthropic SDK) and most also a bearer.
    h['x-api-key'] = key
    h['anthropic-version'] ??= '2023-06-01'
  }
  if (p.sessionHeader && session) h[p.sessionHeader] = session
  return h
}

/** Headers for the provider's models list. */
export function modelsHeaders(p: ProviderDef, key: string): Record<string, string> {
  const h: Record<string, string> = { ...(p.models.headers ?? {}) }
  const auth = p.models.auth ?? p.auth
  if (auth === 'bearer') h.Authorization = `Bearer ${key}`
  else h[auth.header] = `${auth.prefix ?? ''}${key}`
  if (p.id === 'opencode') h['User-Agent'] = CLIENT_USER_AGENT
  return h
}

/** Model ids from a models-list response (`data[]` or a bare array, `idField` or 'id'). */
export function modelIds(p: ProviderDef, body: unknown): string[] {
  const list = Array.isArray(body) ? body : (body as { data?: unknown[]; models?: unknown[] })?.data ?? (body as { models?: unknown[] })?.models ?? []
  const field = p.models.idField ?? 'id'
  return (list as Array<Record<string, unknown>>).map((m) => m?.[field]).filter((x): x is string => typeof x === 'string')
}

/** The wires a runner adapter can use with a provider: adapter wires ∩ provider wires, adapter order. */
export const routeWires = (adapterWires: readonly Wire[], p: ProviderDef): Wire[] => adapterWires.filter((w) => p.wires.includes(w))

/** The free runner route's id: OpenRouter's free models on bloomwinnow's key. */
export const FREE_RUNNER_ROUTE = 'openrouter.com'

/**
 * A hosted agent's route on a user's own key (run contract §12.4). Canonical form
 * `<provider host>@api` ('openai.com@api'); the bare provider host ('openai.com') is read the
 * same for every provider except OpenRouter, whose bare host is the free route. A user's
 * OpenRouter key is therefore always 'openrouter.com@api'.
 */
export const userRouteId = (p: ProviderDef): string => `${p.host}@api`

/**
 * The route id the frontend gives a runner's route on this provider: the bare host, except
 * OpenRouter, whose bare host is the free route ('openrouter.com@api' for a user's key).
 */
export const runnerRouteId = (p: ProviderDef): string => (p.host === FREE_RUNNER_ROUTE ? userRouteId(p) : p.host)

/** The text provider a user-key route id names, or undefined (a free route, a media provider). */
export function providerForRoute(routeId: string | undefined): ProviderDef | undefined {
  const m = /^(.+)@api$/.exec(routeId ?? '')
  const host = m ? m[1] : routeId
  if (!host || (!m && host === FREE_RUNNER_ROUTE)) return undefined
  const p = providerByHost(host)
  return p && !p.media ? p : undefined
}
