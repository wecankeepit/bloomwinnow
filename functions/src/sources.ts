/**
 * Free inference sources for the chat\*@free cascade (run contract §10, docs/free-sources.md).
 *
 * One OpenAI-compatible client per host behind the streamChat contract: base URL, auth,
 * request quirks, and the host's free model list. A host whose secret is unset is simply
 * unavailable (skipped by the catalog and by the cascade, logged once per process).
 */
import { defineSecret } from 'firebase-functions/params'
import { streamOpenAI, type ChatResult } from './oaistream.js'
import { OPENROUTER_HEADERS, type ChatParams } from './openrouter.js'
import type { WireMessage } from './outputs.js'
import type { SourceLimits } from './catalog-types.js'

export type HostId = 'openrouter.com' | 'aistudio.google.com' | 'z.ai' | 'groq.com' | 'cloudflare.com' | 'ovhcloud.com' | 'kilo.ai'

export const CASCADE: HostId[] = ['openrouter.com', 'aistudio.google.com', 'z.ai', 'groq.com', 'cloudflare.com', 'ovhcloud.com', 'kilo.ai']

/** One free way to call a model. */
export type { LimitShared, Source, SourceLimits } from './catalog-types.js'

export const GROQ_API_KEY = defineSecret('GROQ_API_KEY')
export const CLOUDFLARE_ACCOUNT_ID = defineSecret('CLOUDFLARE_ACCOUNT_ID')
export const CLOUDFLARE_AI_TOKEN = defineSecret('CLOUDFLARE_AI_TOKEN')
export const GOOGLE_AI_STUDIO_KEY = defineSecret('GOOGLE_AI_STUDIO_KEY')
export const ZAI_API_KEY = defineSecret('ZAI_API_KEY')
/** Declare these on every function that calls hosts. */
export const SOURCE_SECRETS = [GROQ_API_KEY, CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_AI_TOKEN, GOOGLE_AI_STUDIO_KEY, ZAI_API_KEY]

export interface HostKeys {
  openrouter?: string
  google?: string
  groq?: string
  cfAccount?: string
  cfToken?: string
  zai?: string
}

/** A secret's value, or '' when it is unset, a placeholder, or not declared on this function. */
export function secretValue(s: { value(): string }): string {
  try {
    const v = (s.value() ?? '').trim()
    return v && v !== 'unset' ? v : ''
  } catch {
    return ''
  }
}

export function hostKeys(openrouter: string): HostKeys {
  return {
    openrouter,
    google: secretValue(GOOGLE_AI_STUDIO_KEY),
    groq: secretValue(GROQ_API_KEY),
    cfAccount: secretValue(CLOUDFLARE_ACCOUNT_ID),
    cfToken: secretValue(CLOUDFLARE_AI_TOKEN),
    zai: secretValue(ZAI_API_KEY),
  }
}

interface HostDef {
  id: HostId
  /** Base URL ending before /chat/completions, or undefined when the host's secret is missing. */
  base(k: HostKeys): string | undefined
  headers(k: HostKeys): Record<string, string>
  /** Endpoint as recorded on the event (no account ids or keys). */
  endpoint: string
  /** Shape the body: usage flag, unsupported fields dropped, token limits clamped. */
  body(model: string, messages: WireMessage[], params: ChatParams): Record<string, unknown>
  trains: boolean
  note?: string
  /** Pacing the host needs per (host, model); the cascade enforces it (cascade.ts Pacer). */
  pace?: HostPace
  /** max_tokens sent when the call sets none, and the most ever sent (body() applies both). */
  maxTokens?: { default?: number; cap?: number }
  /** A first-byte limit for this host, below the step's own (streamHost applies the lower). */
  firstByteMs?: number
  /** The longest prompt it takes, in characters of all messages together; a longer call skips it. */
  maxChars?: number
}

export interface HostPace {
  /** At most this many calls in flight per model within one pipeline instance (others wait). */
  concurrency?: 1
  /** After any call, the model is skipped on this host for this long. */
  spacingMs?: number
  /** After a 429, the model is skipped on this host for this long (default: the 2-hour cooldown). */
  cooldownMs?: number
}

