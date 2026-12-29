import type { BrowserHarness } from './pick'
import type { RepoFile } from './repo'

/** What this harness's program needs changed to run in Lifo's Node. A change that no longer finds its place means another version: then it is not tried. */
export function fitted(files: readonly RepoFile[], { keep, changes }: NonNullable<BrowserHarness['box']>): RepoFile[] {
  const found = new Set<number>()
  const out = files.filter((f) => keep.test(f.path)).map((f) => {
    if (!f.path.endsWith('.js')) return f
    const was = new TextDecoder().decode(f.bytes)
    const now = changes.reduce((s, [from, to], i) => (s.includes(from) ? (found.add(i), s.replaceAll(from, to)) : s), was)
    return now === was ? f : { ...f, bytes: new TextEncoder().encode(now) }
  })
  if (found.size < changes.length) throw new Error(`Lifo can’t run this version (${changes.filter((_, i) => !found.has(i)).map(([from]) => from).join()})`)
  return out
}
