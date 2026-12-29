/** What a run changed in a repository, as the unified diff git would make, for a computer that has no complete git (run contract §19, Lifo). Pure. */
import { FILE_HEADERS_ONLY, applyPatch, createTwoFilesPatch, parsePatch } from 'diff'

/** A repository's files by path, as text. */
export type Files = ReadonlyMap<string, string>

export function diffOf(before: Files, after: Files): string {
  let out = ''
  for (const path of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const [a, b] = [before.get(path), after.get(path)]
    if (a === b) continue
    out += `diff --git a/${path} b/${path}\n${a === undefined ? 'new file mode 100644\n' : b === undefined ? 'deleted file mode 100644\n' : ''}`
    // An empty file that comes or goes has no lines to show.
    if (a || b) out += createTwoFilesPatch(a === undefined ? '/dev/null' : `a/${path}`, b === undefined ? '/dev/null' : `b/${path}`, a ?? '', b ?? '', undefined, undefined, { context: 3, headerOptions: FILE_HEADERS_ONLY })
  }
  return out
}

/** The files with a diff of `diffOf` or of git put on them; undefined when it doesn't fit. */
export function patched(files: Files, patch: string): Files | undefined {
  const out = new Map(files)
  const path = (name: string | undefined) => (!name || name === '/dev/null' ? undefined : name.replace(/^[ab]\//, ''))
  for (const p of parsePatch(patch)) {
    if (!p.hunks.length) return undefined
    const [from, to] = [path(p.oldFileName), path(p.newFileName)]
    const text = applyPatch(from ? (out.get(from) ?? '') : '', p)
    if (text === false || (from && !out.has(from))) return undefined
    if (from && from !== to) out.delete(from)
    if (to) out.set(to, text)
  }
  return out
}
