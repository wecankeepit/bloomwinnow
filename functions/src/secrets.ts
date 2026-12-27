/**
 * The secrets registry (docs/connectors.md §2): every credential kind a user can hold,
 * how it is verified, what it costs and what it unlocks. storeSecret, removeSecret and
 * connectOpenRouter read it; the frontend mirrors the display fields in
 * src/council/catalog.ts (a frontend test keeps the two in step).
 *
 * Pure: no Firestore, no Functions runtime. Verification takes an injectable fetch.
 */

/** api-key: pay-as-you-go, pasted. plan-key: a subscription's key. oauth: a Connect flow. subscription-login: a consumer sign-in (none offered, §5.3). */
export type SecretType = 'api-key' | 'plan-key' | 'oauth' | 'subscription-login'

export type SecretKind =
  | 'openrouter'
  | 'openai'
  | 'anthropic'
  | 'google'
  | 'xai'
  | 'perplexity'
  | 'manus'
  | 'moonshot'
  | 'moonshot-cn'
  | 'zai'
  | 'alibaba'
  | 'nous'
  | 'perplexity-computer'
  | 'letta'
  | 'fireworks'
  | 'deepseek'
  | 'mistral'
  | 'deepinfra'
  | 'fal'
  | 'opencode'
  | 'brave'
  | 'exa'

/** One cheap authenticated call that proves a key works and costs nothing. */
export interface VerifyCall {
  url: string
  method?: 'GET' | 'POST'
  /** How the key is sent. */
  auth: 'bearer' | 'x-api-key' | 'x-goog-api-key' | 'x-manus-api-key' | 'key' | 'x-subscription-token'
  headers?: Record<string, string>
  /** Statuses that mean a bad key; default 401 and 403. Google and xAI answer a malformed key with 400. */
  rejects?: number[]
  /** Statuses besides 2xx that prove the key was accepted (Nous: 400 for a request with no messages). */
  accept?: number[]
  /** JSON body for a POST check (Z.ai has no list-models call: a 1-token chat on a free model). */
  body?: unknown
}

export interface SecretDef {
  kind: SecretKind
  /** What the UI calls it: "needs <label>". */
  label: string
  type: SecretType
  /** The vendor's display name. */
  vendor: string
  /** null: no way to verify a pasted value (the kind is not accepted yet). */
  verify: VerifyCall | null
  /** One line on cost: free tier, credits, card. */
  freeNote: string
  /** Where a user gets the key. */
  docs: string
  /** Harness registry ids this secret unlocks (or will, once their connector lands). */
  unlocks: string[]
  /** Registry `requires` spellings that mean this kind. */
  aliases: string[]
  /** A Connect button besides pasting. */
  connect?: 'openrouter-pkce' | 'perplexity-mcp'
  /** Keys screen section for api-keys that are not model providers: web search. */
  group?: 'search'
}