const bearer = (v: string | undefined): Record<string, string> => (v ? { Authorization: `Bearer ${v}` } : {})

/** The max_tokens a host is sent for a call that asks for `asked` (undefined: the host's own default). */
export function sentMaxTokens(host: string, asked: number | undefined): number | undefined {
  const t = isHost(host) ? HOSTS[host].maxTokens : undefined
  const n = asked ?? t?.default
  return n !== undefined && t?.cap ? Math.min(n, t.cap) : n
}

/** Everything but plugins and reasoning (OpenRouter-only), with the host's max_tokens default and cap (sentMaxTokens). */
function plain(host: HostId, model: string, messages: WireMessage[], params: ChatParams, o: { usage: boolean }) {
  const { plugins: _plugins, reasoning: _reasoning, ...rest } = params
  void _plugins
  void _reasoning
  const body: Record<string, unknown> = { model, messages, stream: true, ...rest }
  if (o.usage) body.stream_options = { include_usage: true }
  const max = sentMaxTokens(host, typeof rest.max_tokens === 'number' ? rest.max_tokens : undefined)
  if (max !== undefined) body.max_tokens = max
  return body
}

export const HOSTS: Record<HostId, HostDef> = {
  'openrouter.com': {
    id: 'openrouter.com',
    base: (k) => (k.openrouter ? 'https://openrouter.ai/api/v1' : undefined),
    headers: (k) => ({ ...bearer(k.openrouter), ...OPENROUTER_HEADERS }),
    endpoint: 'openrouter.ai:/api/v1/chat/completions',
    // A cascade call runs on the system key: it never carries a plugin (OpenRouter's web plugin
    // is paid), whatever its caller passes. openrouter@api seats call through openrouter.ts.
    body: (model, messages, params) => {
      const { plugins: _never, ...rest } = params as ChatParams & { plugins?: unknown }
      return { model, messages, stream: true, usage: { include: true }, ...rest }
    },
    trains: false,
  },
  'aistudio.google.com': {
    id: 'aistudio.google.com',
    // Beta OpenAI layer; usage in streams is not documented, so it is not asked for.
    base: (k) => (k.google ? 'https://generativelanguage.googleapis.com/v1beta/openai' : undefined),
    headers: (k) => bearer(k.google),
    endpoint: 'generativelanguage.googleapis.com:/v1beta/openai/chat/completions',
    body: (model, messages, params) => plain('aistudio.google.com', model, messages, params, { usage: false }),
    trains: true,
    note: 'Google uses unpaid-tier prompts and outputs to improve its products; human reviewers may read them. Not offered in the EEA, UK or Switzerland.',
    firstByteMs: 30_000,
  },
  'z.ai': {
    id: 'z.ai',
    // Z.ai international (Singapore). Free Flash models allow about one concurrent call
    // per model (error 1302 beyond it), so calls are serialized per model.
    base: (k) => (k.zai ? 'https://api.z.ai/api/paas/v4' : undefined),
    headers: (k) => bearer(k.zai),
    endpoint: 'api.z.ai:/api/paas/v4/chat/completions',
    body: (model, messages, params) => plain('z.ai', model, messages, params, { usage: false }),
    trains: false,
    pace: { concurrency: 1 },
  },
  'groq.com': {
    id: 'groq.com',
    // No logprobs, n must be 1 (neither is ever sent). Free plan: 8,000 tokens/min per model,
    // so max_tokens is clamped to stay under it.
    base: (k) => (k.groq ? 'https://api.groq.com/openai/v1' : undefined),
    headers: (k) => bearer(k.groq),
    endpoint: 'api.groq.com:/openai/v1/chat/completions',
    body: (model, messages, params) => plain('groq.com', model, messages, params, { usage: true }),
    trains: false,
    maxTokens: { default: 6_000, cap: 6_000 },
  },
  'cloudflare.com': {
    id: 'cloudflare.com',
    // Workers AI defaults max_tokens to 256 when absent, so a default is always sent.
    base: (k) => (k.cfAccount && k.cfToken ? `https://api.cloudflare.com/client/v4/accounts/${k.cfAccount}/ai/v1` : undefined),
    headers: (k) => bearer(k.cfToken),
    endpoint: 'api.cloudflare.com:/client/v4/accounts/{account}/ai/v1/chat/completions',
    body: (model, messages, params) => plain('cloudflare.com', model, messages, params, { usage: false }),
    trains: false,
    maxTokens: { default: 8_192, cap: 16_384 },
  },
  'ovhcloud.com': {
    id: 'ovhcloud.com',
    // Keyless: 2 requests per minute per IP and per model, so one call per model every 30 s.
    base: () => 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1',
    headers: () => ({}),
    endpoint: 'oai.endpoints.kepler.ai.cloud.ovh.net:/v1/chat/completions',
    body: (model, messages, params) => plain('ovhcloud.com', model, messages, params, { usage: true }),
    trains: false,
    note: 'Keyless; OVHcloud states data is not stored or shared during or after model use.',
    pace: { spacingMs: 30_000, cooldownMs: 120_000 },
    maxChars: 1_000,
  },
  'kilo.ai': {
    id: 'kilo.ai',
    base: () => 'https://ai-gateway.kilo.ai/api/v1', // anonymous: 200 req/h per IP
    headers: () => ({}),
    endpoint: 'ai-gateway.kilo.ai:/api/v1/chat/completions',
    body: (model, messages, params) => plain('kilo.ai', model, messages, params, { usage: true }),
    trains: true,
    note: 'Last resort, keyless; free routes may reach providers that log prompts and use them to improve their services.',
  },
}

