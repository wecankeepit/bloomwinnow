import type { Peer } from '../council/council'
import type { Artifact, Grade, RunEvent, TraceItem, Turn } from '../council/run-types'
import { PDF_B64, PDF_BYTES, PDF_SHA, PNG_B64, PNG_BYTES, PNG_SHA } from './artifact-bytes'
import { replay, secretary, sequence, type Draft, type Script } from './turn'

export type AgentsVariant = 'agents' | 'agents-late' | 'agents-stopped'
/** `agents-next`: the late run, and a third prompt sent while its picture is still being made: it joins under that one. */
export type AgentsFixture = AgentsVariant | 'agents-next'

const codex: Peer = { id: 'p1', role: 'council', color: '#ffe119', root: 'codex@bridge', route: 'exec', model: 'label:gpt-6.2-sol' }
const claude: Peer = { id: 'p2', role: 'council', color: '#fabed4', root: 'claude-code@bridge', route: 'print', model: 'label:Opus 5.5' }
const gravity: Peer = { id: 'p3', role: 'council', color: '#3cb44b', root: 'antigravity@bridge', route: 'program', model: 'label:Gemini 3.8 Flash' }
const film: Peer = { id: 'p4', role: 'council', color: '#42d4f4', root: 'fal@api', model: 'fal-ai/flux-2-pro' }

const FIRST_PROMPT = 'How many photos fit on a 1 TB drive?'
const PROMPT = 'Which is the safest way to back up our family photos? Make me a one-page checklist I can print.'

const ANSWER: Record<string, string> = {
  p3:
    'Keep three copies: the phone or computer you use, a drive at home, and one copy somewhere else. The copy most families miss is the one outside the house, because a fire or a theft takes the first two together.\n\n' +
    '## Checklist\n\n- Turn on automatic copying to one online account.\n- Once a month, plug in the drive and copy everything.\n- Once a year, open ten old photos from each copy.',
  p1:
    '**Two drives and one online copy, and test them once a year.** Drives fail without warning, so neither of the two should be the only one.\n\n1. Buy two drives of different makes.\n2. Keep one at a relative’s home and swap them every few months.\n3. Let the online account copy by itself.',
  p2:
    'Use the cloud first; a drive is the spare. An online account copies by itself, and that matters more than anything else, because the usual reason for a lost photo is a copy nobody made.\n\nA drive still helps when an account is locked or closed.',
}
const FINAL =
  '## Three copies, one of them outside your house\n\n- Keep the photos on the computer you use, on a drive at home and in one online account.\n- Turn on automatic copying, so nobody has to remember it.\n- Once a year, open ten old photos from each copy.'

const call = (at: number, name: string, args: object): TraceItem => ({ kind: 'call', at, name, text: JSON.stringify(args) })
const back = (at: number, name: string, text: string): TraceItem => ({ kind: 'output', at, name, text })
const status = (at: number, text: string): TraceItem => ({ kind: 'status', at, text })

const at = (eid: string, file: string) => `artifacts/fixture-uid/agents/${eid}/${file}`
const bytes = (s: string, type: string) => () => new Blob([Uint8Array.from(atob(s), (c) => c.charCodeAt(0))], { type })
/** The files' bytes, served from memory. */
export const AGENT_BLOBS: Record<string, () => Blob> = { [at('r2', 'a1.pdf')]: bytes(PDF_B64, 'application/pdf'), [at('r4', 'a1.png')]: bytes(PNG_B64, 'image/png') }
const CHECKLIST: Artifact = { id: 'a1', kind: 'pdf', mime: 'application/pdf', name: 'backup-checklist.pdf', bytes: PDF_BYTES, sha256: PDF_SHA, path: at('r2', 'a1.pdf'), source: { how: 'bridge', site: 'claude-code' }, meta: { pages: 1 } }
const STEPS = '# Checklist\n\n- One online account copies by itself.\n- Once a month: plug in the drive.\n'
const NOTE: Artifact = { id: 'a1', kind: 'text', mime: 'text/markdown', name: 'backup-checklist.md', bytes: STEPS.length, sha256: 'c0ffee'.repeat(10) + 'abcd', path: at('r3', 'a1.md'), source: { how: 'bridge', site: 'antigravity' }, text: STEPS }
const PICTURE: Artifact = { id: 'a1', kind: 'image', mime: 'image/png', name: 'three-copies.png', bytes: PNG_BYTES, sha256: PNG_SHA, path: at('r4', 'a1.png'), source: { how: 'url', from: 'v3.fal.media' }, meta: { width: 120, height: 80 } }

