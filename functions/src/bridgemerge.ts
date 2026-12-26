/**
 * §14.12 the merged reader (see bridgemerge-core.ts for the rules): this file adds the two Firestore readers the server uses
 * and re-exports the pure part, which the page imports directly.
 */
import type { Firestore, Transaction } from 'firebase-admin/firestore'
export * from './bridgemerge-core.js'
import type { BridgeReader } from './bridgemerge-core.js'

/** A reader over Firestore (admin SDK). */
export const dbReader = (db: Firestore): BridgeReader => ({
  doc: async (path) => (await db.doc(path).get()).data(),
  docs: async (path) => (await db.collection(path).get()).docs.map((d) => ({ id: d.id, data: d.data() })),
})
/** A reader inside a transaction: every read is a `tx.get`, so the reads stay before the writes. */
export const txReader = (db: Firestore, tx: Transaction): BridgeReader => ({
  doc: async (path) => (await tx.get(db.doc(path))).data(),
  docs: async (path) => (await tx.get(db.collection(path))).docs.map((d) => ({ id: d.id, data: d.data() })),
})
