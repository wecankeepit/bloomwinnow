import { findSecret } from './catalog'
import type { Secrets } from './council'

export type Grounding = 'off' | 'auto' | 'brave' | 'exa'
/** Search providers a turn can name; each is a secret kind. */
export const SEARCH_GROUNDINGS = ['brave', 'exa'] as const
export type SearchGrounding = (typeof SEARCH_GROUNDINGS)[number]

export const isSearchGrounding = (g: string | undefined): g is SearchGrounding => (SEARCH_GROUNDINGS as readonly string[]).includes(g ?? '')

/** The provider's name as the keys settings call it ("Brave Search"), else the id. */
export const searchProviderName = (g: SearchGrounding) => findSecret(g)?.label.replace(/ (key|API key)$/i, '') ?? g

export interface GroundingOption {
  value: Grounding
  /** Short text in the picker: "off", "auto", "Brave (coming)". */
  label: string
  /** Longer text for the title and the note under the prompt. */
  note: string
}

/** What the picker offers: off and auto always, a search provider only when its key is held. */
export function groundingOptions(secrets: Secrets): GroundingOption[] {
  return [
    { value: 'off', label: 'off', note: 'no web search added' },
    { value: 'auto', label: 'auto', note: 'harnesses and models that search on their own (agent harnesses, OpenRouter web plugin on your OpenRouter key)' },
    ...SEARCH_GROUNDINGS.filter((g) => secrets[g]).map((g) => ({
      value: g,
      label: `${searchProviderName(g)} (coming)`,
      note: comingNote(g),
    })),
  ]
}

/** What the B panel says while a search provider is chosen, so nothing pretends to work. */
export const comingNote = (g: SearchGrounding) => `coming: search on your ${searchProviderName(g)} key · runs as auto for now`

/** The grounding a turn is sent with: a search provider whose key is gone falls back to auto. */
export const groundingForTurn = (g: Grounding, secrets: Secrets): Grounding => (isSearchGrounding(g) && !secrets[g] ? 'auto' : g)

/** What the pipeline runs today: a search provider runs as auto until its calls are built. */
export const searchesAs = (g: Grounding | undefined): 'off' | 'auto' => (!g || g === 'off' ? 'off' : 'auto')
