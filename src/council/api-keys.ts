/**
 * bloomwinnow API keys (backend draft api/slice1 bffd9c3, functions/src/apikeys.ts), the client
 * half: the held keys as users/{uid}.apiKeys carries them, and each callable failure in a plain
 * line. Pure, so it is tested without React or Firebase. The key itself is never here: it is
 * returned once by createApiKey and lives only in the open panel's state.
 */
import type { Stamp } from './run-types'

/** Where a program sends its runs; said in the block. */
export const API_BASE = 'https://your-project-id.web.app/v1'
export const API_LINE = `a program can run councils as this account at ${API_BASE}: send the key as "Authorization: Bearer bw_…"; it acts as this account and nothing else`
export const KEY_ONCE = 'copy it now: it is not shown again, and bloomwinnow keeps only its hash'
/** The backend's MAX_KEYS and label cap. */
export const MAX_KEYS = 20
export const LABEL_MAX = 80
export const ANON_KEYS = 'sign in with Google to make an API key'
/** Said when the callables do not exist yet (Hosting deployed ahead of the backend). */
export const NOT_YET = 'API keys are not switched on yet'
/** The same, for setApiKeyLimit alone (keys live, ceilings not yet). */
export const NOT_YET_LIMIT = 'daily ceilings are not switched on yet'
export const ACTING_OFF_CODE = 'failed-precondition'
export const NOT_YET_ACTING = 'acting through the API is not switched on yet'
/** The backend's DEFAULT_DAILY_LIMIT and MAX_DAILY_LIMIT (functions/src/apikeys.ts). */
export const DEFAULT_DAILY_LIMIT = 40
export const MAX_DAILY_LIMIT = 10_000
/** The backend's own invalid-argument line, said in the field before calling. */
export const LIMIT_RANGE = `a key's daily ceiling is a whole number of runs from 1 to ${MAX_DAILY_LIMIT}`
export const CEILING_LINE = "each key starts at most its daily ceiling of runs, resetting at 00:00 UTC; the account's own daily cap applies as well"
export const CEILING_HINT = "from the key's next run; set below today's count, the key stops until 00:00 UTC"

/** §15.15 the backend's ACTING_KINDS, DEFAULT_ACTING_LIMIT and MAX_ACTING_LIMIT (functions/src/apikeys.ts). */
export const ACTING_KINDS = ['browser', 'connector'] as const
export type ActingKind = (typeof ACTING_KINDS)[number]
export const DEFAULT_ACTING_LIMIT = 10
export const MAX_ACTING_LIMIT = 100
/** The backend's own invalid-argument line for the acting ceiling, said in the field before calling. */
export const ACTING_LIMIT_RANGE = `a key's daily ceiling for acting is a whole number of turns from 1 to ${MAX_ACTING_LIMIT}`
/** One plain line for each kind, in the editor. */
export const ACTING_KIND_LINE: Record<ActingKind, string> = {
  browser: 'a tool that browses and clicks in your signed-in browser, e.g. Chrome at ChatGPT or Claude in Chrome',
  connector: 'a tool that reads and writes in a connected account, e.g. GitHub',
}
/** Under browser when it is ticked alone. */
export const BROWSER_ALONE = 'a site whose acting tools cannot be switched on separately (ChatGPT Work lists Chrome and GitHub) will refuse a browser-only key for now'
export const ACTING_WARN = 'a program holding this key can then have those tools act in your accounts; its prompt is capped at 2,000 characters and each use is recorded on the turn'

export interface HeldKey {
  /** The key's SHA-256 (64 hex), as revokeApiKey takes it. */
  id: string
  label: string
  /** "…" and the key's last four characters. */
  hint: string
  /** ms; undefined when the record has none. */
  createdAt?: number
  /** Runs it may start a UTC day; DEFAULT_DAILY_LIMIT when the record has none (keys made before the ceiling). */
  dailyLimit: number
  /** §15.15 the kinds of acting tool it may switch on; [] (none) when the record has none. */
  acting: ActingKind[]
  /** Acting turns it may start a UTC day; DEFAULT_ACTING_LIMIT when the record has none. */
  actingLimit: number
}

/** A record's acting kinds and acting ceiling, read as the backend's actingKindsOf and actingLimitOf read them. */
export const actingKindsOf = (v: unknown): ActingKind[] =>
  Array.isArray(v) ? ACTING_KINDS.filter((k) => v.includes(k)) : []
export const actingLimitOf = (v: unknown): number => (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= MAX_ACTING_LIMIT ? (v as number) : DEFAULT_ACTING_LIMIT)

/** The row's line: "acting: off", or "acting: browser, connector · 10 turns a day". */
export const actingText = (k: Pick<HeldKey, 'acting' | 'actingLimit'>): string =>
  k.acting.length ? `acting: ${k.acting.join(', ')} · ${k.actingLimit} turn${k.actingLimit === 1 ? '' : 's'} a day` : 'acting: off'

/** A record's ceiling, read as the backend's dailyLimitOf reads it. */
export const dailyLimitOf = (v: unknown): number => (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= MAX_DAILY_LIMIT ? (v as number) : DEFAULT_DAILY_LIMIT)

export const ceilingText = (n: number): string => `${n} run${n === 1 ? '' : 's'} a day`

