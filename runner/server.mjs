/**
 * bloomwinnow runner (run contract §11): open-source agent CLIs on free models, behind the
 * Hermes SSE contract (§8.2).
 *
 *   POST /v1/responses    { harness, model, input, stream } → Responses SSE
 *   GET  /v1/harnesses    adapters with their pinned and installed CLI versions
 *   GET  /healthz         unauthenticated liveness
 *
 * Auth: Authorization: Bearer <RUNNER_API_KEY>, compared in constant time. Cloud Run IAM
 * (X-Serverless-Authorization) sits in front of that.
 *
 * One request is one run:
 *   - a uid from the pool (RUNNER_UIDS, default 2001-2008) and a fresh HOME and work dir;
 *   - a run token registered with the proxy, which the CLI uses as its API key;
 *   - the CLI spawned as that uid in its own process group, with every approval off;
 *   - its JSON lines mapped to Responses items by the adapter;
 *   - the group (and anything else the uid started) killed on timeout
 *     (RUNNER_RUN_SECONDS, default 230) or when the client disconnects.
 *
 * Secrets (RUNNER_API_KEY, OPENROUTER_KEY) are read once and removed from process.env, and
 * the CLI gets an explicit environment, so they never reach it. Its uid cannot read this
 * process's /proc entries.
 */
