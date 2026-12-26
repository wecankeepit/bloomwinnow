export default {
  id: 'nanobot',
  name: 'nanobot',
  cli: 'HKUDS/nanobot',
  version: '0.4.1',
  versionCmd: ['nanobot', '--version'],
  wires: ['chat'],
  system: false,
  /** §13.2: nanobot's own state in its workspace, never a file the agent made. */
  captureIgnore: ['.nanobot/', 'memory/'],
  prepare(ctx) {
    const config = {
      providers: { custom: { apiKey: '${NANOBOT_RUN_TOKEN}', apiBase: ctx.openaiBase } },
      modelPresets: { run: { provider: 'custom', model: ctx.model } },
      agents: { defaults: { modelPreset: 'run' } },
      tools: { restrictToWorkspace: true },
    }
    return {
      cmd: '/opt/nanobot/bin/python',
      args: ['-I', '/app/nanobot_run.py', `${ctx.home}/.nanobot/config.json`, ctx.cwd],
      env: { NANOBOT_RUN_TOKEN: ctx.token, LOGURU_LEVEL: 'WARNING', NO_COLOR: '1', COLUMNS: '10000' },
      files: [{ path: '.nanobot/config.json', content: JSON.stringify(config, null, 2) }],
      stdin: ctx.prompt,
    }
  },
  parser: () => parser(),
}

/**
 * nanobot_run.py's JSON lines: reasoning and text per assistant message, call and output per
 * tool call, then `done` (the final reply, its usage and any runtime error) or `failed`. The
 * final reply is a message only when no text event already carried it.
 */
export function parser() {
  let said = ''
  return {
    line(o, raw) {
      if (!o) return /error|traceback/i.test(raw ?? '') ? [{ type: 'status', text: `nanobot: ${String(raw).trim().slice(0, 300)}` }] : []
      if (o.type === 'reasoning') return o.text?.trim() ? [{ type: 'reasoning', text: o.text }] : []
      if (o.type === 'text') {
        if (!o.text?.trim()) return []
        said = o.text
        return [{ type: 'message', text: o.text }]
      }
      if (o.type === 'call') return [{ type: 'call', name: o.name ?? 'tool', id: o.id, args: o.args ?? '{}' }]
      if (o.type === 'output') return [{ type: 'output', id: o.id, text: `${o.error ? '[error] ' : ''}${o.text ?? ''}` }]
      if (o.type === 'done') {
        if (o.error) return [{ type: 'error', text: `nanobot: ${String(o.error).slice(0, 500)}` }]
        const content = String(o.content ?? '')
        return content.trim() && content.trim() !== said.trim() ? [{ type: 'message', text: content }] : []
      }
      if (o.type === 'failed') return [{ type: 'error', text: `nanobot: ${String(o.error ?? 'the run failed').slice(0, 500)}` }]
      return []
    },
  }
}
