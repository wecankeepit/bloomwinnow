/**
 * What the reader opened or folded in a conversation, remembered in this browser: a card keeps the
 * state it was left in when the conversation is opened again. Only the choices are kept, never text.
 */
const KEY = 'bloomwinnow.folds'
/** The newest choices kept; older ones fall back to how a card starts. */
export const FOLDS_KEPT = 400

type Store = Pick<Storage, 'getItem' | 'setItem'>
const local = (): Store | undefined => {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage
  } catch {
    return undefined
  }
}

function read(store: Store | undefined): [string, 0 | 1][] {
  try {
    const v = JSON.parse(store?.getItem(KEY) ?? '[]') as unknown
    return Array.isArray(v) ? v.filter((x): x is [string, 0 | 1] => Array.isArray(x) && typeof x[0] === 'string' && (x[1] === 0 || x[1] === 1)) : []
  } catch {
    return []
  }
}

/** The remembered state of one card, or undefined when the reader never touched it. */
export function foldOf(id: string, store: Store | undefined = local()): boolean | undefined {
  const hit = read(store).find(([k]) => k === id)
  return hit && hit[1] === 1
}

/** `undefined` forgets the choice: the card starts as it would have. */
export function setFold(id: string, open: boolean | undefined, store: Store | undefined = local()) {
  try {
    store?.setItem(KEY, JSON.stringify([...read(store).filter(([k]) => k !== id), ...(open === undefined ? [] : [[id, open ? 1 : 0]])].slice(-FOLDS_KEPT)))
  } catch {
    // storage full or unavailable: the card still opens, it is only not remembered
  }
}
