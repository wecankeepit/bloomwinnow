import { clip } from '../clip.mjs'

const toml = (s) => JSON.stringify(s)

export default {
  id: 'grok-build',
  name: 'Grok Build',
  cli: '@xai-official/grok',
  version: '1.0.77',
  versionCmd: ['grok', '--version'],
  wires: ['chat'],
  system: true,
  turnCap: true,
  prepare(ctx) {
    const config = [
      '[cli]',
      'auto_update = false',
      '',
      '[model.bw]',
      `model = ${toml(ctx.model)}`,
      `base_url = ${toml(ctx.openaiBase)}`,
      `name = ${toml(ctx.model)}`,
      'env_key = "BW_KEY"',
      '',
      '[models]',
      'default = "bw"',
      '',
    ].join('\n')
    const flags = ['--no-auto-update', '--output-format', 'streaming-json', '--always-approve', '--permission-mode', 'bypassPermissions', '-m', 'bw', '--max-turns', String(ctx.maxTurns ?? 24), '--cwd', ctx.cwd, '--no-alt-screen']
    if (ctx.system) flags.push('--rules', ctx.system)
    return {
      cmd: 'bash',
      args: ['-c', 'exec grok "$@" -p "$(cat)"', 'grok', ...flags],
      env: { BW_KEY: ctx.token },
      files: [{ path: '.grok/config.toml', content: config }],
      stdin: ctx.prompt,
    }
  },
  parser: () => parser(),
}

/**
 * `--output-format streaming-json` (1.0.77): `text` / `thinking` deltas ({data}), joined and
 * flushed as one message or reasoning item when a tool call starts or the run ends;
 * `tool_call` (toolCallId, toolName, rawInput) and `tool_call_update` until status
 * completed or failed (content[].content.text is the output); `end` with stopReason.
 */
const updateText = (u) => (u.content ?? []).map((c) => c?.content?.text ?? c?.text ?? '').join('')

export function parser() {
  let text = ''
  let thinking = ''
  let answered = false
  const done = new Set()
  const flush = () => {
    const out = []
    if (thinking.trim()) out.push({ type: 'reasoning', text: thinking })
    if (text.trim()) {
      answered = true
      out.push({ type: 'message', text })
    }
    text = ''
    thinking = ''
    return out
  }
  return {
    line(o) {
      if (!o || typeof o !== 'object') return []
      switch (o.type) {
        case 'text':
          text += typeof o.data === 'string' ? o.data : ''
          return []
        case 'thinking':
        case 'reasoning':
          thinking += typeof o.data === 'string' ? o.data : ''
          return []
        case 'tool_call':
          return [...flush(), { type: 'call', name: o.toolName ?? o.title ?? 'tool', id: o.toolCallId, args: JSON.stringify(o.rawInput ?? {}) }]
        case 'tool_call_update': {
          if ((o.status !== 'completed' && o.status !== 'failed') || done.has(o.toolCallId)) return []
          done.add(o.toolCallId)
          return [{ type: 'output', id: o.toolCallId, text: clip(`${o.status === 'failed' ? '[error] ' : ''}${updateText(o)}`) }]
        }
        case 'end': {
          const out = flush()
          const stop = o.stopReason ?? ''
          if (/error|refus|cancel/i.test(stop)) out.push(answered ? { type: 'status', text: `grok: stopped (${stop}); last message kept` } : { type: 'error', text: `grok: ${stop}` })
          else if (stop && stop !== 'end_turn') out.push({ type: 'status', text: `grok: stopped (${stop})` })
          return out
        }
        case 'error':
          return [...flush(), { type: 'error', text: `grok: ${o.message ?? o.error ?? 'error'}` }]
        default:
          return []
      }
    },
    end: () => flush(),
  }
}
