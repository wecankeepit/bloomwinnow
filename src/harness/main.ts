/** The page /work-on.html, shown in a frame by an approved site (run contract §19). */
import { mayAsk } from '../ask/protocol'
import { inEurope } from '../lib/region'
import { runCouncil, seatsOf } from './council'
import { type BrowserHarness, type Ran, ranOf, readPlan, tell, tellAll } from './pick'
import { Pod } from './pod'
import { readFromSite, type Many, type Question, type ToSite, type Change } from './protocol'
import { MODEL_HOST, endRelay, modelCall, newRelay, type Relay } from './relay'
import { turns } from './turns'
import { SEARCH, searchCall } from './web'
import { MAX_CALLS, WorkFailed, install, prepare, runHarness, twice } from './work'

/** Never where people are signed in to bloomwinnow: another maker's program runs in this page. The same files are served at this second address, which nobody signs in at. */
const HOME_HOST = 'your-project-id.firebaseapp.com'
const local = location.hostname === 'localhost'
const can = crossOriginIsolated && (local || location.hostname === HOME_HOST)

const now = document.getElementById('now')!
const site = window.parent !== window ? window.parent : (window.opener as Window | null)
/** The computer with its harness stays while the page is open: a second question needs no second start. A repository gets a fresh one. */
let warm: { pod: Promise<Pod>; harness: string } | undefined
/** What runs now, by the site's id for it: ended together by a stop. */
const jobs = new Map<string, { change: boolean; relays: Relay[] }>()
/** The runs in the computers, each under a model address of its own. A number is never used twice, so a run that was left can't reach a later one's models. */
const slots = new Map<string, Relay>()
let slotN = 0
const MOST_JOBS = 3
const myTurn = turns()

/** bloomwinnow's own free models are Google's, whose free tier is not for visitors in Europe. */
const ticketOf = (work: { ticket?: string }) => (inEurope() ? undefined : work.ticket)
/** Runs whose site may still say how the result turned out. */
const ran = new Map<string, Ran>()

async function computer(harness: BrowserHarness, progress: (say: string) => void): Promise<Pod> {
  progress('Starting a small computer in your browser')
  const pod = await Pod.boot(async (url, init) => {
    if (url === SEARCH) return searchCall(init)
    const relay = url.startsWith(`${MODEL_HOST}/`) ? slots.get(url.slice(MODEL_HOST.length).split('/')[1]!) : undefined
    if (!relay || typeof init.body === 'undefined') return new Response('not reachable from here', { status: 403 })
    return modelCall(relay, await new Response(init.body).text(), MAX_CALLS)
  })
  progress(`Fetching ${harness.adapter.name}`)
  await install(pod, harness)
  return pod
}

/** The computer for questions, started once for all that ask at the same time. */
function shared(harness: BrowserHarness, progress: (say: string) => void): Promise<Pod> {
  if (warm?.harness !== harness.adapter.id) {
    const mine = { pod: computer(harness, progress), harness: harness.adapter.id }
    warm = mine
    mine.pod.catch(() => warm === mine && (warm = undefined))
  }
  return warm!.pod
}

/** One run of the harness under a slot of its own. A computer in which a run was left is only used again once that run has ended. */
async function run(pod: Pod, work: Change | Question, harness: BrowserHarness, relay: Relay, progress: (say: string) => void, more: { most?: number; froze?: string } = {}) {
  const slot = `s${++slotN}`
  slots.set(slot, relay)
  const at = warm
  const started = await myTurn(relay.cut.signal)
  try {
    if (relay.over) throw relay.over === 'stopped' ? new WorkFailed('stopped', 'Stopped.') : new WorkFailed('failed', 'No answer came in time.')
    return await runHarness(pod, work, harness, relay, progress, { slot: `/${slot}`, started, ...more })
  } finally {
    started()
    if (relay.left && work.job === 'answer' && warm === at) {
      warm = undefined
      void relay.ending?.then(() => (warm ??= at))
    }
    // Until it has ended, a run that was left still gets the answer that asks for nothing.
    void Promise.resolve(relay.ending).then(() => slots.delete(slot))
  }
}

