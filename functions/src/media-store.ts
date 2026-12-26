/**
 * Generated media into the artifact store (§13.1, §13.2, §13.6): bytes in hand stored as
 * they are, data URIs decoded, vendor URLs fetched once from public hosts (fetch-public.ts).
 * Shared by the run (chat-wire capture, media seats) and the late-result sweep.
 */
import type { ArtifactSink } from './artifacts.js'
import { fetchPublic } from './fetch-public.js'
import type { ChatMedia } from './oaistream.js'

export async function storeMedia(sink: ArtifactSink, media: ChatMedia[], signal?: AbortSignal): Promise<void> {
  let n = 0
  for (const m of media) {
    n++
    const name = m.name ?? `${m.kind}-${n}`
    if (m.lost) {
      await sink.add({ name, source: { how: m.how ?? 'url', ...(m.from ? { from: m.from } : {}) }, lost: m.lost, ...(m.mime ? { claimedMime: m.mime } : {}), ...(m.claimedBytes !== undefined ? { claimedBytes: m.claimedBytes } : {}) })
      continue
    }
    if (m.bytes) {
      await sink.add({ name, bytes: m.bytes, source: { how: m.how ?? 'inline', ...(m.from ? { from: m.from } : {}) } })
      continue
    }
    if (m.data !== undefined) {
      await sink.add({ name: `${name}.${m.format ?? 'wav'}`, bytes: Buffer.from(m.data, 'base64'), source: { how: 'inline' } })
      continue
    }
    const url = m.url ?? ''
    const inline = /^data:([^;,]*)(;base64)?,/.exec(url)
    if (inline) {
      const body = url.slice(inline[0].length)
      await sink.add({ name, bytes: inline[2] ? Buffer.from(body, 'base64') : Buffer.from(decodeURIComponent(body)), source: { how: 'inline' } })
      continue
    }
    const host = (() => {
      try {
        return new URL(url).hostname
      } catch {
        return undefined
      }
    })()
    const got = url ? await fetchPublic(url, { maxBytes: sink.room().perArtifact, ...(signal ? { signal } : {}) }) : { ok: false as const, error: 'not downloaded' }
    if (got.ok && got.bytes) await sink.add({ name, bytes: got.bytes, source: { how: 'url', ...(got.host ?? host ? { from: got.host ?? host } : {}) } })
    else
      await sink.add({
        name,
        source: { how: 'url', ...(host ? { from: host } : {}) },
        lost: got.tooLarge ? 'too-large' : 'fetch-failed',
        ...(got.size ? { claimedBytes: got.size } : {}),
        claimedMime: m.kind === 'image' ? 'image/png' : m.kind === 'audio' ? 'audio/wav' : 'video/mp4',
      })
  }
}
