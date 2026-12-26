#!/usr/bin/env node
/**
 * Harness registry tooling for the weekly job (docs/harness-registry.md §4).
 *
 *   npm run harnesses:seed                     JSON the research step starts from, on stdout
 *   npm run harnesses:verify [-- options]      §3 checks; updates data/harnesses.json
 *       --seen <file>   JSON array of the ids research found this run (others count as not found)
 *       --no-unit       skip the functions unit tests (connectors then count as untested: not live)
 *       --dry           print the summary, write nothing
 *       --file <path>   verify another registry file (for trying the checks; publish always uses data/)
 *   npm run harnesses:merge -- research/*.json [--seed seed.json] [--seen-out file] [--dry]
 *                   research subagents' JSON arrays → data/harnesses.json; writes the ids found
 *                   to --seen-out (default .harnesses-seen.json) for `verify --seen`
 *   npm run harnesses:publish [-- --dry]       validate, then write data/harnesses.json to system/harnesses
 *
 * The logic lives in functions/src/harnesses.ts (built to functions/lib first by the npm
 * scripts). Keys come from the root .env and gcloud; none is ever printed. Progress goes
 * to stderr, so `seed` stdout is clean JSON.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  agentModels,
  appRankings,
  fromFields,
  summarize,
  toFields,
  topDevelopers,
  validateRegistry,
  verifyRegistry,
} from '../functions/lib/harnesses.js'
import { mergeResearch, parseResearch } from '../functions/lib/harness-merge.js'

const PROJECT = 'your-project-id'
const FIRESTORE = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`
const REGISTRY = fileURLToPath(new URL('../data/harnesses.json', import.meta.url))
const FUNCTIONS = fileURLToPath(new URL('../functions', import.meta.url))
const OPENROUTER_CHAT = 'https://openrouter.ai/api/v1/chat/completions'
const log = (...a) => console.error(...a)

function env() {
  const out = { ...process.env }
  try {
    for (const l of readFileSync(new URL('../.env', import.meta.url), 'utf8').split('\n')) {
      const t = l.trim()
      if (!t || t.startsWith('#') || !t.includes('=')) continue
      const i = t.indexOf('=')
      const k = t.slice(0, i).trim()
      const v = t.slice(i + 1).trim().replace(/^["']|["']$/g, '')
      if (v && !out[k]) out[k] = v
    }
  } catch {
    /* no .env: only process.env */
  }
  return out
}

/** stdout of a command, trimmed; never echoed (it may be a token). */
function capture(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  if (r.status !== 0) throw new Error(`${cmd} ${args.slice(0, 3).join(' ')} failed: ${(r.stderr || '').trim().split('\n').at(-1)}`)
  return r.stdout.trim()
}

let accessToken
const token = () => (accessToken ??= capture('gcloud', ['auth', 'print-access-token']))

async function readDoc(path) {
  const res = await fetch(`${FIRESTORE}/${path}`, { headers: { Authorization: `Bearer ${token()}` } })
  if (!res.ok) throw new Error(`read ${path}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`)
  return fromFields((await res.json()).fields ?? {})
}

