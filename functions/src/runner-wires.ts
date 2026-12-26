/**
 * The API wires each runner adapter speaks, preferred first (runner/adapters/*.mjs `wires`), for
 * §12.4/§12.5: a runner harness can run on a user's provider key where the provider speaks any
 * of them (the provider then picks the wire).
 * Pure data shared with the frontend (imported like secrets.ts); runner-wires.test.ts keeps it
 * equal to the runner's own adapter list.
 */
export type Wire = 'chat' | 'responses' | 'messages'

export const RUNNER_WIRES: Record<string, Wire[]> = {
  codex: ['responses'],
  'qwen-code': ['chat', 'messages'],
  goose: ['chat', 'messages'],
  cline: ['chat'],
  openclaw: ['chat'],
  pi: ['chat', 'messages'],
  kilo: ['chat', 'messages'],
  'letta-code': ['chat'],
  'mimo-code': ['chat', 'messages'],
  openhands: ['chat', 'messages'],
  'kimi-code': ['chat', 'messages'],
  'grok-build': ['chat'],
  omp: ['chat', 'messages'],
  'claude-code': ['messages'],
  'hermes-agent': ['chat'],
  zcode: ['chat', 'messages'],
  nanobot: ['chat'],
  dsh: ['chat'],
}

/**
 * Adapters with no free route that run only on the user's own key (runner/adapters/*.mjs
 * `userKeyOnly`), for these providers, or for any provider with their wire when `providers` is
 * absent: Claude Code on Anthropic, Gemini CLI on Google, Hermes Agent on any chat provider
 * (Hermes's free route is the hermes@bloomwinnow service). Gemini CLI speaks Google's native
 * API (its wire is 'gemini', which the proxy passes through), so it has no RUNNER_WIRES entry.
 */
export const RUNNER_KEY_ONLY: Record<string, { providers?: string[]; wire: Wire | 'gemini' }> = {
  'claude-code': { providers: ['anthropic'], wire: 'messages' },
  'gemini-cli': { providers: ['google'], wire: 'gemini' },
  'hermes-agent': { wire: 'chat' },
}
