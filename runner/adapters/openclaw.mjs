export default {
  id: 'openclaw',
  name: 'OpenClaw',
  cli: 'openclaw',
  version: '2026.11.2',
  versionCmd: ['openclaw', '--version'],
  wires: ['chat'],
  system: false,
  prepare(ctx) {
    const config = {
      models: { providers: { openrouter: { baseUrl: ctx.openaiBase, apiKey: ctx.token } } },
      tools: { exec: { security: 'full', ask: 'off' } },
      agents: { defaults: { model: { primary: `openrouter/${ctx.model}` } } },
    }
    return {
      cmd: 'openclaw',
      args: ['agent', 'exec', '--config', `${ctx.home}/.openclaw/run.json`, '--json', '--message-file', '-', '--cwd', ctx.cwd, '--model', `openrouter/${ctx.model}`, '--timeout', String(Math.max(30, ctx.seconds - 10))],
      env: { OPENCLAW_STATE_DIR: `${ctx.home}/.openclaw` },
      files: [{ path: '.openclaw/run.json', content: JSON.stringify(config, null, 2) }],
      stdin: ctx.prompt,
    }
  },
  parser: () => parser(),
}

/**
 * `agent exec --json` prints one pretty-printed envelope when the turn ends, not a stream:
 * { ok, status, final, payloads[], usage, assistantTurns, toolSummary {calls, tools,
 * failures}, model, provider, sessionId }. Lines are collected and read at the end; the
 * trace gets a status line with the tool summary (the per-call detail is in OpenClaw's
 * session store, not on stdout) next to the proxy's model-call lines.
 */
export function parser() {
  let buf = ''
  return {
    line(_o, raw) {
      buf += `${raw}\n`
      return []
    },
    end() {
      const start = buf.indexOf('{')
      let env
      try {
        env = JSON.parse(buf.slice(start))
      } catch {
        return start < 0 ? [] : [{ type: 'error', text: `openclaw: unreadable result: ${buf.slice(start, start + 300)}` }]
      }
      const out = []
      const t = env.toolSummary
      out.push({
        type: 'status',
        text: `openclaw: ${env.assistantTurns ?? '?'} assistant turns · ${t?.calls ?? 0} tool calls${t?.tools?.length ? ` (${t.tools.join(', ')})` : ''}${t?.failures ? ` · ${t.failures} failed` : ''} · session ${env.sessionId ?? '?'}`,
      })
      const text = typeof env.final === 'string' && env.final.trim() ? env.final : (env.payloads ?? []).map((p) => p?.text ?? '').filter(Boolean).join('\n\n')
      if (!env.ok || (env.status && env.status !== 'ok')) out.push({ type: 'error', text: `openclaw: ${env.status ?? 'failed'}${env.error ? `: ${typeof env.error === 'string' ? env.error : env.error.message ?? JSON.stringify(env.error)}` : ''}` })
      else if (text.trim()) out.push({ type: 'message', text })
      return out
    },
  }
}
