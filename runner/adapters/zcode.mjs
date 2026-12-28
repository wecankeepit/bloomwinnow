import { clip } from '../clip.mjs'

export const ZCODE_HOME = '/opt/zcode'

export default {
  id: 'zcode',
  name: 'ZCode',
  cli: 'zai-org/ZCode (apps/zcode-cli)',
  version: '0.17.1',
  versionCmd: ['zcode', '--version'],
  // messages: an anthropic-messages provider at the proxy.
  wires: ['chat', 'messages'],
  system: false,
  prepare(ctx) {
    const messages = ctx.wire === 'messages'
    const provider = {
      schemaVersion: 1,
      config: {
        providerConfigRules: {
          providerRules: [
            {
              providerId: 'bloomwinnow',
              providerName: 'bloomwinnow',
              config: {
                group: 'standard-personal',
                access: { type: 'api-key', apiKey: ctx.token },
                api: messages ? { type: 'anthropic-messages', baseUrl: ctx.anthropicBase } : { type: 'openai-chat-completions', baseUrl: ctx.openaiBase },
                personalModelIds: [ctx.model],
              },
            },
          ],
        },
        modelConfigRules: { providerModelRules: [], manualProviderModelRules: [] },
        defaultModelSelection: { providerId: 'bloomwinnow', modelId: ctx.model },
      },
    }
    const runtime = {
      features: { mcp: false, subagent: false, memory: false, skill: false },
      memory: { use: false },
      plugins: { enabled: false },
      skills: { enabled: false },
      hooks: { enabled: false },
    }
    return {
      cmd: 'bash',
      args: ['-c', 'exec zcode --prompt "$(cat)" --cwd "$PWD" --mode yolo --output-format stream-json --no-color'],
      env: {
        ZCODE_DATA_BASE_DIR: ctx.home,
        ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: `${ZCODE_HOME}/provider/zcode-builtin.json`,
        ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: `${ctx.home}/.zcode/v2/provider_config.json`,
        ZCODE_MODEL_TELEMETRY_ENABLED: '0',
      },
      files: [
        { path: '.zcode/v2/provider_config.json', content: JSON.stringify(provider), mode: 0o600 },
        { path: '.zcode/cli/config.json', content: JSON.stringify(runtime) },
      ],
      stdin: ctx.prompt,
    }
  },
  parser: () => parser(),
}

const textOf = (v) => (typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v))

/**
 * `--output-format stream-json` (0.17.1) is NDJSON of runtime events: `model.streaming`
 * {kind: text_delta | reasoning_delta | tool_call | …, assistantMessageId, delta, input,
 * toolName, toolCallId}, `tool.updated` {toolCallId, result: {success, content}},
 * `turn.completed` {response, usage}, and a last `{type: 'result', response, usage}` line.
 * Unknown events are ignored (the docs: keep them, never count them).
 */
export function parser() {
  const text = new Map()
  const think = new Map()
  let lastMessage = ''
  let answered = false
  const flushText = (id) => {
    const t = text.get(id) ?? ''
    text.delete(id)
    if (!t.trim()) return []
    lastMessage = t
    answered = true
    return [{ type: 'message', text: t }]
  }
  const flushThink = (id) => {
    const t = think.get(id) ?? ''
    think.delete(id)
    return t.trim() ? [{ type: 'reasoning', text: t }] : []
  }
  return {
    line(o) {
      if (!o || typeof o !== 'object') return []
      const p = o.payload ?? {}
      switch (o.type) {
        case 'model.streaming': {
          const id = p.assistantMessageId ?? ''
          switch (p.kind) {
            case 'text_delta':
              text.set(id, (text.get(id) ?? '') + (p.delta ?? ''))
              return []
            case 'text_end':
              return flushText(id)
            case 'reasoning_delta':
              think.set(id, (think.get(id) ?? '') + (p.delta ?? ''))
              return []
            case 'reasoning_end':
              return flushThink(id)
            case 'tool_call':
              return [...flushThink(id), ...flushText(id), { type: 'call', name: p.toolName ?? 'tool', id: p.toolCallId, args: JSON.stringify(p.input ?? {}) }]
            case 'finish':
              return [...flushThink(id), ...flushText(id)]
            default:
              return []
          }
        }
        case 'tool.updated':
          if (p.result && p.toolCallId) return [{ type: 'output', id: p.toolCallId, text: clip(`${p.result.success === false ? '[error] ' : ''}${textOf(p.result.content ?? p.result.error ?? p.result)}`) }]
          return []
        case 'turn.completed':
        case 'result': {
          // The final response, when the streamed text did not already carry it.
          const r = typeof (o.response ?? p.response) === 'string' ? (o.response ?? p.response) : ''
          if (r.trim() && r.trim() !== lastMessage.trim()) {
            lastMessage = r
            answered = true
            return [{ type: 'message', text: r }]
          }
          if (o.type === 'result' && (o.error || o.is_error) && !answered) return [{ type: 'error', text: `zcode: ${textOf(o.error ?? 'failed')}` }]
          return []
        }
        default:
          if (/(^|\.)(error|failed)$/.test(o.type ?? '')) {
            const msg = textOf(p.message ?? p.error ?? o.message ?? o.type)
            return answered ? [{ type: 'status', text: `zcode: ${msg}` }] : [{ type: 'error', text: `zcode: ${msg}` }]
          }
          return []
      }
    },
  }
}
