/**
 * Parser for the Claude-Code-style `stream-json` output several CLIs share (qwen-code and
 * others): one JSON object per line, `assistant` messages with text / thinking / tool_use
 * blocks, `user` messages carrying tool_result blocks, and a final `result`.
 */
import { clip } from '../clip.mjs'

const resultText = (c) =>
  typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (typeof p === 'string' ? p : p?.text ?? (p?.type === 'image' ? '[image]' : ''))).join('') : JSON.stringify(c ?? '')

export function streamJsonParser({ name = 'cli' } = {}) {
  let answered = false
  return {
    line(o) {
      if (!o || typeof o !== 'object') return []
      const out = []
      switch (o.type) {
        case 'assistant': {
          for (const b of o.message?.content ?? []) {
            if (b.type === 'text' && b.text?.trim()) {
              answered = true
              out.push({ type: 'message', text: b.text })
            } else if (b.type === 'thinking' && (b.thinking || b.text)) out.push({ type: 'reasoning', text: b.thinking || b.text })
            else if (b.type === 'tool_use') out.push({ type: 'call', name: b.name, id: b.id, args: JSON.stringify(b.input ?? {}) })
          }
          return out
        }
        case 'user': {
          for (const b of Array.isArray(o.message?.content) ? o.message.content : [])
            if (b.type === 'tool_result') out.push({ type: 'output', id: b.tool_use_id, text: clip(`${b.is_error ? '[error] ' : ''}${resultText(b.content)}`) })
          return out
        }
        case 'system':
          if (o.subtype === 'init') return [{ type: 'status', text: `${name}: session ${o.session_id ?? '?'}, model ${o.model ?? '?'}, ${Array.isArray(o.tools) ? o.tools.length : '?'} tools` }]
          return o.subtype ? [{ type: 'status', text: `${name}: ${o.subtype}${o.message ? ` ${o.message}` : ''}` }] : []
        case 'result': {
          // A run cut short by its turn cap or wall time keeps the answer it already gave.
          if ((o.is_error || (o.subtype && o.subtype !== 'success')) && answered)
            return [{ type: 'status', text: `${name}: stopped (${o.subtype ?? 'error'}); last message kept` }]
          if (o.is_error || (o.subtype && o.subtype !== 'success'))
            return [{ type: 'error', text: `${name}: ${o.subtype ?? 'error'}${o.error?.message ? `: ${o.error.message}` : o.result ? `: ${String(o.result).slice(0, 400)}` : ''}` }]
          // The result repeats the last text; it only matters when no text block arrived.
          if (!answered && typeof o.result === 'string' && o.result.trim()) return [{ type: 'message', text: o.result }]
          return []
        }
        default:
          return []
      }
    },
  }
}
