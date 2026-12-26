import { useCallback, useEffect, useRef, useState } from 'react'
import { collection, limit, onSnapshot, orderBy, query, where, type Timestamp } from 'firebase/firestore'
import { db } from '../firebase'
import { HISTORY_NOT_READY, HISTORY_PAGE, STATUS_CAP, type HistoryRow } from '../council/history'
import type { TurnStatus } from '../council/run-types'

const ms = (s: unknown): number | undefined => (s && typeof (s as Timestamp).toMillis === 'function' ? (s as Timestamp).toMillis() : typeof s === 'number' ? s : undefined)

/**
 * The account's conversations, newest first by updatedAt, a page at a time (`conversations`
 * where uid == the account's, ordered by updatedAt descending; composite index on main). The
 * running or parked mark comes from one small listener per visible row on its latest turn,
 * capped at STATUS_CAP rows.
 */
export function useHistory(uid: string | undefined, enabled = true) {
  const [pages, setPages] = useState(1)
  const [rows, setRows] = useState<HistoryRow[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string>()
  const [status, setStatus] = useState<Record<string, TurnStatus | undefined>>({})
  // A listener that failed for a passing reason (its index still building) is tried again.
  const [attempt, setAttempt] = useState(0)
  const retry = useRef<ReturnType<typeof setTimeout>>(undefined)

  // Another account: start over.
  useEffect(() => {
    setPages(1)
    setRows([])
    setStatus({})
    setLoaded(false)
    setError(undefined)
  }, [uid])

  useEffect(() => {
    if (!uid || !enabled) return
    const n = pages * HISTORY_PAGE
    // One more than shown says whether there is a next page.
    const unsub = onSnapshot(
      query(collection(db, 'conversations'), where('uid', '==', uid), orderBy('updatedAt', 'desc'), limit(n + 1)),
      (snap) => {
        setHasMore(snap.docs.length > n)
        setRows(
          snap.docs.slice(0, n).map((d) => {
            const x = d.data() as { title?: string; updatedAt?: unknown }
            const at = ms(x.updatedAt)
            return { id: d.id, ...(x.title ? { title: x.title } : {}), ...(at != null ? { updatedAt: at } : {}) }
          }),
        )
        setLoaded(true)
        setError(undefined)
      },
      (err) => {
        setLoaded(true)
        const code = (err as { code?: string }).code
        if (code === 'failed-precondition' || code === 'unavailable') {
          setError(HISTORY_NOT_READY)
          retry.current = setTimeout(() => setAttempt((a) => a + 1), 60_000)
        } else setError(err.message)
      },
    )
    return () => {
      unsub()
      clearTimeout(retry.current)
    }
  }, [uid, enabled, pages, attempt])

  // The latest turn's status of the first STATUS_CAP rows; re-subscribed only when that set changes.
  const ids = rows
    .slice(0, STATUS_CAP)
    .map((r) => r.id)
    .sort()
    .join(',')
  useEffect(() => {
    if (!ids) return
    const unsubs = ids.split(',').map((id) =>
      onSnapshot(
        query(collection(db, 'conversations', id, 'turns'), orderBy('seq', 'desc'), limit(1)),
        (snap) => setStatus((m) => ({ ...m, [id]: (snap.docs[0]?.data() as { status?: TurnStatus } | undefined)?.status })),
        () => setStatus((m) => ({ ...m, [id]: undefined })),
      ),
    )
    return () => unsubs.forEach((u) => u())
  }, [ids])

  const more = useCallback(() => setPages((p) => p + 1), [])
  return { rows, status, hasMore, more, loaded, error }
}

export type History = ReturnType<typeof useHistory>