export const isHost = (h: string): h is HostId => h in HOSTS
export const hostAvailable = (host: string, k: HostKeys) => isHost(host) && !!HOSTS[host].base(k)

const warned = new Set<string>()
/** Log once per process that a host is skipped for lack of a secret. */
export function warnUnavailable(host: string) {
  if (warned.has(host)) return
  warned.add(host)
  console.warn(`source ${host}: no secret configured; skipped`)
}

export interface HostCall {
  host: HostId
  model: string
  messages: WireMessage[]
  params: ChatParams
  signal: AbortSignal
  onDelta?: (text: string) => void
  onOpen?: () => void
  /** Transport retries on this host before the cascade moves on (default 0). */
  retries?: number
  /** See StreamRequest (oaistream.ts). */
  firstByteMs?: number
  idleMs?: number
  firstTextMs?: number
  needFinish?: boolean
}

/** The exact body a host call sends (recorded as request.raw on the event). */
export function hostBody(c: Pick<HostCall, 'host' | 'model' | 'messages' | 'params'>): Record<string, unknown> {
  return HOSTS[c.host].body(c.model, c.messages, c.params)
}

/** The lower of the call's and the host's first-byte limits, when either is set. */
export function firstByte(call: number | undefined, host: number | undefined): { firstByteMs?: number } {
  const ms = Math.min(call ?? Infinity, host ?? Infinity)
  return Number.isFinite(ms) && ms > 0 ? { firstByteMs: ms } : {}
}

export function streamHost(c: HostCall, k: HostKeys): Promise<ChatResult> {
  const h = HOSTS[c.host]
  const base = h.base(k)
  if (!base) return Promise.resolve({ ok: false, text: '', error: `${c.host} has no key configured`, tries: 0 })
  return streamOpenAI({
    url: `${base}/chat/completions`,
    headers: h.headers(k),
    body: hostBody(c),
    signal: c.signal,
    onDelta: c.onDelta,
    onOpen: c.onOpen,
    retries: c.retries ?? 0,
    ...firstByte(c.firstByteMs, h.firstByteMs),
    ...(c.idleMs ? { idleMs: c.idleMs } : {}),
    ...(c.firstTextMs ? { firstTextMs: c.firstTextMs } : {}),
    ...(c.needFinish ? { needFinish: true } : {}),
  })
}

// ---------------------------------------------------------------- free model lists

export type ModelLimits = Pick<SourceLimits, 'rpm' | 'rpd' | 'tpm' | 'tpd' | 'otpm'>

export interface HostModel extends ModelLimits {
  id: string
  tools: boolean
  context?: number
  trains?: boolean
  /** Input modalities other than text, where the host documents them (§13.3). */
  in?: Array<'image' | 'audio' | 'video' | 'file'>
}