function ask(p: Peer, step: 'respond' | 'grade' | 'synthesize', id: string, sent: number, taken: number, recv: number, text: string, trace: TraceItem[] = [], more: Partial<Draft> = {}): Draft {
  const site = p.root!.replace('@bridge', '')
  const model = p.model!
  const calls = trace.filter((t) => t.kind === 'call').length
  return {
    id,
    step,
    from: step === 'respond' ? { role: 'user', label: 'you' } : { role: 'council', peerId: p.id, label: site },
    to: { path: `${site}/bridge@${p.route}/${model}`, model, host: site, peerId: p.id },
    sent,
    taken,
    recv,
    status: 'ok',
    keyOwner: 'user',
    attempt: 1,
    request: { endpoint: `bridge:${site}`, raw: JSON.stringify({ site, mode: p.route, model, input: step === 'respond' ? PROMPT : `(${step})` }, null, 2), messages: [{ role: 'user', content: step === 'respond' ? PROMPT : `(the ${step} request)` }], params: {} },
    response: { text, finish: 'stop' },
    bridge: { requestId: `q-${id}`, site, mode: p.route!, by: { site, mode: p.route, modelLabel: model.replace('label:', '') }, finish: 'stop' },
    ...(trace.length ? { trace, loops: calls + 1, toolCalls: calls } : {}),
    ...more,
  }
}

/** The secretary's check of one answer. */
const check = (id: string, forEventId: string, peerId: string, sent: number, recv: number, kind: 'answer' | 'question' = 'answer', reply?: string): Draft => ({
  id,
  step: 'gate',
  from: { role: 'secretary', peerId: 's', label: 'secretary' },
  to: { path: `openrouter.com/${secretary.model}`, model: secretary.model!, host: 'openrouter.com', peerId: 's' },
  sent,
  recv,
  status: 'ok',
  keyOwner: 'bloomwinnow',
  attempt: 1,
  request: { messages: [{ role: 'user', content: '(is this an answer?)' }], params: { temperature: 0, max_tokens: 1000 } },
  response: { text: JSON.stringify({ kind }), usage: { prompt: 300, completion: 20, cost: 0 }, finish: 'stop' },
  parsed: { gate: { peerId, forEventId, kind, reason: kind === 'answer' ? 'answers the question' : 'asks the user something', ...(reply ? { reply } : {}) } },
})

const grades = (p: Peer, given: [string, Grade, string, string][]): Partial<Draft> => ({
  parsed: { graderPeerId: p.id, grades: given.map(([peerId, grade, favorable, unfavorable], i) => ({ label: String(i + 1), peerId, grade, favorable, unfavorable, ...(peerId === p.id ? { selfGrade: true } : {}) })) },
})

const GRAVITY_TRACE = [
  status(3_000, 'opened'),
  call(9_000, 'google_web_search', { query: 'photo backup 3 copies rule' }),
  back(12_000, 'google_web_search', '6 results'),
  call(21_000, 'web_fetch', { url: 'https://www.example.org/keeping-photos' }),
  back(24_000, 'web_fetch', 'A page about keeping photos.'),
  call(40_000, 'google_web_search', { query: 'how often do hard drives fail' }),
  back(43_000, 'google_web_search', '8 results'),
  call(60_000, 'write_file', { path: '/work/backup-checklist.md' }),
  back(61_000, 'write_file', 'written'),
]
const CODEX_TRACE = [
  { kind: 'reasoning' as const, at: 6_000, text: 'Compare the ways to keep photos, then write a checklist.' },
  call(30_000, 'web_search', { query: 'family photo backup two drives' }),
  back(34_000, 'web_search', '5 results'),
  call(90_000, 'shell', { command: 'python3 make_page.py' }),
  back(95_000, 'shell', 'done'),
  call(180_000, 'apply_patch', { path: 'checklist.html' }),
]
const CLAUDE_TRACE = [
  call(3_000, 'WebSearch', { query: 'photo backup' }),
  back(8_000, 'WebSearch', '9 results'),
  ...Array.from({ length: 12 }, (_, i) => call(20_000 + i * 22_000, i % 3 === 2 ? 'Bash' : 'WebFetch', i % 3 === 2 ? { command: 'ls' } : { url: `https://site${i}.example.com/a` })),
  call(290_000, 'Write', { file_path: '/work/checklist.pdf' }),
]

const three = [codex, claude, gravity]

