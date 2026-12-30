/** The page /work-on.html, shown in a frame by an approved site (run contract §19). */
import { mayAsk } from '../ask/protocol'
import { inEurope } from '../lib/region'
import { alone } from './alone'
import { Box } from './box'
import { runCouncil, seatsOf } from './council'
import { type BrowserHarness, type Ran, ranOf, readPlan, tell, tellAll } from './pick'
import { diffOf, patched } from './diff'
import { Pod } from './pod'
import { readFromSite, type Job, type Many, type Question, type ToSite, type Change } from './protocol'
import { MODEL_HOST, endRelay, harnessCall, newRelay, type Relay } from './relay'
import { newestCommit, repoFiles, type RepoFile } from './repo'
import { turns } from './turns'
import { SEARCH, searchCall } from './web'
import { MAX_CALLS, REPO, WorkFailed, install, prepare, runHarness, twice } from './work'

/** Never where people are signed in to bloomwinnow: another maker's program runs in this page. The same files are served at this second address, which nobody signs in at. */
const HOME_HOST = 'your-project-id.firebaseapp.com'
const local = location.hostname === 'localhost'
const home = local || location.hostname === HOME_HOST
/** BrowserPod needs an isolated page, which not every browser gives; Lifo doesn't. Only the first has what a change to a repository needs. */
const pods = home && crossOriginIsolated
/** Phones and tablets that have only Lifo are left to the site's other way until somebody has measured one: three AIs at once may be more than their browsers allow a page. */
let boxes = home && typeof DecompressionStream === 'function' && (pods || matchMedia('(any-pointer: fine)').matches)
/** To compare the two on equal terms (labs/browser-harness): `?place=pod` keeps changes to a repository out of Lifo. Never at bloomwinnow's own address. */
const onlyPod = local && new URLSearchParams(location.search).get('place') === 'pod'
const jobsNow = (): Job[] => [...(pods ? (['change-repo'] as const) : []), ...(pods || boxes ? (['answer', 'council'] as const) : [])]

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

/** What a harness's web request gets: the search service, or the models of the run it belongs to. */
async function out(url: string, init: RequestInit): Promise<Response> {
  if (url === SEARCH) return searchCall(init)
  const relay = url.startsWith(`${MODEL_HOST}/`) ? slots.get(url.slice(MODEL_HOST.length).split('/')[1]!) : undefined
  if (!relay || typeof init.body === 'undefined') return new Response('not reachable from here', { status: 403 })
  return harnessCall(relay, await new Response(init.body).text(), MAX_CALLS, fetch, init.signal ?? undefined)
}

