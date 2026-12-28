import { clip } from '../clip.mjs'

export default {
  id: 'pi',
  name: 'pi',
  cli: '@earendil-works/pi-coding-agent',
  version: '1.5.0',
  versionCmd: ['pi', '--version'],
  // messages: the provider's api is anthropic-messages (pi's models.json).
  wires: ['chat', 'messages'],
  system: true,
  prepare(ctx) {
    const models = {
      providers: {
        bloomwinnow: {
          name: 'bloomwinnow',
          baseUrl: ctx.wire === 'messages' ? ctx.anthropicBase : ctx.openaiBase,
          api: ctx.wire === 'messages' ? 'anthropic-messages' : 'openai-completions',
          apiKey: '$BW_KEY',
          authHeader: true,
          models: [{ id: ctx.model, name: ctx.model, reasoning: true, contextWindow: 128000, maxTokens: 16384, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ...(ctx.wire === 'messages' ? {} : { compat: { supportsStore: false } }) }],
        },
      },
    }
    const args = ['--print', '--mode', 'json', '--no-session', '--offline', '--no-context-files', '--provider', 'bloomwinnow', '--model', ctx.model]
    if (ctx.system) args.push('--append-system-prompt', ctx.system)
    return {
      cmd: 'pi',
      args,
      env: { BW_KEY: ctx.token, PI_CODING_AGENT_DIR: `${ctx.home}/.pi/agent`, PI_OFFLINE: '1', PI_TELEMETRY: '0' },
      files: [{ path: '.pi/agent/models.json', content: JSON.stringify(models, null, 2) }],
      stdin: ctx.prompt,
    }
  },
  parser: () => parser(),
}

/**
 * pi --mode json (docs/json.md): message_update records are deltas; message_end is the
 * authoritative message. Assistant messages carry thinking / text / toolCall blocks,
 * toolResult messages carry the tool output, and stopReason "error" or "aborted" ends a
 * failed turn (errorMessage says why).
 */
const textOf = (content) =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.map((c) => (c?.type === 'text' ? c.text ?? '' : c?.type === 'image' ? '[image]' : '')).join('') : ''

export function parser() {
  return {
    line(o) {
      if (!o || o.type !== 'message_end' || !o.message) return []
      const m = o.message
      if (m.role === 'toolResult') return [{ type: 'output', id: m.toolCallId, text: clip(`${m.isError ? '[error] ' : ''}${textOf(m.content)}`) }]
      if (m.role !== 'assistant') return []
      const out = []
      for (const c of Array.isArray(m.content) ? m.content : []) {
        if (c.type === 'thinking' && c.thinking?.trim()) out.push({ type: 'reasoning', text: c.thinking })
        else if (c.type === 'text' && c.text?.trim()) out.push({ type: 'message', text: c.text })
        else if (c.type === 'toolCall') out.push({ type: 'call', name: c.name, id: c.id, args: JSON.stringify(c.arguments ?? {}) })
      }
      if (m.stopReason === 'error' || m.stopReason === 'aborted') out.push({ type: 'error', text: `pi: ${m.stopReason}${m.errorMessage ? `: ${m.errorMessage}` : ''}` })
      return out
    },
  }
}
