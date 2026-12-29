/**
 * BrowserPod, a small Linux in the browser tab (https://browserpod.io), as this page uses it. It is loaded from its maker's own address, as its Community Licence asks, and
 * the page shows the credit. Its npm package is only a loader that needs `eval`, so the runtime is imported directly.
 */
const RUNTIME = 'https://rt.browserpod.io/5.0.0/browserpod.js'

interface Terminal {
  write(data: string): void
}
interface PodFile {
  write(data: ArrayBuffer): Promise<number>
  read(length: number): Promise<ArrayBuffer>
  getSize(): Promise<number>
  close(): Promise<void>
}
interface Runtime {
  boot(o: { network: unknown }): Promise<Runtime>
  createFetchNetwork(o: { fetch: (url: string, init: RequestInit & { defaultFetch: typeof fetch }) => Promise<Response> }): Promise<unknown>
  run(cmd: string, args: string[], o: { terminal: Terminal; cwd?: string; env?: string[] }): PromiseLike<number>
  createFile(path: string, mode: 'binary'): Promise<PodFile>
  openFile(path: string, mode: 'binary'): Promise<PodFile>
  createCustomTerminal(o: { cols: number; rows: number; onOutput: (b: Uint8Array) => void }): Promise<Terminal>
}

export const HOME = '/home/user'

/** What a run needs of the small computer it is in: BrowserPod here, Lifo in `box.ts`. */
export interface Computer {
  run(cmd: string, args: string[], o?: { cwd?: string; env?: Record<string, string>; line?: (s: string) => void }): Promise<{ code: number; out: string }>
  sh(line: string, cwd?: string): Promise<string>
  put(path: string, data: Uint8Array | string): Promise<void>
  read(path: string): Promise<string>
}

export class Pod implements Computer {
  private constructor(private pod: Runtime) {}

  /** `out` answers the pod's requests; nothing else leaves it. */
  static async boot(out: (url: string, init: RequestInit) => Promise<Response>): Promise<Pod> {
    // A browser may remember that an address failed, so the second try has one of its own.
    const load = (at: string) => import(/* @vite-ignore */ at) as Promise<{ BrowserPod: Runtime }>
    const { BrowserPod } = await load(RUNTIME).catch(() => load(`${RUNTIME}?again`))
    return new Pod(await BrowserPod.boot({ network: await BrowserPod.createFetchNetwork({ fetch: (url, init) => out(url, init) }) }))
  }

  /** Runs a program to its end. `line` gets each finished line as it comes. */
  async run(cmd: string, args: string[], o: { cwd?: string; env?: Record<string, string>; line?: (s: string) => void } = {}): Promise<{ code: number; out: string }> {
    const text = new TextDecoder()
    let out = ''
    let from = 0
    const terminal = await this.pod.createCustomTerminal({
      // So wide that no line is broken.
      cols: 1_000_000,
      rows: 50,
      onOutput: (b) => {
        // The buffer is the pod's shared memory, which a TextDecoder refuses.
        out += text.decode(new Uint8Array(b).slice(), { stream: true })
        for (let at; o.line && (at = out.indexOf('\n', from)) >= 0; from = at + 1) o.line(out.slice(from, at).replace(/\r$/, ''))
      },
    })
    const code = await this.pod.run(cmd, args, { terminal, cwd: o.cwd ?? HOME, env: Object.entries(o.env ?? {}).map(([k, v]) => `${k}=${v}`) })
    return { code, out: out.replaceAll('\r\n', '\n') }
  }

  /** A shell line that must succeed. */
  async sh(line: string, cwd?: string): Promise<string> {
    const { code, out } = await this.run('bash', ['-c', line], { cwd })
    if (code) throw new Error(`${line.slice(0, 80)}: ${out.trim().slice(-300) || `exit ${code}`}`)
    return out
  }

  async put(path: string, data: Uint8Array | string): Promise<void> {
    const f = await this.pod.createFile(path, 'binary')
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
    await f.write(bytes.slice().buffer)
    await f.close()
  }

  async read(path: string): Promise<string> {
    const f = await this.pod.openFile(path, 'binary')
    // A read always gives the whole length asked for, zeros past the end, so the size says where to stop.
    const size = await f.getSize()
    const text = new TextDecoder()
    let all = ''
    for (let at = 0; at < size; ) {
      const part = new Uint8Array(await f.read(Math.min(1 << 20, size - at)))
      if (!part.length) break
      at += part.length
      all += text.decode(part.slice(), { stream: true })
    }
    await f.close()
    return all + text.decode()
  }
}
