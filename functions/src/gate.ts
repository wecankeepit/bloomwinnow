/**
 * The secretary gate's decisions (run contract §9), as pure functions.
 *
 *   answer    → proceed
 *   question  → re-call the peer once with the secretary's reply; a second question is a refusal
 *   refusal   → drop (respond: out of the turn; grade: that grader's column is empty)
 *   empty     → drop, decided without a secretary call
 *   call error→ drop (respond) / empty column (grade)
 *   gate call failed or unreadable → proceed (the gate fails open)
 */
import type { GateKind } from './run-types.js'

/** No usable text: blank, or only whitespace and markup (tags, markdown punctuation). */
export function isEmptyText(text: string): boolean {
  const stripped = text
    .replace(/<[^>]*>/g, ' ')
    .replace(/[`*_#>~|\-=+[\](){}.,:;!?"'\\/]/g, ' ')
    .trim()
  return !/[\p{L}\p{N}]/u.test(stripped)
}

export type Decision =
  | { action: 'proceed' }
  | { action: 'recall' }
  | { action: 'drop'; kind: 'refusal' | 'empty' | 'error' }

/**
 * @param ok       the peer's call ended ok (or salvaged)
 * @param text     the reply's final text
 * @param kind     the gate's verdict; undefined when the gate call failed (fail open)
 * @param recalled this reply is already the re-call after a question
 * @param artifacts stored artifacts in the reply (§13.3)
 */
export function decide(o: { ok: boolean; text: string; kind?: GateKind; recalled: boolean; artifacts?: number }): Decision {
  if (!o.ok) return { action: 'drop', kind: 'error' }
  // §13.3: empty means no text and no stored artifact.
  if ((isEmptyText(o.text) && !o.artifacts) || o.kind === 'empty') return { action: 'drop', kind: 'empty' }
  switch (o.kind) {
    case 'question':
      return o.recalled ? { action: 'drop', kind: 'refusal' } : { action: 'recall' }
    case 'refusal':
      return { action: 'drop', kind: 'refusal' }
    default:
      return { action: 'proceed' }
  }
}

/** §9.3: grading needs two gradable responses; one stands alone; none is an error. */
export function afterRespond(gradable: number): 'grade' | 'single' | 'none' {
  return gradable >= 2 ? 'grade' : gradable === 1 ? 'single' : 'none'
}

/** What the secretary tells a peer that asked, when its JSON gave no reply. */
export const DEFAULT_REPLY = 'Proceed with the most sensible option and finish the task without asking again.'

/** §13.3: a reply with a stored artifact and under this much text is an answer without a gate call. */
export const ARTIFACT_ANSWER_CHARS = 200
