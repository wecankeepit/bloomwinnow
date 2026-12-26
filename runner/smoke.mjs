#!/usr/bin/env node
/**
 * Smoke client: one run against a runner, printing the SSE events compactly.
 *
 *   RUNNER_URL=http://127.0.0.1:18080 RUNNER_API_KEY=… node runner/smoke.mjs codex [model] [prompt]
 *
 * For Cloud Run set RUNNER_ID_TOKEN (gcloud auth print-identity-token) too. Keys are read
 * from the environment and never printed.
 */
const [harness = 'codex', model = 'nvidia/nemotron-3-ultra-550b-a55b:free', prompt = 'What is 17 * 23? Check it with a shell command, then answer with just the number.'] = process.argv.slice(2)
const url = (process.env.RUNNER_URL || 'http://127.0.0.1:18080').replace(/\/$/, '')
const headers = { Authorization: `Bearer ${process.env.RUNNER_API_KEY}`, 'Content-Type': 'application/json' }
if (process.env.RUNNER_ID_TOKEN) headers['X-Serverless-Authorization'] = `Bearer ${process.env.RUNNER_ID_TOKEN}`
// A run on a user's own key (§12.4): RUNNER_USER_KEY (never printed) and RUNNER_PROVIDER.
if (process.env.RUNNER_USER_KEY) {
  headers['X-Runner-User-Key'] = process.env.RUNNER_USER_KEY
  headers['X-Runner-Provider'] = process.env.RUNNER_PROVIDER || 'openrouter'
}
// RUNNER_STEP=grade RUNNER_DEADLINE_S=60 exercise the step caps and deadline (§11.2).
const step = process.env.RUNNER_STEP ? { step: process.env.RUNNER_STEP } : {}
// RUNNER_WIRE=messages asks for a wire both the CLI and the provider serve.
if (process.env.RUNNER_WIRE) step.wire = process.env.RUNNER_WIRE
const deadline = process.env.RUNNER_DEADLINE_S ? { deadline_ms: Date.now() + Number(process.env.RUNNER_DEADLINE_S) * 1000 } : {}
const body = { harness, model, provider: process.env.RUNNER_USER_KEY ? process.env.RUNNER_PROVIDER || 'openrouter' : 'openrouter', stream: true, ...step, ...deadline, input: [{ role: 'system', content: 'You are a careful assistant. Keep answers short.' }, { role: 'user', content: prompt }] }
const t0 = Date.now()
const res = await fetch(`${url}/v1/responses`, { method: 'POST', headers, body: JSON.stringify(body) })
console.log(`HTTP ${res.status} run=${res.headers.get('x-runner-run-id')}`)
if (!res.ok) {
  console.log(await res.text())
  process.exit(1)
}
const short = (s, n = 160) => (s.length > n ? `${s.slice(0, n)}…` : s).replace(/\n/g, '⏎')
let buf = ''
let ok = false
// §13.2: response.artifact chunks, reassembled and saved under RUNNER_ARTIFACTS_DIR (default /tmp/bwraw/artifacts).
const files = new Map()
const outDir = process.env.RUNNER_ARTIFACTS_DIR || '/tmp/bwraw/artifacts'
for await (const chunk of res.body) {
  buf += new TextDecoder().decode(chunk)
  let i
  while ((i = buf.indexOf('\n\n')) !== -1) {
    const block = buf.slice(0, i)
    buf = buf.slice(i + 2)
    const ev = /^event: (.*)$/m.exec(block)?.[1]
    const data = JSON.parse(/^data: (.*)$/m.exec(block)?.[1] ?? '{}')
    const s = ((Date.now() - t0) / 1000).toFixed(1).padStart(6)
    if (ev === 'response.output_item.done') {
      const it = data.item
      const text = it.type === 'message' ? it.content.map((c) => c.text).join('') : it.type === 'reasoning' ? it.summary.map((x) => x.text).join('') : it.type === 'function_call' ? `${it.name} ${it.arguments}` : it.output
      console.log(`${s} ${it.type.padEnd(20)} ${short(String(text))}`)
    } else if (ev === 'response.artifact') {
      if (data.lost) console.log(`${s} artifact             ${data.name} (${data.bytes} bytes) NOT SENT: ${data.lost}`)
      else {
        const f = files.get(data.index) ?? []
        f.push(Buffer.from(data.data ?? '', 'base64'))
        files.set(data.index, f)
        if (data.last) {
          const b = Buffer.concat(f)
          const { mkdirSync, writeFileSync } = await import('node:fs')
          const { createHash } = await import('node:crypto')
          const safe = data.name.replace(/[^\w.-]+/g, '_')
          mkdirSync(outDir, { recursive: true })
          writeFileSync(`${outDir}/${safe}`, b)
          console.log(`${s} artifact             ${data.name} ${b.length} bytes sha256 ${createHash('sha256').update(b).digest('hex').slice(0, 12)}… → ${outDir}/${safe}`)
        }
      }
    } else if (ev === 'runner.status') console.log(`${s} status               ${short(data.text, 300)}`)
    else if (ev === 'response.completed') {
      ok = true
      console.log(`${s} COMPLETED usage=${JSON.stringify(data.response.usage)}`)
    } else if (ev === 'response.failed') console.log(`${s} FAILED ${data.response.error.message}`)
  }
}
process.exit(ok ? 0 : 2)
