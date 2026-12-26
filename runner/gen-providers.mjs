#!/usr/bin/env node
/** Copies the compiled provider registry (functions/lib/providers.js) into runner/providers.mjs. */
import { readFileSync, writeFileSync } from 'node:fs'
export const HEADER = '// Generated from functions/src/providers.ts by `npm run runner:providers`; do not edit (runner tests check it is current).\n'
const src = readFileSync(new URL('../functions/lib/providers.js', import.meta.url), 'utf8')
if (/^import /m.test(src)) throw new Error('functions/lib/providers.js must stay import-free')
writeFileSync(new URL('./providers.mjs', import.meta.url), HEADER + src)
