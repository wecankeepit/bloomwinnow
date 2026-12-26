import { useEffect, useState } from 'react'
import type { Artifact } from '../council/run-types'

export type Loaded = { state: 'idle' | 'loading' } | { state: 'ok'; url: string } | { state: 'error'; error: string }

/** Fixture bytes by path (dev only), so the transcript renders without the bucket. */
const local = new Map<string, () => Blob>()
export const registerLocalArtifacts = (blobs: Record<string, () => Blob>) => {
  for (const [p, b] of Object.entries(blobs)) local.set(p, b)
}

const cache = new Map<string, Promise<string>>()

async function storageUrl(path: string): Promise<string> {
  const [{ getDownloadURL, getStorage, ref }, { app }] = await Promise.all([import('firebase/storage'), import('../firebase')])
  const storage = getStorage(app)
  // The SDK retries what looks like a network error for 2 minutes by default (a missing bucket
  // fails CORS preflight and reads that way); give up sooner so the card falls back.
  storage.maxOperationRetryTime = 10_000
  return getDownloadURL(ref(storage, path))
}

/** A URL for the artifact's bytes: a blob URL for fixtures, else Storage's download URL. Cached per path. */
export function artifactUrl(a: Pick<Artifact, 'path'>): Promise<string> {
  let p = cache.get(a.path)
  if (!p) {
    const make = local.get(a.path)
    p = make ? Promise.resolve(URL.createObjectURL(make())) : storageUrl(a.path)
    // A failure is not cached: the next mount tries again.
    p.catch(() => cache.delete(a.path))
    cache.set(a.path, p)
  }
  return p
}

/** The artifact's text when it was not inlined (over 200k characters): fetched from its URL. */
export async function artifactText(a: Pick<Artifact, 'path'>): Promise<string> {
  const r = await fetch(await artifactUrl(a))
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return r.text()
}

const reason = (e: unknown) => {
  const code = (e as { code?: string })?.code
  return code ? code.replace(/^storage\//, '') : e instanceof Error ? e.message : String(e)
}

/** Load the artifact's URL when `want` (stored artifacts only); a lost one never loads. */
export function useArtifactUrl(a: Artifact, want: boolean): Loaded {
  const [loaded, setLoaded] = useState<Loaded>({ state: 'idle' })
  useEffect(() => {
    if (!want || a.lost || !a.path) return
    let live = true
    setLoaded({ state: 'loading' })
    artifactUrl({ path: a.path }).then(
      (url) => live && setLoaded({ state: 'ok', url }),
      (e) => live && setLoaded({ state: 'error', error: reason(e) }),
    )
    return () => {
      live = false
    }
    // Keyed on the path: snapshots rebuild the record object without changing the artifact.
  }, [a.path, a.lost, want])
  return loaded
}