async function writeDoc(path, data) {
  const res = await fetch(`${FIRESTORE}/${path}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: toFields(data) }),
  })
  if (!res.ok) throw new Error(`write ${path}: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`)
}

const readRegistry = (file = REGISTRY) => JSON.parse(readFileSync(file, 'utf8'))
const catalogModels = async () => (await readDoc('system/catalog')).models ?? []

async function connectorIds() {
  const { registryConnectors } = await import('../functions/lib/run.js')
  return registryConnectors()
}

function report(v, what) {
  for (const w of v.warnings) log(`warning: ${w}`)
  if (!v.errors.length) return
  log(`${what} is invalid:`)
  for (const e of v.errors) log(`  ${e}`)
  process.exit(1)
}

// ---------------------------------------------------------------- seed

async function seed() {
  const e = env()
  if (!e.OPENROUTER_KEY) throw new Error('OPENROUTER_KEY is not in .env')
  const models = await catalogModels()
  log(`catalog: ${models.length} models`)
  const apps = await appRankings(fetch, e.OPENROUTER_KEY, 20)
  log(`app rankings: ${apps.lists.map((l) => `${l.subcategory}/${l.sort} ${l.apps.length}`).join(', ')}`)
  const out = {
    generatedAt: new Date().toISOString(),
    labs: topDevelopers(models, 10),
    apps,
    agentModels: agentModels(models),
    registry: readRegistry().harnesses,
  }
  process.stdout.write(JSON.stringify(out, null, 2) + '\n')
}

// ---------------------------------------------------------------- verify

/** Free OpenRouter models to live-test on: entry models first, then the best scored. */
function freeModels(models) {
  return models
    .filter((m) => m.free && m.id.endsWith(':free') && m.alive !== false && !m.router && !m.out)
    .sort((a, b) => (b.entry ? 1 : 0) - (a.entry ? 1 : 0) || (b.iq ?? -1) - (a.iq ?? -1))
    .slice(0, 3)
    .map((m) => m.id)
}

const PING = [{ role: 'user', content: 'Reply with the single word: ok' }]

/** Agent harnesses need tool calls: free models with the catalog's tools flag first. */
function toolModels(models) {
  const tools = new Set(models.filter((m) => m.tools).map((m) => m.id))
  const all = freeModels(models.map((m) => ({ ...m, entry: m.entry || tools.has(m.id) })))
  return [...all.filter((id) => tools.has(id)), ...all.filter((id) => !tools.has(id))]
}

function liveTests(e, models) {
  const tryModels = async (call, candidates = freeModels(models)) => {
    const notes = []
    for (const model of candidates) {
      const r = await call(model)
      if (r.ok && r.text.trim()) return { ok: true, note: `${model} answered` }
      notes.push(`${model}: ${r.error ?? 'empty output'}`)
    }
    return { ok: false, note: notes.join('; ') || 'no free model in the catalog' }
  }
  // The @free cascade's live test: one call on its first host (OpenRouter) with the system key.
  const free = async () => {
    if (!e.OPENROUTER_KEY) return { ok: false, note: 'OPENROUTER_KEY is not in .env' }
    const { streamOpenAI } = await import('../functions/lib/oaistream.js')
    return tryModels((model) =>
      streamOpenAI({
        url: OPENROUTER_CHAT,
        headers: { Authorization: `Bearer ${e.OPENROUTER_KEY}` },
        body: { model, messages: PING, stream: true, max_tokens: 200 },
        signal: AbortSignal.timeout(90_000),
        retries: 0,
        firstByteMs: 45_000,
        idleMs: 30_000,
      }),
    )
  }
  const hermes = async () => {
    let key = e.HERMES_API_KEY
    try {
      key ??= capture('gcloud', ['secrets', 'versions', 'access', 'latest', '--secret=HERMES_API_KEY', `--project=${PROJECT}`])
    } catch (err) {
      return { ok: false, note: `HERMES_API_KEY: ${err.message}` }
    }
    let id
    try {
      id = capture('gcloud', ['auth', 'print-identity-token'])
    } catch (err) {
      return { ok: false, note: `Cloud Run ID token: ${err.message}` }
    }
    const { streamResponses, setTokenSourceForTest } = await import('../functions/lib/hermes.js')
    setTokenSourceForTest(async () => id)
    return tryModels((model) => streamResponses({ key, model, messages: PING, params: {}, signal: AbortSignal.timeout(180_000) }))
  }
  // A runner root (§11.3): one free run of that harness on the runner service.
  let runnerAuth
  const runner = async (harness) => {
    if (!runnerAuth) {
      runnerAuth = {}
      try {
        runnerAuth.key = e.RUNNER_API_KEY ?? capture('gcloud', ['secrets', 'versions', 'access', 'latest', '--secret=RUNNER_API_KEY', `--project=${PROJECT}`])
        runnerAuth.id = capture('gcloud', ['auth', 'print-identity-token'])
      } catch (err) {
        runnerAuth.error = err.message
      }
    }
    if (runnerAuth.error) return { ok: false, note: `runner auth: ${runnerAuth.error}` }
    const { streamResponses, setTokenSourceForTest, runnerTarget } = await import('../functions/lib/hermes.js')
    setTokenSourceForTest(async () => runnerAuth.id)
    return tryModels(
      (model) => streamResponses({ key: runnerAuth.key, target: runnerTarget(harness), model, messages: PING, params: {}, signal: AbortSignal.timeout(240_000) }),
      toolModels(models),
    )
  }
  return async (connector) => {
    if (['free', 'chat@free', 'openrouter@free'].includes(connector)) return free()
    if (connector === 'hermes@bloomwinnow') return hermes()
    const m = /^(.+)@bloomwinnow$/.exec(connector)
    const { RUNNER_HARNESSES } = await import('../functions/lib/run.js')
    if (m && RUNNER_HARNESSES.includes(m[1])) return runner(m[1])
    // Agent-api roots (functions/src/agentapi.ts): antigravity@free runs once on the system key.
    const agent = await (await import('../functions/lib/agentapi.js')).verifyAgentConnector(connector, e)
    if (agent) return agent
    return { ok: false, note: `no live test for ${connector}` }
  }
}

/**
 * Paid connectors: agent-api roots answer their keyless probe; key-only runner roots
 * (claude-code, gemini-cli, hermes-agent) are listed by the runner image and their provider
 * endpoint answers a keyless probe (functions/src/runner-probe.ts); others have none.
 */
function probes(e) {
  let auth
  return async (connector) => {
    const m = /^(.+)@bloomwinnow$/.exec(connector)
    const { RUNNER_KEY_ONLY } = await import('../functions/lib/runner-wires.js')
    if (m && RUNNER_KEY_ONLY[m[1]]) {
      if (!auth) {
        auth = {}
        try {
          auth.key = e.RUNNER_API_KEY ?? capture('gcloud', ['secrets', 'versions', 'access', 'latest', '--secret=RUNNER_API_KEY', `--project=${PROJECT}`])
          auth.id = capture('gcloud', ['auth', 'print-identity-token'])
        } catch (err) {
          auth.error = err.message
        }
      }
      if (auth.error) return { ok: false, note: `runner auth: ${auth.error}` }
      const { probeKeyOnlyRunner } = await import('../functions/lib/runner-probe.js')
      const { RUNNER_URL } = await import('../functions/lib/hermes.js')
      return probeKeyOnlyRunner(m[1], RUNNER_KEY_ONLY[m[1]], { fetch, runnerUrl: RUNNER_URL, runnerKey: auth.key, idToken: auth.id })
    }
    return (await import('../functions/lib/agentapi.js')).verifyAgentConnector(connector, e)
  }
}

function unitTests() {
  log('running functions unit tests…')
  const r = spawnSync('npm', ['test'], { cwd: FUNCTIONS, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 })
  const out = `${r.stdout}${r.stderr}`
  log(out.split('\n').filter((l) => /^# (tests|pass|fail)/.test(l)).join(', ') || 'no test summary')
  if (r.status !== 0) log(out.split('\n').filter((l) => /^not ok|error TS/.test(l)).join('\n'))
  return Promise.resolve(r.status === 0)
}

async function verify(args) {
  const dry = args.includes('--dry')
  const noUnit = args.includes('--no-unit')
  const seenAt = args.indexOf('--seen')
  const seen = seenAt >= 0 ? new Set(JSON.parse(readFileSync(args[seenAt + 1], 'utf8'))) : undefined
  const fileAt = args.indexOf('--file')
  const file = fileAt >= 0 ? args[fileAt + 1] : REGISTRY

  const connectors = await connectorIds()
  const reg = readRegistry(file)
  report(validateRegistry(reg, connectors.map((c) => c.id)), file)

  const models = await catalogModels()
  const { registry, reports } = await verifyRegistry(reg, {
    fetch,
    now: new Date(),
    catalogIds: new Set(models.map((m) => m.id)),
    connectors,
    unitTests: noUnit ? async () => false : unitTests,
    liveTest: liveTests(env(), models),
    probe: probes(env()),
    seen,
  })
  report(validateRegistry(registry, connectors.map((c) => c.id)), 'the verified registry')
  console.log(summarize(reports))
  if (dry) return log('--dry: nothing written')
  writeFileSync(file, JSON.stringify(registry, null, 2) + '\n')
  log(`wrote ${file}`)
}

// ---------------------------------------------------------------- merge

/** Splits "--flag value" options from the positional file list. */
function options(args, flags, valued) {
  const files = []
  const opts = {}
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (valued.includes(a)) opts[a] = args[++i]
    else if (flags.includes(a)) opts[a] = true
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`)
    else files.push(a)
  }
  return { files, opts }
}

