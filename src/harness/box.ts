/**
 * Lifo (https://github.com/lifo-sh/lifo, MIT), a small Linux written in JavaScript, as this page uses it for questions (run contract §19). It needs no special header, so it runs
 * where BrowserPod can't, starts at once, and each run gets one of its own in a worker that is ended with it, whatever hangs in there.
 */
import { WorkerSandbox } from '@lifo-sh/core/client'
import { serveFetch, type Out } from './box-wire'
import type { Files } from './diff'
import { fitted } from './fit'
import { tarballOf, type BrowserHarness } from './pick'
import { HOME, type Computer } from './pod'
import { filesOf, type RepoFile } from './repo'

const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`

/** The harness's files, fetched and unpacked once for all runs of the page. */
const kept = new Map<string, Promise<RepoFile[]>>()
export function programOf(harness: BrowserHarness): Promise<RepoFile[]> {
  const at = tarballOf(harness)
  if (!kept.has(at)) {
    const files = fetch(at).then(async (r) => {
      if (!r.ok || !r.body) throw new Error(`npm did not send ${harness.adapter.name} (${r.status})`)
      return fitted(filesOf(new Uint8Array(await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())), harness.box!)
    })
    kept.set(at, files)
    files.catch(() => kept.delete(at))
  }
  return kept.get(at)!
}

/** Measured: 0.2 s. A slow computer that still has to fetch the file (1.3 MB) gets time for that. */
const START_MS = 20_000

/** Lifo itself waits for ever for a worker that a browser refuses to load. */
async function started<T>(w: Worker, box: Promise<T>): Promise<T> {
  let late: ReturnType<typeof setTimeout> | undefined
  const lost = new Promise<never>((_, no) => {
    w.addEventListener('error', (e) => no(new Error(`its worker didn’t start: ${e.message || 'no reason given'}`)), { once: true })
    late = setTimeout(() => no(new Error(`its worker didn’t start in ${START_MS / 1000} seconds`)), START_MS)
  })
  try {
    return await Promise.race([box, lost])
  } catch (e) {
    w.terminate()
    throw e
  } finally {
    clearTimeout(late)
  }
}

export class Box implements Computer {
  private constructor(private box: WorkerSandbox) {}

  /** `out` answers the harness's web requests; nothing else leaves the worker. */
  static async boot(harness: BrowserHarness, out: Out): Promise<Box> {
    const files = await programOf(harness)
    const { port1, port2 } = new MessageChannel()
    serveFetch(port1, out)
    const w = new Worker(new URL('./box-worker.ts', import.meta.url), { type: 'module', name: 'harness' })
    w.postMessage({ fetchPort: port2 }, [port2])
    const box = new Box(await started(w, WorkerSandbox.create({ cwd: HOME, worker: () => w })))
    await box.lay(`${HOME}/harness`, files)
    return box
  }

  async run(cmd: string, args: string[], o: { cwd?: string; env?: Record<string, string>; line?: (s: string) => void } = {}): Promise<{ code: number; out: string }> {
    let out = ''
    let from = 0
    // Its shell runs a line itself; the pod is given a bash for it.
    const line = cmd === 'bash' && args[0] === '-c' ? args[1]! : [cmd, ...args].map(quote).join(' ')
    const more = (s: string) => {
      out += s
      for (let at; o.line && (at = out.indexOf('\n', from)) >= 0; from = at + 1) o.line(out.slice(from, at).replace(/\r$/, ''))
    }
    const { exitCode } = await this.box.commands.run(line, { cwd: o.cwd ?? HOME, env: o.env, onStdout: more, onStderr: more })
    return { code: exitCode, out }
  }

  async sh(line: string, cwd?: string): Promise<string> {
    const { code, out } = await this.run('bash', ['-c', line], { cwd })
    if (code) throw new Error(`${line.slice(0, 80)}: ${out.trim().slice(-300) || `exit ${code}`}`)
    return out
  }

  put(path: string, data: Uint8Array | string): Promise<void> {
    return this.box.fs.writeFile(path, data)
  }

  read(path: string): Promise<string> {
    return this.box.fs.readFile(path) as Promise<string>
  }

  /** All files under a folder, as text. */
  async files(root: string): Promise<Files> {
    const out = new Map<string, string>()
    const into = async (dir: string): Promise<void> => {
      await Promise.all(
        (await this.box.fs.readdir(`${root}/${dir}`)).map(async ({ name, type }) => {
          const path = dir + name
          if (type === 'directory') return name === '.git' || name === 'node_modules' ? undefined : into(`${path}/`)
          out.set(path, await this.read(`${root}/${path}`))
        }),
      )
    }
    await into('')
    return out
  }

  /** Files at their places, with the folders they need. */
  async lay(root: string, files: readonly RepoFile[]): Promise<void> {
    for (const dir of new Set(files.map((f) => `${root}/${f.path}`.replace(/\/[^/]*$/, '')))) await this.box.fs.mkdir(dir, { recursive: true })
    await this.box.fs.writeFiles(files.map((f) => ({ path: `${root}/${f.path}`, content: f.bytes })))
  }

  /** Ends everything in it at once. */
  close(): void {
    this.box.destroy()
  }
}