import http from 'node:http'
import { spawn, spawnSync } from 'node:child_process'
import { captureLimits, changedFiles, snapshot, streamArtifacts } from './workspace.mjs'
import { ownerFor, placeContext } from './context.mjs'
import { appendFileSync, chownSync, mkdirSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { attemptLabel, createProxy, isFreeModel, planAttempts, TIMEOUTS } from './proxy.mjs'
import { findProvider } from './providers.mjs'
import { FREE_TIERS } from './freetiers.mjs'
import { ADAPTERS } from './adapters/index.mjs'
import { askVersions, builtVersions } from './versions.mjs'
import { bearerOk, chooseWire, composePrompt, LineSplitter, jsonLine, newId, parseUids, ResponsesWriter, runLimits, UidPool, withSystem } from './lib.mjs'

const PORT = Number(process.env.PORT || 8080)
const API_KEY = process.env.RUNNER_API_KEY || ''
const SYSTEM_KEY = process.env.OPENROUTER_KEY || ''
// Extra free hosts for chat calls (proxy.mjs HOST_DEFS), on when listed and keyed.
const HOSTS_ON = String(process.env.RUNNER_HOSTS ?? 'z.ai').split(',').map((h) => h.trim()).filter(Boolean)
const HOST_KEYS = Object.fromEntries(HOSTS_ON.filter((h) => h === 'z.ai' && process.env.ZAI_API_KEY).map((h) => [h, process.env.ZAI_API_KEY]))
delete process.env.RUNNER_API_KEY
delete process.env.OPENROUTER_KEY
delete process.env.ZAI_API_KEY
// Runs on the user's own key (run contract §12.4): on unless RUNNER_USER_KEYS=0.
const USER_KEYS = process.env.RUNNER_USER_KEYS !== '0'
const RUN_SECONDS = Number(process.env.RUNNER_RUN_SECONDS || 230)
const RUN_ROOT = process.env.RUNNER_RUN_ROOT || '/tmp/runner'
const RAW_DIR = process.env.RUNNER_RAW_DIR || ''
const IS_ROOT = typeof process.getuid === 'function' && process.getuid() === 0
const UIDS = IS_ROOT ? parseUids(process.env.RUNNER_UIDS || '2001-2008') : []
const SLOTS = IS_ROOT ? UIDS.length : Number(process.env.RUNNER_SLOTS || 4)
const PATH = process.env.RUNNER_PATH || process.env.PATH

if (!API_KEY) console.error('runner: RUNNER_API_KEY is not set; every request will be refused')
if (!SYSTEM_KEY) console.error('runner: OPENROUTER_KEY is not set; model calls will fail')

const log = (obj) => console.log(JSON.stringify({ t: new Date().toISOString(), ...obj }))

// ---------------------------------------------------------------- isolation self-checks

const isolation = { uidSwitch: IS_ROOT, slots: SLOTS, metadataBlocked: false, procHidden: false }
if (IS_ROOT && UIDS.length) {
  // Block the metadata server for agent uids: it hands out the service account's token.
  // On Cloud Run the DNS resolver is that same address (169.254.169.254:53), so DNS to it
  // stays open and everything else on 169.254.0.0/16 is refused.
  const range = `${UIDS[0]}-${UIDS[UIDS.length - 1]}`
  const owner = ['-m', 'owner', '--uid-owner', range]
  const rules = [
    ['-A', 'OUTPUT', ...owner, '-d', '169.254.0.0/16', '-p', 'udp', '--dport', '53', '-j', 'ACCEPT'],
    ['-A', 'OUTPUT', ...owner, '-d', '169.254.0.0/16', '-p', 'tcp', '--dport', '53', '-j', 'ACCEPT'],
    ['-A', 'OUTPUT', ...owner, '-d', '169.254.0.0/16', '-j', 'REJECT'],
  ]
  const failed = rules.map((r) => spawnSync('iptables', r, { encoding: 'utf8' })).find((r) => r.status !== 0)
  isolation.metadataBlocked = !failed
  if (failed) isolation.metadataNote = (failed.stderr || failed.error?.message || '').trim().slice(0, 200)
  // Hide other uids' processes (their command lines and environments).
  const p = spawnSync('mount', ['-o', 'remount,hidepid=2', '/proc'], { encoding: 'utf8' })
  isolation.procHidden = p.status === 0
  if (p.status !== 0) isolation.procNote = (p.stderr || p.error?.message || '').trim().slice(0, 200)
}
log({ msg: 'isolation', ...isolation })

// ---------------------------------------------------------------- versions

// Read from the file the image was built with (versions.mjs). Without one (a run outside the image) the
// CLIs are asked in the background once the server listens; until then a harness shows its pinned version.
const VERSIONS_FILE = process.env.RUNNER_VERSIONS_FILE || new URL('./versions.json', import.meta.url).pathname
const built = builtVersions(VERSIONS_FILE, Object.values(ADAPTERS))
const versions = built ?? {}
if (built) log({ msg: 'versions', versions })

// ---------------------------------------------------------------- proxy

// Free fallbacks (proxy.mjs): RUNNER_FALLBACKS is the catalog's tool-capable free models,
// best AA score first, baked in by deploy.sh. OpenRouter's live model list (refreshed every
// 30 min) drops any that are gone or have lost tool support; with no baked list, the live
// tool-capable :free models are used in OpenRouter's order.
// RUNNER_SOURCES maps catalog models to their extra free sources [{host, id}] (deploy.sh);
// a fallback may be a model only an extra host serves (z-ai/glm-4.7-flash on z.ai).
let SOURCES = {}
try {
  SOURCES = JSON.parse(process.env.RUNNER_SOURCES || '{}')
} catch (e) {
  console.error(`runner: RUNNER_SOURCES is not JSON: ${e.message}`)
}
const extraSource = (m) => (SOURCES[m] ?? []).some((s) => HOST_KEYS[s.host])
const BAKED = String(process.env.RUNNER_FALLBACKS || '').split(',').map((m) => m.trim()).filter((m) => isFreeModel(m) || extraSource(m))
let fallbackList = BAKED
async function refreshFallbacks() {
  try {
    const r = await fetch('https://openrouter.ai/api/v1/models', { signal: AbortSignal.timeout(20_000) })
    const live = ((await r.json()).data ?? []).filter((m) => isFreeModel(m.id) && (m.supported_parameters ?? []).includes('tools')).map((m) => m.id)
    const liveSet = new Set(live)
    const next = BAKED.length ? BAKED.filter((m) => liveSet.has(m) || extraSource(m)) : live
    if (next.length) fallbackList = next
    log({ msg: 'fallbacks', fallbacks: fallbackList, baked: BAKED.length, live: live.length })
  } catch (e) {
    log({ msg: 'fallbacks refresh failed', error: e.message, fallbacks: fallbackList })
  }
}
// Only a runner with no baked list has to wait for the live one before it can take a run.
const refreshed = refreshFallbacks()
if (!BAKED.length) await refreshed
setInterval(refreshFallbacks, 30 * 60_000).unref()

const runs = new Map()
const proxy = createProxy({ runs, systemKey: SYSTEM_KEY, userKeys: USER_KEYS, fallbacks: () => fallbackList, sources: () => SOURCES, hostKeys: HOST_KEYS })
const PROXY_PORT = await proxy.listen(Number(process.env.RUNNER_PROXY_PORT || 0))
log({ msg: 'proxy', port: PROXY_PORT, userKeys: USER_KEYS, hosts: Object.keys(HOST_KEYS) })

/** Per model call: no answer (text or a tool call) by this, while reasoning, moves on. */
const FIRST_TEXT_MS = { gate: 40_000, extract: 60_000, respond: 90_000, grade: 90_000, synthesize: 90_000 }

// ---------------------------------------------------------------- runs

const pool = IS_ROOT ? new UidPool(UIDS) : null
// Agents may pass through the run root but not list it.
mkdirSync(RUN_ROOT, { recursive: true })
chmodSync(RUN_ROOT, 0o711)
let active = 0

function json(res, status, obj, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers })
  res.end(JSON.stringify(obj))
}
const err = (res, status, message, headers) => json(res, status, { error: { message } }, headers)

