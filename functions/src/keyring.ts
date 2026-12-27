import { keyMissing } from './payg.js'

export interface StoredKey {
  label: string
  value: string
  hint: string
  /** ISO time of the verify; null for a key migrated from the single-string form. */
  verifiedAt: string | null
}

export interface KeyRing {
  default: string
  keys: Record<string, StoredKey>
}

/** What the client may see for a kind (users/{uid}.held[kind]): never a value. */
export interface HeldView {
  /** The default key's hint, as before multiple keys. */
  hint: string
  verifiedAt: string | null
  keys: { id: string; label: string; hint: string; isDefault: boolean; verifiedAt: string | null }[]
}

export const last4 = (value: string) => `…${value.slice(-4)}`

const isRing = (v: unknown): v is KeyRing =>
  typeof v === 'object' && v !== null && typeof (v as KeyRing).keys === 'object' && (v as KeyRing).keys !== null && typeof (v as KeyRing).default === 'string'

/** A stored value as a ring: a ring as is, a legacy string as a ring of one, else undefined. */
export function readRing(raw: unknown): KeyRing | undefined {
  if (typeof raw === 'string') return raw ? { default: 'k1', keys: { k1: { label: '', value: raw, hint: last4(raw), verifiedAt: null } } } : undefined
  if (!isRing(raw)) return undefined
  const ids = Object.keys(raw.keys).filter((id) => typeof raw.keys[id]?.value === 'string' && raw.keys[id]!.value)
  if (!ids.length) return undefined
  const keys = Object.fromEntries(ids.map((id) => [id, raw.keys[id]!]))
  return { default: keys[raw.default] ? raw.default : ids.sort()[0]!, keys }
}

/** The key the pipeline uses for a kind: the default's value, if any. */
export function defaultValue(raw: unknown): string | undefined {
  const r = readRing(raw)
  return r ? r.keys[r.default]!.value : undefined
}

const nextId = (ring: KeyRing | undefined) => {
  let n = 1
  while (ring?.keys[`k${n}`]) n++
  return `k${n}`
}

/**
 * Add a verified key. The same value twice updates its label and hint instead of adding a
 * copy. The first key of a kind is the default; `makeDefault` makes a later one the default.
 */
export function addKey(
  raw: unknown,
  k: { label: string; value: string; hint: string; verifiedAt: string },
  { makeDefault = false } = {},
): { ring: KeyRing; id: string; added: boolean } {
  const ring = readRing(raw)
  const same = ring && Object.entries(ring.keys).find(([, v]) => v.value === k.value)?.[0]
  const id = same ?? nextId(ring)
  const keys = { ...(ring?.keys ?? {}), [id]: { label: k.label.trim().slice(0, 80), value: k.value, hint: k.hint, verifiedAt: k.verifiedAt } }
  return { ring: { default: !ring || makeDefault ? id : ring.default, keys }, id, added: !same }
}

/** Remove one key; the default moves to the oldest remaining. undefined when none remain. */
export function removeKey(raw: unknown, id: string): KeyRing | undefined {
  const ring = readRing(raw)
  if (!ring) return undefined
  const keys = Object.fromEntries(Object.entries(ring.keys).filter(([k]) => k !== id))
  const ids = Object.keys(keys).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)) || a.localeCompare(b))
  if (!ids.length) return undefined
  return { default: keys[ring.default] ? ring.default : ids[0]!, keys }
}

/** Make `id` the default; unchanged when there is no such key. */
export function setDefault(raw: unknown, id: string): KeyRing | undefined {
  const ring = readRing(raw)
  if (!ring || !ring.keys[id]) return ring
  return { ...ring, default: id }
}

/** Replace the default key's value (an OAuth kind's refreshed tokens), keeping its label. */
export function withDefaultValue(raw: unknown, value: string): KeyRing {
  const ring = readRing(raw)
  if (!ring) return { default: 'k1', keys: { k1: { label: '', value, hint: last4(value), verifiedAt: new Date().toISOString() } } }
  return { ...ring, keys: { ...ring.keys, [ring.default]: { ...ring.keys[ring.default]!, value } } }
}

/** The client-visible summary of a ring. */
export function heldView(ring: KeyRing): HeldView {
  const d = ring.keys[ring.default]!
  const ids = Object.keys(ring.keys).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)) || a.localeCompare(b))
  return {
    hint: d.hint,
    verifiedAt: d.verifiedAt,
    keys: ids.map((id) => ({ id, label: ring.keys[id]!.label, hint: ring.keys[id]!.hint, isDefault: id === ring.default, verifiedAt: ring.keys[id]!.verifiedAt })),
  }
}

/** Reads one account's private secrets doc (users/{uid}/private/secrets). */
export type ReadSecrets = (uid: string) => Promise<Record<string, unknown> | undefined>

/**
 * The scoping rule (run contract §12.1) as one function every user-key lookup goes through:
 * a turn resolves a key only from its own account (`turn.uid`, the conversation's owner),
 * never another's; an anonymous turn resolves none; a missing key is an error that names
 * the key to add, never a fallback to another payer.
 */
export async function keyForTurn(
  read: ReadSecrets,
  turn: { uid: string; anonymous: boolean },
  kind: string,
  label: string,
): Promise<{ ok: true; key: string } | { ok: false; message: string }> {
  if (turn.anonymous || !turn.uid) return { ok: false, message: `sign in with Google and ${keyMissing(kind, label)}` }
  const key = defaultValue((await read(turn.uid))?.[kind])
  return key ? { ok: true, key } : { ok: false, message: keyMissing(kind, label) }
}
