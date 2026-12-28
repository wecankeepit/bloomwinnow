import { clip } from '../clip.mjs'

const toml = (s) => JSON.stringify(s)

export default {
  id: 'kimi-code',
  name: 'Kimi Code',
  cli: '@moonshot-ai/kimi-code',
  version: '2.5.2',
  versionCmd: ['kimi', '--version'],
  // messages: an `anthropic` provider type at the proxy.
  wires: ['chat', 'messages'],
  system: false,
  prepare(ctx) {
    const config = [
      'default_model = "bw"',
      '',
      '[providers.bloomwinnow]',
      ctx.wire === 'messages' ? 'type = "anthropic"' : 'type = "openai"',
      `base_url = ${toml(ctx.wire === 'messages' ? ctx.anthropicBase : ctx.openaiBase)}`,
      'api_key_env = "BW_KEY"',
      '',
      '[models.bw]',
      'provider = "bloomwinnow"',
      `model = ${toml(ctx.model)}`,
      'max_context_size = 128000',
      '',
    ].join('\n')
    return {
      cmd: 'bash',
      args: ['-c', 'exec kimi -p "$(cat)" --output-format stream-json -m bw'],
      env: { BW_KEY: ctx.token, KIMI_CODE_HOME: `${ctx.home}/.kimi-code` },
      files: [{ path: '.kimi-code/config.toml', content: config }],
      stdin: ctx.prompt,
    }
  },
  parser: () => parser(),
}

/**
 * `--output-format stream-json` in 2.5.2 prints chat messages, one per line: assistant
 * {content, reasoning_content?, tool_calls[]}, tool {tool_call_id, content}, and `meta`
 * records (version, resume hint, errors).
 */
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (typeof p === 'string' ? p : p?.text ?? '')).join('') : '')

export function parser() {
  return {
    line(o) {
      if (!o || typeof o !== 'object') return []
      if (o.role === 'assistant') {
        const out = []
        const think = o.reasoning_content ?? o.reasoning ?? textOf(o.think)
        if (typeof think === 'string' && think.trim()) out.push({ type: 'reasoning', text: think })
        const text = textOf(o.content)
        if (text.trim()) out.push({ type: 'message', text })
        for (const c of o.tool_calls ?? []) out.push({ type: 'call', name: c.function?.name ?? 'tool', id: c.id, args: c.function?.arguments ?? '{}' })
        return out
      }
      if (o.role === 'tool') return [{ type: 'output', id: o.tool_call_id, text: clip(textOf(o.content)) }]
      if (o.role === 'meta' && /error/i.test(o.type ?? '')) return [{ type: 'error', text: `kimi: ${o.content ?? o.message ?? o.type}` }]
      return []
    },
  }
}