const RUN: Draft[] = [
  ask(codex, 'respond', 'r1', 700, 2_000, 247_000, ANSWER.p1!, CODEX_TRACE),
  ask(claude, 'respond', 'r2', 720, 1_500, 395_000, ANSWER.p2!, CLAUDE_TRACE, { response: { text: ANSWER.p2!, finish: 'stop', artifacts: [CHECKLIST] } }),
  ask(gravity, 'respond', 'r3', 740, 5_000, 86_000, ANSWER.p3!, GRAVITY_TRACE, { response: { text: ANSWER.p3!, finish: 'stop', artifacts: [NOTE] } }),
  check('c3', 'r3', 'p3', 86_100, 87_600),
  check('c1', 'r1', 'p1', 247_100, 248_900),
  check('c2', 'r2', 'p2', 395_100, 396_300),
  ask(codex, 'grade', 'x1', 396_500, 397_000, 420_000, '[grades]', [], grades(codex, [['p1', 'A', 'Clear steps.', 'Long.'], ['p2', 'A', 'Puts what matters first.', 'Few steps.'], ['p3', 'B', 'Good checklist.', 'No word on locked accounts.']])),
  ask(claude, 'grade', 'x2', 396_520, 397_000, 433_000, '[grades]', [], grades(claude, [['p1', 'B', 'Testing once a year is right.', 'Two drives are a lot to ask.'], ['p2', 'A', 'Honest about why photos get lost.', 'Short.'], ['p3', 'B', 'Easy to print.', 'Monthly copying is often forgotten.']])),
  ask(gravity, 'grade', 'x3', 396_540, 397_000, 411_000, '[grades]', [], grades(gravity, [['p1', 'B', 'Practical.', 'Swapping drives is a chore.'], ['p2', 'A', 'The best reason of the three.', 'No checklist.'], ['p3', 'A', 'Complete.', 'None.']])),
  ask(claude, 'synthesize', 's2', 433_400, 434_000, 470_000, FINAL),
]

const rank = (peerId: string, n: number, majorityGrade: Grade, g: Record<string, Grade>) => ({ peerId, model: three.find((p) => p.id === peerId)!.model!, rank: n, majorityGrade, grades: g })

const SCRIPT: Script = {
  prompt: PROMPT,
  peers: three,
  level: 2,
  events: sequence(RUN),
  // Between its legs the turn is parked: it waits for the computers (§14.4).
  status: (ms) => (ms < 300 ? 'queued' : ms < 4_000 ? 'responding' : ms < 396_400 ? 'parked' : ms < 433_200 ? 'grading' : ms < 470_300 ? 'synthesizing' : 'done'),
  end: 470_300,
  final: {
    ranking: [rank('p2', 1, 'A', { p1: 'A', p3: 'A' }), rank('p3', 2, 'B', { p1: 'B', p2: 'B' }), rank('p1', 3, 'B', { p2: 'B', p3: 'B' })],
    synthesis: { text: FINAL, writerPeerId: 'p2', model: claude.model!, eventId: 's2' },
  },
}

const STOPPED: Script = {
  ...SCRIPT,
  events: sequence([
    ...RUN.slice(0, 1),
    { ...ask(claude, 'respond', 'r2', 720, 1_500, 300_000, '', CLAUDE_TRACE), status: 'error', error: 'bridge: the turn was cancelled' },
    ...RUN.slice(2, 5),
  ]),
  status: (ms) => (ms < 4_000 ? 'responding' : ms < 300_000 ? 'parked' : 'error'),
  end: 300_000,
  final: { error: 'cancelled', cancelRequested: true },
}

const QUESTION = 'Do you want the checklist for a phone or for a computer?'
const OUT = 'bridge: unavailable: the plan is used up until 18:00'
const LATE_AT = 700_000

