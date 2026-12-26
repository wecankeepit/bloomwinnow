/**
 * The keys settings (docs/connectors.md §2): secrets grouped by type, each with what it
 * unlocks. Pure, so it is tested without React.
 */
import { BUILT_CONNECTORS, builtRunnable, ROOTS, SECRETS, findRoot, normalizeRequirement, type SecretDef, type SecretKind, type SecretType } from './catalog'
import type { HarnessEntry } from './harnesses'

/**
 * Settings groups in display order; subscription logins (none offered, §5.3) would sit with
 * sign-ins. `search`: api-keys whose def is in the search group (Brave, Exa), shown apart.
 */
export const SECRET_GROUPS: { title: string; types: SecretType[]; empty: string; search?: boolean }[] = [
  { title: 'API keys', types: ['api-key'], empty: '' },
  { title: 'Search', types: ['api-key'], empty: '', search: true },
  { title: 'Plan keys', types: ['plan-key'], empty: "coding-plan keys (Kimi, GLM, Alibaba) aren't accepted: their terms forbid use from a server; their pay-as-you-go keys above are fine" },
  { title: 'Sign-ins', types: ['oauth', 'subscription-login'], empty: '' },
]

export interface Unlock {
  id: string
  name: string
  /** Runnable today with this secret; otherwise listed for when its connector lands. */
  live: boolean
}

export interface SecretRowView {
  def: SecretDef
  held?: { hint: string; keys?: { id: string; label: string; hint: string; isDefault: boolean }[] }
  unlocks: Unlock[]
}

/**
 * The kinds a registry entry needs here: its connector root's requirement when it has a
 * runnable one (bloomwinnow-hosted roots need none), else its requires, normalized.
 */
export function entryKinds(e: HarnessEntry): string[] {
  const root = e.connector ? findRoot(e.connector) : undefined
  if (e.access === 'model-api' && e.model) return [findRoot(e.connector ?? 'openrouter@api')?.requirement ?? 'openrouter']
  if (root) return [root.requirement, ...root.routes.map((r) => r.requirement)].filter((k): k is SecretKind => !!k)
  return (e.requires ?? []).map(normalizeRequirement)
}

/**
 * What a secret unlocks: live registry entries that need it, then the secret's own
 * `unlocks` list (named from the registry where it is listed), live first.
 */
export function unlocksOf(def: SecretDef, harnesses: HarnessEntry[]): Unlock[] {
  const byId = new Map(harnesses.map((e) => [e.id, e]))
  const out = new Map<string, Unlock>()
  // Harnesses this build runs on the user's own key of this kind: an entry wired to one root of
  // a harness (Antigravity's registry entry is on antigravity@free) is unlocked by the key
  // when another built root of that harness takes it (antigravity@google.com).
  const keyed = new Set(ROOTS.filter((r) => r.requirement === def.kind || r.routes.some((x) => x.requirement === def.kind)).map((r) => r.harness))
  const runnable = builtRunnable
  const harness = (e: HarnessEntry) => findRoot(e.connector ?? BUILT_CONNECTORS[e.id]?.root)?.harness
  for (const e of harnesses)
    if (runnable(e) && (entryKinds(e).includes(def.kind) || keyed.has(harness(e) ?? '\0'))) out.set(e.id, { id: e.id, name: e.name, live: true })
  for (const id of def.unlocks) {
    if (out.has(id)) continue
    const e = byId.get(id)
    // Entries the registry has hidden or dropped are not advertised.
    if (byId.size && (!e || e.status === 'unverified' || e.status === 'app-only')) continue
    out.set(id, { id, name: e?.name ?? id, live: false })
  }
  return [...out.values()].sort((a, b) => Number(b.live) - Number(a.live))
}

export function secretGroups(
  held: Partial<Record<string, { hint: string; keys?: { id: string; label: string; hint: string; isDefault: boolean }[] }>>,
  harnesses: HarnessEntry[],
): { title: string; empty: string; rows: SecretRowView[] }[] {
  return SECRET_GROUPS.map((g) => ({
    title: g.title,
    empty: g.empty,
    rows: SECRETS.filter((d) => g.types.includes(d.type) && (d.group === 'search') === !!g.search).map((def) => ({
      def,
      ...(held[def.kind] ? { held: { hint: held[def.kind]!.hint, ...(held[def.kind]!.keys ? { keys: held[def.kind]!.keys } : {}) } } : {}),
      unlocks: unlocksOf(def, harnesses),
    })),
  }))
}
