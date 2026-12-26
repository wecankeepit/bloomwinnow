import { opencodeConfig, opencodeParser } from './opencode.mjs'

export default {
  id: 'mimo-code',
  name: 'MiMo Code',
  cli: 'XiaomiMiMo/MiMo-Code',
  version: '0.1.16',
  versionCmd: ['mimo', '--version'],
  // messages: @ai-sdk/anthropic (opencode.mjs).
  wires: ['chat', 'messages'],
  system: false,
  prepare(ctx) {
    return {
      cmd: 'mimo',
      args: ['run', '--format', 'json', '--dangerously-skip-permissions', '-m', `bloomwinnow/${ctx.model}`, '--dir', ctx.cwd],
      env: {
        BW_KEY: ctx.token,
        XDG_CONFIG_HOME: `${ctx.home}/.config`,
        XDG_DATA_HOME: `${ctx.home}/.local/share`,
        XDG_CACHE_HOME: `${ctx.home}/.cache`,
        MIMOCODE_DANGEROUSLY_SKIP_PERMISSIONS: '1',
      },
      files: [{ path: '.config/mimocode/mimocode.json', content: JSON.stringify(opencodeConfig(ctx, 'https://mimo.xiaomi.com/mimocode/config.json'), null, 2) }],
      stdin: ctx.prompt,
    }
  },
  parser: () => opencodeParser('mimo'),
}
