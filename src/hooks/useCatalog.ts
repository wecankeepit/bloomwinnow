import { useEffect, useMemo, useState } from 'react'
import { doc, onSnapshot } from 'firebase/firestore'
import { db } from '../firebase'
import type { CatalogDoc, ModelEntry } from '../council/catalog'
import { withMedia, type MediaEntry } from '../council/media'

const EMPTY: ModelEntry[] = []

// Dev only: `?catalog=media` adds the media fixture (§13.6) to the live catalog. Folds away in production.
const MEDIA_FIXTURE = import.meta.env.DEV && new URLSearchParams(location.search).get('catalog') === 'media'
const loadMedia = import.meta.env.DEV ? () => import('../fixtures/media-catalog') : null

/** The daily model catalog, live from system/catalog (public read). */
export function useCatalog() {
  const [catalog, setCatalog] = useState<ModelEntry[]>(EMPTY)
  const [updatedAt, setUpdatedAt] = useState<string | undefined>()
  const [media, setMedia] = useState<MediaEntry[]>([])
  const [extra, setExtra] = useState<MediaEntry[]>([])
  useEffect(() => {
    if (MEDIA_FIXTURE && loadMedia) void loadMedia().then((m) => setExtra(m.MEDIA_FIXTURE))
  }, [])
  useEffect(
    () =>
      onSnapshot(
        doc(db, 'system', 'catalog'),
        (snap) => {
          const d = snap.data() as CatalogDoc | undefined
          setCatalog(d?.models ?? EMPTY)
          setMedia(d?.media ?? [])
          setUpdatedAt(d?.updatedAt)
        },
        (err) => console.error('catalog snapshot', err),
      ),
    [],
  )
  // An id in both lists is listed once, as the media row; on the chat wire it keeps its models row (media.ts withMedia).
  const merged = useMemo(() => withMedia(catalog, [...media, ...extra]), [catalog, media, extra])
  return { catalog: merged, updatedAt }
}