export const HOST_LIMITS: Record<HostId, SourceLimits> = {
  'openrouter.com': {
    rpm: 20,
    rpd: 1000,
    limitShared: 'account',
    limitNote: 'Counted across every :free model on the account (1,000 a day with $10 of credits held).',
  },
  'aistudio.google.com': { limitShared: 'model', limitNote: 'Per project and model, shared by every bloomwinnow user; resets at midnight Pacific.' },
  'z.ai': {},
  'groq.com': {
    limitShared: 'model',
    limitNote:
      'Per organization and model, shared by every bloomwinnow user. Output tokens per minute are capped apart from TPM for some organizations (ours: 1,000 on qwen/qwen3.8-27b); a per-minute 429 cools the model here until the minute resets.',
  },
  'cloudflare.com': {
    rpm: 300,
    limitShared: 'account',
    limitNote: 'Free plan: 10,000 Neurons a day for the account, shared by all models (not a request count).',
  },
  'ovhcloud.com': { rpm: 2, limitShared: 'ip', limitNote: 'Keyless: per egress IP and model; Cloud Functions instances share egress IPs.' },
  'kilo.ai': {},
}

/** A source's limits: the host's, then the model's own counts. Unknown fields stay absent. */
export function sourceLimits(host: string, m?: ModelLimits): SourceLimits {
  const out: SourceLimits = { ...(isHost(host) ? HOST_LIMITS[host] : {}) }
  for (const k of ['rpm', 'rpd', 'tpm', 'tpd', 'otpm'] as const) if (m?.[k] !== undefined) out[k] = m[k]
  return out
}

export const ENTRY_MODELS = ['google/gemini-3.5-flash-lite', 'z-ai/glm-4.7-flash', 'nvidia/nemotron-3.5-super-vl:free']

const GEMINI_IN: Array<'image' | 'audio' | 'video' | 'file'> = ['image', 'audio', 'video', 'file']
export const FREE_IDS: Record<Exclude<HostId, 'openrouter.com' | 'kilo.ai'>, HostModel[]> = {
  'aistudio.google.com': [
    // RPM/RPD: the project's AI Studio rate-limit page, free tier (free-sources.md §7).
    // in: Gemini takes images, audio, video and PDFs (aistudio.google.com/docs, vision/audio/
    // document pages); Gemma 4 takes images. The OpenAI layer documents image and audio parts.
    { id: 'gemini-3.8-flash', tools: true, context: 1_048_576, rpm: 5, rpd: 20, in: GEMINI_IN },
    { id: 'gemini-3.6-flash', tools: true, context: 1_048_576, in: GEMINI_IN },
    { id: 'gemini-3.5-flash-lite', tools: true, context: 1_048_576, rpm: 15, rpd: 500, in: GEMINI_IN },
    { id: 'gemini-3.1-flash-lite', tools: true, context: 1_048_576, in: GEMINI_IN },
    { id: 'gemini-3-flash-preview', tools: true, context: 1_048_576, rpm: 5, rpd: 20, in: GEMINI_IN },
    { id: 'gemma-4-31b-it', tools: true, context: 262_144, in: ['image'] },
    { id: 'gemma-4-26b-a4b-it', tools: true, context: 262_144, in: ['image'] },
  ],
  'z.ai': [
    { id: 'glm-4.7-flash', tools: true, context: 200_000 },
    { id: 'glm-4.5-flash', tools: true, context: 128_000 },
    { id: 'glm-4.6v-flash', tools: true, context: 128_000, in: ['image'] },
  ],
  'groq.com': [
    { id: 'openai/gpt-oss-120b', tools: true, context: 131_072, rpm: 10, rpd: 100, tpm: 8000, tpd: 200_000 },
    { id: 'openai/gpt-oss-20b', tools: true, context: 131_072, rpm: 10, rpd: 100, tpm: 8000, tpd: 200_000 },
    // in: console.groq.com/docs/vision (image_url data URIs, 3 images per request).
    { id: 'qwen/qwen3.8-27b', tools: true, context: 131_072, rpm: 10, rpd: 100, tpm: 8000, tpd: 200_000, otpm: 1000, in: ['image'] },
  ],
  'cloudflare.com': [
    { id: '@cf/openai/gpt-oss-120b', tools: true, context: 128_000 },
    { id: '@cf/openai/gpt-oss-20b', tools: true, context: 128_000 },
    { id: '@cf/meta/llama-3.3-70b-instruct-fp8-fast', tools: true, context: 24_000 },
    { id: '@cf/meta/llama-4-scout-17b-16e-instruct', tools: true, context: 131_000 },
    { id: '@cf/google/gemma-4-26b-a4b-it', tools: true, context: 256_000 },
    { id: '@cf/zai-org/glm-4.7-flash', tools: true, context: 131_000 },
    { id: '@cf/nvidia/nemotron-3-120b-a12b', tools: true, context: 256_000 },
    { id: '@cf/mistralai/mistral-small-3.1-24b-instruct', tools: true, context: 128_000 },
    { id: '@cf/qwen/qwen3-30b-a3b-fp8', tools: true },
    { id: '@cf/moonshotai/kimi-k2.5', tools: true },
  ],
  // Context from OVH's public /v1/models; tool calls checked live (Qwen2.5-VL refuses them).
  'ovhcloud.com': [
    { id: 'gpt-oss-120b', tools: true, context: 131_072 },
    { id: 'gpt-oss-20b', tools: true, context: 131_072 },
    { id: 'Qwen3.5-397B-A17B', tools: true, context: 262_144 },
    { id: 'Qwen3.8-27B', tools: true, context: 262_144 },
    { id: 'Qwen3.6-27B', tools: true, context: 262_144 },
    { id: 'Qwen3.5-9B', tools: true, context: 262_144 },
    { id: 'Meta-Llama-3_3-70B-Instruct', tools: true, context: 131_072 },
    { id: 'Mistral-Small-3.2-24B-Instruct-2506', tools: true, context: 131_072 },
    { id: 'Qwen2.5-VL-72B-Instruct', tools: false, context: 32_768 },
  ],
}

