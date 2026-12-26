import { parser as piParser } from './pi.mjs'

export default {
  id: 'omp',
  name: 'oh-my-pi',
  cli: '@oh-my-pi/pi-coding-agent',
  version: '18.18.1',
  versionCmd: ['omp', '--version'],
  // messages: api anthropic-messages in models.yml.
  wires: ['chat', 'messages'],
  system: true,
  prepare(ctx) {
    const ref = `bloomwinnow/${ctx.model}`
    // YAML is a superset of JSON.
    const models = {
      providers: {
        bloomwinnow: {
          baseUrl: ctx.wire === 'messages' ? ctx.anthropicBase : ctx.openaiBase,
          api: ctx.wire === 'messages' ? 'anthropic-messages' : 'openai-completions',
          apiKey: ctx.token,
          models: [{ id: ctx.model, name: ctx.model, contextWindow: 128000, maxTokens: 16384 }],
        },
      },
    }
    const config = { modelRoles: { default: ref, smol: ref, slow: ref, plan: ref } }
    const args = ['-p', '--mode', 'json', '--no-session', '--model', ref, '--smol', ref, '--slow', ref, '--plan', ref]
    if (ctx.system) args.push('--append-system-prompt', ctx.system)
    return {
      cmd: 'omp',
      args,
      env: { PI_SMOL_MODEL: ref, PI_SLOW_MODEL: ref, PI_PLAN_MODEL: ref },
      files: [
        { path: '.omp/agent/models.yml', content: JSON.stringify(models, null, 2) },
        { path: '.omp/agent/config.yml', content: JSON.stringify(config, null, 2) },
      ],
      stdin: ctx.prompt,
    }
  },
  parser: () => piParser(),
}