async function start(work: Change | Question | Many, send: (m: ToSite) => void): Promise<void> {
  const began = Date.now()
  const seconds = () => Math.round((Date.now() - began) / 1000)
  const progress = (say: string) => {
    now.textContent = say
    send({ type: 'bw-progress', id: work.id, say })
  }
  let relay = newRelay([])
  const job = { change: work.job === 'change-repo', relays: [relay] }
  jobs.set(work.id, job)
  let runs: BrowserHarness | undefined
  try {
    const plan = await readPlan(work.job, ticketOf(work))
    if (!plan) throw new WorkFailed('failed', 'No free AI model is answering right now.')
    const { harness } = plan
    runs = harness
    const stopped = () => {
      if (relay.over === 'stopped') throw new WorkFailed('stopped', 'Stopped.')
    }
    if (work.job === 'council') {
      const seats = seatsOf(plan.models, work.ais)
      if (seats.length < 2) throw new WorkFailed('failed', 'Too few free AI models are answering right now.')
      const pod = await shared(harness, progress)
      stopped()
      progress(`${seats.length} AIs are thinking`)
      const question: Question = { id: work.id, job: 'answer', wish: work.wish }
      const { text, council, turns } = await runCouncil({
        prompt: work.wish,
        seats,
        ask: async (r) => {
          const { reply, cut } = await run(pod, question, harness, r, () => {})
          // Cut off half way, by its limit or for want of a model, it has only said what it was going to do.
          if (cut) throw new WorkFailed('failed', 'No free AI model is answering right now.')
          return reply
        },
        using: (r) => job.relays.push(r),
        heard: (council) => {
          const say = { answering: `${council.answers.length} of ${council.seats.length} AIs have answered`, grading: 'They are grading each other’s answers', combining: 'The best one is writing the combined answer', done: 'Done.' }[council.stage]
          now.textContent = say
          send({ type: 'bw-progress', id: work.id, say, council })
        },
      })
      now.textContent = 'Done.'
      const ticket = ticketOf(work)
      if (ticket && turns.length) void tellAll(ticket, harness, turns)
      const model = council.seats.find((s) => s.seat === (council.writer ?? council.answers[0]!.seat))!.model
      return send({ type: 'bw-done', id: work.id, reply: text, council, by: { harness: harness.adapter.name, model }, place: 'browser', seconds: seconds(), calls: job.relays.reduce((n, r) => n + r.calls, 0), cut: false })
    }
    relay.models = [...plan.models]
    let commit: string | undefined
    const done = work.job === 'answer'
      ? await shared(harness, progress).then((pod) => (stopped(), progress(`${harness.adapter.name} is thinking`), run(pod, work, harness, relay, progress)))
      : await twice(async ({ most, calls, froze }) => {
          if (relay.left) {
            progress('Its computer froze, so it starts again in a fresh one')
            relay = newRelay(plan.models)
            job.relays.push(relay)
          }
          relay.most = calls
          const pod = await computer(harness, progress)
          stopped()
          progress('Fetching the site’s code')
          // The second try works on the version the first one had.
          commit = await prepare(pod, commit ? { ...work, commit } : work)
          stopped()
          progress(`${harness.adapter.name} is reading the code`)
          return run(pod, work, harness, relay, progress, { most, froze })
        }, () => relay)
    now.textContent = 'Done.'
    // Whether a change shows, and shows what was asked, only the site can tell; that there is none can be told here.
    const it = ranOf(work.job, harness, relay, ticketOf(work))
    if (it && (relay.left || (work.job === 'change-repo' && !done.step))) void tell(it, false)
    else if (it) ran.set(work.id, it)
    send({ type: 'bw-done', id: work.id, ...(commit ? { commit } : {}), ...done, calls: job.relays.reduce((n, r) => n + r.calls, 0), seconds: seconds() })
  } catch (e) {
    const known = e instanceof WorkFailed
    if (!known && work.job !== 'change-repo') warm = undefined
    const it = runs && relay.left && !(known && e.kind === 'stopped') ? ranOf(work.job, runs, relay, ticketOf(work)) : undefined
    if (it) void tell(it, false)
    const say = known ? e.message : `That didn’t work in this browser: ${String((e as Error)?.message ?? e).slice(0, 300)}`
    now.textContent = say
    const tried = job.relays.filter((r) => r.calls)
    const model = relay.answered.at(-1)?.model
    send({ type: 'bw-failed', id: work.id, kind: known ? e.kind : 'failed', say, seconds: seconds(), calls: tried.reduce((n, r) => n + r.calls, 0), tries: tried.length, ...(model ? { model } : {}), ...(relay.last ? { last: relay.last } : {}) })
  } finally {
    jobs.delete(work.id)
  }
}

window.addEventListener('message', async (e) => {
  if (!site || e.source !== site) return
  const m = readFromSite(e.data)
  if (!m || !(await mayAsk(e.origin, local))) return
  const send = (out: ToSite) => site.postMessage(out, e.origin)
  if (m.type === 'bw-hello') return send({ type: 'bw-ready', can })
  if (m.type === 'bw-outcome') {
    const it = ran.get(m.id)
    ran.delete(m.id)
    return void (it && tell(it, m.good))
  }
  if (m.type === 'bw-stop') return jobs.get(m.id)?.relays.forEach((r) => endRelay(r, 'stopped'))
  if (!can) return send({ type: 'bw-failed', id: m.id, kind: 'unsupported', say: 'This browser can’t run a coding harness in a page.' })
  if (jobs.has(m.id) || jobs.size >= MOST_JOBS || (m.job === 'change-repo' && [...jobs.values()].some((j) => j.change)))
    return send({ type: 'bw-failed', id: m.id, kind: 'failed', say: m.job === 'change-repo' ? 'One change at a time, please.' : 'Too many questions at once. Wait for an answer first.' })
  await start(m, send)
})
