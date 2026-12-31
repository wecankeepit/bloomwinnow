/**
 * Which harness and which free models do a job in the visitor's browser (run contract §19). This page only knows which harnesses it can run; bloomwinnow's ranking
 * (functions/src/workrank.ts) says which one goes first, and with which models.
 */
import pi, { type Adapter } from '../../runner/adapters/pi.mjs'
import type { Turn } from './council'
import type { Job } from './protocol'
import { KILO, WORK, spentLast, type Relay, type Served } from './relay'

/** A harness that runs in BrowserPod as published: Node programs without native parts. The runner's own adapter says how it is started and read. */
export interface BrowserHarness {
  adapter: Adapter
  /** The program inside its npm package. */
  bin: string
  /** Its own settings file for a tool server (MCP) that searches the web. */
  tools: (url: string) => { path: string; content: string }
  /** For a harness that also runs in Lifo (`box.ts`): the files of its package it needs, and the words of its program that Lifo's Node can't take, with what stands there instead. */
  box?: { keep: RegExp; changes: ReadonlyArray<readonly [string, string]> }
}
export const BROWSER_HARNESSES: readonly BrowserHarness[] = [
  {
    adapter: pi,
    bin: 'dist/bundle/cli.js',
    tools: (url) => ({ path: '.pi/agent/mcp.json', content: JSON.stringify({ mcpServers: { web: { url, exposure: 'direct', timeout: 20, description: 'Searches the web and reads pages' } } }) }),
    box: {
      keep: /^package\/(package\.json$|dist\/bundle\/)|theme|export-html/,
      changes: [
        ['enableCompileCache()', '0'],
        ['createZstdDecompress.bind(', '(createZstdDecompress??createInflate).bind('],
        ['webidl.util.markAsUncloneable(', '(webidl.util.markAsUncloneable??(()=>{}))('],
        ['process.getBuiltinModule("node:sea")?.isSea()', 'false'],
        // It would bring its own network code; the worker's fetch is the way out.
        ['undici.install?.()', '0'],
      ],
    },
  },
]

export const tarballOf = ({ adapter: a }: BrowserHarness): string => `https://registry.npmjs.org/${a.cli}/-/${a.cli.split('/').pop()}-${a.version}.tgz`

export interface Pair {
  harness: string
  place: 'kilo' | 'ours'
  model: string
  /** The catalog's name of the model. */
  name?: string
}
export interface Plan {
  harness: BrowserHarness
  models: Served[]
}

/** The first harness this page has, with its models in the ranking's order. bloomwinnow's own need a ticket. */
export function planOf(pairs: readonly Pair[], ticket: string | undefined): Plan | undefined {
  const open = pairs.filter((p) => p.place === 'kilo' || (p.place === 'ours' && ticket))
  const harness = open.map((p) => BROWSER_HARNESSES.find((h) => h.adapter.id === p.harness)).find((h) => !!h)
  if (!harness) return undefined
  return { harness, models: open.filter((p) => p.harness === harness.adapter.id).map((p) => (p.place === 'kilo' ? { at: KILO, model: p.model, name: p.name } : { at: `${WORK}/chat`, model: p.model, name: p.name, ticket: ticket! })) }
}

/** The last ranking this browser got for each job, for when bloomwinnow can't be reached. A model in it that is gone is only passed over. */
const KEPT = 'bw-plan'
const KEPT_MS = 7 * 86_400_000
/** The slowest answer of three days took 5.8 seconds. */
const PLAN_MS = 10_000

export async function readPairs(job: Job, { send = fetch, wait = 1000, now = Date.now() }: { send?: typeof fetch; wait?: number; now?: number } = {}): Promise<Pair[]> {
  let fault: unknown
  for (const again of [true, false]) {
    try {
      const r = await send(`${WORK}/plan?job=${job}&harnesses=${BROWSER_HARNESSES.map((h) => h.adapter.id).join()}`, { signal: AbortSignal.timeout(PLAN_MS) })
      if (!r.ok) throw new Error(`bloomwinnow did not say which AI to use (${r.status})`)
      const { pairs } = (await r.json()) as { pairs: Pair[] }
      try {
        localStorage.setItem(`${KEPT}-${job}`, JSON.stringify({ at: now, pairs }))
      } catch {
        /* a browser that keeps nothing */
      }
      return pairs
    } catch (e) {
      fault = e
      if (again) await new Promise((go) => setTimeout(go, wait))
    }
  }
  try {
    const kept = JSON.parse(localStorage.getItem(`${KEPT}-${job}`) ?? '{}') as { at?: number; pairs?: Pair[] }
    if (Array.isArray(kept.pairs) && now - (kept.at ?? 0) < KEPT_MS) return kept.pairs
  } catch {
    /* none */
  }
  throw fault
}

export async function readPlan(job: Job, ticket: string | undefined): Promise<Plan | undefined> {
  const plan = planOf(await readPairs(job), ticket)
  return plan && { ...plan, models: spentLast(plan.models) }
}

/** A finished run whose result can still be counted. */
export interface Ran {
  ticket: string
  job: Job
  pair: Pair
}
/** Only a run by one model says something about that model. */
export function ranOf(job: Job, harness: BrowserHarness, r: Relay, ticket: string | undefined): Ran | undefined {
  const [by] = r.answered
  if (!ticket || r.answered.length !== 1 || !by) return undefined
  return { ticket, job, pair: pairOf(harness, by) }
}
const pairOf = (harness: BrowserHarness, by: Served): Pair => ({ harness: harness.adapter.id, place: by.ticket ? 'ours' : 'kilo', model: by.model })
const say = (ticket: string, outcome: object): Promise<unknown> =>
  fetch(`${WORK}/outcome`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ticket}` }, body: JSON.stringify(outcome) }).catch(() => undefined)
export const tell = ({ ticket, job, pair }: Ran, good: boolean): Promise<unknown> => say(ticket, { job, ...pair, good })
/** How the AIs of a council did, so that the next one seats those that are good and quick enough. */
export const tellAll = (ticket: string, harness: BrowserHarness, turns: readonly Turn[]): Promise<unknown> =>
  say(ticket, { job: 'council', runs: turns.map(({ model, good }) => ({ ...pairOf(harness, model), good })) })
