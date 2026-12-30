/**
 * One job in the visitor's browser (run contract §19): the repository and the harness go into a pod, the harness gets the visitor's words unchanged, and what differs
 * afterwards is the answer.
 */
import type { BrowserHarness } from './pick'
import { tarballOf } from './pick'
import { HOME, type Computer, type Pod } from './pod'
import type { Change, Done, FailKind, Work } from './protocol'
import { MODEL_HOST, MODEL_NAME, endRelay, type Relay } from './relay'
import { SEARCH } from './web'
import { newestCommit, repoFiles, tarOf } from './repo'

/** The most model calls and the most time the harness gets; then its files are taken as they stand. */
export const MAX_CALLS = 60
export const MAX_WORK_MS = 12 * 60_000

/** How long a harness may take to end by itself once it is told to; it hears of it only between two commands. */
const GRACE_MS = 8_000
/** A harness that waits for no model and says nothing for this long is taken as stuck. A command can take the whole pod with it, so nothing in there is waited for without an end. */
const SILENT_MS = 90_000
const READ_MS = 20_000

export class WorkFailed extends Error {
  constructor(
    public kind: FailKind,
    say: string,
    /** The computer froze before anything came of the run, so a fresh one may do better. */
    public stuck = false,
  ) {
    super(say)
  }
}

export const REPO = `${HOME}/repo`
const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`

/** How a harness is started: the runner's own adapter, its program run by Node out of its npm package. `slot` keeps runs at the same time apart: a home and a model address of its own. */
export function launchOf({ adapter, bin, tools }: BrowserHarness, wish: string, cwd = REPO, system = '', slot = ''): { files: Array<{ path: string; content: string }>; line: string; env: Record<string, string> } {
  const spec = adapter.prepare({ home: HOME + slot, cwd, tmp: '/tmp', wire: 'chat', model: MODEL_NAME, token: 'none', system, prompt: wish, openaiBase: `${MODEL_HOST}${slot}/v1`, anthropicBase: MODEL_HOST })
  // The runner's runs know nothing of a repository; here its own notes for coding agents (AGENTS.md) are part of it.
  const args = spec.args.filter((a) => a !== '--no-context-files')
  return {
    files: [...spec.files, tools(SEARCH), { path: 'wish.txt', content: spec.stdin ?? '' }],
    line: `node ${HOME}/harness/package/${bin} ${args.map(quote).join(' ')} < ${HOME}${slot}/wish.txt`,
    env: spec.env,
  }
}

/** One per opened page: the search service counts its free use by it, and nothing else is told of the visitor. */
const SESSION = crypto.randomUUID()

const COMPUTER = 'This computer is a small one inside a browser tab. Listing /proc, or searching from /, freezes it. Packages are not installed and cannot be, so what needs them, such as a build, does not run here.'

/** The same of Lifo. */
const LIFO = 'This computer is a small one inside a browser tab. A command that never ends freezes it. It has no git, no Python, and its node runs script files and -e, but not --test, --input-type or a script from standard input. Packages are not installed and cannot be, so what needs them, such as a build, does not run here.'

const WHOLE = 'The project is complete in the current folder and your request is complete as given: neither the rest of this computer nor the web has more of them. Every step uses up free calls of the person who asked, so take no more than the change needs.'

/** What a harness can't know by itself. Its search tools ask who calls; without the answer it goes looking for it in its small computer. */
export function factsOf(job: Work['job'], now: Date, zone: string, session: string = SESSION, { most = MAX_WORK_MS, froze, lifo }: { most?: number; froze?: string; lifo?: boolean } = {}): string {
  const web = `If a web tool asks for a session id, it is ${session}; the model name is ${MODEL_NAME}.`
  if (job !== 'answer') return `${lifo ? LIFO : COMPUTER}${froze ? ` An earlier try ended when it froze at this step, so go another way there: ${froze}.` : ''} ${WHOLE} ${web} You are stopped after ${Math.floor(most / 60_000)} minutes, and an unfinished change is of little use: be done, checks included, within ${Math.floor(most / 90_000)}. Your last answer goes to the person who asked, who doesn't see the code: one or two plain sentences.`
  return `It is ${now.toLocaleString('en-US', { dateStyle: 'full', timeStyle: 'long', timeZone: zone })} (${zone}). ${COMPUTER} ${web} Link the web pages an answer rests on.`
}

