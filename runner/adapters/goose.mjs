export default {
  id: 'goose',
  name: 'goose',
  cli: 'aaif-goose/goose',
  version: '1.57.0',
  versionCmd: ['goose', '--version'],
  // messages: goose's anthropic provider (ANTHROPIC_HOST), for Anthropic's own API (§12.6).
  wires: ['chat', 'messages'],
  system: true,
  /** --max-turns caps agent turns per run (set per pipeline step). */
  turnCap: true,
  prepare(ctx) {
    const args = ['run', '-i', '-', '--no-session', '--output-format', 'stream-json', '--with-builtin', 'developer', '--max-turns', String(ctx.maxTurns ?? 24)]
    if (ctx.system) args.push('--system', ctx.system)
    return {
      cmd: 'goose',
      args,
      env: {
        ...(ctx.wire === 'messages'
          ? { GOOSE_PROVIDER: 'anthropic', ANTHROPIC_HOST: ctx.anthropicBase, ANTHROPIC_API_KEY: ctx.token }
          : { GOOSE_PROVIDER: 'openai' }),
        GOOSE_MODEL: ctx.model,
        GOOSE_MODE: 'auto',
        GOOSE_DISABLE_KEYRING: '1',
        GOOSE_TELEMETRY_ENABLED: 'false',
        GOOSE_CLI_MIN_PRIORITY: '0.0',
        OPENAI_API_KEY: ctx.token,
        OPENAI_HOST: ctx.openaiBase.replace(/\/v1$/, ''),
        OPENAI_BASE_PATH: 'v1/chat/completions',
      },
      stdin: ctx.prompt,
    }
  },
  parser: () => parser(),
}

/**
 * goose's stream-json: `message` lines stream each assistant message in pieces that share
 * the message id (thinking, text, toolRequest), `user` messages carry toolResponse, and a
 * final `complete` has the token totals. Pieces are joined per message and flushed when
 * the id changes, a tool call starts, or the run completes.
 */
export function parser() {
  let id = ''
  let thinking = ''
  let text = ''
  const flush = () => {
    const out = []
    if (thinking.trim()) out.push({ type: 'reasoning', text: thinking })
    if (text.trim()) out.push({ type: 'message', text })
    thinking = ''
    text = ''
    return out
  }
  return {
    line(o, raw) {
      if (!o) return /error/i.test(raw ?? '') ? [{ type: 'status', text: `goose: ${raw.trim().slice(0, 300)}` }] : []
      if (o.type === 'complete') return flush()
      if (o.type === 'error') return [...flush(), { type: 'error', text: `goose: ${o.error ?? o.message ?? JSON.stringify(o).slice(0, 300)}` }]
      if (o.type === 'notification' || o.type === 'model_change') return []
      if (o.type !== 'message' || !o.message) return []
      const m = o.message
      const out = []
      if (m.role === 'assistant') {
        if (m.id !== id) {
          out.push(...flush())
          id = m.id
        }
        for (const c of m.content ?? []) {
          if (c.type === 'thinking') thinking += c.thinking ?? ''
          else if (c.type === 'text') text += c.text ?? ''
          else if (c.type === 'toolRequest') {
            out.push(...flush())
            const v = c.toolCall?.value
            out.push({ type: 'call', name: v?.name ?? 'tool', id: c.id, args: JSON.stringify(v?.arguments ?? { error: c.toolCall?.error ?? 'unparsed tool call' }) })
          }
        }
      } else {
        out.push(...flush())
        for (const c of m.content ?? []) {
          if (c.type !== 'toolResponse') continue
          const r = c.toolResult
          const parts = r?.value?.content ?? []
          const body = Array.isArray(parts) ? parts.map((p) => p?.text ?? '').join('') : ''
          out.push({ type: 'output', id: c.id, text: r?.status === 'success' ? `${r.value?.isError ? '[error] ' : ''}${body}` : `[error] ${r?.error ?? 'tool failed'}` })
        }
      }
      return out
    },
    end: () => flush(),
  }
}
