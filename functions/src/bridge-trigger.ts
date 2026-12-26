import { getFirestore } from 'firebase-admin/firestore'
import { logger } from 'firebase-functions'
import { onDocumentUpdated } from 'firebase-functions/v2/firestore'
import { REQUEST_FILES, TERMINAL, dispatch, ownerIdle } from './bridgeseats.js'
import { clearOutbox } from './bridgefiles.js'
import { storageBlobs } from './artifacts.js'
import { wakeTurn } from './run.js'

export const onBridgeRequest = onDocumentUpdated({ document: 'users/{uid}/bridge/v1/requests/{rid}', region: 'us-central1', retry: false }, async (event) => {
  const before = String(event.data?.before.get('status') ?? '')
  const after = event.data?.after.data()
  if (!after || !TERMINAL.has(String(after.status)) || TERMINAL.has(before)) return
  const db = getFirestore()
  const { uid, rid } = event.params
  const files = (after.body as Record<string, unknown> | undefined)?.[REQUEST_FILES]
  if (Array.isArray(files) && files.length) await clearOutbox(storageBlobs(), uid, rid, files).catch((e) => logger.warn('bridge outbox delete failed', { uid, rid, error: (e as Error).message }))
  const opened = await dispatch(db, uid).catch((e) => logger.warn('bridge dispatch failed', { uid, error: (e as Error).message }))
  if (!opened) await ownerIdle(db, uid).catch(() => {})
  const turn = after.turn as { cid?: string; tid?: string } | undefined
  if (turn?.cid && turn.tid) {
    const woke = await wakeTurn(db, turn.cid, turn.tid, `bridge request ${rid} ${after.status}`).catch(() => false)
    logger.info('bridge request closed', { uid, rid, status: after.status, opened: opened ?? null, woke })
  }
})
