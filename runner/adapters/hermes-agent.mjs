import { clip } from '../clip.mjs'

export default {
  id: 'hermes-agent',
  name: 'Hermes Agent',
  cli: 'NousResearch/hermes-agent',
  version: '0.23.0',
  // `hermes --version` says "vunknown" without the git checkout; the image records the pinned tag.
  versionCmd: ['cat', '/opt/hermes-src/.bloomwinnow-version'],
  wires: ['chat'],
  // The free route stays the hermes@bloomwinnow service (Brave search, Chromium browser);
  // this adapter serves the user-key routes, on any provider with a chat wire.
  userKeyOnly: true,
  system: false,
  turnCap: true,
  prepare(ctx) {
    return {
      cmd: 'hermes',
      args: ['chat', '--query-file', '-', '--oneshot', '--format', 'stream-json', '--provider', 'custom', '--base-url', ctx.openaiBase, '--api-key', ctx.token, '-m', ctx.model, '--max-turns', String(ctx.maxTurns ?? 24), '--yolo', '--ignore-rules'],
      env: { HERMES_HOME: `${ctx.home}/.hermes` },
      // The run's own HERMES_HOME holds only this: the budget lives in config.yaml in 0.23.0.
      files: [{ path: '.hermes/config.yaml', content: `agent:\n  run_budget_seconds: ${Math.max(30, ctx.seconds - 10)}\n` }],
      stdin: ctx.prompt,
    }
  },
  parser: () => parser(),
}

/**
 * `--format stream-json` (0.23.0): system init, `text` deltas (joined, flushed when a tool
 * starts or the run ends), `thinking`/`reasoning` deltas, tool_use (name, tool_call_id,
 * input), tool_result (tool_call_id, output: a JSON string with output/exit_code/error,
 * is_error), and a final `result` (exit_code, text, tokens, error).
 */
const toolText = (raw) => {
  if (typeof raw !== 'string') return JSON.stringify(raw ?? '')
  try {
    const o = JSON.parse(raw)
    if (o && typeof o === 'object' && 'output' in o) return `${o.output ?? ''}${o.exit_code != null && o.exit_code !== 0 ? `\n[exit ${o.exit_code}]` : ''}${o.error ? `\n[error] ${o.error}` : ''}`
  } catch {
    /* plain text */
  }
  return raw
}

export function parser() {
  let text = ''
  let thinking = ''
  let answered = false
  const flush = () => {
    const out = []
    if (thinking.trim()) out.push({ type: 'reasoning', text: thinking })
    if (text.trim()) {
      answered = true
      out.push({ type: 'message', text: text.trim() })
    }
    text = ''
    thinking = ''
    return out
  }
  return {
    line(o) {
      if (!o || typeof o !== 'object') return []
      switch (o.type) {
        case 'system':
          return o.subtype === 'init' ? [{ type: 'status', text: `hermes: model ${o.model ?? '?'}` }] : []
        case 'text':
          text += o.text ?? ''
          return []
        case 'thinking':
        case 'reasoning':
          thinking += o.text ?? o.thinking ?? ''
          return []
        case 'tool_use':
          return [...flush(), { type: 'call', name: o.name ?? 'tool', id: o.tool_call_id, args: JSON.stringify(o.input ?? {}) }]
        case 'tool_result':
          return [{ type: 'output', id: o.tool_call_id, text: clip(`${o.is_error ? '[error] ' : ''}${toolText(o.output)}`) }]
        case 'result': {
          const out = flush()
          if (o.error || (o.exit_code != null && o.exit_code !== 0)) {
            const why = `hermes: ${o.error ? String(o.error).split('\n')[0] : `exit ${o.exit_code}`}`
            out.push(answered ? { type: 'status', text: `${why}; last message kept` } : { type: 'error', text: why })
          } else if (!answered && typeof o.text === 'string' && o.text.trim()) {
            answered = true
            out.push({ type: 'message', text: o.text.trim() })
          }
          if (o.session_id) out.push({ type: 'status', text: `hermes: session ${o.session_id}` })
          return out
        }
        default:
          return []
      }
    },
    end: () => flush(),
  }
}
