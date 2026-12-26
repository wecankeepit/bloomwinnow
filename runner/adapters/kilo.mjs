import { opencodeParser, opencodeConfig } from './opencode.mjs'

export default {
  id: 'kilo',
  name: 'Kilo',
  cli: '@kilocode/cli',
  version: '7.8.27',
  versionCmd: ['kilo', '--version'],
  // messages: @ai-sdk/anthropic (opencode.mjs).
  wires: ['chat', 'messages'],
  system: false,
  prepare(ctx) {
    return {
      cmd: 'kilo',
      args: ['run', '--format', 'json', '--auto', '-m', `bloomwinnow/${ctx.model}`, '--dir', ctx.cwd],
      env: { BW_KEY: ctx.token, XDG_CONFIG_HOME: `${ctx.home}/.config`, XDG_DATA_HOME: `${ctx.home}/.local/share`, XDG_CACHE_HOME: `${ctx.home}/.cache` },
      files: [{ path: '.config/kilo/kilo.json', content: JSON.stringify(opencodeConfig(ctx, 'https://app.kilo.ai/config.json'), null, 2) }],
      stdin: ctx.prompt,
    }
  },
  parser: () => opencodeParser('kilo'),
}
