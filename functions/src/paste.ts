import { SECRETS, type SecretKind } from './secrets.js'

/** Subscription flags (users/{uid}.subscriptions): plans the account holds, no secrets. */
export type SubscriptionKind = 'google' | 'openai' | 'anthropic' | 'nous' | 'opencode'
export const SUBSCRIPTION_KINDS: SubscriptionKind[] = ['google', 'openai', 'anthropic', 'nous', 'opencode']
const SUBSCRIPTION_ALIASES: Record<string, SubscriptionKind> = {
  gemini: 'google',
  google: 'google',
  'google one': 'google',
  chatgpt: 'openai',
  openai: 'openai',
  claude: 'anthropic',
  anthropic: 'anthropic',
  nous: 'nous',
  'nous portal': 'nous',
  opencode: 'opencode',
  'opencode go': 'opencode',
  'opencode zen': 'opencode',
}

/** Paste labels beyond each kind's id, vendor name and registry aliases. */
const PASTE_ALIASES: Partial<Record<SecretKind, string[]>> = {
  google: ['gemini', 'google ai studio', 'ai studio'],
  openai: ['chatgpt', 'gpt'],
  anthropic: ['claude'],
  moonshot: ['moonshot kimi', 'kimi'],
  fal: ['fai', 'fal ai'],
  zai: ['z ai', 'zhipu'],
  xai: ['x ai', 'grok'],
}

/** Key prefixes that name their vendor when the label does not. Longest first. */
export const KEY_PREFIXES: [string, SecretKind][] = [
  ['sk-or-v1-', 'openrouter'],
  ['sk-ant-', 'anthropic'],
  ['sk-proj-', 'openai'],
  ['AIza', 'google'],
  ['xai-', 'xai'],
  ['pplx-', 'perplexity'],
  ['fw_', 'fireworks'],
]

export interface PastedKey {
  /** 1-based line of the key. */
  line: number
  /** The label as written (vendor and any sub-label), for the report. */
  written: string
  kind?: SecretKind
  /** The label to store with the key: the sub-label, else empty. */
  label: string
  value: string
}

export interface PasteResult {
  keys: PastedKey[]
  subscriptions: Partial<Record<SubscriptionKind, true>>
  /** Lines or items that were neither a key, a subscription nor a header. */
  unrecognized: { line: number; text: string }[]
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9.]+/g, ' ')
    .replace(/\./g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

/** Every alias, normalized, longest first, so "moonshot kimi" wins over "moonshot". */
const ALIASES: [string, SecretKind][] = (() => {
  const out: [string, SecretKind][] = []
  for (const s of SECRETS) {
    for (const a of [s.kind, s.vendor, ...s.aliases, ...(PASTE_ALIASES[s.kind] ?? [])]) {
      const n = norm(a)
      if (n && !out.some(([x]) => x === n)) out.push([n, s.kind])
    }
  }
  return out.sort((a, b) => b[0].length - a[0].length)
})()

/** The vendor a label names, and what is left of it (the sub-label). */
export function vendorOf(written: string): { kind?: SecretKind; rest: string } {
  const n = norm(written)
  for (const [alias, kind] of ALIASES) {
    if (n === alias || n.startsWith(`${alias} `)) {
      // The sub-label keeps its original spelling: drop as many words as the alias has.
      const words = written.trim().split(/\s+/)
      const drop = alias.split(' ').length
      // "(= fal.ai)"-style notes explain the label; they are not a sub-label.
      const rest = words.slice(drop).join(' ').replace(/\(\s*=[^)]*\)/g, '').trim()
      return { kind, rest }
    }
  }
  return { rest: written.trim() }
}

export const kindByPrefix = (value: string): SecretKind | undefined => KEY_PREFIXES.find(([p]) => value.startsWith(p))?.[1]

/**
 * A token that looks like a key: no spaces, 20+ characters, mostly key characters, with a
 * digit or a separator, and not a price, URL or e-mail.
 */
export function isKeyToken(t: string): boolean {
  if (t.length < 20 || /[$@]/.test(t) || /^https?:/i.test(t)) return false
  if (!/^[A-Za-z0-9._\-:+/=]+$/.test(t)) return false
  return /[0-9]/.test(t) || /[-_]/.test(t)
}

const HEADER = /^(subscriptions?|api keys?|keys|search|search keys?)\s*:?$/i

export function parsePaste(text: string): PasteResult {
  const out: PasteResult = { keys: [], subscriptions: {}, unrecognized: [] }
  let section: 'subscriptions' | 'keys' = 'keys'
  // A label alone on its line, waiting for the key on the next line.
  let pending: { written: string; kind?: SecretKind; label: string; line: number } | undefined
  const lines = text.split(/\r?\n/)
  lines.forEach((raw, i) => {
    const line = i + 1
    const s = raw.trim()
    if (!s) return
    if (HEADER.test(s)) {
      section = /^subscription/i.test(s) ? 'subscriptions' : 'keys'
      pending = undefined
      return
    }
    for (const item of s.split(/\s+\/\s+/)) {
      const it = item.trim()
      if (!it) continue
      if (section === 'subscriptions') {
        const name = norm(it.replace(/\$\s*\d[\d.,]*(\s*\/\s*mo(nth)?)?/gi, ''))
        const kind = SUBSCRIPTION_ALIASES[name] ?? SUBSCRIPTION_ALIASES[name.split(' ')[0] ?? '']
        if (kind) out.subscriptions[kind] = true
        else out.unrecognized.push({ line, text: it.slice(0, 80) })
        continue
      }
      // Walk the item: words gather into a label until a key token closes it.
      const tokens = it.split(/\s+/)
      let words: string[] = []
      let vendor: SecretKind | undefined
      let sawKey = false
      for (const t of tokens) {
        if (!isKeyToken(t)) {
          words.push(t)
          continue
        }
        sawKey = true
        let written = words.join(' ')
        let kind: SecretKind | undefined
        let label = ''
        if (!written && pending) {
          // "Label" on one line, the key on the next.
          ;({ written, kind, label } = pending)
          pending = undefined
        } else {
          const v = vendorOf(written)
          if (v.kind) {
            kind = v.kind
            vendor = v.kind
            label = v.rest
          } else if (vendor && written) {
            // A later key in the same item: a sub-label under the item's vendor ("Tier1 prepay (y)").
            kind = vendor
            label = written
          } else label = written
        }
        kind ??= kindByPrefix(t)
        out.keys.push({ line, written: written || '(no label)', ...(kind ? { kind } : {}), label, value: t })
        words = []
      }
      const tail = words.join(' ').trim()
      if (!sawKey && tail) {
        // No key in this item: a label waiting for the next line, or not ours.
        const v = vendorOf(tail)
        if (v.kind && tokens.length <= 8) pending = { written: tail, kind: v.kind, label: v.rest, line }
        else out.unrecognized.push({ line, text: tail.slice(0, 80) })
      } else if (tail && !/^[\s()\-–—:]*$/.test(tail)) out.unrecognized.push({ line, text: tail.slice(0, 80) })
    }
  })
  if (pending) out.unrecognized.push({ line: pending.line, text: `${pending.written} (no key followed)` })
  return out
}
