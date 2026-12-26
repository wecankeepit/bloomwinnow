/**
 * Direct chat seats (run contract §12.3): `<provider>@api`, one root per text provider in the
 * registry (providers.ts), shaped like openrouter@api. A seat streams plain OpenAI chat
 * (oaistream) to the provider's chat endpoint with the turn owner's default key; events record
 * the provider's host and keyOwner 'user'.
 *
 * Scoping (§12.1): the key comes only from the turn's own account (keyForTurn); a seat whose
 * key is missing fails with "add your <label>" and never falls back to another payer.
 */
import { keyForTurn, type ReadSecrets } from './keyring.js'
import { streamOpenAI, type ChatResult } from './oaistream.js'
import type { ChatParams } from './openrouter.js'
import { PROVIDERS, authHeaders, endpointUrl, findProvider, type ProviderDef } from './providers.js'
import type { WireMessage } from './outputs.js'
import { findSecret } from './secrets.js'
import { PAYMENTS_PROFILE, capRefusal, paygFor, type OwnSpend, type PaygEntry } from './payg.js'

/** A run.ts RootDef for a direct chat seat. */
export interface ProviderRootDef {
  host: string
  harness: string
  mode: 'api'
  needsUserKey: true
  via: 'provider'
  provider: string
}

/**
 * `<provider>@api` for every text provider with a chat wire. openrouter@api already exists
 * (it predates the registry and carries grounding plugins), so it is not redefined here.
 */
export const PROVIDER_ROOTS: Record<string, ProviderRootDef> = Object.fromEntries(
  PROVIDERS.filter((p) => !p.media && p.wires.includes('chat') && p.id !== 'openrouter').map((p) => [
    `${p.id}@api`,
    { host: p.host, harness: p.id, mode: 'api', needsUserKey: true, via: 'provider', provider: p.id },
  ]),
)

export const providerOfRoot = (root: string | undefined): ProviderDef | undefined => findProvider(PROVIDER_ROOTS[root ?? '']?.provider)

/** request.endpoint on a direct chat seat's event. */
export const providerEndpoint = (p: ProviderDef) => `${p.id}:/chat/completions`

/** The exact body a direct chat call sends (request.raw). */
export const providerBody = (model: string, messages: WireMessage[], params: ChatParams) => ({ model, messages, stream: true, ...params })

const labelOf = (p: ProviderDef) => findSecret(p.kind)?.label ?? `${p.name} key`
/** "OpenAI key": what a missing key is called in words. */
export const providerLabel = labelOf

/**
 * The kinds a turn's direct chat seats need, checked before the turn starts: the first one the
 * turn's own account lacks, as "add your <label>". §16 B2: while PAYMENTS_PROFILE is on, an offered
 * entry of the account's onebrowser profile (`payg`) holds the provider too (payg.ts paygFor), and
 * its daily cap refuses the seat here, in words, when the day's spend has reached it.
 */
export async function missingProviderKey(
  read: ReadSecrets,
  turn: { uid: string; anonymous: boolean },
  roots: (string | undefined)[],
  payg?: readonly PaygEntry[],
  on: boolean = PAYMENTS_PROFILE,
  /** Our own count of what was spent through an entry (paidkey.ts readOwnSpend), read only for a period the entry has a cap for; absent: the profile's figures alone. */
  own?: (e: PaygEntry) => Promise<OwnSpend | undefined>,
): Promise<string | undefined> {
  const seen = new Set<string>()
  for (const r of roots) {
    const p = providerOfRoot(r)
    if (!p || seen.has(p.kind)) continue
    seen.add(p.kind)
    const e = on && !turn.anonymous && turn.uid ? paygFor(payg, p.id) : undefined
    if (e) {
      const cap = capRefusal(e, undefined, await own?.(e))
      if (cap) return `the ${p.name} seat runs on your key from onebrowser: ${cap}`
      continue
    }
    const k = await keyForTurn(read, turn, p.kind, labelOf(p))
    if (!k.ok) return `the ${p.name} seat runs on your own key: ${k.message}`
  }
  return undefined
}

/** One seat's key, scoped to the turn's account; '' when missing (the call then fails). */
export async function providerKey(read: ReadSecrets, turn: { uid: string; anonymous: boolean }, root: string): Promise<{ key: string; error?: string }> {
  const p = providerOfRoot(root)
  if (!p) return { key: '', error: `unknown provider root ${root}` }
  const k = await keyForTurn(read, turn, p.kind, labelOf(p))
  return k.ok ? { key: k.key } : { key: '', error: k.message }
}

export interface ProviderCall {
  root: string
  key: string
  model: string
  messages: WireMessage[]
  params: ChatParams
  signal: AbortSignal
  /** A stable id for the conversation, for providers that ask for one (OpenCode: x-opencode-session). */
  session?: string
  onOpen?: () => void
  onDelta?: (text: string) => void
}

/** Stream one direct chat call. Never throws; a missing key fails without calling anyone. */
export async function streamProvider(c: ProviderCall): Promise<ChatResult> {
  const p = providerOfRoot(c.root)
  const url = p && endpointUrl(p, 'chat')
  if (!p || !url) return { ok: false, text: '', error: `no chat endpoint for ${c.root}`, tries: 0 }
  if (!c.key) return { ok: false, text: '', error: `add your ${labelOf(p)}`, tries: 0 }
  return streamOpenAI({
    url,
    headers: authHeaders(p, c.key, 'chat', c.session),
    body: providerBody(c.model, c.messages, c.params),
    signal: c.signal,
    ...(c.onOpen ? { onOpen: c.onOpen } : {}),
    ...(c.onDelta ? { onDelta: c.onDelta } : {}),
    // The user's own paid call: transport retries are fine, no free-call timeouts.
    retries: 2,
  })
}
