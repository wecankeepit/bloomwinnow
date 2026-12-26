/**
 * Dev only: `?upload=fake` simulates the Storage upload (§13.9) so the attach flow can be seen
 * without a signed-in Google account or the Storage emulator: progress in steps, a fresh
 * uploadId each time, and `?upload=fail` refusing any file whose name contains "fail" as the
 * rules would. The send stops after the uploads: nothing reaches runTurn.
 */
import { newUploadId } from '../council/prompt-files'
import type { UploadOne } from '../hooks/upload'

const params = new URLSearchParams(location.search)
export const FAKE_UPLOAD = import.meta.env.DEV && (params.get('upload') === 'fake' || params.get('upload') === 'fail') ? params.get('upload')! : undefined
export const FAKE_SENT_NOTE = 'dev: the uploads were simulated (?upload=fake); nothing was sent'

export const fakeUpload: UploadOne = async (_uid, file, onProgress) => {
  for (let i = 1; i <= 5; i++) {
    await new Promise((r) => setTimeout(r, 250))
    if (FAKE_UPLOAD === 'fail' && /fail/i.test(file.name) && i === 3) throw Object.assign(new Error('refused'), { code: 'storage/unauthorized' })
    onProgress(i / 5)
  }
  return newUploadId()
}