async function computer(harness: BrowserHarness, progress: (say: string) => void): Promise<Pod> {
  progress('Starting a small computer in your browser')
  const pod = await Pod.boot(out)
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

/** One question to the harness: in a box of its own, or, when boxes don't work here, in the shared pod. */
async function answer(work: Question, harness: BrowserHarness, relay: Relay, progress: (say: string) => void) {
  if (boxes && harness.box) {
    const slot = `s${++slotN}`
    let box: Box | undefined
    try {
      box = await Box.boot(harness, out)
      if (relay.over) throw relay.over === 'stopped' ? new WorkFailed('stopped', 'Stopped.') : new WorkFailed('failed', 'No answer came in time.')
      slots.set(slot, relay)
      return await runHarness(box, work, harness, relay, progress, { slot: `/${slot}` })
    } catch (e) {
      // Without a single model call it was the box that didn't work, and it won't the next time either.
      if (relay.calls || relay.over || !pods) throw e
      boxes = false
      console.warn('Lifo did not work here, so BrowserPod answers:', e)
    } finally {
      box?.close()
      slots.delete(slot)
    }
  }
  return run(await shared(harness, progress), work, harness, relay, progress)
}

/** A change to a repository in a box: the page itself keeps the versions and makes the diff. */
async function changeInBox(work: Change, harness: BrowserHarness, relay: Relay, progress: (say: string) => void, more: { most?: number }) {
  const slot = `s${++slotN}`
  const commit = work.commit ?? (await newestCommit(work.repo))
  const [box, published] = await Promise.all([Box.boot(harness, out), repoFiles(work.repo, commit)])
  try {
    const before = textOf(published)
    const from = work.patch ? patched(before, work.patch) : before
    if (!from) throw new WorkFailed('patch', 'The earlier changes no longer fit this version of the site.')
    await box.lay(REPO, [...from].map(([path, text]) => ({ path, bytes: new TextEncoder().encode(text) })))
    slots.set(slot, relay)
    const look = async () => {
      const now = await box.files(REPO)
      return { patch: diffOf(before, now), step: diffOf(from, now) }
    }
    return { commit, done: await runHarness(box, work, harness, relay, progress, { slot: `/${slot}`, look, ...more }) }
  } finally {
    box.close()
    slots.delete(slot)
  }
}
const textOf = (files: readonly RepoFile[]) => new Map(files.map((f) => [f.path, new TextDecoder().decode(f.bytes)]))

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
      progress(`${seats.length} AIs are thinking`)
      const question: Question = { id: work.id, job: 'answer', wish: work.wish }
      const { text, council, turns } = await runCouncil({
        prompt: work.wish,
        seats,
        ask: async (r) => {
          const { reply, cut } = await answer(question, harness, r, () => {})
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
    if (work.job === 'answer' && work.tools) {
      progress('A free AI is thinking')
      const { reply, model, cut } = await alone(work.wish, plan.models, (r) => job.relays.push((relay = r)))
      now.textContent = 'Done.'
      // The ranking is of harness and model together, so this says nothing there.
      return send({ type: 'bw-done', id: work.id, reply, by: { harness: '', model }, place: 'browser', seconds: seconds(), calls: job.relays.reduce((n, r) => n + r.calls, 0), cut })
    }
    relay.models = [...plan.models]
    let commit: string | undefined
    const done = work.job === 'answer'
      ? (progress(`${harness.adapter.name} is thinking`), await answer(work, harness, relay, progress))
      : await twice(async ({ most, calls, froze }) => {
          if (relay.left) {
            progress('Its computer froze, so it starts again in a fresh one')
            relay = newRelay(plan.models)
            job.relays.push(relay)
          }
          relay.most = calls
          // Lifo first: as good as BrowserPod in the comparison, and quicker. A second try after a frozen first one goes to the other place.
          if (boxes && harness.box && !onlyPod && !froze) {
            try {
              progress(`${harness.adapter.name} is reading the code`)
              const r = await changeInBox(commit ? { ...work, commit } : work, harness, relay, progress, { most })
              commit = r.commit
              return r.done
            } catch (e) {
              // Without a single model call it was the box that didn't work.
              if (relay.calls || relay.over || e instanceof WorkFailed) throw e
              console.warn('Lifo did not work here, so BrowserPod makes the change:', e)
            }
          }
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
    // With earlier changes sent along, leaving them as they are can be the right answer: then the site says whether it was.
    const idle = work.job === 'change-repo' && !done.step && !(work.patch && done.reply && !done.cut)
    if (it && (relay.left || idle)) void tell(it, false)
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
  if (m.type === 'bw-hello') return send({ type: 'bw-ready', can: pods, jobs: jobsNow() })
  if (m.type === 'bw-outcome') {
    const it = ran.get(m.id)
    ran.delete(m.id)
    return void (it && tell(it, m.good))
  }
  if (m.type === 'bw-stop') return jobs.get(m.id)?.relays.forEach((r) => endRelay(r, 'stopped'))
  // One model call needs no computer, so any browser can make it.
  if (!(home && m.job === 'answer' && m.tools) && !jobsNow().includes(m.job)) return send({ type: 'bw-failed', id: m.id, kind: 'unsupported', say: 'This browser can’t run a coding harness in a page.' })
  if (jobs.has(m.id) || jobs.size >= MOST_JOBS || (m.job === 'change-repo' && [...jobs.values()].some((j) => j.change)))
    return send({ type: 'bw-failed', id: m.id, kind: 'failed', say: m.job === 'change-repo' ? 'One change at a time, please.' : 'Too many questions at once. Wait for an answer first.' })
  await start(m, send)
})
