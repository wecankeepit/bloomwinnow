import { clip } from '../clip.mjs'

export default {
  id: 'dsh',
  name: 'DeepSeek Harness',
  cli: 'dsh',
  version: '0.2.2-rc.5',
  versionCmd: ['dsh', '--version'],
  wires: ['chat'],
  system: false,
  prepare(ctx) {
    // YAML takes JSON strings, so model ids with `/` and `:` are quoted safely.
    const q = (s) => JSON.stringify(String(s))
    const patch = [
      '- id: agent-default-model',
      '  config:',
      '    provider: bloomwinnow',
      `    model: ${q(ctx.model)}`,
      '- id: llm-pi-ai',
      '  config:',
      '    providers:',
      '      bloomwinnow:',
      '        apiKeyEnv: BW_KEY',
      '        api: openai-completions',
      `        baseURL: ${q(ctx.openaiBase)}`,
      '        compat:',
      '          supportsDeveloperRole: false',
      '          maxTokensField: max_tokens',
      '        models:',
      `          - id: ${q(ctx.model)}`,
      '- id: session-title-llm',
      '  disabled: true',
      '',
    ].join('\n')
    return {
      cmd: 'dsh',
      args: ['--profile', 'headless', '--patch', `${ctx.home}/.dsh/bloomwinnow.patch.yml`, '--json', '--permission-mode', 'danger-full-access', '--approval-policy', 'never', '-'],
      env: {
        BW_KEY: ctx.token,
        DSH_HOME: `${ctx.home}/.dsh`,
        DSH_PERMISSION_MODE: 'danger-full-access',
        DSH_TELEMETRY_DISABLED: '1',
        DSH_TELEMETRY_MODE: 'DISABLED',
      },
      files: [{ path: '.dsh/bloomwinnow.patch.yml', content: patch }],
      stdin: ctx.prompt,
    }
  },
  parser: () => parser(),
}

/**
 * dsh --json (src/json-stream.ts): `session`, `status` (turn/step start and end; step_end may
 * carry usage; turn_end the turn's reason), `thinking` and `text` (committed assistant blocks),
 * `tool_call` { callId, tool, input }, `tool_result` { callId, status, result, error? },
 * `final` { reason, text } (the last non-empty assistant message, unbounded), or `error` when
 * the runner failed outside a turn. A turn that ends other than `completed` is the run's error.
 */
export function parser() {
  let said = ''
  return {
    line(o) {
      if (!o || typeof o !== 'object') return []
      switch (o.type) {
        case 'thinking':
          return typeof o.text === 'string' && o.text.trim() ? [{ type: 'reasoning', text: o.text }] : []
        case 'text':
          if (typeof o.text !== 'string' || !o.text.trim()) return []
          said = o.text
          return [{ type: 'message', text: o.text }]
        case 'tool_call':
          return [{ type: 'call', name: o.tool ?? 'tool', id: o.callId, args: JSON.stringify(o.input ?? {}) }]
        case 'tool_result': {
          const err = o.error ? `${o.error.code ?? o.error.name ?? 'error'}${o.error.reason ? `: ${o.error.reason}` : ''}` : ''
          const body = typeof o.result === 'string' ? o.result : JSON.stringify(o.result ?? '')
          return [{ type: 'output', id: o.callId, text: clip(`${o.status === 'error' ? '[error] ' : ''}${err ? `${err}\n` : ''}${body}`) }]
        }
        case 'error':
          return [{ type: 'error', text: `dsh: ${String(o.message ?? o.code ?? 'error').slice(0, 500)}` }]
        case 'final': {
          const kind = o.reason?.kind
          if (kind && kind !== 'completed') return [{ type: 'error', text: `dsh: the turn ended ${kind}${o.reason.code ? ` (${o.reason.code})` : ''}${o.reason.message ? `: ${String(o.reason.message).slice(0, 400)}` : ''}` }]
          const text = typeof o.text === 'string' ? o.text : ''
          return text.trim() && text.trim() !== said.trim() ? [{ type: 'message', text }] : []
        }
        default:
          return []
      }
    },
  }
}
