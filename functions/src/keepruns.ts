/**
 * §15.28 B `keep: false`: the markers. A run asked with `keep: false` has a document `keepRuns/{cid}_{tid}`, written in the SAME transaction that creates its turn (startTurn), and a
 * held ask one `keepRuns/h_{askId}`, written in the same transaction that creates it (holdAsk), so a crash cannot leave text with no marker. Functions only (firestore.rules: no client
 * access). The deletion (keepdelete.ts) reads markers only and removes only what a marker names, and only when the turn (or held ask) carries the flag too.
 */
import { Timestamp } from 'firebase-admin/firestore'
import { KEEP_OUTER_MS } from './frontdoor.js'

export const KEEP_RUNS = 'keepRuns'
export const keepMarkerPath = (cid: string, tid: string) => `${KEEP_RUNS}/${cid}_${tid}`
export const heldMarkerPath = (askId: string) => `${KEEP_RUNS}/h_${askId}`

/** Where in a marker's life it is: live (the run is going, or waiting out its hour), swept (the first sweep is done; the tombstone waits for the second), blocked (another turn was found in its conversation: left alone). */
export type KeepPhase = 'live' | 'swept' | 'blocked'

export interface KeepMarker {
  kind: 'run' | 'held'
  uid: string
  /** The 12-character key id turns carry (`api.key`). */
  keyId: string
  cid?: string
  tid?: string
  heldId?: string
  startedAt: number
  /** When the pass next looks: the outer limit at the start, an hour after the finish once the run is counted, an hour after the first sweep for the second. */
  deleteAt: Timestamp
  phase: KeepPhase
  /** The requestId record to flag as deleted (a path under apiKeys/{key}/asks): the same requestId must not start a second run within its 24 h. */
  requestPath?: string
  /** Cancel the run when the sweep finds it going (DELETE, or a held ask taken back while it was starting). */
  cancel?: boolean
}

export const runMarker = (o: { uid: string; keyId: string; cid: string; tid: string; now: number; requestPath?: string }): KeepMarker => ({
  kind: 'run',
  uid: o.uid,
  keyId: o.keyId,
  cid: o.cid,
  tid: o.tid,
  startedAt: o.now,
  deleteAt: Timestamp.fromMillis(o.now + KEEP_OUTER_MS),
  phase: 'live',
  ...(o.requestPath ? { requestPath: o.requestPath } : {}),
})

export const heldMarker = (o: { uid: string; keyId: string; heldId: string; now: number; until: number; requestPath?: string }): KeepMarker => ({
  kind: 'held',
  uid: o.uid,
  keyId: o.keyId,
  heldId: o.heldId,
  startedAt: o.now,
  deleteAt: Timestamp.fromMillis(o.until),
  phase: 'live',
  ...(o.requestPath ? { requestPath: o.requestPath } : {}),
})
