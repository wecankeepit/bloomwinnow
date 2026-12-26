import { streamJsonParser } from './streamjson.mjs'

export default {
  id: 'claude-code',
  name: 'Claude Code',
  cli: '@anthropic-ai/claude-code',
  version: '2.1.321',
  versionCmd: ['claude', '--version'],
  wires: ['messages'],
  providers: ['anthropic'],
  userKeyOnly: true,
  system: true,
  turnCap: true,
  prepare(ctx) {
    const args = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'bypassPermissions', '--model', ctx.model, '--max-turns', String(ctx.maxTurns ?? 24)]
    if (ctx.system) args.push('--append-system-prompt', ctx.system)
    return {
      cmd: 'claude',
      args,
      env: {
        ANTHROPIC_BASE_URL: ctx.anthropicBase,
        ANTHROPIC_API_KEY: ctx.token,
        ANTHROPIC_MODEL: ctx.model,
        ANTHROPIC_DEFAULT_HAIKU_MODEL: ctx.model,
        ANTHROPIC_DEFAULT_SONNET_MODEL: ctx.model,
        ANTHROPIC_DEFAULT_OPUS_MODEL: ctx.model,
        CLAUDE_CONFIG_DIR: `${ctx.home}/.claude`,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        DISABLE_TELEMETRY: '1',
        DISABLE_ERROR_REPORTING: '1',
        DISABLE_AUTOUPDATER: '1',
      },
      stdin: ctx.prompt,
    }
  },
  parser: () => streamJsonParser({ name: 'claude' }),
}
