/**
 * Which version of each CLI is installed (run contract §11.2, "Start-up").
 *
 * Asking a CLI means starting it, and 19 of them one after another held up every cold start. So the
 * image asks once, while it is built (`node versions.mjs versions.json`, the Dockerfile's last step),
 * and server.mjs reads the answers. An image's programs never change after that.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The version in what a CLI printed, or its first 80 characters; null when it failed. */
export const versionIn = (code, out) => (code === 0 ? (out.trim().match(/\d+\.\d+\.\d+[\w.-]*/)?.[0] ?? out.trim().slice(0, 80)) : null)

function ask(cmd, env, timeoutMs) {
  return new Promise((done) => {
    let out = ''
    const child = spawn(cmd[0], cmd.slice(1), { env, stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs, killSignal: 'SIGKILL' })
    for (const s of [child.stdout, child.stderr]) s.setEncoding('utf8').on('data', (c) => (out += c))
    child.on('error', () => done(null))
    child.on('close', (code) => done(versionIn(code, out)))
  })
}

/** Asks every adapter's CLI, `atOnce` at a time: { harness id: version or null }. */
export async function askVersions(adapters, { path = process.env.PATH, atOnce = 2, timeoutMs = 60_000 } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'versions-'))
  const found = {}
  const waiting = [...adapters]
  try {
    await Promise.all(Array.from({ length: atOnce }, async () => {
      for (let a = waiting.shift(); a; a = waiting.shift()) found[a.id] = await ask(a.versionCmd, { PATH: path, HOME: home, TMPDIR: home }, timeoutMs)
    }))
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
  return Object.fromEntries(adapters.map((a) => [a.id, found[a.id]]))
}

/** The answers the image was built with, or null when there is no such file or it is not for these adapters. */
export function builtVersions(file, adapters) {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8'))
    return adapters.every((a) => a.id in v) ? v : null
  } catch {
    return null
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { ADAPTERS } = await import('./adapters/index.mjs')
  const v = await askVersions(Object.values(ADAPTERS))
  writeFileSync(process.argv[2] ?? 'versions.json', `${JSON.stringify(v, null, 1)}\n`)
  console.log(JSON.stringify(v))
  const none = Object.keys(v).filter((id) => !v[id])
  if (none.length) console.error(`versions: no answer from ${none.join(', ')}`)
}
