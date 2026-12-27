#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync, chmodSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import sodium from 'libsodium-wrappers'

const NAME = 'SEAL_PRIVATE_KEY'
const args = process.argv.slice(2)
const opt = (flag, fallback) => {
  const i = args.indexOf(flag)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const envPath = opt('--env', fileURLToPath(new URL('../.env', import.meta.url)))
const publicPath = opt('--public', fileURLToPath(new URL('../functions/src/seal-public.json', import.meta.url)))
const rotate = args.includes('--rotate')
const known = new Set(['--env', '--public', '--rotate'])
for (let i = 0; i < args.length; i++) {
  if (!known.has(args[i])) {
    console.error(`unknown option ${args[i]} (options: --rotate, --env <path>, --public <path>)`)
    process.exit(2)
  }
  if (args[i] === '--env' || args[i] === '--public') i++
}

// .env as it is (its values are never printed; only the one line's presence is checked).
const before = existsSync(envPath) ? readFileSync(envPath, 'utf8') : ''
const lines = before.length ? before.split('\n') : []
const isOurs = (l) => new RegExp(`^\\s*(export\\s+)?${NAME}\\s*=`).test(l)
const had = lines.some(isOurs)
if (had && !rotate) {
  console.error(`${NAME} is already in ${envPath}. To make a new key pair (a new kid), run again with --rotate.`)
  process.exit(1)
}

await sodium.ready
const kp = sodium.crypto_box_keypair()
const b64 = (u8) => Buffer.from(u8).toString('base64')
const d = new Date()
const kid = `seal-${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}-${randomBytes(3).toString('hex')}`
const publicKey = b64(kp.publicKey)

// The one line added or replaced; a trailing newline kept or added.
const line = `${NAME}=${b64(kp.privateKey)}`
const kept = lines.filter((l) => !isOurs(l))
while (kept.length && kept[kept.length - 1] === '') kept.pop()
kept.push(line)
writeFileSync(envPath, `${kept.join('\n')}\n`, { mode: 0o600 })
chmodSync(envPath, 0o600)
sodium.memzero(kp.privateKey)

writeFileSync(publicPath, `${JSON.stringify({ kid, publicKey }, null, 2)}\n`)

console.log(`${had ? 'Replaced' : 'Wrote'} ${NAME} in ${envPath} (not shown).`)
console.log(`Public key: ${publicKey}`)
console.log(`kid:        ${kid}`)
console.log(`Wrote ${publicPath}.`)
console.log('')
console.log('Next:')
console.log(`  1. npm run secrets -- ${NAME}`)
console.log('  2. commit functions/src/seal-public.json (the public half; not a secret)')
console.log('  3. deploy Functions; seal/current is published for the paired account within five minutes')
