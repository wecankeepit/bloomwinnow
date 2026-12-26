#!/usr/bin/env node
/**
 * Prints the runner's free fallbacks for deploy.sh as JSON { fallbacks, sources }:
 * - fallbacks: system/catalog's tool-capable OpenRouter :free models with an AA score,
 *   best first, then models the extra hosts serve free with tools (best score first,
 *   unscored after);
 * - sources: catalog model → [{ host, id }] on the extra hosts (RUNNER_HOSTS, default z.ai).
 * Reads Firestore with `gcloud auth print-access-token`; the token is never printed.
 */
import { execFileSync } from 'node:child_process'

const token = execFileSync('gcloud', ['auth', 'print-access-token'], { encoding: 'utf8' }).trim()
const url = 'https://firestore.googleapis.com/v1/projects/your-project-id/databases/(default)/documents/system/catalog'
const doc = await (await fetch(url, { headers: { Authorization: `Bearer ${token}` } })).json()

/** Firestore REST value → plain JS. */
const val = (v) =>
  'stringValue' in v ? v.stringValue
  : 'integerValue' in v ? Number(v.integerValue)
  : 'doubleValue' in v ? v.doubleValue
  : 'booleanValue' in v ? v.booleanValue
  : 'nullValue' in v ? null
  : 'arrayValue' in v ? (v.arrayValue.values ?? []).map(val)
  : 'mapValue' in v ? Object.fromEntries(Object.entries(v.mapValue.fields ?? {}).map(([k, x]) => [k, val(x)]))
  : undefined
const models = val(doc.fields.models) ?? []
const hosts = String(process.env.RUNNER_HOSTS ?? 'z.ai').split(',').map((h) => h.trim()).filter(Boolean)
const openrouter = models
  .filter((m) => m.free && m.tools && m.alive !== false && typeof m.id === 'string' && m.id.endsWith(':free') && typeof m.iq === 'number')
  .sort((a, b) => b.iq - a.iq)
  .map((m) => m.id)
if (!openrouter.length) {
  console.error('no tool-capable free model with an AA score in system/catalog')
  process.exit(1)
}
const sources = {}
const extra = []
for (const m of models) {
  const src = (m.sources ?? []).filter((s) => hosts.includes(s.host) && s.free && s.tools && typeof s.id === 'string').map((s) => ({ host: s.host, id: s.id }))
  if (!src.length) continue
  sources[m.id] = src
  if (!openrouter.includes(m.id)) extra.push(m)
}
extra.sort((a, b) => (b.iq ?? -1) - (a.iq ?? -1))
process.stdout.write(JSON.stringify({ fallbacks: [...openrouter, ...extra.map((m) => m.id)], sources }))