/** A field's text → a whole number from 1 to `max`, or `line`. */
function wholeField(text: string, max: number, line: string): { limit: number } | { error: string } {
  const t = text.trim()
  if (!/^\d{1,6}$/.test(t)) return { error: line }
  const n = Number(t)
  return n >= 1 && n <= max ? { limit: n } : { error: line }
}
/** The ceiling field's text → a whole number from 1 to MAX_DAILY_LIMIT, or the line why not. */
export const limitField = (text: string) => wholeField(text, MAX_DAILY_LIMIT, LIMIT_RANGE)
/** The acting ceiling field's text → a whole number from 1 to MAX_ACTING_LIMIT, or the line why not. */
export const actingLimitField = (text: string) => wholeField(text, MAX_ACTING_LIMIT, ACTING_LIMIT_RANGE)

const ms = (s: unknown): number | undefined =>
  typeof s === 'number' ? s : s && typeof (s as { toMillis?: unknown }).toMillis === 'function' ? (s as { toMillis(): number }).toMillis() : undefined

/** users/{uid}.apiKeys → the keys, newest first; anything malformed is left out. */
export function heldKeys(map: unknown): HeldKey[] {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return []
  return Object.entries(map as Record<string, unknown>)
    .filter(([id, v]) => /^[0-9a-f]{64}$/.test(id) && !!v && typeof v === 'object')
    .map(([id, v]) => {
      const r = v as { label?: unknown; hint?: unknown; createdAt?: Stamp; dailyLimit?: unknown; acting?: unknown; actingLimit?: unknown }
      const createdAt = ms(r.createdAt)
      return {
        id,
        label: typeof r.label === 'string' ? r.label : '',
        hint: typeof r.hint === 'string' ? r.hint : '',
        ...(createdAt != null ? { createdAt } : {}),
        dailyLimit: dailyLimitOf(r.dailyLimit),
        acting: actingKindsOf(r.acting),
        actingLimit: actingLimitOf(r.actingLimit),
      }
    })
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0) || a.id.localeCompare(b.id))
}

export type KeyAction = 'create' | 'revoke' | 'limit' | 'acting'
const FAILED: Record<KeyAction, string> = { create: 'the key could not be made', revoke: 'the key could not be revoked', limit: 'the ceiling could not be changed', acting: "the key's acting could not be changed" }
const MISSING_LINE: Record<KeyAction, string> = { create: NOT_YET, revoke: NOT_YET, limit: NOT_YET_LIMIT, acting: NOT_YET_ACTING }

/**
 * A callable failure as one plain line. The SDK (firebase 12) ends each message with the HTTP
 * status, "no such key [404]"; that is taken off and used. A callable that does not exist yet
 * (Hosting ahead of the backend) is a 404 page without CORS headers: in the browser the preflight
 * fails, fetch throws and the SDK says `internal` "internal [0]" (status 0, made by the SDK, not
 * the server); outside a browser it is `not-found` "not-found [404]". Either says the keys (or
 * the ceilings) are not switched on yet. A real server fault is `internal` "INTERNAL [500]" and
 * reads as a failure. Status 0 is also what an offline browser gets: `online` false says so. The
 * backend's own lines (anonymous, over 20 keys, no such key, the ceiling's range) are shown as
 * written.
 */
export function keyError(e: unknown, action: KeyAction, online = true): string {
  const err = (e ?? {}) as { code?: string; message?: string }
  const code = (err.code ?? '').replace(/^functions\//, '')
  const raw = (err.message ?? '').trim()
  const tail = / ?\[(\d{1,3})\]$/.exec(raw)
  const status = tail ? Number(tail[1]) : undefined
  const msg = tail ? raw.slice(0, tail.index).trim() : raw
  const failed = FAILED[action]
  if (code === 'internal' && status === 0 && !online) return `${failed}: this browser is offline`
  const missing = (code === 'internal' && status === 0 && msg === 'internal') || (code === 'not-found' && /^not[ _-]?found$/i.test(msg)) || code === 'unimplemented'
  if (missing) return MISSING_LINE[action]
  if (code === ACTING_OFF_CODE || code === 'permission-denied' || code === 'resource-exhausted' || code === 'not-found' || code === 'invalid-argument' || code === 'unauthenticated') return msg || failed
  return `${failed}${msg && !/^internal$/i.test(msg) ? `: ${msg}` : '; try again'}`
}

/**
 * Whether acting can be set, from one probe of setApiKeyActing with no key (`{ id: '', acting: [] }`):
 * while acting is switched off the callable refuses with failed-precondition before reading
 * anything; once on, it refuses the empty id as invalid-argument "which key?", also before
 * reading or writing anything. So the probe never changes a key. 'on', or the line the row says
 * instead of opening the editor (switched off, or the callable missing). Any other failure
 * (offline, signed out) is 'on': the editor opens and a save says what went wrong.
 */
export function actingProbe(e: unknown): 'on' | { off: string } {
  const err = (e ?? {}) as { code?: string; message?: string }
  const code = (err.code ?? '').replace(/^functions\//, '')
  if (code === ACTING_OFF_CODE) return { off: keyError(e, 'acting') }
  const line = keyError(e, 'acting')
  return line === NOT_YET_ACTING ? { off: line } : 'on'
}
