import { clip } from '../clip.mjs'

export default {
  id: 'letta-code',
  name: 'Letta Code',
  cli: '@letta-ai/letta-code',
  version: '0.34.45',
  versionCmd: ['letta', '--version'],
  wires: ['chat'],
  system: false,
  prepare(ctx) {
    const script = [
      'letta backend local </dev/null >/dev/null 2>&1',
      'letta connect openai-compatible --base-url "$BW_BASE" --api-key "$BW_KEY" </dev/null >/dev/null 2>&1 || { echo "letta connect failed" >&2; exit 3; }',
      'exec letta -p --backend local --ephemeral --yolo --no-skills --no-mods -m "openai-compatible/$BW_MODEL" --output-format stream-json',
    ].join('\n')
    return {
      cmd: 'bash',
      args: ['-c', script],
      env: { BW_KEY: ctx.token, BW_BASE: ctx.openaiBase, BW_MODEL: ctx.model, LETTA_DISABLE_MODS: '1' },
      stdin: ctx.prompt,
    }
  },
  parser: () => parser(),
}

/**
 * letta --output-format stream-json: `message` records stream reasoning_message and
 * assistant_message pieces that share an id (joined and flushed when the id changes or
 * another kind of record arrives), tool_call_message / tool_return_message pair by
 * tool_call_id, and a final `result` closes the run (subtype success, else an error).
 */
const pieceText = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => p?.text ?? '').join('') : '')

export function parser() {
  let id = ''
  let kind = ''
  let buf = ''
  let answered = false
  const flush = () => {
    const out = []
    if (buf.trim()) {
      if (kind === 'reasoning') out.push({ type: 'reasoning', text: buf })
      else {
        answered = true
        out.push({ type: 'message', text: buf })
      }
    }
    id = ''
    kind = ''
    buf = ''
    return out
  }
  return {
    line(o) {
      if (!o || typeof o !== 'object') return []
      if (o.type === 'result') {
        const out = flush()
        if (o.subtype && o.subtype !== 'success') out.push({ type: 'error', text: `letta: ${o.subtype}${o.result ? `: ${String(o.result).slice(0, 300)}` : ''}` })
        else if (!answered && typeof o.result === 'string' && o.result.trim()) out.push({ type: 'message', text: o.result })
        return out
      }
      if (o.type === 'error') return [...flush(), { type: 'error', text: `letta: ${o.message ?? o.error ?? 'error'}` }]
      if (o.type !== 'message') return []
      const mt = o.message_type
      if (mt === 'reasoning_message' || mt === 'assistant_message') {
        const k = mt === 'reasoning_message' ? 'reasoning' : 'assistant'
        const out = o.id !== id || k !== kind ? flush() : []
        id = o.id
        kind = k
        buf += k === 'reasoning' ? o.reasoning ?? '' : pieceText(o.content)
        return out
      }
      const out = flush()
      if (mt === 'tool_call_message') {
        const t = o.tool_call ?? {}
        out.push({ type: 'call', name: t.name ?? 'tool', id: t.tool_call_id, args: typeof t.arguments === 'string' ? t.arguments : JSON.stringify(t.arguments ?? {}) })
      } else if (mt === 'tool_return_message') {
        out.push({ type: 'output', id: o.tool_call_id, text: clip(`${o.status && o.status !== 'success' ? `[${o.status}] ` : ''}${typeof o.tool_return === 'string' ? o.tool_return : JSON.stringify(o.tool_return ?? '')}`) })
      } else if (mt === 'stop_reason' && /error|invalid|cancel/i.test(o.stop_reason ?? '')) {
        out.push({ type: 'status', text: `letta: stop reason ${o.stop_reason}` })
      }
      return out
    },
    end: () => flush(),
  }
}