function killAll(child, uid) {
  if (child?.pid) {
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      /* gone */
    }
  }
  if (uid !== undefined) spawnSync('pkill', ['-KILL', '-u', String(uid)])
}

/** Fetched context sources, kept for a short time and revalidated by ETag (context.mjs). */
const contextCache = new Map()
/** Whole libraries, one set per index, keyed on the index's own hash (context.mjs). */
const contextLibraries = new Map()

async function runOnce(req, res, body) {
  const adapter = ADAPTERS[body.harness]
  if (!adapter) return err(res, 400, `unknown harness ${JSON.stringify(body.harness)}; known: ${Object.keys(ADAPTERS).join(', ')}`)
  // The user's key (§12.4) arrives as a header with its provider; it stays in this run's
  // memory (the proxy's run state) and is never logged.
  const sentKey = String(req.headers['x-runner-user-key'] || '')
  if (sentKey && !USER_KEYS) return err(res, 403, 'user keys are off on this runner')
  const userKey = sentKey
  const providerId = String(req.headers['x-runner-provider'] || body.provider || '')
  if (body.provider && req.headers['x-runner-provider'] && body.provider !== req.headers['x-runner-provider'])
    return err(res, 400, 'provider in the body and X-Runner-Provider differ')
  const provider = userKey ? (FREE_TIERS[providerId] ?? findProvider(providerId)) : undefined
  if (userKey && (!provider || provider.media)) return err(res, 400, `unknown text provider ${JSON.stringify(providerId)}`)
  // The wire the CLI speaks: on the free route OpenRouter serves every wire; on a user's
  // provider, the first wire both share.
  if (adapter.userKeyOnly && !userKey) return err(res, 400, `${adapter.name} runs only on your own key`)
  if (provider && adapter.providers && !adapter.providers.includes(provider.id))
    return err(res, 400, `${adapter.name} runs only on your own ${adapter.providers.join(' or ')} key`)
  // The wire: the provider's own preference among those the adapter speaks (Anthropic lists
  // messages first, so a CLI that speaks both uses its native API there), or the request's
  // `wire` when both sides serve it. Google's native API is its own wire (gemini-cli).
  const chosen = chooseWire(adapter.wires, provider, typeof body.wire === 'string' ? body.wire : '')
  if (chosen.error) return err(res, 400, `${adapter.name} speaks ${adapter.wires.join(', ')}; ${provider?.name ?? 'OpenRouter'} serves ${provider?.wires.join(', ') || 'no text API'}: ${chosen.error}`)
  const wire = chosen.wire
  const model = String(body.model || adapter.defaultModel || '')
  if (!model) return err(res, 400, 'no model')
  if (!userKey && !isFreeModel(model)) return err(res, 400, `model ${JSON.stringify(model)} is not a :free model; the bloomwinnow key runs free models only`)
  let { system, prompt, images } = composePrompt(body.input)
  if (!prompt.trim()) return err(res, 400, 'input has no user message')
  const limits = runLimits(body, RUN_SECONDS)
  if (limits.tooLate) return err(res, 400, `not enough time before the deadline to start a run (${Math.max(0, limits.seconds)} s usable)`)
  const seconds = limits.seconds
  if (!adapter.system) {
    prompt = withSystem(system, prompt)
    system = ''
  }

  if (active >= SLOTS) return err(res, 429, 'the runner is busy; retry shortly', { 'Retry-After': '5' })
  const uid = pool?.take()
  if (pool && uid === undefined) return err(res, 429, 'the runner is busy; retry shortly', { 'Retry-After': '5' })
  active++

  const runId = newId('run_')
  const token = newId('rk-')
  const dir = join(RUN_ROOT, runId)
  const home = join(dir, 'home')
  const cwd = join(dir, 'work')
  const tmp = join(dir, 'tmp')
  const t0 = Date.now()
  let child
  let finished = false
  let timedOut = false
  let disconnected = false

  const writer = new ResponsesWriter((s) => res.write(s), { id: `resp_${runId.slice(4)}`, model })
  // Set when the user's key is refused (proxy onFatal): the run stops and fails with it.
  let fatal = ''
  const state = {
    model,
    userKey,
    provider,
    onFatal: (m) => {
      if (fatal) return
      fatal = m
      killAll(child, uid)
    },
    // A stable per-run session id (OpenCode asks for x-opencode-session).
    session: runId,
    calls: 0,
    input: 0,
    output: 0,
    onStatus: (t) => writer.status(t),
    // response.model / response.host name what actually answered when a fallback took over.
    onModel: (m, host) => {
      writer.model = m
      writer.host = host
    },
    firstTextMs: Math.min(FIRST_TEXT_MS[limits.step] ?? TIMEOUTS.firstTextMs, seconds * 1000),
    // §13.3: images in the input stand as markers in the prompt; the proxy puts them back.
    images,
  }

  const cleanup = () => {
    runs.delete(token)
    killAll(child, uid)
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch (e) {
      log({ msg: 'cleanup failed', runId, error: e.message })
    }
    pool?.give(uid)
    active--
  }

  try {
    for (const d of [dir, home, cwd, tmp]) {
      mkdirSync(d, { recursive: true, mode: 0o700 })
      if (uid !== undefined) chownSync(d, uid, uid)
    }
    const ctx = {
      home,
      cwd,
      tmp,
      model,
      token,
      system,
      prompt,
      seconds,
      step: limits.step,
      maxTurns: limits.turns,
      openaiBase: `http://127.0.0.1:${PROXY_PORT}/v1`,
      anthropicBase: `http://127.0.0.1:${PROXY_PORT}`,
      geminiBase: `http://127.0.0.1:${PROXY_PORT}`,
      // The wire this run uses and, on a user key, the provider's id (never its key).
      wire,
      provider: provider?.id,
    }
    const spec = adapter.prepare(ctx)
    for (const f of spec.files ?? []) {
      const p = f.path.startsWith('/') ? f.path : join(home, f.path)
      mkdirSync(dirname(p), { recursive: true, mode: 0o700 })
      writeFileSync(p, f.content, { mode: f.mode ?? 0o600 })
      if (uid !== undefined) {
        // chown every directory created between home and the file.
        for (let d = dirname(p); d.startsWith(home) && d !== home; d = dirname(d)) chownSync(d, uid, uid)
        chownSync(p, uid, uid)
      }
      if (f.mode) chmodSync(p, f.mode)
    }
    runs.set(token, state)

    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Runner-Run-Id': runId, 'X-Accel-Buffering': 'no' })
    writer.created()
    writer.status(
      `run ${runId}: ${adapter.name} ${versions[adapter.id] ?? adapter.version} · ${model} · ${limits.step ? `${limits.step} step · ` : ''}limit ${seconds} s${adapter.turnCap ? ` · at most ${limits.turns} turns` : ''}`,
    )
    if (provider) writer.status(`on ${FREE_TIERS[provider.id] ? provider.name : `your ${provider.name} key`} · ${wire} API · ${provider.host}`)
    if (images.length) writer.status(`${images.length} image${images.length === 1 ? '' : 's'} in the input: sent with ${model}'s model calls where the prompt names them`)
    if (!userKey) {
      const alts = planAttempts({ asked: model, fallbacks: fallbackList, sources: SOURCES, hosts: HOST_KEYS, api: wire })
        .slice(1)
        .map(attemptLabel)
      if (alts.length) writer.status(`free fallbacks if ${model} is rate-limited, down or stuck reasoning: ${alts.join(', ')}`)
    }
    log({ msg: 'run start', runId, harness: adapter.id, model, uid, wire, ...(provider ? { provider: provider.id, payer: 'user' } : {}) })

    // §17 SITE_HARNESSES: an approved site's context, placed in the work dir before the CLI starts (and before the snapshot, so those files are not the run's output).
    // A source that cannot be placed is said in a status line and the run goes on without it.
    if (body.workspace !== undefined) await placeContext(body.workspace?.sources, cwd, { cache: contextCache, libraries: contextLibraries, own: ownerFor(uid), status: (t) => writer.status(t) })
    // §13.2: what the workspace held before the agent ran, so only its own files return.
    const before = snapshot(cwd)
    const env = {
      PATH,
      HOME: home,
      TMPDIR: tmp,
      USER: uid !== undefined ? `agent${uid}` : 'agent',
      SHELL: '/bin/bash',
      LANG: 'C.UTF-8',
      TERM: 'dumb',
      NO_COLOR: '1',
      CI: '1',
      ...(spec.env ?? {}),
    }
    child = spawn(spec.cmd, spec.args ?? [], {
      cwd,
      env,
      detached: true,
      stdio: [spec.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      ...(uid !== undefined ? { uid, gid: uid } : {}),
    })
    if (spec.stdin !== undefined) {
      child.stdin.on('error', () => {})
      child.stdin.end(spec.stdin)
    }

    const parser = adapter.parser(ctx)
    const raw = RAW_DIR ? join(RAW_DIR, `${adapter.id}-${runId}`) : ''
    if (raw) mkdirSync(RAW_DIR, { recursive: true })
    let error = ''
    const apply = (events) => {
      for (const e of events ?? []) {
        if (e.type === 'error') error = error || e.text
        else writer.apply(e)
      }
    }
    const lines = new LineSplitter()
    const onLine = (line) => {
      if (raw) appendFileSync(`${raw}.jsonl`, `${line}\n`)
      try {
        apply(parser.line(jsonLine(line), line))
      } catch (e) {
        writer.status(`adapter could not read a line: ${e.message}`)
      }
    }
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (c) => lines.push(c, onLine))
    let stderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (c) => {
      if (raw) appendFileSync(`${raw}.stderr`, c)
      stderr = (stderr + c).slice(-4000)
      if (parser.stderr) apply(parser.stderr(c))
    })

    // At the limit: SIGINT first (most CLIs print what they have and exit), SIGKILL 3 s later.
    const timer = setTimeout(() => {
      timedOut = true
      try {
        process.kill(-child.pid, 'SIGINT')
      } catch {
        /* gone */
      }
      setTimeout(() => killAll(child), 3000).unref()
    }, seconds * 1000)
    res.on('close', () => {
      if (!finished) {
        disconnected = true
        killAll(child, uid)
      }
    })

    const exit = await new Promise((resolve) => {
      child.on('error', (e) => resolve({ code: -1, error: e.message }))
      child.on('close', (code, signal) => resolve({ code, signal }))
    })
    clearTimeout(timer)
    lines.end(onLine)
    apply(parser.end?.({ code: exit.code, stderr }))
    finished = true

    const secs = ((Date.now() - t0) / 1000).toFixed(1)
    const usage = { input: state.input, output: state.output, calls: state.calls }
    const answered = writer.output.some((i) => i.type === 'message')
    writer.status(
      `run finished in ${secs} s · exit ${exit.code ?? exit.signal ?? '?'} · ${state.calls} model call${state.calls === 1 ? '' : 's'} · ${usage.input} in / ${usage.output} out`,
    )
    const tail = stderr.split(token).join('rk-…').trim().split('\n').slice(-6).join('\n').slice(-600)
    // §13.2: files the agent created or changed (read before judging the run: files are an answer too).
    const captured = changedFiles(cwd, before, captureLimits(body), adapter.captureIgnore ?? [])
    const madeFiles = captured.files.some((f) => !f.lost)
    let failure = ''
    if (fatal) failure = fatal
    else if (exit.error) failure = `could not start ${spec.cmd}: ${exit.error}`
    else if (timedOut && (answered || madeFiles)) writer.status(`stopped at the ${limits.step ? `${limits.step} step's ` : ''}deadline (${seconds} s); ${answered ? 'last message kept' : 'the files it made are kept'}`)
    else if (timedOut) failure = `the run hit its ${seconds} s limit${limits.step ? ` (the ${limits.step} step's deadline)` : ''} before any answer`
    else if (error) failure = error
    else if (!answered && !madeFiles) failure = `${adapter.name} finished without an answer (exit ${exit.code ?? exit.signal})${tail ? `: ${tail}` : ''}`
    else if (!answered) writer.status(`${adapter.name} wrote no text answer; the files it made are its answer`)
    log({ msg: 'run end', runId, harness: adapter.id, secs: Number(secs), code: exit.code, calls: state.calls, input: usage.input, output: usage.output, failure: failure.slice(0, 300), disconnected })
    if (disconnected) return
    // §13.2: the captured files, as response.artifact events before the end.
    if (captured.files.length) {
      const sent = captured.files.filter((f) => !f.lost)
      writer.status(
        `${captured.files.length} file${captured.files.length === 1 ? '' : 's'} from the workspace: ${sent.length} sent${captured.files.length > sent.length ? `, ${captured.files.length - sent.length} over the limits` : ''}${captured.unlisted ? `; ${captured.unlisted} more not listed` : ''}`,
      )
      const send = (type, obj) =>
        new Promise((resolve) => {
          if (writer.done || disconnected) return resolve()
          if (res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...obj })}\n\n`)) return resolve()
          res.once('drain', resolve)
          res.once('close', resolve)
        })
      await streamArtifacts(send, captured.files)
      log({ msg: 'artifacts', runId, files: captured.files.length, sent: sent.length, bytes: sent.reduce((n, f) => n + f.size, 0) })
    }
    if (disconnected) return
    if (failure) writer.failed(failure, usage)
    else writer.completed(usage)
    res.end()
  } catch (e) {
    log({ msg: 'run error', runId, error: e.message })
    if (!res.headersSent) err(res, 500, `runner: ${e.message}`)
    else {
      writer.failed(`runner: ${e.message}`)
      res.end()
    }
  } finally {
    finished = true
    cleanup()
  }
}

const server = http.createServer(async (req, res) => {
  const path = (req.url || '').split('?')[0]
  if (req.method === 'GET' && path === '/healthz') return json(res, 200, { ok: true })
  if (!bearerOk(req.headers['authorization'], API_KEY)) return err(res, 401, 'bad or missing runner key')
  if (req.method === 'GET' && path === '/v1/harnesses')
    return json(res, 200, {
      harnesses: Object.values(ADAPTERS).map((a) => ({ id: a.id, name: a.name, cli: a.cli, version: a.version, installed: versions[a.id] ?? null, wires: a.wires, ...(a.providers ? { providers: a.providers } : {}), ...(a.userKeyOnly ? { userKeyOnly: true } : {}) })),
      isolation,
      userKeys: USER_KEYS,
      runSeconds: RUN_SECONDS,
      fallbacks: fallbackList,
      hosts: Object.keys(HOST_KEYS),
      active,
    })
  if (req.method === 'POST' && path === '/v1/responses') {
    let raw = ''
    for await (const c of req) {
      raw += c
      if (raw.length > 16_000_000) return err(res, 413, 'request too large') // text artifacts ride in grading prompts (§13.3)
    }
    let body
    try {
      body = JSON.parse(raw)
    } catch {
      return err(res, 400, 'body is not JSON')
    }
    if (body.stream === false) return err(res, 400, 'the runner only streams; send stream: true')
    return runOnce(req, res, body)
  }
  return err(res, 404, `no ${req.method} ${path}`)
})
server.requestTimeout = 0
server.headersTimeout = 30_000
server.listen(PORT, async () => {
  log({ msg: 'listening', port: PORT, startMs: Math.round(performance.now()), harnesses: Object.keys(ADAPTERS) })
  if (built) return
  Object.assign(versions, await askVersions(Object.values(ADAPTERS), { path: PATH }))
  log({ msg: 'versions', versions })
})
