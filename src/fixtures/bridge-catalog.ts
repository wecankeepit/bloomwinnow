import type { BridgeCatalog } from '../council/bridge'

const or = (names: string, openrouter: string | null) => ({ label: names, path: [], names: null, openrouter, state: null })

export const BRIDGE_FIXTURE_CATALOGS: BridgeCatalog[] = [
  {
    site: 'chatgpt.com',
    readAt: '2026-11-10T23:46:00Z',
    plan: 'Plus',
    // §14.2 limits: the site's, and Work's own (which wins for its input).
    limits: { inputChars: 60_000, replyChars: 40_000 },
    modes: [
      {
        id: 'chat',
        label: 'Chat',
        address: null,
        models: [
          { label: 'GPT-6.2', path: [], names: null, openrouter: null, state: null },
          { label: 'GPT-6', path: [], names: null, openrouter: null, state: null },
          // A stand-in locked entry with the site's words (§14.2 lockedWhy), on a site the fixture can drive.
          { label: 'GPT-6 Pro', path: [], names: null, openrouter: null, state: 'locked', lockedWhy: 'Available on Pro' },
        ],
        // chatgpt.com searches on its own too (onebrowser ef96662): searchAlwaysOn, as Chat and Work will read.
        searchAlwaysOn: true,
        effort: { label: 'Thinking effort', values: [], positions: 3, notes: null },
        makes: ['image'],
        // §14.7 (856af31): a picture leaves chatgpt.com only from an ordinary chat ("Copy image").
        images: ['ordinary'],
        // §14.9a: what the upload control takes (a stand-in): images, PDFs and text, 10 a message, 50 MB each, both chats.
        takes: { kinds: ['image', 'pdf', 'text'], count: 10, bytes: 50 * 1024 * 1024, chats: ['temporary', 'ordinary'], note: 'a first build: ten files a message, expected to rise' },
        tools: [
          { label: 'Web search', kind: 'tool', does: 'search' },
          { label: 'Deep research', kind: 'harness', long: true, does: 'research' },
          // §14.7d: as a new chat starts, the connector is on and the agent off (stand-ins).
          { label: 'Agent mode', kind: 'harness', does: 'browser', on: false },
          { label: 'Google Drive', kind: 'tool', does: 'connector', on: true },
        ],
      },
      {
        id: 'work',
        label: 'Work',
        address: null,
        models: [
          { label: 'Default', path: [], names: null, openrouter: null, state: null },
          or('GPT-6.1 Sol', 'openai/gpt-6.1-sol'),
          or('GPT-6.1 Terra', 'openai/gpt-6.1-terra'),
          or('GPT-6 Astra', 'openai/gpt-6-astra'),
          or('GPT-6 Sol', 'openai/gpt-6-sol'),
          or('GPT-6 Luna', 'openai/gpt-6-luna'),
          or('GPT-5.6 Sol', 'openai/gpt-5.6-sol'),
          or('GPT-5.6 Terra', 'openai/gpt-5.6-terra'),
          or('GPT-5.6 Luna', 'openai/gpt-5.6-luna'),
        ],
        // The live catalog's Work effort is a ladder: model and level in one list, sent as written.
        limits: { inputChars: 120_000 },
        searchAlwaysOn: true,
        effort: { label: 'Power', kind: 'ladder', values: ['GPT-6 Luna High', 'GPT-6 Sol Medium', 'GPT-6 Sol High'], positions: null, notes: null },
        tools: [{ label: 'Web search', kind: 'tool', does: 'search' }],
        // §14.7: Work does not exist once the temporary chat is on: it answers in an ordinary chat.
        temporary: false,
        images: ['ordinary'],
      },
      // As the live catalog has it: ChatGPT's coding agent, `long`, no address of its own.
      { id: 'codex', label: 'Codex', address: null, long: true, temporary: false, models: [{ label: 'Default', path: [], names: null, openrouter: null, state: null }], effort: null, tools: [] },
    ],
  },
  {
    site: 'gemini.google.com',
    readAt: '2026-11-10T23:42:00Z',
    plan: 'Pro',
    modes: [
      {
        id: 'chat',
        label: 'Chat',
        address: null,
        models: [
          { label: 'Quick answers', path: [], names: '3.5 Flash-Lite', openrouter: 'google/gemini-3.5-flash-lite', state: null },
          { label: 'All-around help', path: [], names: '3.8 Flash', openrouter: 'google/gemini-3.8-flash', state: null },
          { label: 'Detailed research', path: [], names: '3.1 Pro', openrouter: null, state: null },
          { label: 'Code & analysis', path: [], names: '4 Argon', openrouter: 'google/gemini-4-argon', state: null },
          { label: 'Most complex work', path: [], names: '4 Carbon', openrouter: 'google/gemini-4-carbon', state: 'locked', lockedWhy: 'Upgrade to Google AI Ultra' },
        ],
        // §14.2: Gemini's Chat cannot turn its web search off; still offered.
        searchAlwaysOn: true,
        // §14.7 (856af31): `makes` came off; pictures come back from a temporary chat here.
        images: ['temporary'],
        takes: { kinds: ['image'], count: 1, bytes: 20 * 1024 * 1024, chats: ['temporary', 'ordinary'], mimes: ['image/png'] },
        effort: { label: 'Thinking level', values: ['Low', 'Medium', 'High'], positions: null, notes: { Low: 'Fast and efficient' } },
        // Video and music creation are listed in Gemini's Chat (the two new `does` words); one tool not classified yet. §14.10: Deep research takes a long run (takesLong).
        tools: [
          { label: 'Deep research', kind: 'harness', long: true, takesLong: true, does: 'research' },
          { label: 'Canvas', kind: 'tool', does: 'canvas' },
          { label: 'Create image', kind: 'tool', does: 'image' },
          { label: 'Create videos', kind: 'tool', does: 'video' },
          { label: 'Create music', kind: 'tool', does: 'audio' },
          { label: 'Guided learning', kind: 'tool' },
        ],
      },
      {
        id: 'task',
        label: 'Task',
        address: null,
        long: true,
        models: [
          { label: 'All-around help', path: [], names: '3.8 Flash', openrouter: 'google/gemini-3.8-flash', state: null },
          { label: 'Code & analysis', path: [], names: '4 Argon', openrouter: 'google/gemini-4-argon', state: null },
        ],
        effort: null,
        tools: [],
      },
    ],
  },
  {
    site: 'claude.ai',
    readAt: '2026-11-10T23:45:00Z',
    plan: 'Ultra',
    modes: [
      {
        id: 'chat',
        label: 'Claude',
        address: null,
        models: [
          or('Fable 5.2', 'anthropic/claude-fable-5.2'),
          or('Opus 5.5', 'anthropic/claude-opus-5.5'),
          or('Sonnet 5.5', 'anthropic/claude-sonnet-5.5'),
          or('Haiku 5.5', 'anthropic/claude-haiku-5.5'),
          { ...or('Opus 5', 'anthropic/claude-opus-5'), path: ['More models'] },
          { label: 'Opus 3', path: ['More models'], names: null, openrouter: null, state: null },
        ],
        effort: { label: 'Effort', values: ['Low', 'Medium', 'High', 'Extra', 'Max'], positions: null, notes: { Max: '4x or more usage' } },
        tools: [{ label: 'Research', kind: 'harness', long: true, does: 'research' }],
      },
      {
        id: 'code',
        label: 'Code',
        address: 'https://claude.ai/code',
        long: true,
        models: [or('Opus 5.5', 'anthropic/claude-opus-5.5'), or('Fable 5.2', 'anthropic/claude-fable-5.2')],
        effort: { label: 'Effort', values: ['Low', 'Medium', 'High', 'Extra', 'Max'], positions: null, notes: null },
        tools: [],
      },
    ],
  },
]

