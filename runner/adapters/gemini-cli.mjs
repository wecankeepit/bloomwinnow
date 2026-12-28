import { clip } from '../clip.mjs'

export default {
  id: 'gemini-cli',
  name: 'Gemini CLI',
  cli: '@google/gemini-cli',
  version: '0.67.0',
  versionCmd: ['gemini', '--version'],
  wires: ['gemini'],
  providers: ['google'],
  userKeyOnly: true,
  system: false,
  prepare(ctx) {
    const settings = {
      security: { auth: { selectedType: 'gemini-api-key' } },
      privacy: { usageStatisticsEnabled: false },
      telemetry: { enabled: false },
      general: { disableAutoUpdate: true, disableUpdateNag: true },
    }
    return {
      cmd: 'gemini',
      args: ['-p', '', '-o', 'stream-json', '--approval-mode', 'yolo', '--skip-trust', '-m', ctx.model],
      // The run's fresh work dir is trusted (headless runs refuse yolo in an untrusted folder).
      env: { GEMINI_API_KEY: ctx.token, GOOGLE_GEMINI_BASE_URL: ctx.geminiBase, GEMINI_CLI_NO_RELAUNCH: 'true', GEMINI_CLI_TRUST_WORKSPACE: 'true' },
      files: [{ path: '.gemini/settings.json', content: JSON.stringify(settings, null, 2) }],
      stdin: ctx.prompt,
    }
  },
  parser: () => parser(),
}

/**
 * `-o stream-json` (0.67.0): init, message (role assistant with `delta: true` pieces, joined
 * and flushed when a tool starts or the run ends; role user is the prompt), tool_use
 * (tool_name, tool_id, parameters), tool_result (tool_id, status, output), result (status,
 * stats).
 */
export function parser() {
  let text = ''
  let answered = false
  const flush = () => {
    if (!text.trim()) return []
    answered = true
    const out = [{ type: 'message', text }]
    text = ''
    return out
  }
  return {
    line(o) {
      if (!o || typeof o !== 'object') return []
      switch (o.type) {
        case 'init':
          return [{ type: 'status', text: `gemini: session ${o.session_id ?? '?'}, model ${o.model ?? '?'}` }]
        case 'message':
          if (o.role !== 'assistant') return []
          if (o.delta) {
            text += typeof o.content === 'string' ? o.content : ''
            return []
          }
          return [...flush(), ...(typeof o.content === 'string' && o.content.trim() ? ((answered = true), [{ type: 'message', text: o.content }]) : [])]
        case 'tool_use':
          return [...flush(), { type: 'call', name: o.tool_name ?? 'tool', id: o.tool_id, args: JSON.stringify(o.parameters ?? {}) }]
        case 'tool_result':
          return [{ type: 'output', id: o.tool_id, text: clip(`${o.status && o.status !== 'success' ? `[${o.status}] ` : ''}${typeof o.output === 'string' ? o.output : JSON.stringify(o.output ?? o.error ?? '')}`) }]
        case 'result': {
          const out = flush()
          if (o.status && o.status !== 'success') out.push(answered ? { type: 'status', text: `gemini: stopped (${o.status}); last message kept` } : { type: 'error', text: `gemini: ${o.status}${o.error ? `: ${o.error.message ?? JSON.stringify(o.error)}` : ''}` })
          return out
        }
        case 'error':
          return [...flush(), { type: 'error', text: `gemini: ${o.message ?? o.error ?? 'error'}` }]
        default:
          return []
      }
    },
    end: () => flush(),
  }
}
