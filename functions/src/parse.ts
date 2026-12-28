/**
 * Deterministic judgment extraction from a grader's reply, ported from collabograde's
 * parseJudgmentEntries (src/orchestrator/grading.ts): string-aware balanced scanning, the
 * LAST judgment-looking array wins, truncation salvage of the objects that did close, and
 * a fallback for invalid JSON escapes. Adapted to TEMPLATE_BASELINE_v2's fields:
 * {response, favorable_rationale, unfavorable_rationale, judgment}.
 */
import { JUDGMENT_SENTENCES } from './instructions.js'
import type { GateKind, Grade } from './run-types.js'

export interface Judgment {
  grade: Grade
  favorable: string
  unfavorable: string
}

interface Entry {
  response?: number | string
  candidate?: number | string
  favorable_rationale?: string
  unfavorable_rationale?: string
  judgment?: string
}

/** End index of the balanced array/object starting at `start`, or -1. Skips brackets in strings. */
export function scanBalanced(text: string, start: number): number {
  const open = text[start]
  const close = open === '[' ? ']' : '}'
  let depth = 0
  let inStr = false
  let esc = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (inStr) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inStr = false
    } else if (ch === '"') inStr = true
    else if (ch === open) depth++
    else if (ch === close) {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

/**
 * LaTeX in rationales: \pi is an invalid JSON escape (parse fails) and \frac, \beta are
 * VALID ones (form feed, backspace) that silently corrupt the text. `latex` keeps \f and \b
 * literal when a letter follows (no grader means a form feed); `strict` also escapes every
 * backslash JSON does not allow, for a second attempt.
 */
const latex = (s: string) => s.replace(/(?<!\\)((?:\\\\)*)\\([fb])(?=[a-zA-Z])/g, '$1\\\\$2')
const strict = (s: string) => latex(s).replace(/(?<!\\)((?:\\\\)*)\\(?!["\\/bfnrt]|u[0-9a-fA-F]{4})/g, '$1\\\\')

/** The entries of the last judgment-looking JSON array in `text`, or null. */
export function parseEntries(text: string): Entry[] | null {
  const arrays: string[] = []
  let from = 0
  while (from < text.length) {
    const start = text.indexOf('[', from)
    if (start === -1) break
    const end = scanBalanced(text, start)
    if (end !== -1) {
      const cand = text.slice(start, end + 1)
      if (cand.includes('judgment')) arrays.push(cand)
      from = end + 1
    } else from = start + 1
  }

  // Truncation salvage: a capped reply leaves the last array unclosed, but the objects
  // that did close are recoverable.
  if (arrays.length === 0) {
    const start = text.lastIndexOf('[')
    if (start === -1) return null
    const objs: string[] = []
    let i = start
    while (i < text.length) {
      const o = text.indexOf('{', i)
      if (o === -1) break
      const e = scanBalanced(text, o)
      if (e === -1) break
      objs.push(text.slice(o, e + 1))
      i = e + 1
    }
    if (objs.length === 0) return null
    arrays.push(`[${objs.join(',')}]`)
  }

  const json = arrays[arrays.length - 1]!
  for (const attempt of [latex(json), strict(json)]) {
    try {
      const parsed = JSON.parse(attempt) as unknown
      if (Array.isArray(parsed)) return parsed as Entry[]
    } catch {
      /* next */
    }
  }

  // Last resort: recover (response, judgment) pairs directly; the sentences are plain English.
  const out: Entry[] = []
  const re = /"(?:response|candidate)"\s*:\s*"?(\d+)"?[\s\S]*?"judgment"\s*:\s*"((?:[^"\\]|\\.)*)"/g
  let m: RegExpExecArray | null
  while ((m = re.exec(json)) !== null) out.push({ response: Number(m[1]), judgment: m[2] })
  return out.length ? out : null
}

const MARKERS: Array<[Grade, string]> = [
  ['A', 'unambiguously better than the top human'],
  ['B', 'equivalent to what the top human'],
  ['C', 'equivalent to what the median human'],
  ['D', 'equivalent to what the bottom human'],
  ['F', 'unambiguously worse than the bottom human'],
]

/** A verbatim judgment sentence → grade: exact match, then the distinguishing substring. */
export function judgmentToGrade(judgment: string): Grade | null {
  const s = judgment.trim()
  for (const [g, sentence] of Object.entries(JUDGMENT_SENTENCES)) if (s === sentence) return g as Grade
  const lower = s.toLowerCase()
  for (const [g, marker] of MARKERS) if (lower.includes(marker)) return g
  return null
}

/** Every label the reply graded, label → judgment. Labels it missed are absent. */
export function parsePartial(text: string, labels: string[]): Record<string, Judgment> {
  const out: Record<string, Judgment> = {}
  const entries = parseEntries(text)
  if (!entries) return out
  for (const e of entries) {
    if (!e || typeof e !== 'object') continue
    const label = String(e.response ?? e.candidate ?? '').trim()
    if (!labels.includes(label) || out[label] || typeof e.judgment !== 'string') continue
    const grade = judgmentToGrade(e.judgment)
    if (!grade) continue
    out[label] = {
      grade,
      favorable: typeof e.favorable_rationale === 'string' ? e.favorable_rationale : '',
      unfavorable: typeof e.unfavorable_rationale === 'string' ? e.unfavorable_rationale : '',
    }
  }
  return out
}

/** All labels graded, or null so the caller runs the secretary extraction call. */
export function parseJudgments(text: string, labels: string[]): Record<string, Judgment> | null {
  const got = parsePartial(text, labels)
  return labels.every((l) => got[l]) ? got : null
}

export interface GateParse {
  kind: Exclude<GateKind, 'empty'>
  reason: string
  reply?: string
}

/**
 * The secretary's gate verdict: the last balanced JSON object with a "kind", tolerant of
 * code fences and prose around it. An unknown kind is an answer (the gate fails open).
 * null when there is no such object at all.
 */
export function parseGate(text: string): GateParse | null {
  let obj: Record<string, unknown> | null = null
  for (let i = text.lastIndexOf('{'); i !== -1; i = i > 0 ? text.lastIndexOf('{', i - 1) : -1) {
    const end = scanBalanced(text, i)
    if (end === -1) continue
    const raw = text.slice(i, end + 1)
    if (!raw.includes('"kind"')) continue
    for (const attempt of [latex(raw), strict(raw)]) {
      try {
        const v = JSON.parse(attempt) as unknown
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          obj = v as Record<string, unknown>
          break
        }
      } catch {
        /* next */
      }
    }
    if (obj) break
  }
  if (!obj) {
    // Unbalanced or broken JSON: read the kind directly if it is there.
    const m = /"kind"\s*:\s*"([a-z]+)"/i.exec(text)
    if (!m) return null
    obj = { kind: m[1] }
  }
  const k = String(obj.kind ?? '').trim().toLowerCase()
  const kind: GateParse['kind'] = k === 'question' || k === 'refusal' ? k : 'answer'
  const out: GateParse = { kind, reason: typeof obj.reason === 'string' ? obj.reason.trim() : '' }
  if (kind === 'question' && typeof obj.reply === 'string' && obj.reply.trim()) out.reply = obj.reply.trim()
  return out
}
