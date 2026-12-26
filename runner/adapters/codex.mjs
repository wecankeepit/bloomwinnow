const toml = (s) => JSON.stringify(s) // TOML basic strings accept JSON escapes

export default {
  id: 'codex',
  name: 'Codex CLI',
  cli: '@openai/codex',
  version: '0.167.0',
  versionCmd: ['codex', '--version'],
  wires: ['responses'],
  system: true,
  prepare(ctx) {
    const config = [
      `model = ${toml(ctx.model)}`,
      'model_provider = "bloomwinnow"',
      'approval_policy = "never"',
      'sandbox_mode = "danger-full-access"',
      'web_search = "disabled"',
      'check_for_update_on_startup = false',
      'model_reasoning_summary = "auto"',
      "show_raw_agent_reasoning = true",
      ctx.system ? `developer_instructions = ${toml(ctx.system)}` : '',
      '',
      '[model_providers.bloomwinnow]',
      'name = "bloomwinnow"',
      `base_url = ${toml(ctx.openaiBase)}`,
      'env_key = "BLOOMWINNOW_RUN_KEY"',
      'wire_api = "responses"',
      'request_max_retries = 2',
      'stream_max_retries = 2',
      '',
      '[analytics]',
      'enabled = false',
      '',
    ].join('\n')
    return {
      cmd: 'codex',
      args: ['exec', '--json', '--skip-git-repo-check', '--ephemeral', '--dangerously-bypass-approvals-and-sandbox', '-C', ctx.cwd, '-'],
      env: { CODEX_HOME: `${ctx.home}/.codex`, BLOOMWINNOW_RUN_KEY: ctx.token },
      files: [{ path: '.codex/config.toml', content: config }],
      stdin: ctx.prompt,
    }
  },
  parser: () => parser(),
}

export function parser() {
  const started = new Set()
  const call = (it) => callOf(it, started)
  return {
    line(o) {
      if (!o || typeof o !== 'object') return []
      switch (o.type) {
        case 'item.started': {
          const it = o.item ?? {}
          return call(it)
        }
        case 'item.completed': {
          const it = o.item ?? {}
          switch (it.type) {
            case 'agent_message':
              return [{ type: 'message', text: it.text ?? '' }]
            case 'reasoning':
              return [{ type: 'reasoning', text: it.text ?? '' }]
            case 'command_execution':
              return [...(started.has(it.id) ? [] : call(it)), { type: 'output', id: it.id, text: `${it.aggregated_output ?? ''}${it.exit_code != null ? `\n[exit ${it.exit_code}]` : ''}` }]
            case 'file_change':
              return [...(started.has(it.id) ? [] : call(it)), { type: 'output', id: it.id, text: it.status ?? 'done' }]
            case 'mcp_tool_call':
              return [...(started.has(it.id) ? [] : call(it)), { type: 'output', id: it.id, text: JSON.stringify(it.result ?? it.error ?? '') }]
            case 'web_search':
              return [...(started.has(it.id) ? [] : call(it)), { type: 'output', id: it.id, text: '' }]
            case 'todo_list':
              return [{ type: 'status', text: `plan: ${(it.items ?? []).map((t) => `${t.completed ? '✓' : '·'} ${t.text}`).join('; ')}` }]
            case 'error':
              return [{ type: 'status', text: `codex: ${it.message ?? ''}` }]
            default:
              return []
          }
        }
        case 'turn.failed':
          return [{ type: 'error', text: o.error?.message ?? 'codex: the turn failed' }]
        case 'error':
          return [{ type: 'status', text: `codex: ${o.message ?? ''}` }]
        default:
          return []
      }
    },
  }
}

function callOf(it, started) {
  if (!it.id || started.has(it.id)) return []
  switch (it.type) {
    case 'command_execution':
      started.add(it.id)
      return [{ type: 'call', name: 'shell', id: it.id, args: JSON.stringify({ command: it.command }) }]
    case 'file_change':
      started.add(it.id)
      return [{ type: 'call', name: 'apply_patch', id: it.id, args: JSON.stringify({ changes: it.changes ?? [] }) }]
    case 'mcp_tool_call':
      started.add(it.id)
      return [{ type: 'call', name: `${it.server ?? 'mcp'}.${it.tool ?? 'tool'}`, id: it.id, args: JSON.stringify(it.arguments ?? {}) }]
    case 'web_search':
      started.add(it.id)
      return [{ type: 'call', name: 'web_search', id: it.id, args: JSON.stringify({ query: it.query ?? '' }) }]
    default:
      return []
  }
}
