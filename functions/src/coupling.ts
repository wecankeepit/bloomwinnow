
export type Coupling = 'agent' | 'search' | 'router'

/** The model ids the registry lists as model-api harnesses (their own server-side loop). */
export function agentModelsOf(harnesses: ReadonlyArray<{ access?: string; model?: string | null }> | undefined): Set<string> {
  const out = new Set<string>()
  for (const h of harnesses ?? []) if (h?.access === 'model-api' && typeof h.model === 'string' && h.model) out.add(h.model)
  return out
}

/** The model's own name part, without vendor or :variant. */
const namePart = (id: string) => (id.split('/').slice(1).join('/') || id).split(':')[0]!

/** Description phrases for a model that always searches the web. */
const ALWAYS_SEARCHES = /\b(always (searches|search(es)? the web|performs? a web search|grounds? (its )?answers? (in|with) (live )?web)|searches the web (on|for) every|every (request|query|call|answer) (is grounded in|includes|runs) a? ?web search|built-in web search on every)\b/i
/** Description phrases for a model that picks or combines other models. */
const ROUTES = /\b(model router|routing system|router (that|which)|trained to route|picks the best model|selects? the (best|most suitable) model|routes (each|every|your) (request|prompt|query)|ensemble of (models|llms)|multi-model (deliberation|ensemble)|multi-agent orchestration system)\b/i
/** Name parts that say router, ensemble or fusion (jev-router, switchyard is caught by its description). */
const ROUTER_NAME = /(^|[-_.])(router|routing|ensemble|fusion)([-_.]|$)/i

export function couplingOf(id: string, description: string | undefined, agents: ReadonlySet<string>): Coupling | undefined {
  const base = id.replace(/:free$/, '')
  if (agents.has(id) || agents.has(base)) return 'agent'
  if (id.startsWith('openrouter/')) return 'router'
  const desc = description ?? ''
  if (ROUTER_NAME.test(namePart(id)) || ROUTES.test(desc)) return 'router'
  if (base.startsWith('perplexity/sonar') || ALWAYS_SEARCHES.test(desc)) return 'search'
  return undefined
}
