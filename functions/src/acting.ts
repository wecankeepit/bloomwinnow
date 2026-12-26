import { ACTS, siteOfRoot, modeOf, TOOL_ON, type SiteCatalog } from './bridgeseats.js'

export const API_ACTING = false
export const MINI_SEPARATES_ACTING = false
/** An acting turn's prompt is at most this many characters. */
export const ACTING_PROMPT_MAX = 2_000

/** Today's refusal (§15.4), byte for byte while the switch is off. */
export const ACTING_NOT_YET = 'acting for you is not available through the API yet'
export const ACTING_NOT_THIS_KEY = "acting for you is not allowed for this API key; the key's owner can allow it in the app, under keys"

const seatsOf = (raw: unknown): Array<Record<string, unknown>> => {
  const c = (raw && typeof raw === 'object' ? raw : {}) as { peers?: unknown }
  return (Array.isArray(c.peers) ? c.peers : []).filter((p): p is Record<string, unknown> => !!p && typeof p === 'object')
}
/** Whether the request asks any seat to act (only `acting: true` on the seat itself; nothing else implies it). */
export const asksActing = (council: unknown): boolean => seatsOf(council).some((p) => p.acting === true)

/**
 * Why a request that asks a seat to act cannot, before anything is read or counted; undefined
 * when it asks none or may go on to the kinds check. In order: the switch, the key's
 * permission, then the turn's bounds.
 */
export function actingRefusal(o: { on: boolean; keyKinds: readonly string[]; council: unknown; prompt: unknown; attachments: unknown; cid: unknown }): string | undefined {
  if (!asksActing(o.council)) return undefined
  if (!o.on) return ACTING_NOT_YET
  if (!o.keyKinds.length) return ACTING_NOT_THIS_KEY
  const prompt = typeof o.prompt === 'string' ? o.prompt.trim() : ''
  if (prompt.length > ACTING_PROMPT_MAX)
    return `an acting turn's prompt is at most ${ACTING_PROMPT_MAX} characters (this one has ${prompt.length}): an acting tool follows instructions it reads, so the prompt must be your question, not material`
  if (Array.isArray(o.attachments) && o.attachments.length) return 'an acting turn takes no attachments: an acting tool follows instructions it reads'
  if (o.cid !== undefined && o.cid !== null && o.cid !== '') return 'an acting turn always opens its own conversation (no cid)'
  return undefined
}

export function actedBeyond(byTools: unknown, allowed: readonly string[]): string[] {
  const shown = Array.isArray(byTools) ? byTools.filter((k): k is string => typeof k === 'string') : []
  return [...new Set(shown.filter((k) => ACTS.has(k) && !allowed.includes(k)))]
}
/** The turn's partial line for one seat that acted beyond its key. */
export const actedBeyondLine = (peerId: string, kinds: readonly string[]): string => `${peerId} acted with ${kinds.join(' and ')} on, which this key does not allow`

export function actingToolsOf(catalog: SiteCatalog | undefined, mode: string): Array<{ label: string; does: string; off?: true }> {
  return (modeOf(catalog, mode)?.tools ?? []).filter((t) => ACTS.has(t.does ?? '')).map((t) => ({ label: t.label, does: t.does!, ...(t[TOOL_ON] === false ? { off: true as const } : {}) }))
}

export function actingKindsProblem(
  peers: Array<{ id: string; root?: string; route?: string; acting?: unknown }>,
  catalogs: ReadonlyMap<string, SiteCatalog | undefined>,
  keyKinds: readonly string[],
  separates = MINI_SEPARATES_ACTING,
): string | undefined {
  for (const p of peers.filter((x) => x.acting === true)) {
    const site = siteOfRoot(p.root)
    if (!site) continue // startTurn refuses acting on any other seat in its own words
    const catalog = catalogs.get(site)
    if (!modeOf(catalog, p.route ?? '')) continue // startTurn's resolveSeat refuses a missing catalog or mode in its own words
    const tools = actingToolsOf(catalog, p.route ?? '')
    if (!tools.length) return `peer ${p.id}: ${site} ${p.route} lists no tool that acts for you, so an acting seat there has nothing to act with`
    const not = tools.filter((t) => !keyKinds.includes(t.does))
    if (not.length && !separates) {
      const kinds = [...new Set(not.map((t) => t.does))]
      return `peer ${p.id}: ${site} ${p.route} lists ${tools.map((t) => `${t.label} (${t.does})`).join(', ')}; this key does not allow ${kinds.join(' or ')}, and the bridge cannot switch some acting tools on and not others yet`
    }
    const allowed = tools.filter((t) => keyKinds.includes(t.does))
    if (!allowed.some((t) => !t.off)) {
      const off = allowed.map((t) => `${t.label} (${t.does})`).join(', ')
      return `peer ${p.id}: ${site} ${p.route} lists ${off}, but a new chat there starts with ${allowed.length > 1 ? 'them' : 'it'} off, and acting: true turns nothing on, so an acting seat there has nothing to act with`
    }
  }
  return undefined
}