const LATE: Script = {
  ...SCRIPT,
  peers: [codex, claude, gravity, film],
  events: sequence([
    { ...ask(codex, 'respond', 'r1', 700, 2_000, 9_000, ''), status: 'error', error: OUT },
    ask(claude, 'respond', 'r2', 720, 1_500, 100_000, QUESTION),
    RUN[2]!,
    {
      ...ask(film, 'respond', 'r4', 750, 751, LATE_AT, ''),
      bridge: undefined,
      status: 'awaiting',
      request: { endpoint: 'fal:queue/fal-ai/flux-2-pro', messages: [{ role: 'user', content: PROMPT }], params: {} },
      awaiting: { provider: 'fal', jobId: 'job-1', since: 750, giveUpAt: 2_400_000, mayBill: false, note: 'fal is still making this picture.' },
    } as Draft,
    RUN[3]!,
    check('c2q', 'r2', 'p2', 100_100, 101_500, 'question', 'For both; keep it to one page.'),
    { ...ask(claude, 'respond', 'r2b', 101_600, 102_000, 200_000, ANSWER.p2!), attempt: 2, from: { role: 'secretary', peerId: 's', label: 'secretary' } },
    check('c2', 'r2b', 'p2', 200_100, 201_000),
    { ...RUN[7]!, sent: 201_500, taken: 202_000, recv: 230_000 },
    { ...RUN[8]!, sent: 201_520, taken: 202_000, recv: 220_000 },
    { ...RUN[9]!, sent: 230_400, taken: 231_000, recv: 260_000 },
  ]),
  status: (ms) => (ms < 4_000 ? 'responding' : ms < 201_400 ? 'parked' : ms < 230_200 ? 'grading' : ms < 260_300 ? 'synthesizing' : 'done'),
  end: 260_300,
  final: {
    ranking: [rank('p2', 1, 'A', { p3: 'A' }), rank('p3', 2, 'B', { p2: 'B' })],
    synthesis: SCRIPT.final.synthesis!,
    dropped: [{ peerId: 'p1', kind: 'error', reason: OUT, eventId: 'r1' }],
    generating: [{ peerId: 'p4', eventId: 'r4' }],
  },
}

const SCRIPTS: Record<AgentsVariant, Script> = { agents: SCRIPT, 'agents-late': LATE, 'agents-stopped': STOPPED }

/** The finished prompt before it: one seat, so nothing was graded. */
const EARLIER: Script = {
  prompt: FIRST_PROMPT,
  peers: [codex],
  level: 1,
  events: sequence([ask(codex, 'respond', 'e1', 300, 900, 14_000, 'About 250,000, at 4 MB a photo. Videos take far more room: an hour is about 6 GB.'), check('ec1', 'e1', 'p1', 14_100, 15_000)]),
  status: () => 'done',
  end: 15_100,
  final: { ranking: [{ peerId: 'p1', model: codex.model!, rank: 1, grades: {} }] },
}

/** When the third prompt of `agents-next` is sent: the picture comes between its first and second answer. */
const NEXT_AT = 500_000
export const agentsDuration = (v: AgentsFixture) => (v === 'agents-next' ? NEXT_AT + SCRIPT.end : v === 'agents-late' ? LATE_AT : SCRIPTS[v].end) + 3_000

/** The run alone, `ms` after go. */
export function agentRun(ms: number, T0: number, v: AgentsVariant): { turn: Turn; events: (RunEvent & { id: string })[] } {
  const r = replay(SCRIPTS[v], ms, T0)
  if (v !== 'agents-late') return { turn: { ...r.turn, seq: 2 }, events: r.events }
  // §13.6: a video's job is recorded as still running once respond ends; the sweep settles its event in place.
  const stored = ms >= LATE_AT
  return {
    turn: { ...r.turn, seq: 2, ...(ms > 5_000 ? { generating: [{ peerId: 'p4', eventId: 'r4', ...(stored ? { outcome: 'stored' as const } : {}) }] } : {}) },
    events: r.events.map((e) => {
      if (e.id !== 'r4') return e
      const { receivedAt: _r, ...open } = e
      const awaiting = { provider: 'fal' as const, jobId: 'job-1', since: T0 + 750, giveUpAt: T0 + 2_400_000, mayBill: false, note: 'fal is still making this picture.' }
      return stored
        ? { ...open, status: 'ok' as const, receivedAt: T0 + LATE_AT, awaiting, late: { outcome: 'stored' as const, at: T0 + LATE_AT, note: 'stored' }, response: { text: '', artifacts: [PICTURE] } }
        : { ...open, status: 'awaiting' as const, awaiting, response: { text: '' } }
    }),
  }
}

const third = (ms: number, T0: number) => {
  const r = agentRun(ms, T0, 'agents')
  return { ...r, turn: { ...r.turn, seq: 3 } }
}

/** The conversation `ms` after the second prompt's go. */
export function agentsAt(ms: number, T0: number, v: AgentsFixture) {
  return [
    { id: 't0', ...replay(EARLIER, 60_000, T0 - 3_600_000) },
    { id: 't1', ...agentRun(ms, T0, v === 'agents-next' ? 'agents-late' : v) },
    ...(v === 'agents-next' && ms >= NEXT_AT ? [{ id: 't2', ...third(ms - NEXT_AT, T0 + NEXT_AT) }] : []),
  ]
}