/** The pod reaches no package registry; npm hears so at once instead of trying again for minutes. */
const NO_INSTALLS = { npm_config_offline: 'true' }

/** What a tool call is to a visitor watching. */
export function sayOf(item: { type: string; name?: string; args?: string }): string | undefined {
  if (item.type !== 'call') return undefined
  let a: Record<string, unknown> = {}
  try {
    a = JSON.parse(item.args ?? '{}')
  } catch {
    /* shown by its name */
  }
  const what = [a.path, a.file_path, a.command, a.objective, Array.isArray(a.urls) ? a.urls[0] : undefined].find((x): x is string => typeof x === 'string') ?? ''
  return `${(item.name ?? 'tool').replace(/^mcp__web__/, '')} ${what.replace(`${REPO}/`, '').replace(/\s+/g, ' ')}`.trim().slice(0, 120)
}

/** The harness's package, unpacked in the pod. */
export async function install(pod: Pod, harness: BrowserHarness): Promise<void> {
  const r = await fetch(tarballOf(harness))
  if (!r.ok) throw new Error(`npm did not send ${harness.adapter.name} (${r.status})`)
  await pod.put(`${HOME}/harness.tgz`, new Uint8Array(await r.arrayBuffer()))
  // The pod's own tar ends a .tgz with "crc error" after 6 s; its gzip reads the same file in 0.2 s.
  await pod.sh('mkdir -p harness desk && gzip -dc harness.tgz > harness.tar && tar xf harness.tar -C harness && rm harness.tgz harness.tar')
}

/** The repository at its commit in the pod, with the visitor's earlier changes. Says which commit. */
export async function prepare(pod: Pod, work: Change): Promise<string> {
  const commit = work.commit ?? (await newestCommit(work.repo))
  await pod.put(`${HOME}/repo.tar`, await repoFiles(work.repo, commit).then(tarOf))
  await pod.sh('mkdir -p repo && tar xf repo.tar -C repo && rm repo.tar')
  await pod.sh('git config --global --add safe.directory "*" && git config --global user.name visitor && git config --global user.email visitor@example.org && git init -q && git add -A -f && git commit -q -m start && git tag published', REPO)
  if (!work.patch) return commit
  await pod.put(`${HOME}/before.diff`, work.patch)
  try {
    await pod.sh(`git apply --index ${HOME}/before.diff && git commit -q -m earlier`, REPO)
  } catch {
    throw new WorkFailed('patch', 'The earlier changes no longer fit this version of the site.')
  }
  return commit
}

/** A second try has to have time enough to come to something. */
const LEAST_AGAIN_MS = 3 * 60_000

/** Tries a job, and once more, in a computer of its own, when the first one froze before anything had changed. `attempt` gets the time and the calls that are left, and the step it froze at. */
export async function twice<T>(attempt: (left: { most: number; calls: number; froze?: string }) => Promise<T>, relayOf: () => Relay, now: () => number = Date.now): Promise<T> {
  const until = now() + MAX_WORK_MS
  try {
    return await attempt({ most: MAX_WORK_MS, calls: MAX_CALLS })
  } catch (e) {
    const { calls, last } = relayOf()
    const most = until - now()
    if (!(e instanceof WorkFailed) || !e.stuck || most < LEAST_AGAIN_MS || calls >= MAX_CALLS) throw e
    return attempt({ most, calls: MAX_CALLS - calls, froze: last })
  }
}

/** What differs by now, for a computer without a complete git: from the published version, and from what this wish started with. */
export type Look = () => Promise<{ patch: string; step: string }>

