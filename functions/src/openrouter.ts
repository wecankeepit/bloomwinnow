/**
 * Streaming chat completion through OpenRouter (run contract §4), on the shared
 * OpenAI-compatible streamer. Never throws; see oaistream.ts.
 */
import { streamOpenAI, type ChatResult } from './oaistream.js'
import type { WireMessage } from './outputs.js'
import type { RawParams } from './run-types.js'
import type { ProviderReasoning } from './thinking.js'

export { BACKOFF_MS, retryable, sleep, type ChatMedia, type ChatResult } from './oaistream.js'

export const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions'
export const OPENROUTER_HOST = 'openrouter.ai'

export const OPENROUTER_HEADERS = { 'HTTP-Referer': 'https://your-project-id.web.app', 'X-Title': 'bloomwinnow' }

export interface ChatParams extends ProviderReasoning {
  temperature?: number
  max_tokens?: number
  plugins?: Array<{ id: string }>
  /** §13.2: asked for when the model's catalog `out` lists image or audio (respond, synthesize). */
  modalities?: string[]
  /** With modalities including audio (OpenRouter/OpenAI chat audio output; streaming only). */
  audio?: { voice: string; format: string }
  /** §15.9 a raw turn's whitelisted parameters (never set by the pipeline's own calls). */
  top_p?: number
  stop?: string | string[]
  seed?: number
  response_format?: RawParams['response_format']
  /** §14.7f OpenRouter's unified reasoning effort (OpenRouter only: other hosts drop it). */
  reasoning?: { effort: string }
}

export interface ChatRequest {
  key: string
  model: string
  messages: WireMessage[]
  params: ChatParams
  /** Aborts the fetch (cancel, deadline). */
  signal: AbortSignal
  /** Full text so far, after each content delta. */
  onDelta?: (text: string) => void
  /** Called once the first byte of the HTTP response arrives (status → streaming). */
  onOpen?: () => void
  /** See StreamRequest (oaistream.ts): set on free calls only. */
  firstByteMs?: number
  idleMs?: number
  firstTextMs?: number
  needFinish?: boolean
}

export function streamChat(req: ChatRequest): Promise<ChatResult> {
  return streamOpenAI({
    url: OPENROUTER_URL,
    headers: { Authorization: `Bearer ${req.key}`, ...OPENROUTER_HEADERS },
    body: { model: req.model, messages: req.messages, stream: true, usage: { include: true }, ...req.params },
    signal: req.signal,
    onDelta: req.onDelta,
    onOpen: req.onOpen,
    ...(req.firstByteMs ? { firstByteMs: req.firstByteMs } : {}),
    ...(req.idleMs ? { idleMs: req.idleMs } : {}),
    ...(req.firstTextMs ? { firstTextMs: req.firstTextMs } : {}),
    ...(req.needFinish ? { needFinish: true } : {}),
  })
}
