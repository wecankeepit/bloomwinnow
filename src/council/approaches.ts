/**
 * The four approaches a harness row offers (run contract §12.5), each lit or grayed with what
 * would light it:
 *   container   free, our container      <harness>\bloomwinnow.com@free/openrouter.com
 *   vendor-free free, vendor API, our key <harness>\<vendor host>@free           (antigravity@free)
 *   api         the user's key           …@api/<provider host>  or  <harness>\<vendor host>@api
 *   bridge      the user's subscription  <harness>\onebrowser@bridge            (not built: grayed)
 * Pure, so it is tested without React.
 */
import { RUNNER_KEY_ONLY, RUNNER_WIRES, type Wire } from '../../functions/src/runner-wires'
import { ROOTS, findSecret, requirementLabel, type SecretKind } from './catalog'

/** The part of a ProviderDef (functions/src/providers.ts, §12.2) the selector needs. */
export interface ProviderLite {
  id: string
  host: string
  kind: SecretKind
  wires: Wire[]
  media?: boolean
}

export type ApproachMode = 'container' | 'vendor-free' | 'api' | 'bridge'

export interface Approach {
  mode: ApproachMode
  /** Short chip text: "free · our container", "api · deepseek.com". */
  label: string
  lit: boolean
  /** What would light a grayed approach: "needs Google AI key · paste". */
  why?: string
  /** What picking it sets on the seat (absent on a grayed bridge). */
  target?: { rootId: string; routeId: string }
}

export interface ApproachContext {
  providers: ProviderLite[]
  /** Secret kinds the signed-in user holds. */
  held: ReadonlySet<string>
  /** Subscription flags (users/{uid}.subscriptions). */
  subscriptions: Partial<Record<string, true>>
  eea?: boolean
}

/** Harnesses the bridge proposal names, and the subscription that would light each. */
const BRIDGE: Record<string, string> = { 'claude-code': 'anthropic', codex: 'openai' }

const how = (kind: string) => {
  const d = findSecret(kind)
  return d?.connect && d.verify ? 'connect or paste' : d?.connect ? 'connect' : 'paste'
}

/** The runner root for a harness, when the runner image ships an adapter for it. */
export const runnerRootId = (harness: string) => (RUNNER_WIRES[harness] || RUNNER_KEY_ONLY[harness] ? `${harness}@bloomwinnow` : undefined)

/** Providers a runner adapter can run on with a user's key: text providers speaking any of its wires. */
export const providersForWires = (wires: Wire[], providers: ProviderLite[]) => providers.filter((p) => !p.media && p.wires.some((w) => wires.includes(w)))

/**
 * Every approach for one harness, in §12.5 order. A runner harness gets one api chip per
 * provider whose key the user holds (only those: provider routes are not advertised), or a
 * single grayed chip saying a provider key would light it. Vendor-hosted roots of the same
 * harness (antigravity@free, antigravity@google.com) add their free and api chips. The bridge
 * shows only for the harnesses the proposal names, once the subscription is ticked.
 */
export function approachesFor(harness: string, ctx: ApproachContext): Approach[] {
  const out: Approach[] = []
  const runner = runnerRootId(harness)
  const only = RUNNER_KEY_ONLY[harness]
  // Claude Code and Gemini CLI have no free route (§12.4).
  if (runner && !only) out.push({ mode: 'container', label: 'free · our container', lit: true, target: { rootId: runner, routeId: 'openrouter.com' } })
  for (const r of ROOTS.filter((x) => x.harness === harness && x.mode === 'free' && x.id !== runner)) {
    const away = !!ctx.eea && !!r.noEea
    out.push({
      mode: 'vendor-free',
      label: `free · ${r.host}`,
      lit: !away,
      ...(away ? { why: 'not served in the EEA, UK or Switzerland' } : {}),
      target: { rootId: r.id, routeId: r.routes[0]!.id },
    })
  }
  if (runner) {
    const fit = only?.providers ? ctx.providers.filter((p) => only.providers!.includes(p.id)) : providersForWires(RUNNER_WIRES[harness] ?? [], ctx.providers)
    const mine = fit.filter((p) => ctx.held.has(p.kind))
    // A runner's OpenRouter route is 'openrouter.com@api': the bare host is its free route.
    for (const p of mine) out.push({ mode: 'api', label: `api · ${p.host}`, lit: true, target: { rootId: runner, routeId: p.host === 'openrouter.com' ? 'openrouter.com@api' : p.host } })
    // One provider (Claude Code on Anthropic, Gemini CLI on Google): name its key and how to add it.
    if (!mine.length && fit.length === 1) {
      const p = fit[0]!
      out.push({ mode: 'api', label: `api · ${p.host}`, lit: false, why: `needs ${requirementLabel(p.kind)} · ${how(p.kind)}` })
    } else if (!mine.length && fit.length) out.push({ mode: 'api', label: 'api · your key', lit: false, why: `needs a key for ${fit.slice(0, 3).map((p) => p.host).join(', ')}${fit.length > 3 ? '…' : ''}` })
  }
  // Vendor-hosted roots on a user's key or sign-in (antigravity@google.com, hermes@nous).
  for (const r of ROOTS.filter((x) => x.harness === harness && x.mode !== 'free' && x.requirement)) {
    const lit = ctx.held.has(r.requirement!)
    out.push({
      mode: 'api',
      label: `${r.mode ?? 'api'} · ${r.host}`,
      lit,
      ...(lit ? {} : { why: `needs ${requirementLabel(r.requirement!)} · ${how(r.requirement!)}` }),
      target: { rootId: r.id, routeId: r.routes[0]!.id },
    })
  }
  const sub = BRIDGE[harness]
  if (sub && ctx.subscriptions[sub]) out.push({ mode: 'bridge', label: 'bridge (coming)', lit: false, why: 'your bloomwinnow bridge is not built yet' })
  return out
}