export const LAST_SCORES: Record<string, { iq: number; asOf: string }> = Object.fromEntries(
  Object.entries({
    'z-ai/glm-5.3': 31.7, 'google/gemini-3.8-flash': 30.8, 'qwen/qwen3.8-27b': 20.1, 'nvidia/nemotron-3-ultra-550b-a55b': 11.8,
    'google/gemini-3.5-flash-lite': 11.7, 'google/gemini-3.1-flash-lite': 6.2, 'nvidia/nemotron-3.5-lightning': 5.5, 'google/gemma-4-31b-it': 4.4,
  }).map(([id, iq]) => [id, { iq, asOf: '2026-11-06' }]),
)

/** Google models that aren't a chat model of today by their name: other kinds of output, moving names, dated copies, and the generations before 3. */
const NOT_CHAT = /image|tts|audio|live|embed|transcri|robotics|computer|research|veo|imagen|lyria|banana|omni|aqa|customtools|latest$|-\d{3}$|^gemini-(exp|[12][.-])/

/** What Google answers a small question on the free key: it is free there, it isn't, or nothing to go by. */
export function googleSays(status: number, body: string): { free?: boolean; rpd?: number } {
  if (status === 200) return { free: true }
  if (status !== 429) return {}
  if (/limit: 0\b/.test(body)) return { free: false }
  let rpd: number | undefined
  try {
    const details = (JSON.parse(body) as { error?: { details?: Array<{ violations?: Array<{ quotaId?: string; quotaValue?: string }> }> } }).error?.details ?? []
    const day = details.flatMap((d) => d.violations ?? []).find((v) => /PerDay/i.test(v.quotaId ?? ''))
    if (Number(day?.quotaValue) > 0) rpd = Number(day!.quotaValue)
  } catch {
    // no details to read
  }
  return { free: true, ...(rpd ? { rpd } : {}) }
}

const GOOGLE_LIMITS: Record<string, { rpm: number; rpd: number }> = {
  'gemini-helium': { rpm: 5, rpd: 20 },
  'gemini-4-hydrogen': { rpm: 5, rpd: 20 },
}

/** All questions to Google together take at most this long: the nightly job has 180 s for everything (catalog.ts CHECK_MODELS_UNTIL_MS). */
export const CHECK_GOOGLE_MS = 40_000

