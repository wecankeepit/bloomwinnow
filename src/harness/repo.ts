/**
 * A public repository at one commit, as a tar the pod can unpack: the list from GitHub's API, the files from its raw host, both of which any page may read. Pure but for `fetch`.
 */

/** Pictures, films and fonts a harness can't read. They stay out of the pod, and so out of the diff. */
const SKIP = /\.(png|jpe?g|gif|webp|avif|ico|pdf|mp[34]|mov|webm|wav|woff2?|ttf|otf|zip|gz)$/i
const MOST_FILE = 1_000_000
const MOST_FILES = 1_500
const AT_ONCE = 16

export interface RepoFile {
  path: string
  bytes: Uint8Array
}

/** The newest commit of the repository's main branch. */
export async function newestCommit(repo: string, get: typeof fetch = fetch): Promise<string> {
  const res = await get(`https://api.github.com/repos/${repo}/commits/HEAD`, { headers: { Accept: 'application/vnd.github.sha' } })
  const sha = res.ok ? (await res.text()).trim() : ''
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`GitHub did not name the newest commit (${res.status})`)
  return sha
}

export async function repoFiles(repo: string, commit: string, get: typeof fetch = fetch): Promise<RepoFile[]> {
  const res = await get(`https://api.github.com/repos/${repo}/git/trees/${commit}?recursive=1`)
  if (!res.ok) throw new Error(`GitHub did not list the repository (${res.status})`)
  const tree = (await res.json()) as { truncated?: boolean; tree: Array<{ path: string; type: string; mode: string; size?: number }> }
  const blobs = tree.tree.filter((t) => t.type === 'blob' && t.mode !== '120000' && !SKIP.test(t.path) && (t.size ?? 0) <= MOST_FILE)
  if (tree.truncated || blobs.length > MOST_FILES) throw new Error('The repository is too large for a browser')
  const out: RepoFile[] = []
  let next = 0
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let i; (i = next++) < blobs.length; ) {
        const { path } = blobs[i]!
        const r = await get(`https://raw.githubusercontent.com/${repo}/${commit}/${path.split('/').map(encodeURIComponent).join('/')}`)
        if (!r.ok) throw new Error(`GitHub did not send ${path} (${r.status})`)
        out.push({ path, bytes: new Uint8Array(await r.arrayBuffer()) })
      }
    }),
  )
  return out.sort((a, b) => (a.path < b.path ? -1 : 1))
}

const enc = new TextEncoder()

/** One tar entry's header (ustar), its checksum included. */
function header(name: Uint8Array, size: number, type: string): Uint8Array {
  const h = new Uint8Array(512)
  const put = (s: string, at: number) => h.set(enc.encode(s), at)
  h.set(name.subarray(0, 100), 0)
  put('0000644\0', 100)
  put('0000000\0', 108)
  put('0000000\0', 116)
  put(size.toString(8).padStart(11, '0') + '\0', 124)
  put('00000000000\0', 136)
  put('        ', 148)
  put(type, 156)
  put('ustar\u000000', 257)
  put(h.reduce((n, b) => n + b, 0).toString(8).padStart(6, '0') + '\0 ', 148)
  return h
}

/** A tar of the files. A path over 100 bytes goes in GNU's long-name entry in front of its file. */
export function tarOf(files: readonly RepoFile[]): Uint8Array {
  const parts: Uint8Array[] = []
  const add = (name: Uint8Array, bytes: Uint8Array, type: string) => {
    parts.push(header(name, bytes.length, type), bytes, new Uint8Array((512 - (bytes.length % 512)) % 512))
  }
  for (const f of files) {
    const name = enc.encode(f.path)
    if (name.length > 100) add(enc.encode('././@LongLink'), enc.encode(f.path + '\0'), 'L')
    add(name, f.bytes, '0')
  }
  parts.push(new Uint8Array(1024))
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}
