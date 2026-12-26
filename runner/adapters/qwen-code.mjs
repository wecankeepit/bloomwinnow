import { streamJsonParser } from './streamjson.mjs'

export default {
  id: 'qwen-code',
  name: 'Qwen Code',
  cli: '@qwen-code/qwen-code',
  version: '0.27.0',
  versionCmd: ['qwen', '--version'],
  // messages: --auth-type anthropic with ANTHROPIC_BASE_URL / ANTHROPIC_API_KEY.
  wires: ['chat', 'messages'],
  system: true,
  /** --max-session-turns caps model turns per run (set per pipeline step). */
  turnCap: true,
  prepare(ctx) {
    const settings = {
      privacy: { usageStatisticsEnabled: false },
      telemetry: { enabled: false },
      general: { disableAutoUpdate: true, disableUpdateNag: true },
      security: { auth: { selectedType: ctx.wire === 'messages' ? 'anthropic' : 'openai' } },
    }
    const anth = ctx.wire === 'messages'
    const args = ['--auth-type', anth ? 'anthropic' : 'openai', '-m', ctx.model, '-o', 'stream-json', '--approval-mode', 'yolo', '--chat-recording', 'false', '--max-session-turns', String(ctx.maxTurns ?? 24)]
    if (ctx.system) args.push('--append-system-prompt', ctx.system)
    return {
      cmd: 'qwen',
      args,
      env: anth
        ? { ANTHROPIC_API_KEY: ctx.token, ANTHROPIC_BASE_URL: ctx.anthropicBase, ANTHROPIC_MODEL: ctx.model }
        : { OPENAI_API_KEY: ctx.token, OPENAI_BASE_URL: ctx.openaiBase, OPENAI_MODEL: ctx.model },
      files: [{ path: '.qwen/settings.json', content: JSON.stringify(settings, null, 2) }],
      stdin: ctx.prompt,
    }
  },
  parser: () => streamJsonParser({ name: 'qwen' }),
}
