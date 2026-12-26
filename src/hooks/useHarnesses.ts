import { useEffect, useState } from 'react'
import { doc, onSnapshot } from 'firebase/firestore'
import { db } from '../firebase'
import type { HarnessEntry, HarnessesDoc } from '../council/harnesses'

const EMPTY: HarnessEntry[] = []

// Dev only: `?fixture=…` lists one registry entry of each status instead of reading Firestore.
const FIXTURE = import.meta.env.DEV && new URLSearchParams(location.search).has('fixture')
const loadFixture = import.meta.env.DEV ? () => import('../fixtures/harnesses') : null

/**
 * The harness registry, live from system/harnesses (public read), the same way useCatalog
 * reads system/catalog. Until the document exists or is readable it is empty, and the
 * picker shows the built-in roots only.
 */
export function useHarnesses() {
  const [harnesses, setHarnesses] = useState<HarnessEntry[]>(EMPTY)
  const [updatedAt, setUpdatedAt] = useState<string | undefined>()
  useEffect(() => {
    if (FIXTURE && loadFixture) {
      let live = true
      void loadFixture().then((m) => {
        if (!live) return
        setHarnesses(m.FIXTURE_HARNESSES.harnesses)
        setUpdatedAt(m.FIXTURE_HARNESSES.updatedAt ?? undefined)
      })
      return () => {
        live = false
      }
    }
    return onSnapshot(
      doc(db, 'system', 'harnesses'),
      (snap) => {
        const d = snap.data() as HarnessesDoc | undefined
        setHarnesses(Array.isArray(d?.harnesses) ? d.harnesses : EMPTY)
        setUpdatedAt(d?.updatedAt ?? undefined)
      },
      // Not readable yet (no rule) reads as empty: the built-in roots still show.
      (err) => console.warn('harnesses snapshot', err.message),
    )
  }, [])
  return { harnesses, updatedAt }
}
