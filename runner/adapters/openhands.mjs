import { clip } from '../clip.mjs'

export default {
  id: 'openhands',
  name: 'OpenHands SDK',
  cli: 'openhands-sdk',
  version: '1.60.2',
  versionCmd: ['/opt/openhands/bin/python', '-c', 'import importlib.metadata as m; print(m.version("openhands-sdk"))'],
  // messages: litellm's anthropic/ provider at the proxy.
  wires: ['chat', 'messages'],
  system: false,
  turnCap: true,
  prepare(ctx) {
    return {
      cmd: '/opt/openhands/bin/python',
      args: ['/app/openhands_run.py'],
      env: { BW_KEY: ctx.token, BW_BASE: ctx.wire === 'messages' ? ctx.anthropicBase : ctx.openaiBase, BW_MODEL: ctx.model, BW_WIRE: ctx.wire ?? 'chat', BW_TURNS: String(ctx.maxTurns ?? 24), OPENHANDS_SUPPRESS_BANNER: '1', LITELLM_LOCAL_MODEL_COST_MAP: 'True' },
      stdin: ctx.prompt,
    }
  },
  parser: () => parser(),
}

/** openhands_run.py's lines: action, observation, message, error, final. */
export function parser() {
  let answered = false
  return {
    line(o) {
      if (!o || typeof o !== 'object') return []
      switch (o.type) {
        case 'action': {
          const out = []
          if (o.reasoning?.trim()) out.push({ type: 'reasoning', text: o.reasoning })
          if (o.thought?.trim()) out.push({ type: 'reasoning', text: o.thought })
          if (o.tool === 'finish') {
            const msg = o.args?.message
            if (typeof msg === 'string' && msg.trim()) {
              answered = true
              out.push({ type: 'message', text: msg })
            }
            return out
          }
          out.push({ type: 'call', name: o.tool, id: o.id, args: JSON.stringify(o.args ?? {}) })
          return out
        }
        case 'observation':
          return o.tool === 'finish' ? [] : [{ type: 'output', id: o.id, text: clip(`${o.error ? '[error] ' : ''}${o.text ?? ''}`) }]
        case 'message':
          if (!o.text?.trim()) return []
          answered = true
          return [{ type: 'message', text: o.text }]
        case 'error':
          return [{ type: 'status', text: `openhands: ${o.text}` }]
        case 'final':
          if (!answered && o.text?.trim()) return [{ type: 'message', text: o.text }]
          if (!answered && /error|stuck/i.test(o.status ?? '')) return [{ type: 'error', text: `openhands: finished ${o.status}` }]
          return [{ type: 'status', text: `openhands: finished ${o.status || 'run'}` }]
        default:
          return []
      }
    },
  }
}