/**
 * Google's chat models that are free today and not in FREE_IDS: each one that Google lists is asked one tiny question on the free key. Its project has no billing, so Google refuses a
 * paid-only model there with "limit: 0". Without one such refusal in the same round nothing shows that the project is still unbilled, and then none is added.
 * `was`: the ones found before with their daily limit, for a night on which Google gives no clear answer.
 * The models are asked side by side, each limit being the model's own, and `within` ms ends them all.
 */
export async function newGoogleModels(key: string, was: ReadonlyMap<string, number | undefined> = new Map(), within = CHECK_GOOGLE_MS): Promise<HostModel[]> {
  const base = 'https://generativelanguage.googleapis.com/v1beta/models'
  const headers = { 'x-goog-api-key': key, 'Content-Type': 'application/json' }
  const listed = ((await getJson(`${base}?pageSize=1000`, headers)) as { models?: Array<{ name?: string; inputTokenLimit?: number; supportedGenerationMethods?: string[] }> }).models ?? []
  const known = new Set(FREE_IDS['aistudio.google.com'].map((m) => m.id))
  const found: HostModel[] = []
  const refused: string[] = []
  /** With why, so that a model missing from the list can be explained from the log. */
  const unclear: string[] = []
  const asked = listed
    .map((m) => ({ id: (m.name ?? '').replace(/^models\//, ''), m }))
    .filter(({ id, m }) => /^(gemini|gemma)-/.test(id) && !NOT_CHAT.test(id) && !known.has(id) && m.supportedGenerationMethods?.includes('generateContent'))
  const over = AbortSignal.timeout(within)
  const says = await Promise.all(asked.map(async ({ id }) => {
    const ask = () => fetch(`${base}/${id}:generateContent`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Say OK.' }] }], generationConfig: { maxOutputTokens: 16 } }),
      signal: AbortSignal.any([over, AbortSignal.timeout(20_000)]),
    }).then(async (r) => ({ status: String(r.status), ...googleSays(r.status, await r.text()) }), (e: Error) => ({ status: e.name, free: undefined, rpd: undefined }))
    const first = await ask()
    // Too busy for a moment, or no answer: once more, while there is time.
    return first.free === undefined && !/^4/.test(first.status) && !over.aborted ? ask() : first
  }))
  for (const [i, { id, m }] of asked.entries()) {
    const said = says[i]!
    if (said.free === undefined) unclear.push(`${id} (${said.status})`)
    if (said.free === false) refused.push(id)
    if (!(said.free ?? was.has(id))) continue
    const limits = GOOGLE_LIMITS[id]
    const rpd = said.rpd ?? limits?.rpd ?? was.get(id)
    found.push({ id, tools: true, ...(m.inputTokenLimit ? { context: m.inputTokenLimit } : {}), ...(limits ? { rpm: limits.rpm } : {}), ...(rpd ? { rpd } : {}), in: id.startsWith('gemma') ? ['image'] : GEMINI_IN })
  }
  console.log(`google free tier: also free ${found.map((m) => m.id).join(', ') || 'none'}; not free ${refused.join(', ') || 'none'}; no clear answer ${unclear.join(', ') || 'none'}`)
  if (!refused.length) {
    if (found.length) console.warn('google free tier: no model was refused, so nothing shows that the project has no billing; none added')
    return []
  }
  return found
}

async function getJson(url: string, headers: Record<string, string>): Promise<unknown> {
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) })
  if (!r.ok) throw new Error(`${r.status} ${(await r.text().catch(() => '')).slice(0, 200)}`)
  return r.json()
}

/**
 * A host's free models today. Keyed hosts: the inventory's free ids, narrowed to the ones
 * the host's own model list still shows (kept whole if the list call fails). Kilo: its
 * public list, free text models only, minus routers and unnamed stealth models.
 * OpenRouter is not listed here: the catalog builds it from its own data.
 */
