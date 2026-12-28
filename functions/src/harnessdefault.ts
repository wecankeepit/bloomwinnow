
/** A seat's `model` meaning "the harness's own default": no model and no effort are sent. */
export const HARNESS_DEFAULT = 'default'
export const isHarnessDefault = (model: unknown): boolean => model === HARNESS_DEFAULT

export const DEFAULT_SURFACES: ReadonlySet<string> = new Set(['claude-code', 'codex', 'chatgpt.com', 'gemini.google.com', 'opencode', 'antigravity'])

export const DEFAULT_INSTEAD_PRIORITY = 3
/** Why a seat asked for at its default sits on its surface's level 3 instead (recorded on the candidate, shown in the answer). */
export const insteadLine = (surface: string) => `${surface} does not yet take its own default; level ${DEFAULT_INSTEAD_PRIORITY} used`
/** The same, for an ask that carries images or a video where level 3's model cannot see them (`images: false`): the level that was used instead. */
export const insteadSeeingLine = (surface: string, level: number) => `${surface} does not yet take its own default; level ${DEFAULT_INSTEAD_PRIORITY}'s model cannot see images, level ${level} used`
/** The refusal when no level's model can see them (no semicolon: a passed-over reason is kept to its first clause, subfallback's `clause`). */
export const insteadBlindLine = (surface: string) => `${surface} does not yet take its own default, level ${DEFAULT_INSTEAD_PRIORITY}'s model cannot see images, and no other level of its table can be asked with a model that does`

/** The request fields a default request leaves out (§16: "no new field"). */
export const DEFAULT_OMITS = ['model', 'modelLabel', 'effort', 'level'] as const

export function defaultRequest<T extends object>(body: T): T {
  const out = { ...body } as Record<string, unknown>
  for (const k of DEFAULT_OMITS) delete out[k]
  return out as T
}

/** The answer's word that it ran at the harness's own default (§16: `by.default: true`). */
export const ranDefault = (by: unknown): boolean => !!by && typeof by === 'object' && (by as { default?: unknown }).default === true

export const seatModelOf = (by: unknown, max = 120): string | undefined => {
  if (!by || typeof by !== 'object') return undefined
  const r = by as Record<string, unknown>
  for (const k of ['modelLabel', 'names', 'model', 'label']) {
    const v = r[k]
    if (typeof v === 'string' && v.trim()) return v.trim().slice(0, max)
  }
  return undefined
}

/** The model the answer read back, when it names one (`by.modelLabel`, `names`, `model` or `label`, seatModelOf; null on codex for a default request). */
export const ranModel = (by: unknown): string | undefined => seatModelOf(by, 200)
