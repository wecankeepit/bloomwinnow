import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { logger } from 'firebase-functions'
import { onRequest } from 'firebase-functions/v2/https'
import { CLIENT_SITES, SITES, claimWake, corsFor, giveBackWake, runnerWakeOn, siteOfOrigin } from './clientsites.js'
import { RUNNER_URL, runnerIdToken } from './hermes.js'

/** Answered in less than this: the runner was already warm. */
export const WAKE_WARM_MS = 5_000
/** The longest the request waits for the runner. */
export const WAKE_HOLD_MS = 75_000

export type WakeState = 'waking' | 'warm' | 'skipped'

export interface WakeDeps {
  db: Pick<Firestore, 'doc' | 'runTransaction'>
  now: () => number
  fetch: (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ status: number }>
  token: () => Promise<string>
  runnerUrl: string
  log: (line: string) => void
}

export interface WakeAnswer {
  status: number
  /** Only ever `{ state }`: no runner URL, error or count. */
  body?: { state: WakeState }
}

export async function wakeRunnerAnswer(req: { method?: string; origin?: unknown }, d: WakeDeps): Promise<WakeAnswer> {
  if (!runnerWakeOn()) return { status: 404 }
  if (req.method !== 'POST') return { status: 405 }
  const site = siteOfOrigin(req.origin)
  if (!site) return { status: 403 }
  const t0 = d.now()
  let claimed = false
  try {
    claimed = await claimWake(d.db as Firestore, site.name, SITES[site.name]?.maxWakes, t0)
  } catch (e) {
    d.log(`runner wake: the claim failed for ${site.name}: ${(e as Error).message}`)
  }
  if (!claimed) return { status: 200, body: { state: 'skipped' } }
  let status = 0
  try {
    const r = await d.fetch(`${d.runnerUrl.replace(/\/$/, '')}/v1/harnesses`, { headers: { 'X-Serverless-Authorization': `Bearer ${await d.token()}` }, signal: AbortSignal.timeout(WAKE_HOLD_MS) })
    status = r.status
    if (status >= 500) d.log(`runner wake: ${site.name}: the runner answered HTTP ${status}; the claim stands`)
  } catch (e) {
    d.log(`runner wake: ${site.name}: no answer from the runner (${(e as Error).name}); the claim stands`)
  }
  if (status === 0 || status >= 500) return { status: 200, body: { state: 'skipped' } }
  if (d.now() - t0 < WAKE_WARM_MS) {
    await giveBackWake(d.db as Firestore, site.name, t0).catch((e) => d.log(`runner wake: ${site.name}: the count was not given back: ${(e as Error).message}`))
    return { status: 200, body: { state: 'warm' } }
  }
  return { status: 200, body: { state: 'waking' } }
}

/** The smallest instance there is: 256 MiB, a fractional CPU (the first generation's), two at most, no secrets. */
export const wakeRunner = onRequest({ cors: corsFor(CLIENT_SITES), region: 'us-central1', memory: '256MiB', cpu: 'gcf_gen1', maxInstances: 2, timeoutSeconds: 90 }, async (req, res) => {
  const origin = req.headers.origin
  const a = await wakeRunnerAnswer({ method: req.method, origin }, {
    db: getFirestore(),
    now: () => Date.now(),
    fetch: (url, init) => fetch(url, { method: 'GET', ...init }),
    token: () => runnerIdToken(),
    runnerUrl: RUNNER_URL,
    log: (line) => logger.info(line),
  })
  if (a.status === 405) res.set('Allow', 'POST')
  if (a.body) res.status(a.status).json(a.body)
  else res.status(a.status).end()
})