export const SECRETS: SecretDef[] = [
  {
    kind: 'openrouter',
    label: 'OpenRouter key',
    type: 'api-key',
    vendor: 'OpenRouter',
    verify: { url: 'https://openrouter.ai/api/v1/key', auth: 'bearer' },
    freeNote: "pay as you go; :free models: 50 free requests a day, 1,000 once you've bought $10 of credits",
    docs: 'https://openrouter.ai/keys',
    unlocks: ['perplexity/sonar-deep-research', 'x-ai/grok-multi-agent'],
    aliases: ['open-router'],
    connect: 'openrouter-pkce',
  },
  {
    kind: 'openai',
    label: 'OpenAI key',
    type: 'api-key',
    vendor: 'OpenAI',
    verify: { url: 'https://api.openai.com/v1/models', auth: 'bearer' },
    freeNote: 'pay as you go, prepaid credits',
    docs: 'https://platform.openai.com/settings/organization/api-keys',
    unlocks: ['openai/agents-api'],
    aliases: [],
  },
  {
    kind: 'anthropic',
    label: 'Anthropic key',
    type: 'api-key',
    vendor: 'Anthropic',
    verify: { url: 'https://api.anthropic.com/v1/models', auth: 'x-api-key', headers: { 'anthropic-version': '2023-06-01' } },
    freeNote: 'pay as you go, prepaid credits',
    docs: 'https://platform.claude.com/settings/keys',
    unlocks: ['anthropic/managed-agents'],
    aliases: ['claude'],
  },
  {
    kind: 'google',
    label: 'Google AI key',
    type: 'api-key',
    vendor: 'Google AI Studio',
    verify: { url: 'https://generativelanguage.googleapis.com/v1beta/models', auth: 'x-goog-api-key', rejects: [400, 401, 403] },
    freeNote: 'Google AI Studio: free tier, no card; the Antigravity agent runs free',
    docs: 'https://aistudio.google.com/apikey',
    unlocks: ['google/deep-research', 'google/deep-research-max', 'google/antigravity-agent'],
    aliases: ['gemini', 'google-ai-studio', 'aistudio'],
  },
  {
    kind: 'xai',
    label: 'xAI key',
    type: 'api-key',
    vendor: 'xAI',
    verify: { url: 'https://api.x.ai/v1/api-key', auth: 'bearer', rejects: [400, 401, 403] },
    freeNote: 'no free credits; load credits first',
    docs: 'https://console.x.ai/team/default/api-keys',
    unlocks: ['x-ai/agent-tools'],
    aliases: ['x-ai', 'grok'],
  },
  {
    kind: 'perplexity',
    label: 'Perplexity key',
    type: 'api-key',
    vendor: 'Perplexity',
    // GET /v1/models takes no auth, so it proves nothing; listing batches needs the key.
    verify: { url: 'https://api.perplexity.ai/v1/batches?limit=1', auth: 'bearer' },
    freeNote: 'pay as you go; no free tier',
    docs: 'https://console.perplexity.ai/project/keys',
    unlocks: ['perplexity/agent-api'],
    aliases: ['perplexity-ai'],
  },
  {
    kind: 'manus',
    label: 'Manus key',
    type: 'api-key',
    vendor: 'Manus',
    verify: { url: 'https://api.manus.ai/v2/project.list', auth: 'x-manus-api-key' },
    freeNote: 'free plan: 300 daily credits, lite agent only',
    docs: 'https://manus.im/app#settings/developers',
    unlocks: ['manus/manus'],
    aliases: ['manus-ai'],
  },
  {
    kind: 'moonshot',
    label: 'Moonshot key',
    type: 'api-key',
    vendor: 'Moonshot AI (Kimi)',
    verify: { url: 'https://api.moonshot.ai/v1/models', auth: 'bearer' },
    freeNote: 'pay as you go from a $1 top-up',
    docs: 'https://platform.kimi.ai/console/api-keys',
    unlocks: [],
    aliases: ['moonshotai', 'kimi', 'kimi-api'],
  },
  {
    // Moonshot's China platform: its own accounts, balances and keys (a platform.kimi.ai key is
    // refused there with 401, per its errors page). Kimi Hosted Agents lives only here.
    kind: 'moonshot-cn',
    label: 'Kimi China key',
    type: 'api-key',
    vendor: 'Moonshot AI (Kimi, China platform)',
    verify: { url: 'https://api.moonshot.cn/v1/models', auth: 'bearer' },
    freeNote: 'China platform (platform.kimi.com), its own account and balance; pay as you go, no free tier found',
    docs: 'https://platform.kimi.com/console/api-keys',
    unlocks: ['moonshotai/kimi-hosted-agents'],
    aliases: ['kimi-cn', 'moonshot-china', 'kimi-china', 'platform.kimi.com'],
  },
  {
    kind: 'zai',
    label: 'Z.ai key',
    type: 'api-key',
    vendor: 'Z.ai (GLM)',
    verify: {
      url: 'https://api.z.ai/api/paas/v4/chat/completions',
      method: 'POST',
      auth: 'bearer',
      body: { model: 'glm-4.5-flash', messages: [{ role: 'user', content: 'hi' }], max_tokens: 1 },
    },
    freeNote: 'pay as you go; GLM Flash models are free',
    docs: 'https://z.ai/manage-apikey/apikey-list',
    // z-ai/agents-api has only single-purpose agents (translation, video, slides): not a seat.
    unlocks: [],
    aliases: ['z-ai', 'zhipu', 'zhipu-bigmodel', 'bigmodel', 'glm'],
  },
  {
    kind: 'alibaba',
    label: 'Alibaba Model Studio key',
    type: 'api-key',
    vendor: 'Alibaba Cloud Model Studio',
    verify: { url: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models', auth: 'bearer' },
    freeNote: 'Singapore region: 1M free tokens per model for 90 days',
    docs: 'https://modelstudio.console.alibabacloud.com/model/settings/api-key',
    unlocks: ['qwen/model-studio-responses-agent'],
    aliases: ['alibaba-model-studio', 'dashscope', 'model-studio', 'alibaba-cloud'],
  },
  {
    kind: 'letta',
    label: 'Letta key',
    type: 'api-key',
    vendor: 'Letta',
    verify: { url: 'https://api.letta.com/v1/agents/?limit=1', auth: 'bearer' },
    freeNote: 'free plan: 3 agents, no model usage included; credits or Pro for models',
    docs: 'https://app.letta.com/api-keys',
    unlocks: ['letta/api'],
    aliases: ['letta-api', 'letta-cloud'],
  },
  {
    kind: 'fireworks',
    label: 'Fireworks key',
    type: 'api-key',
    vendor: 'Fireworks AI',
    // The OpenAI-compatible models list checks the key (keyless and bogus both 401); the
    // documented list needs an account id the key alone does not give.
    verify: { url: 'https://api.fireworks.ai/inference/v1/models', auth: 'bearer' },
    freeNote: '$1 starter credit',
    docs: 'https://app.fireworks.ai/settings/users/api-keys',
    unlocks: [],
    aliases: ['fireworks-ai'],
  },
  {
    kind: 'deepseek',
    label: 'DeepSeek key',
    type: 'api-key',
    vendor: 'DeepSeek',
    verify: { url: 'https://api.deepseek.com/user/balance', auth: 'bearer' },
    freeNote: 'pay as you go, top-up balance',
    docs: 'https://platform.deepseek.com/api_keys',
    unlocks: [],
    aliases: ['deep-seek'],
  },
  {
    kind: 'mistral',
    label: 'Mistral key',
    type: 'api-key',
    vendor: 'Mistral AI',
    verify: { url: 'https://api.mistral.ai/v1/models', auth: 'bearer' },
    freeNote: 'needs a plan with API access',
    docs: 'https://console.mistral.ai/api-keys',
    unlocks: [],
    aliases: ['mistral-ai', 'mistralai'],
  },
  {
    kind: 'deepinfra',
    label: 'DeepInfra key',
    type: 'api-key',
    vendor: 'DeepInfra',
    // The models list is public, but a key sent with it is checked (bogus 401). /v1/me would
    // refuse a valid key created without the account:read scope.
    verify: { url: 'https://api.deepinfra.com/v1/openai/models', auth: 'bearer' },
    freeNote: 'pay as you go',
    docs: 'https://deepinfra.com/dash/api_keys',
    unlocks: [],
    aliases: ['deep-infra'],
  },
  {
    kind: 'fal',
    label: 'fal.ai key',
    type: 'api-key',
    vendor: 'fal.ai',
    verify: { url: 'https://api.fal.ai/v1/models/pricing?endpoint_id=fal-ai/flux/schnell', auth: 'key' },
    freeNote: 'image, video, speech and music models as media seats (§13.6)',
    docs: 'https://fal.ai/dashboard/keys',
    unlocks: [],
    aliases: ['fal-ai', 'falai'],
  },
  {
    kind: 'opencode',
    label: 'OpenCode key',
    type: 'api-key',
    vendor: 'OpenCode',
    // OpenCode Console (formerly Zen) and Go share these keys; the models list is public but a
    // key sent with it is checked (bogus 401). Terms: use must not be "on behalf of or for the
    // benefit of any third party" (opencode.ai/legal/terms-of-service), and free models work
    // only inside OpenCode. A key here serves only its owner's own turns (scoping rule).
    verify: { url: 'https://opencode.ai/inference/v1/models', auth: 'bearer' },
    freeNote: 'paid models or a Go plan; free models only inside OpenCode',
    docs: 'https://opencode.ai/console',
    unlocks: [],
    aliases: ['open-code', 'opencode-zen', 'opencode-go', 'opencode-console'],
  },
  {
    kind: 'brave',
    label: 'Brave Search key',
    type: 'api-key',
    group: 'search',
    vendor: 'Brave Search',
    // Brave has no account endpoint: the check is one 1-result search (about $0.005 of the
    // monthly free credit). A bad or missing key answers 422, not 401.
    verify: { url: 'https://api.search.brave.com/res/v1/web/search?q=a&count=1', auth: 'x-subscription-token', rejects: [401, 403, 422] },
    freeNote: '$5 free credit a month; card required',
    docs: 'https://api-dashboard.search.brave.com/app/keys',
    unlocks: [],
    aliases: ['brave-search'],
  },
  {
    kind: 'exa',
    label: 'Exa key',
    type: 'api-key',
    group: 'search',
    vendor: 'Exa',
    verify: { url: 'https://api.exa.ai/websets/v0/teams/me', auth: 'x-api-key' },
    freeNote: '$10 free credit a month, no card',
    docs: 'https://dashboard.exa.ai/api-keys',
    unlocks: [],
    aliases: ['exa-ai'],
  },
  {
    kind: 'nous',
    label: 'Nous Portal key',
    type: 'api-key',
    vendor: 'Nous Research',
    verify: { url: 'https://inference-api.nousresearch.com/v1/chat/completions', method: 'POST', auth: 'bearer', body: { model: 'liquid/lfm-3-1.7b' }, accept: [400] },
    freeNote: 'free plan: free models only; credits or a subscription for the rest',
    docs: 'https://portal.nousresearch.com',
    unlocks: [],
    aliases: ['nous-portal', 'nousresearch', 'nous portal'],
  },
  {
    kind: 'perplexity-computer',
    label: 'Perplexity sign-in',
    type: 'oauth',
    vendor: 'Perplexity',
    // Not pasteable: the Connect flow stores OAuth tokens (pplxcomputer.ts, connectPerplexity).
    verify: null,
    freeNote: "bills your Perplexity account's credits; the Free plan has lower limits",
    docs: 'https://docs.perplexity.ai/docs/getting-started/integrations/computer-mcp-server',
    unlocks: ['perplexity/computer'],
    aliases: ['perplexity-account', 'perplexity-oauth'],
    connect: 'perplexity-mcp',
  },
]

/** How a person adds a kind of key: by the Connect flow where it has one, else in onebrowser, which shares it. */
export const howToAdd = (kind: unknown): string => (findSecret(kind)?.connect ? 'connect' : 'share from onebrowser')

export const SECRET_KINDS: SecretKind[] = SECRETS.map((s) => s.kind)

export const findSecret = (kind: unknown): SecretDef | undefined => SECRETS.find((s) => s.kind === kind)

const ALIAS = new Map<string, SecretKind>(SECRETS.flatMap((s) => [[s.kind, s.kind] as const, ...s.aliases.map((a) => [a, s.kind] as const)]))

/**
 * A registry `requires` value as a kind: `z-ai` and `zhipu-bigmodel` read `zai`, and so on.
 * Values that are no kind come back lowercased and trimmed, for "needs <Vendor> key".
 * Account sign-ins (`kimi-account`) are not keys and never map to a kind.
 */
export function normalizeRequirement(raw: string): string {
  const v = raw.trim().toLowerCase()
  return ALIAS.get(v) ?? v
}

/** The fetch init for a verify call: the key in the header the vendor expects. */
export function verifyRequest(v: VerifyCall, key: string): { url: string; init: RequestInit } {
  const auth: Record<string, string> =
    v.auth === 'bearer'
      ? { Authorization: `Bearer ${key}` }
      : v.auth === 'x-api-key'
        ? { 'x-api-key': key }
        : v.auth === 'x-goog-api-key'
          ? { 'x-goog-api-key': key }
          : v.auth === 'x-manus-api-key'
            ? { 'x-manus-api-key': key }
            : v.auth === 'key'
              ? { Authorization: `Key ${key}` }
              : { 'X-Subscription-Token': key }
  const body = v.body === undefined ? {} : { body: JSON.stringify(v.body), headers: { 'Content-Type': 'application/json' } }
  return {
    url: v.url,
    init: { method: v.method ?? 'GET', ...body, headers: { ...auth, ...(v.headers ?? {}), ...(body.headers ?? {}) } },
  }
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

/** A verify outcome: the UI hint on success, or a message for the user. */
export type VerifyResult = { ok: true; hint: string } | { ok: false; message: string; unimplemented?: boolean }

/**
 * Verify a pasted value with the kind's call. The hint is the key's label where the
 * vendor reports one (OpenRouter), else its last four characters.
 */
export async function verifySecret(def: SecretDef, value: string, fetchFn: FetchLike = fetch): Promise<VerifyResult> {
  if (!def.verify) return { ok: false, message: `${def.label} is not supported yet`, unimplemented: true }
  const last4 = `…${value.slice(-4)}`
  const { url, init } = verifyRequest(def.verify, value)
  let r: Response
  try {
    r = await fetchFn(url, { ...init, signal: AbortSignal.timeout(15_000) })
  } catch {
    return { ok: false, message: `could not reach ${def.vendor} to check the key` }
  }
  if ((def.verify.rejects ?? [401, 403]).includes(r.status)) return { ok: false, message: `${def.vendor} rejected the key (${r.status})` }
  if (!r.ok && !(def.verify.accept ?? []).includes(r.status)) return { ok: false, message: `${def.vendor} could not check the key (${r.status})` }
  if (def.kind === 'xai') {
    const body = (await r.json().catch(() => ({}))) as { api_key_blocked?: boolean; api_key_disabled?: boolean; team_blocked?: boolean }
    if (body.api_key_blocked || body.api_key_disabled || body.team_blocked) return { ok: false, message: 'xAI reports the key or team as blocked or disabled' }
    return { ok: true, hint: last4 }
  }
  if (def.kind === 'openrouter') {
    const body = (await r.json().catch(() => ({}))) as { data?: { label?: string } }
    return { ok: true, hint: body.data?.label || last4 }
  }
  return { ok: true, hint: last4 }
}

export async function exchangeOpenRouterCode(
  code: string,
  codeVerifier: string,
  fetchFn: FetchLike = fetch,
): Promise<{ ok: true; key: string } | { ok: false; message: string }> {
  let r: Response
  try {
    r = await fetchFn('https://openrouter.ai/api/v1/auth/keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, code_verifier: codeVerifier, code_challenge_method: 'S256' }),
      signal: AbortSignal.timeout(15_000),
    })
  } catch {
    return { ok: false, message: 'could not reach OpenRouter to finish connecting' }
  }
  if (r.status === 400 || r.status === 403) return { ok: false, message: 'OpenRouter refused the connect code; it may have expired, so connect again' }
  if (!r.ok) return { ok: false, message: `OpenRouter could not finish connecting (${r.status})` }
  const body = (await r.json().catch(() => ({}))) as { key?: unknown }
  return typeof body.key === 'string' && body.key ? { ok: true, key: body.key } : { ok: false, message: 'OpenRouter returned no key' }
}
