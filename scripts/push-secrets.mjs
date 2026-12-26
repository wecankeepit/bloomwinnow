#!/usr/bin/env node
import { readFileSync, writeFileSync, unlinkSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'

const only = process.argv[2]
let text
try {
  text = readFileSync(new URL('../.env', import.meta.url), 'utf8')
} catch {
  console.error('no .env at the repo root')
  process.exit(1)
}

const entries = text
  .split('\n')
  .map((l) => l.trim())
  .filter((l) => l && !l.startsWith('#') && l.includes('='))
  .map((l) => {
    const i = l.indexOf('=')
    return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, '')]
  })
  .filter(([k, v]) => v && (!only || k === only))

if (!entries.length) {
  console.error(only ? `${only} is empty or missing in .env` : 'nothing to push')
  process.exit(1)
}

const dir = mkdtempSync(join(tmpdir(), 'bw-secrets-'))
for (const [name, value] of entries) {
  const file = join(dir, name)
  writeFileSync(file, value, { mode: 0o600 })
  const r = spawnSync('firebase', ['functions:secrets:set', name, '--data-file', file, '--force'], { stdio: 'inherit' })
  unlinkSync(file)
  if (r.status !== 0) process.exit(r.status ?? 1)
}
console.log(`pushed ${entries.map(([k]) => k).join(', ')}; run "firebase deploy --only functions:default" to bind the new versions`)
