/**
 * Coming back to a conversation: the address carries the open one as `#c=<cid>` (a hash, so
 * hosting needs no change), and the left panel lists the account's conversations. Pure, so it
 * is tested without React or Firebase.
 */
import type { TurnStatus } from './run-types'

/** Firestore document ids: no slash, not "." or "..", at most 1500 bytes. Ours are auto-ids. */
const CID = /^[A-Za-z0-9_-]{1,128}$/

/** The conversation in a location hash ("#c=abc", or "c=abc&x=1"); undefined when none or malformed. */
export function parseCidHash(hash: string): string | undefined {
  const params = new URLSearchParams(hash.replace(/^#/, ''))
  const cid = params.get('c')?.trim()
  return cid && CID.test(cid) ? cid : undefined
}

/** "#c=<cid>". */
export const cidHash = (cid: string) => `#c=${encodeURIComponent(cid)}`

/** Said on the opening screen when the address names a conversation this account cannot read. */
export const NOT_YOURS = 'this conversation is not yours, or no longer exists'

/** Said under an anonymous account's history. */
export const ANON_HISTORY = 'signed out: this history lives only in this browser’s sign-in; sign in with Google to keep it'

/** The history's query failed for a passing reason (its index still building): it retries by itself. */
export const HISTORY_NOT_READY = 'the history is not ready yet (its index is still being built); it tries again every minute'

/** Conversations per page of the history list. */
export const HISTORY_PAGE = 30
/** At most this many rows get a listener on their latest turn (the running or parked mark). */
export const STATUS_CAP = 30

export interface HistoryRow {
  id: string
  title?: string
  updatedAt?: number
}

export function whenText(t: number | undefined, now: number): string {
  if (t == null || !Number.isFinite(t)) return ''
  const s = Math.max(0, Math.round((now - t) / 1000))
  if (s < 60) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.floor(h / 24)
  if (d === 1) return 'yesterday'
  if (d < 7) return `${d} days ago`
  const x = new Date(t)
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`
}

/** A row's title: the backend's (the first prompt's first 80 characters), else a plain stand-in. */
export const titleOf = (r: Pick<HistoryRow, 'title'>) => r.title?.trim() || '(untitled)'

/** The mark beside a row: its latest turn running or parked; nothing when finished or unknown. */
export function markOf(status: TurnStatus | undefined): 'running' | 'parked' | undefined {
  if (status === 'parked' || status === 'waking') return 'parked'
  if (status && status !== 'done' && status !== 'error') return 'running'
  return undefined
}