export async function listModels(host: Exclude<HostId, 'openrouter.com'>, k: HostKeys): Promise<HostModel[]> {
  if (host === 'kilo.ai') {
    const body = (await getJson('https://ai-gateway.kilo.ai/api/v1/models', {})) as {
      data: Array<{
        id: string
        isFree?: boolean
        mayTrainOnYourPrompts?: boolean
        context_length?: number
        supported_parameters?: string[]
        architecture?: { output_modalities?: string[]; input_modalities?: string[] }
      }>
    }
    return body.data
      .filter((m) => m.isFree === true)
      .filter((m) => (m.architecture?.output_modalities ?? ['text']).join() === 'text')
      .filter((m) => !/^(kilo-auto|openrouter|stealth)\//.test(m.id))
      .map((m) => ({
        id: m.id,
        tools: (m.supported_parameters ?? []).includes('tools'),
        ...(m.context_length ? { context: m.context_length } : {}),
        trains: m.mayTrainOnYourPrompts !== false,
        ...(() => {
          const x = (m.architecture?.input_modalities ?? []).filter((i): i is 'image' | 'audio' | 'video' | 'file' => ['image', 'audio', 'video', 'file'].includes(i))
          return x.length ? { in: x } : {}
        })(),
      }))
  }
  const h = HOSTS[host]
  const base = h.base(k)
  if (!base) {
    warnUnavailable(host)
    return []
  }
  const known = FREE_IDS[host]
  try {
    let listed: Set<string>
    if (host === 'cloudflare.com') {
      const j = (await getJson(`${base.replace(/\/ai\/v1$/, '')}/ai/models/search?per_page=500`, h.headers(k))) as {
        result?: Array<{ name?: string }>
      }
      listed = new Set((j.result ?? []).map((m) => m.name ?? ''))
    } else {
      const j = (await getJson(`${base}/models`, h.headers(k))) as { data?: Array<{ id?: string }> }
      // Google's OpenAI layer lists ids as "models/gemini-…".
      listed = new Set((j.data ?? []).map((m) => (m.id ?? '').replace(/^models\//, '')))
    }
    if (!listed.size) return known // an empty or unexpected list proves nothing
    if (host === 'z.ai') return known
    const gone = known.filter((m) => !listed.has(m.id)).map((m) => m.id)
    if (gone.length) console.warn(`source ${host}: not listed today: ${gone.join(', ')}`)
    return known.filter((m) => listed.has(m.id))
  } catch (e) {
    console.warn(`source ${host}: model list failed (${(e as Error).message}); using the inventory list`)
    return known
  }
}

/** Cloudflare spells some vendors differently from OpenRouter. */
const CF_VENDOR: Record<string, string> = { meta: 'meta-llama', 'zai-org': 'z-ai', moonshotai: 'moonshotai' }

/** Vendor of a bare model id, from its name (OVH and Z.ai ids carry no vendor). */
const NAME_VENDOR: Array<[RegExp, string]> = [
  [/^gpt-oss/, 'openai'],
  [/^(qwen|qwq)/, 'qwen'],
  [/^(meta-)?llama/, 'meta-llama'],
  [/^(mistral|ministral|codestral|devstral|magistral|pixtral)/, 'mistralai'],
  [/^(gemma|gemini)/, 'google'],
  [/^glm/, 'z-ai'],
  [/^deepseek/, 'deepseek'],
  [/^kimi/, 'moonshotai'],
  [/^minimax/, 'minimax'],
  [/^(nvidia-)?nemotron/, 'nvidia'],
]

/** A bare id as vendor/name: lower case, "3_3" read as "3.3", a "Meta-" prefix dropped. Unknown vendors stay bare. */
export function vendorFromName(id: string): string {
  const name = id.toLowerCase().replace(/(\d)_(\d)/g, '$1.$2')
  const hit = NAME_VENDOR.find(([re]) => re.test(name))
  if (!hit) return id
  return `${hit[1]}/${name.replace(/^meta-(?=llama)/, '')}`
}

/** A host id as vendor/name, the form catalog matching works on. */
export function canonicalId(host: string, id: string): string {
  if (host === 'aistudio.google.com') return `google/${id}`
  if (host === 'z.ai') return `z-ai/${id}`
  if (host === 'cloudflare.com') {
    const [vendor, ...rest] = id.replace(/^@cf\//, '').split('/')
    return `${CF_VENDOR[vendor!] ?? vendor}/${rest.join('/')}`
  }
  if (!id.includes('/')) return vendorFromName(id)
  return id
}