export async function runHarness(pod: Computer, work: Work, harness: BrowserHarness, relay: Relay, progress: (say: string) => void, { silent = SILENT_MS, read = READ_MS, slot = '', started = () => {}, most = MAX_WORK_MS, froze = undefined as string | undefined, look = undefined as Look | undefined } = {}): Promise<Omit<Done, 'type' | 'id' | 'seconds' | 'commit'>> {
  const asked = work.job === 'answer'
  const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone
  const cwd = asked ? `${HOME}${slot}/desk` : REPO
  const { files, line, env } = launchOf(harness, work.wish, cwd, factsOf(work.job, new Date(), TZ, SESSION, { most, froze, lifo: !!look }), slot)
  if (slot) await pod.sh(`mkdir -p ${HOME}${slot}/desk`)
  for (const f of files) {
    const dir = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : ''
    if (dir) await pod.sh(`mkdir -p ${quote(`${HOME}${slot}/${dir}`)}`)
    await pod.put(`${HOME}${slot}/${f.path}`, f.content)
  }
  const from = asked || look ? '' : (await pod.sh('git rev-parse HEAD', REPO)).trim()
  const changes = async (name: string, index = '.git/index') => {
    if (look) return look()
    // A harness may have committed by itself, so the step is counted from the commit it started from.
    await pod.sh(`export GIT_INDEX_FILE=${index}; [ -f ${index} ] || cp .git/index ${index}; git add -A && git diff --cached --no-color --no-ext-diff published > ${HOME}/${name}.all && git diff --cached --no-color --no-ext-diff ${from} > ${HOME}/${name}.step`, REPO)
    return { patch: await pod.read(`${HOME}/${name}.all`), step: await pod.read(`${HOME}/${name}.step`) }
  }
  // While a model thinks, the files stand still: they are noted then, for a run that doesn't come back from a later command.
  let noted: Awaited<ReturnType<typeof changes>> | undefined
  let noting = false
  if (!asked)
    relay.onCall = () => {
      if (noting || !relay.calls) return
      noting = true
      changes('noted', `${HOME}/noted.index`).then((d) => (noted = d)).catch(() => {}).finally(() => (noting = false))
    }
  const parser = harness.adapter.parser({})
  let reply = ''
  let error = ''
  const timer = setTimeout(() => endRelay(relay, 'limit'), most)
  let heard = Date.now()
  let watch: ReturnType<typeof setInterval> | undefined
  const stuck = new Promise<{ code: number }>((go) => {
    watch = setInterval(() => {
      if (relay.calling) heard = Date.now()
      if (Date.now() - heard < silent) return
      endRelay(relay, 'limit')
      go({ code: -1 })
    }, Math.min(5_000, silent))
  })
  const left = new Promise<{ code: number }>((go) => relay.cut.signal.addEventListener('abort', () => setTimeout(() => go({ code: -1 }), relay.over === 'stopped' ? 0 : GRACE_MS), { once: true }))
  const ran = pod.run('bash', ['-c', line], {
    cwd,
    // The visitor's own clock, for a question about the time.
    env: { ...env, TZ, ...NO_INSTALLS },
    line: (s) => {
      heard = Date.now()
      started()
      let o: unknown
      try {
        o = JSON.parse(s)
      } catch {
        return
      }
      for (const item of parser.line(o)) {
        if (item.type === 'message' && !relay.over) reply = item.text ?? ''
        if (item.type === 'error') error = item.text ?? ''
        const say = sayOf(item)
        if (say) progress((relay.last = say))
      }
    },
  })
  const { code } = await Promise.race([ran, left, stuck])
  clearTimeout(timer)
  clearInterval(watch)
  relay.onCall = undefined
  relay.ending = ran.catch(() => undefined)
  relay.left = code === -1
  // With a model's answer still on its way it can't have ended by itself: its small computer ended it.
  if (relay.calling) endRelay(relay, 'limit')
  if (relay.over === 'stopped') throw new WorkFailed('stopped', 'Stopped.')
  const late = new Promise<undefined>((go) => relay.left && setTimeout(() => go(undefined), read))
  const diffs = asked
    ? undefined
    : ((await Promise.race([changes('end'), late]).catch((e) => {
        if (!relay.left && !noted) throw e
      })) ?? noted)
  const nothing = !relay.calls || (asked ? !reply : !diffs?.step)
  if (nothing && relay.left) throw new WorkFailed('failed', asked ? 'The AI got stuck before it had an answer.' : 'The coding AI got stuck before it had changed anything.', true)
  if (nothing && (!relay.calls || relay.over === 'allowance' || relay.over === 'models')) {
    if (relay.over === 'allowance') throw new WorkFailed('allowance', 'The free AI allowance of your internet address is used up for now. It comes back within the hour.')
    throw new WorkFailed('failed', relay.over === 'models' ? 'No free AI model is answering right now.' : `The harness did not start: ${error || `exit ${code}`}`.slice(0, 300))
  }
  return { reply, ...diffs, by: { harness: harness.adapter.name, model: relay.answered.at(-1)?.model ?? '' }, place: 'browser', calls: relay.calls, cut: !!relay.over }
}
