/** What the browser's side needs of an adapter (src/harness); the runner itself is plain JavaScript. */
export interface Spec {
  cmd: string
  args: string[]
  env: Record<string, string>
  files: Array<{ path: string; content: string }>
  stdin?: string
}
export interface Item {
  type: string
  text?: string
  name?: string
  args?: string
  id?: string
}
export interface Adapter {
  id: string
  name: string
  cli: string
  version: string
  wires: string[]
  prepare(ctx: Record<string, unknown>): Spec
  parser(ctx?: unknown): { line(o: unknown): Item[] }
}
declare const adapter: Adapter
export default adapter
