import { clip } from '../clip.mjs'

/**
 * Shared pieces for OpenCode forks (kilo, mimo-code): the provider config that points
 * them at the proxy, and the parser for `run --format json`.
 */
export function opencodeConfig(ctx, schema) {
  return {
    $schema: schema,
    autoupdate: false,
    share: 'disabled',
    provider: {
      bloomwinnow: {
        // messages: @ai-sdk/anthropic (its baseURL includes /v1).
        npm: ctx.wire === 'messages' ? '@ai-sdk/anthropic' : '@ai-sdk/openai-compatible',
        name: 'bloomwinnow',
        options: { baseURL: ctx.wire === 'messages' ? `${ctx.anthropicBase}/v1` : ctx.openaiBase, apiKey: '{env:BW_KEY}' },
        models: { [ctx.model]: { name: ctx.model, tool_call: true, reasoning: true } },
      },
    },
    model: `bloomwinnow/${ctx.model}`,
    permission: { edit: 'allow', bash: 'allow', webfetch: 'allow', external_directory: 'allow', doom_loop: 'allow' },
  }
}

/**
 * `run --format json`: one record per finished part. text → the answer, reasoning, and
 * tool_use (a finished tool: state.input, then state.output or state.error) as a call plus
 * its output; error records end the run as failed. step_start / step_finish carry only
 * timing and token counts (the proxy counts tokens itself).
 */
export function opencodeParser(name) {
  // MiMo Code repeats a finished tool_use record (same callID) as its execution events
  // arrive; each tool is reported once, when it first shows as completed or failed.
  const done = new Set()
  return {
    line(o) {
      if (!o || typeof o !== 'object') return []
      const p = o.part ?? {}
      switch (o.type) {
        case 'text':
          return p.text?.trim() ? [{ type: 'message', text: p.text }] : []
        case 'reasoning':
          return p.text?.trim() ? [{ type: 'reasoning', text: p.text }] : []
        case 'tool_use': {
          const st = p.state ?? {}
          const id = p.callID ?? p.id
          if (st.status !== 'completed' && st.status !== 'error') return []
          if (done.has(id)) return []
          done.add(id)
          const out = [{ type: 'call', name: p.tool ?? 'tool', id, args: JSON.stringify(st.input ?? {}) }]
          const text = st.status === 'error' ? `[error] ${st.error ?? 'tool failed'}` : typeof st.output === 'string' ? st.output : JSON.stringify(st.output ?? '')
          out.push({ type: 'output', id, text: clip(text) })
          return out
        }
        case 'error': {
          const e = o.error ?? {}
          return [{ type: 'error', text: `${name}: ${e.data?.message ?? e.message ?? e.name ?? JSON.stringify(e).slice(0, 300)}` }]
        }
        default:
          return []
      }
    },
  }
}