async function merge(args) {
  const { files, opts } = options(args, ['--dry'], ['--seed', '--seen-out'])
  if (!files.length) throw new Error('usage: npm run harnesses:merge -- research/*.json [--seed seed.json] [--seen-out file] [--dry]')
  const items = []
  for (const f of files) {
    try {
      const got = parseResearch(readFileSync(f, 'utf8'))
      log(`${f}: ${got.length} items`)
      items.push(...got)
    } catch (e) {
      throw new Error(`${f}: ${e.message}`)
    }
  }
  const models = await catalogModels()
  const seed = opts['--seed'] ? JSON.parse(readFileSync(opts['--seed'], 'utf8')) : undefined
  const labs = (seed?.labs ?? topDevelopers(models, 10)).map((l) => l.vendor)
  const connectors = await connectorIds()
  const { registry, seen, added, updated, warnings } = mergeResearch(readRegistry(), items, {
    today: new Date().toISOString().slice(0, 10),
    labs,
    apps: seed?.apps?.apps,
    vendors: new Set(models.map((m) => m.vendor)),
    catalogIds: new Set(models.map((m) => m.id)),
  })
  for (const w of warnings) log(`note: ${w}`)
  report(validateRegistry(registry, connectors.map((c) => c.id)), 'the merged registry')
  console.log(`added ${added.length}: ${added.join(', ') || '-'}`)
  console.log(`updated ${updated.length}:`)
  for (const u of updated) console.log(`  ${u.id}: ${u.fields.join(', ')}`)
  console.log(`${registry.harnesses.length} entries; ${seen.length} found by this research`)
  if (opts['--dry']) return log('--dry: nothing written')
  const seenOut = opts['--seen-out'] ?? fileURLToPath(new URL('../.harnesses-seen.json', import.meta.url))
  writeFileSync(REGISTRY, JSON.stringify({ ...registry, updatedAt: new Date().toISOString() }, null, 2) + '\n')
  writeFileSync(seenOut, JSON.stringify(seen, null, 2) + '\n')
  log(`wrote ${REGISTRY} and ${seenOut}; next: npm run harnesses:verify -- --seen ${seenOut}`)
}

// ---------------------------------------------------------------- publish

async function publish(args) {
  const connectors = await connectorIds()
  const reg = readRegistry()
  report(validateRegistry(reg, connectors.map((c) => c.id)), 'data/harnesses.json')
  const bytes = JSON.stringify({ fields: toFields(reg) }).length
  if (args.includes('--dry')) return log(`--dry: valid; would write ${reg.harnesses.length} harnesses (${bytes} bytes) to system/harnesses`)
  await writeDoc('system/harnesses', reg)
  log(`published ${reg.harnesses.length} harnesses to system/harnesses`)
}

const [cmd, ...rest] = process.argv.slice(2)
const run = { seed, verify: () => verify(rest), merge: () => merge(rest), publish: () => publish(rest) }[cmd]
if (!run) {
  log('usage: node scripts/harnesses.mjs seed | verify [--seen file] [--no-unit] [--dry] [--file path] | merge files… [--seed f] [--seen-out f] [--dry] | publish [--dry]')
  process.exit(2)
}
run()
  // Imported functions modules can hold handles open; leave once stdout has drained.
  .then(() => process.stdout.write('', () => process.exit(0)))
  .catch((e) => {
    log(e.message ?? e)
    process.exit(1)
  })