export const REFUSING_MESSAGE = 'claude.ai has a browser-control connector switched on (Claude in Chrome); a seat reads text other models wrote, so this mode is refused until it is off'
export const withRefusing = (cats: BridgeCatalog[]): BridgeCatalog[] =>
  cats.map((c) => (c.site !== 'claude.ai' ? c : { ...c, modes: c.modes.map((m) => (m.id === 'chat' ? { ...m, refusing: { kind: 'tools', message: REFUSING_MESSAGE } } : m)) }))

export const PROGRAM_FIXTURE_CATALOGS: BridgeCatalog[] = [
  {
    site: 'codex',
    kind: 'program',
    provider: 'openai',
    plan: 'Plus',
    parallel: 2,
    permissions: ['read-only', 'workspace-write', 'full access'],
    efforts: ['low', 'medium', 'high'],
    tools: [
      { label: 'Web search', does: 'search' },
      { label: 'Shell', does: 'shell' },
    ],
    levels: { 1: 'openai/gpt-6.1-terra', 5: 'openai/gpt-6-astra' },
    modes: [
      {
        id: 'exec',
        label: 'Exec',
        models: [or('GPT-6.1 Sol', 'openai/gpt-6.1-sol'), or('GPT-6.1 Terra', 'openai/gpt-6.1-terra'), or('GPT-6 Astra', 'openai/gpt-6-astra')],
      },
    ],
  },
  {
    site: 'claude-code',
    kind: 'program',
    provider: 'anthropic',
    plan: 'Max',
    parallel: 2,
    permissions: ['plan', 'default', 'acceptEdits', 'bypassPermissions'],
    efforts: ['low', 'medium', 'high', 'max'],
    tools: [
      { label: 'WebSearch', does: 'search' },
      { label: 'WebFetch', does: 'fetch' },
    ],
    modes: [
      {
        id: 'print',
        label: 'Print',
        models: [or('Opus 5.5', 'anthropic/claude-opus-5.5'), or('Sonnet 5.5', 'anthropic/claude-sonnet-5.5'), or('Haiku 5.5', 'anthropic/claude-haiku-5.5')],
      },
    ],
  },
]
