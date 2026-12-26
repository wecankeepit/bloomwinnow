/**
 * §13.9 upload: each attached file goes to uploads/{uid}/{uploadId} (an anonymous user's, uploads-anon/…, while ANON_ATTACH is on) with the Storage SDK before
 * runTurn is called. Create-only rules: a retry always uses a new uploadId. The SDK is loaded on
 * first use, as the artifact views load it.
 */
import { newUploadId, uploadPath } from '../council/prompt-files'
import { isStaleChunk, STALE_APP } from '../council/stale'

/** Why an upload failed, in plain words, from the Storage SDK's code. */
export function uploadReason(err: unknown, anonymous = false): string {
  // The Storage SDK's chunk is gone after a deploy (the page is older than the app).
  if (isStaleChunk(err)) return STALE_APP
  const code = (err as { code?: string })?.code ?? ''
  if (code === 'storage/unauthorized') return anonymous ? 'the upload was refused (at most 10 MB a file without signing in)' : 'the upload was refused (signed in with Google, at most 50 MB a file)'
  if (code === 'storage/unauthenticated') return 'not signed in'
  if (code === 'storage/canceled') return 'the upload was cancelled'
  if (code === 'storage/retry-limit-exceeded') return 'the connection kept dropping'
  if (code === 'storage/quota-exceeded') return 'the storage quota is used up'
  const msg = (err as { message?: string })?.message
  return msg ? msg.replace(/^Firebase Storage:\s*/, '') : 'unknown error'
}

/** Upload one file under a fresh uploadId; `onProgress` gets 0..1. Resolves to the uploadId. */
export async function uploadFile(uid: string, file: File, onProgress: (f: number) => void, anonymous = false): Promise<string> {
  const [{ getStorage, ref, uploadBytesResumable }, { app }] = await Promise.all([import('firebase/storage'), import('../firebase')])
  const id = newUploadId()
  const task = uploadBytesResumable(ref(getStorage(app), uploadPath(uid, id, anonymous)), file, file.type ? { contentType: file.type } : undefined)
  await new Promise<void>((resolve, reject) => {
    task.on('state_changed', (s) => onProgress(s.totalBytes ? s.bytesTransferred / s.totalBytes : 1), reject, () => resolve())
  })
  onProgress(1)
  return id
}

export interface UploadItem {
  id: string
  file: File
  /** Set once uploaded: kept on the draft so a retry sends only the files that failed. */
  upload?: string
}

/** Uploads one file and resolves to its uploadId (uploadFile; a stub in tests and `?upload=fake`). */
export type UploadOne = (uid: string, file: File, onProgress: (f: number) => void, anonymous?: boolean) => Promise<string>

/**
 * Upload, one after another, every item without an upload yet. Stops at the first failure.
 * `done` maps item ids to their new uploadIds, so the caller keeps the successful ones.
 */
export async function uploadAll(
  uid: string,
  items: UploadItem[],
  onProgress: (itemId: string, f: number) => void,
  uploadOne: UploadOne = uploadFile,
  anonymous = false,
): Promise<{ done: Record<string, string>; failed?: { name: string; reason: string; stale?: true } }> {
  const done: Record<string, string> = {}
  for (const it of items) {
    if (it.upload) continue
    try {
      done[it.id] = await uploadOne(uid, it.file, (f) => onProgress(it.id, f), anonymous)
    } catch (err) {
      onProgress(it.id, -1)
      return { done, failed: { name: it.file.name, reason: uploadReason(err, anonymous), ...(isStaleChunk(err) ? { stale: true as const } : {}) } }
    }
  }
  return { done }
}
