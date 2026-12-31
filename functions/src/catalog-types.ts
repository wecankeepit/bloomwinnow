/**
 * The catalog's types, with no imports but types from pure files: system/catalog's model rows
 * (ModelEntry) and what they hold (sources and their free limits, live stats, inputs, media
 * generation), so code the page bundles (pick.ts) can name them without pulling in the
 * catalog's Functions, Firestore or network code. Declared here once; catalog.ts, sources.ts,
 * live.ts and media-catalog.ts re-export them under the same names.
 */
import type { Coupling } from './coupling.js'

/** §13.3 input modalities other than text ('file' = PDF). */
export type ModelInput = 'image' | 'audio' | 'video' | 'file'

export interface ModelEntry {
  /** OpenRouter id, vendor/name[:free]. */
  id: string
  vendor: string
  name: string
  /** Artificial Analysis intelligence index, borrowed from the paid twin for :free ids. */
  iq?: number
  /** The day of the last score, when Artificial Analysis no longer scores a free model and `iq` is kept from before. */
  iqAsOf?: string
  /** Artificial Analysis median output tokens/s (paid models only; free speed is measured). */
  speed?: number
  /** OpenRouter price per 1M tokens, blended 3:1 prompt:completion. */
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
  /** Artificial Analysis slug the IQ came from. */
  aa?: string
  aaName?: string
  /** Weekly OpenRouter tokens from the public rankings, when in the top 50. */
  usage?: number
  /** Live-call validation. */
  alive?: boolean
  validatedAt?: string
  measuredSpeed?: number
  /** Output modalities when not text-only, e.g. ["text","image"]. */
  out?: string[]
  /**
   * Input modalities other than text (§13.3 perception), e.g. ["image","file"]: OpenRouter's
   * architecture.input_modalities, or the host's list for a model only other hosts serve.
   */
  in?: ModelInput[]
  /** Id suffix after ":", other than free: batch, thinking, nitro, floor, exacto… */
  variant?: string
  /** OpenRouter's own routers and "~vendor/latest" aliases. */
  router?: boolean
  /**
   * What the provider wraps around this model on every call (coupling.ts): a server-side
   * agent loop, a built-in web search, or a router over other models. Absent for ordinary
   * models.
   */
  coupling?: Coupling
  /** The developer's entry model (sources.ts ENTRY_MODELS): what it serves free to bring in sign-ups. */
  entry?: boolean
  /** How the model behaved in real council runs over the last 7 days (only when it had calls). */
  live?: LiveStats
  /** Every free way to call this model (§10.1), across OpenRouter, Google, Groq, Cloudflare, Kilo. */
  sources?: Source[]
  /** Artificial Analysis slug (same as `aa`), named per §10.1. */
  aaSlug?: string
  /**
   * §13.6 media-only models: the generation wire OpenRouter serves it on, and what its
   * dedicated list (/api/v1/images/models, /videos/models) or the speech entry adds.
   */
  gen?: MediaGen
}

/** What a media model's dedicated OpenRouter list says it takes (absent fields: not listed). */
export interface MediaGen {
  wire: MediaWire
  aspectRatios?: string[]
  resolutions?: string[]
  sizes?: string[]
  durations?: number[]
  formats?: string[]
  /** Video: generates sound with the picture. */
  audio?: boolean
  /** Speech: the voices it lists (the first is sent when the seat names none), at most 24. */
  voices?: string[]
  /** Video: OpenRouter's per-SKU USD prices (per second, per resolution), as listed. */
  pricing?: Record<string, string>
}

/** The generation wire a category's seats use. speech-to-text and speech-to-speech have none yet. */
export type MediaWire = 'image' | 'video' | 'speech' | 'music'

/** Per source host (§10.1): the cascade's cooldown signal. */
export interface HostLive {
  calls: number
  errors: number
  rateLimited: number
  asOf: string
  /** ISO time of the newest 429, overload or timeout from this host for this model. */
  lastRateLimitedAt?: string
}

export interface LiveStats {
  /** respond, grade, synthesize, gate and extract calls, any status (gate-window cut-offs excepted). */
  calls: number
  /** Of those, status 'error'. */
  errors: number
  /** Of those errors, 429s, overloaded 503s and timeouts (see above). */
  rateLimited: number
  /** Gate verdicts of 'refusal' on this model's replies (respond or grade). */
  refusals: number
  /** respond calls that ended 'ok' and were not dropped by the gate. */
  okAnswers: number
  /** The median seconds from sending to the whole answer, over the okAnswers a free source gave (run-contract §10.1). Absent when there were none. */
  medianAnswerS?: number
  /** ISO time of the newest event scanned. */
  asOf: string
  /** The same counts split by the host that served each call (events' to.host). */
  sources?: Record<string, HostLive>
}

/** What a free-tier limit is counted against: all models of the account, each model, or each model per caller IP. */
export type LimitShared = 'account' | 'model' | 'ip'

/**
 * Free-tier rate limits bloomwinnow's single system key (or, keyless, its egress IP) gets for
 * a model on a host, as published or read on the host's console (docs/free-sources.md).
 * Every field is left out when unknown or unpublished: never a guess.
 */
export interface SourceLimits {
  /** Requests per minute. */
  rpm?: number
  /** Requests per day. */
  rpd?: number
  /** Tokens (input and output) per minute. */
  tpm?: number
  /** Tokens per day. */
  tpd?: number
  /** Output tokens per minute, where the host caps them apart from tpm. */
  otpm?: number
  limitShared?: LimitShared
  /** A limit that is not a request count (Cloudflare's daily Neurons), or how the count is shared. */
  limitNote?: string
}

export interface Source extends SourceLimits {
  host: string
  /** The host's own id for the model. */
  id: string
  free: boolean
  tools: boolean
  context?: number
  /** The host may train on prompts (disclosed in the harness note). */
  trains?: boolean
  note?: string
}
