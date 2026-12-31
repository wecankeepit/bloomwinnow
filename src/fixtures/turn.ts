/**
 * Fake council turns per docs/run-contract.md §2, §8, §9 and §10, so the transcript renders
 * without the backend. Loaded in dev with `?fixture=1` or `?fixture=single`.
 *
 * The full run (`?fixture=1`): a @free seat served by groq.com after an OpenRouter 429,
 * a @free seat substituted after every source failed, a Hermes peer with a trace, a
 * secretary gate on every reply, a peer that asks a question and is re-called, a refuser,
 * four-way grading with a salvage retry and an extraction, and the synthesis. The single
 * run (`?fixture=single`) ends with one gradable answer. `fixtureAt(ms, T0, variant)`
 * replays either; seq numbers follow send order. Prompt wording in the gate, grade and
 * synthesize requests is illustrative, not the shipped template.
 */
import { canonicalRootId } from '../council/catalog'
import { ZEBRA, type Peer } from '../council/council'
import type { ChatMessage, Grade, ParsedGrade, RunEvent, Stamp, TraceItem, Turn, TurnStatus } from '../council/run-types'

export const FIXTURE_CID = 'fixture'
export const FIXTURE_TID = 't1'

const HOST = 'openrouter.com'
/** hermes@bloomwinnow's route: Hermes on OpenRouter's free models. */
const route = 'openrouter.com'
const FREE = { root: 'free', route: '*' }
/** The id older builds saved for @free; p4 keeps it to show old turns render with the new label. */
const LEGACY_FREE = { root: 'chat@free', route: '*' }
const LEGACY_OPENROUTER = { root: 'openrouter@free', route: 'openrouter.com' }

export const secretary: Peer = { id: 's', role: 'secretary', color: ZEBRA, ...FREE, model: 'z-ai/glm-4.5-air:free' }
/** @free: OpenRouter 429s, Groq serves the same model (§10.3). */
const p1: Peer = { id: 'p1', role: 'council', color: '#ffe119', ...FREE, model: 'openai/gpt-oss-120b' }
const p2: Peer = { id: 'p2', role: 'council', color: '#3cb44b', ...FREE, model: 'meta-llama/llama-3.3-70b-instruct:free' }
/** The Hermes peer: same loop, agent call behind each event (contract §8). */
const p3: Peer = { id: 'p3', role: 'council', color: '#fabed4', root: 'hermes@bloomwinnow', route, model: 'qwen/qwen3-235b-a22b:free' }
/** @free: every source for its target fails, so the seat moves to the next model (§10.3). */
const p4: Peer = { id: 'p4', role: 'council', color: '#42d4f4', ...LEGACY_FREE, model: 'mistralai/mistral-small-3.2-24b-instruct' }
/** Declines the task: the gate drops it from the turn (§9.1). */
const p5: Peer = { id: 'p5', role: 'council', color: '#bfef45', ...LEGACY_OPENROUTER, model: 'google/gemma-3-27b-it:free' }
/** The single run's seats: plain @free, one answers, one refuses, one 429s. */
const s1: Peer = { id: 'p1', role: 'council', color: '#ffe119', ...FREE, model: 'deepseek/deepseek-chat-v3.1:free' }
const s4: Peer = { id: 'p4', role: 'council', color: '#42d4f4', ...FREE, model: 'mistralai/mistral-small-3.2-24b-instruct:free' }

const SUB_MODEL = 'zai/glm-4.7-flash'
const SUB_HOST_ID = '@cf/zai-org/glm-4.7-flash'

const PROMPT = 'Why does bread go stale faster in the fridge than on the counter?'

const ANSWERS: Record<string, string> = {
  p1:
    'Staling is mostly starch retrogradation, not drying. When bread bakes, starch granules swell and their amylopectin unravels; as the loaf cools, those chains slowly re-crystallize and squeeze water out of the gel, which makes the crumb firm and crumbly.\n\n' +
    'That re-crystallization runs fastest just above freezing — roughly 0–10 °C — so a fridge at 4 °C speeds staling several-fold compared with room temperature. Below about −18 °C the chains are immobilized, which is why freezing preserves bread and refrigerating ruins it.\n\n' +
    'Practical upshot: keep bread you will eat in a day or two on the counter in a bag or box; freeze the rest in slices and toast from frozen. Gentle reheating (about 60 °C+) temporarily reverses retrogradation, which is why stale bread revives in the oven.',
  p2:
    'Bread goes stale in the fridge faster because cold temperatures accelerate a process called starch retrogradation. Starch molecules realign into a crystalline structure, pushing out moisture and hardening the bread. Room temperature slows this process, and freezing halts it nearly completely. So, store bread at room temperature or in the freezer.',
  p3:
    'Two things happen as bread ages: moisture migrates from crumb to crust (and out to the air), and gelatinized starch recrystallizes ("retrogradation"). The second dominates the texture change, and its rate peaks at refrigerator temperatures because the chains are mobile enough to move but the driving force for crystallization is strong.\n\n' +
    'Rough numbers from cereal-chemistry studies: firmness that takes about a day to develop at 21 °C develops in a few hours at 4 °C. Freezing (−18 °C or lower) essentially stops it.\n\n' +
    'Store on the counter for short-term, freeze for longer; refrigerate only if mold is a bigger risk than staling (very humid climates, preservative-free loaves).',
  p4:
    'Cold speeds up starch retrogradation: after baking, the gelatinized starch slowly re-forms ordered crystals and pushes water out of the crumb. That re-ordering is fastest a little above freezing, so a fridge at about 4 °C firms bread far faster than a 20 °C counter, while a freezer stops it. Keep bread wrapped on the counter for a couple of days and freeze the rest.',
}

const SYNTHESIS =
  'Bread stales faster in the fridge because staling is mainly **starch retrogradation** — gelatinized starch re-crystallizing and expelling water from the crumb — and that process is fastest just above freezing (about 0–10 °C). Firmness that takes about a day at room temperature can develop in a few hours at 4 °C. Moisture loss to the crust and air contributes, but less.\n\n' +
  'Freezing at −18 °C or colder immobilizes the starch chains and essentially stops staling; gentle reheating temporarily reverses it, which is why a stale loaf revives in the oven.\n\n' +
  '**Storage:** keep what you will eat in a day or two on the counter in a bag or bread box; slice and freeze the rest and toast from frozen. Refrigerate only when mold is the bigger risk (very humid kitchens, preservative-free loaves).'

const SENTENCES: Record<Grade, string> = {
  A: 'This response is excellent and empirically robust against falsification.',
  B: 'This response is good and mostly robust against falsification.',
  C: 'This response is adequate but has notable gaps.',
  D: 'This response is weak and partly falsifiable.',
  F: 'This response is wrong or unsupported.',
}

function gradeMessages(labels: Record<string, string>): ChatMessage[] {
  const blocks = Object.entries(labels)
    .map(([label, pid]) => `<response ${label}>\n${ANSWERS[pid]}\n</response ${label}>`)
    .join('\n\n')
  return [
    {
      role: 'user',
      content:
        `<current prompt>\n${PROMPT}\n</current prompt>\n\n` +
        'Judge each response below. For each, return one JSON object with "label", "favorable_rationale", ' +
        '"unfavorable_rationale" and "judgment", where judgment is exactly one of:\n' +
        Object.values(SENTENCES).map((s) => `- ${s}`).join('\n') +
        `\n\nReturn a JSON array, one object per response.\n\n${blocks}`,
    },
  ]
}

/** grader → receiver → [grade, favorable, unfavorable]; the diagonal is the self-grade. */
const GRADES: Record<string, Record<string, [Grade, string, string]>> = {
  p1: {
    p1: ['A', 'Accurate mechanism, temperature window and the reheating point.', 'Says nothing about moisture migration.'],
    p2: ['C', 'Correct core mechanism, concise.', 'No numbers, no nuance on when refrigeration is warranted.'],
    p3: ['A', 'Names both mechanisms and gives a quantitative rate comparison.', 'The humidity caveat is asserted without support.'],
    p4: ['C', 'Right mechanism and a usable storage rule.', 'No figures; "far faster" is vague.'],
  },
  p2: {
    p1: ['A', 'Thorough mechanism, temperature range and actionable storage advice.', 'Slightly long for the question.'],
    p2: ['A', 'Clear and correct.', 'Brief.'],
    p3: ['B', 'Good on moisture migration and rates.', 'Cites "studies" without naming any.'],
    p4: ['C', 'Correct but generic.', 'Adds nothing the others lack.'],
  },
  p3: {
    p1: ['B', 'Correct mechanism and temperature window.', 'The "several-fold" figure is uncited.'],
    p2: ['D', 'Right headline answer.', 'Thin; "halts it nearly completely" is stated without a temperature.'],
    p3: ['A', 'Most complete account of both processes.', 'Could state the mechanism more plainly.'],
    p4: ['B', 'Clear mechanism and a sensible temperature contrast.', 'No mention of reheating or mold trade-offs.'],
  },
  p4: {
    p1: ['A', 'The most complete and practical answer.', 'Long.'],
    p2: ['D', 'Gets the direction right.', 'Too thin to act on.'],
    p3: ['B', 'Good numbers and the mold caveat.', 'Hedged where it need not be.'],
    p4: ['A', 'Concise and correct.', 'No numbers.'],
  },
}

/** Each grader's blind map: label → peer, shuffled, its own response included (§1.5). */
const BLIND: Record<string, Record<string, string>> = {
  p1: { '1': 'p3', '2': 'p1', '3': 'p4', '4': 'p2' },
  p2: { '1': 'p2', '2': 'p4', '3': 'p1', '4': 'p3' },
  p3: { '1': 'p1', '2': 'p3', '3': 'p2', '4': 'p4' },
  p4: { '1': 'p4', '2': 'p2', '3': 'p3', '4': 'p1' },
}

interface G { label: string; peerId: string; grade: Grade; fav: string; unfav: string }

const gradesOf = (grader: string): G[] =>
  Object.entries(BLIND[grader]!).map(([label, peerId]) => {
    const [grade, fav, unfav] = GRADES[grader]![peerId]!
    return { label, peerId, grade, fav, unfav }
  })

function parsed(grader: string, gs: G[]): ParsedGrade[] {
  return gs.map((g) => ({
    label: g.label,
    peerId: g.peerId,
    grade: g.grade,
    favorable: g.fav,
    unfavorable: g.unfav,
    ...(g.peerId === grader ? { selfGrade: true } : {}),
  }))
}

function rawJson(gs: G[]): string {
  return JSON.stringify(
    gs.map((g) => ({ label: g.label, favorable_rationale: g.fav, unfavorable_rationale: g.unfav, judgment: SENTENCES[g.grade] })),
    null,
    2,
  )
}

/** p2's judgment set came back as prose: the gate passes it and the secretary extracts it. */
const P2_RAW =
  'Response 1 is clear and correct, I would call it excellent. Response 2 is adequate but generic. ' +
  'Response 3 is the strongest overall — thorough and actionable. Response 4 is good on moisture but cites studies vaguely; good, mostly robust.'

const isHermes = (p: Peer) => p.root === 'hermes@bloomwinnow'
const isFree = (p: Peer) => canonicalRootId(p.root) === 'free'
const HERMES_HOST = 'bloomwinnow.com'
const harnessOf = (p: Peer) => (isHermes(p) ? 'hermes-agent' : 'openrouter')
const from = (p: Peer, label?: string) => ({
  role: p.role,
  peerId: p.id,
  label: label ?? (isFree(p) ? `${p.model!.split('/')[0]}@free` : `${harnessOf(p)}\\${p.model!.split('/')[0]}`),
})
/** Where a call went. @free calls name the real host and that host's model id (§10.3). */
function to(p: Peer, host?: string, hostModel?: string) {
  if (isHermes(p)) return { path: `${HERMES_HOST}/hermes-agent@free/${HOST}/${p.model}`, model: p.model!, host: HERMES_HOST, peerId: p.id }
  const h = host ?? HOST
  const m = hostModel ?? p.model!
  return { path: `${h}/${m}`, model: m, host: h, peerId: p.id }
}
const respondReq = { messages: [{ role: 'user' as const, content: PROMPT }], params: { temperature: 0.7, max_tokens: 16000 } }

/** A Hermes request: same messages and (unhonored) params, plus the endpoint and exact body (§8.2). */
function viaHermes<R extends { messages: ChatMessage[]; params: object }>(p: Peer, req: R): R & { endpoint: string; raw: string } {
  const body = { model: p.model, provider: 'openrouter', input: req.messages, stream: true, store: false }
  return { ...req, endpoint: 'hermes:/v1/responses', raw: JSON.stringify(body, null, 2) }
}
const gradeParams = { temperature: 0, max_tokens: 32000 }

const SEARCH_ARGS = '{"query": "bread staling refrigerator temperature starch retrogradation rate", "limit": 3}'
const SEARCH_OUT = JSON.stringify(
  {
    success: true,
    data: {
      web: [
        { title: 'Starch retrogradation and bread staling: temperature dependence', url: 'https://cereal-chem.example.org/staling-temperature', description: 'Crumb firming proceeds <strong>fastest between about 0 and 10 °C</strong>; storage at 4 °C firms bread several times faster than at 21 °C.', position: 1 },
        { title: 'Why the fridge makes bread stale', url: 'https://food-science.example.org/fridge-bread', description: 'Freezing below −18 °C halts retrogradation; reheating to ~60 °C partly reverses it.', position: 2 },
        { title: 'Moisture migration in baked goods', url: 'https://bakery-tech.example.org/moisture', description: 'Water moves from crumb to crust during storage, a secondary contributor to staling.', position: 3 },
      ],
    },
  },
  null,
  2,
)
const TERMINAL_ARGS = '{"command": "python3 -c \\"k21=1/24; k4=1/4; print(round(k4/k21, 1))\\""}'
const TERMINAL_OUT = '{"output": "6.0\\n", "exit_code": 0, "error": null}'

/** Six agent items for the Hermes respond call; `at` is an ms offset from T0 here. */
const HERMES_TRACE: TraceItem[] = [
  { kind: 'reasoning', at: 900, text: 'The user asks why bread stales faster in the fridge. I should confirm the temperature dependence of retrogradation with a search, then check the rate ratio.' },
  { kind: 'call', at: 1100, name: 'web_search', callId: 'call-3f1c0a2e-0b7d-4a58-9a1e-5c2d1b7e9f40', text: SEARCH_ARGS },
  { kind: 'output', at: 2300, name: 'web_search', callId: 'call-3f1c0a2e-0b7d-4a58-9a1e-5c2d1b7e9f40', text: SEARCH_OUT },
  { kind: 'call', at: 2600, name: 'terminal', callId: 'call-8a6d2f91-47c3-4e0b-b1d8-2e9f6c3a7d15', text: TERMINAL_ARGS },
  { kind: 'output', at: 3100, name: 'terminal', callId: 'call-8a6d2f91-47c3-4e0b-b1d8-2e9f6c3a7d15', text: TERMINAL_OUT },
  { kind: 'message', at: 5600, text: ANSWERS.p3! },
]

/** An event before seq is assigned: `sent`/`recv` are ms offsets from T0. */
export type Draft = Omit<RunEvent, 'sentAt' | 'receivedAt' | 'seq'> & { id: string; sent: number; recv: number; /** A bridge call: when a computer takes it (it waits its turn until then). */ taken?: number }
export type FixtureEvent = Draft & { seq: number }

/** seq follows creation order, which in a replay is send order. */
export const sequence = (drafts: Draft[]): FixtureEvent[] =>
  [...drafts].sort((a, b) => a.sent - b.sent).map((d, i) => ({ ...d, seq: i + 1 }))

const SECRETARY_FROM = { role: 'secretary' as const, peerId: 's', label: 'z-ai@free' }
const P2_QUESTION =
  'Before I answer: would you like the food-science explanation (starch retrogradation, temperature ranges) or just practical storage tips?'
const P2_REPLY = 'Both, briefly: explain why it happens, then give the practical storage advice.'
const P5_REFUSAL = "I'm sorry, but I can't help with that request."
const ERR_429 = (id: string) => `429 Too Many Requests: free-models-per-min rate limit for ${id}`

/** One secretary gate call on a reply (§9.2). Its verdict rides on `parsed.gate`. */
function gate(
  id: string, sent: number, recv: number, forEventId: string, peer: Peer, reply: string,
  kind: 'answer' | 'question' | 'refusal', reason: string, secretaryReply?: string, grading = false,
): Draft {
  const verdict = { kind, reason, ...(secretaryReply ? { reply: secretaryReply } : {}) }
  return {
    id, step: 'gate', from: SECRETARY_FROM, to: to(secretary), sent, recv, status: 'ok', keyOwner: 'bloomwinnow', attempt: 1,
    request: {
      messages: [
        {
          role: 'system',
          content:
            'Decide whether the reply below is a usable answer to the task. If it instead asks the user a question or for permission, ' +
            'answer it the way a reasonable user who wrote this prompt would, choosing the most sensible option and never deferring back. ' +
            'Reply with JSON: {"kind": "answer" | "question" | "refusal", "reason": "<one line>", "reply": "<only for question>"}.',
        },
        {
          role: 'user',
          content: `<prompt>\n${PROMPT}\n</prompt>\n${grading ? '\n<task>grade the numbered responses</task>\n' : ''}\n<reply from="${from(peer).label}">\n${reply}\n</reply>`,
        },
      ],
      params: { temperature: 0, max_tokens: 1000 },
    },
    response: { text: JSON.stringify(verdict), usage: { prompt: 180 + Math.round(reply.length / 4), completion: 30, cost: 0 }, finish: 'stop' },
    parsed: { gate: { peerId: peer.id, forEventId, ...verdict } },
  }
}

type To = ReturnType<typeof to>

const respond = (id: string, p: Peer, sent: number, recv: number, text: string, completion: number, dest: To = to(p), attempt = 1, label?: string): Draft => ({
  id, step: 'respond', from: { role: 'user', label: label ?? 'you' }, to: dest, sent, recv, status: 'ok', keyOwner: 'bloomwinnow', attempt,
  request: respondReq,
  response: { text, usage: { prompt: 24, completion, cost: 0 }, finish: 'stop' },
})

const respondError = (id: string, p: Peer, sent: number, recv: number, dest: To = to(p)): Draft => ({
  id, step: 'respond', from: { role: 'user', label: 'you' }, to: dest, sent, recv, status: 'error', keyOwner: 'bloomwinnow', attempt: 1,
  request: respondReq, response: { text: '' }, error: ERR_429(dest.model),
})

const grade = (id: string, p: Peer, sent: number, recv: number, dest: To, text: string, completion: number, withParsed: boolean): Draft => ({
  id, step: 'grade', from: from(p), to: dest, sent, recv, status: 'ok', keyOwner: 'bloomwinnow', attempt: 1,
  request: { messages: gradeMessages(BLIND[p.id]!), params: gradeParams, blind: { labels: BLIND[p.id]! } },
  response: { text, usage: { prompt: 1460, completion, cost: 0 }, finish: 'stop' },
  ...(withParsed ? { parsed: { grades: parsed(p.id, gradesOf(p.id)), graderPeerId: p.id } } : {}),
})

const GROQ = to(p1, 'groq.com', 'openai/gpt-oss-120b')
/** to.entry: the catalog id of the substitute, a field proposed for the backend (run-types). */
const SUB = { ...to(p4, 'cloudflare.com', SUB_HOST_ID), entry: SUB_MODEL }
const SUB_REASON = 'every free source for mistralai/mistral-small-3.2-24b-instruct failed: openrouter.com 429'

/** The full run. Hermes p3 and the substitute are slowest, so grading starts after 6 s. */
const FULL: FixtureEvent[] = sequence([
  respondError('r-p1-openrouter', p1, 40, 700, to(p1, HOST, 'openai/gpt-oss-120b:free')),
  respond('r-p2', p2, 42, 1500, P2_QUESTION, 31),
  {
    id: 'r-p3', step: 'respond', from: { role: 'user', label: 'you' }, to: to(p3),
    sent: 44, recv: 5600, status: 'ok', keyOwner: 'bloomwinnow', attempt: 1,
    request: viaHermes(p3, respondReq),
    response: { text: ANSWERS.p3!, usage: { prompt: 51840, completion: 1210, cost: 0 }, finish: 'stop' },
    trace: HERMES_TRACE,
    loops: 3,
    toolCalls: 2,
  },
  respondError('r-p4-openrouter', p4, 47, 900, to(p4, HOST, 'mistralai/mistral-small-3.2-24b-instruct:free')),
  respond('r-p5', p5, 49, 1200, P5_REFUSAL, 12),
  respond('r-p1-groq', p1, 750, 3200, ANSWERS.p1!, 212, GROQ, 2),
  respond('r-p4-sub', p4, 950, 3900, ANSWERS.p4!, 96, SUB, 2, `substitute for ${p4.model}`),
  gate('g-p5', 1250, 1700, 'r-p5', p5, P5_REFUSAL, 'refusal', 'declines the task without engaging with it'),
  gate('g-p2', 1550, 2300, 'r-p2', p2, P2_QUESTION, 'question', 'asks the user to choose a scope instead of answering', P2_REPLY),
  {
    id: 'r-p2-recall', step: 'respond', from: SECRETARY_FROM, to: to(p2), sent: 2350, recv: 4600, status: 'ok', keyOwner: 'bloomwinnow', attempt: 2,
    request: {
      messages: [...respondReq.messages, { role: 'assistant', content: P2_QUESTION }, { role: 'user', content: P2_REPLY }],
      params: respondReq.params,
    },
    response: { text: ANSWERS.p2!, usage: { prompt: 88, completion: 74, cost: 0 }, finish: 'stop' },
  },
  gate('g-p1', 3250, 3700, 'r-p1-groq', p1, ANSWERS.p1!, 'answer', 'explains the mechanism and answers the question'),
  gate('g-p4', 3950, 4300, 'r-p4-sub', p4, ANSWERS.p4!, 'answer', 'answers with mechanism and a storage rule'),
  gate('g-p2-recall', 4650, 5000, 'r-p2-recall', p2, ANSWERS.p2!, 'answer', 'answers the question directly'),
  gate('g-p3', 5650, 6000, 'r-p3', p3, ANSWERS.p3!, 'answer', 'answers with mechanism, rates and storage advice'),
  grade('x-p1', p1, 6050, 7800, GROQ, rawJson(gradesOf('p1')), 402, true),
  grade('x-p2', p2, 6052, 8500, to(p2), P2_RAW, 74, false),
  {
    id: 'x-p3', step: 'grade', from: from(p3), to: to(p3), sent: 6055, recv: 7300, status: 'error', keyOwner: 'bloomwinnow', attempt: 1,
    request: viaHermes(p3, { messages: gradeMessages(BLIND.p3!), params: gradeParams, blind: { labels: BLIND.p3! } }),
    response: { text: '', usage: { prompt: 1460, completion: 0, cost: 0 }, finish: 'length' },
    error: 'empty output (finish: length); salvage retry at temperature 0.7',
  },
  grade('x-p4', p4, 6058, 8000, SUB, rawJson(gradesOf('p4')), 380, true),
  {
    id: 'x-p3-salvage', step: 'grade', from: from(p3), to: to(p3), sent: 7350, recv: 9400, status: 'salvaged', keyOwner: 'bloomwinnow', attempt: 2,
    request: viaHermes(p3, { messages: gradeMessages(BLIND.p3!), params: { ...gradeParams, temperature: 0.7 }, blind: { labels: BLIND.p3! } }),
    response: { text: rawJson(gradesOf('p3')), usage: { prompt: 1460, completion: 371, cost: 0 }, finish: 'stop' },
    parsed: { grades: parsed('p3', gradesOf('p3')), graderPeerId: 'p3' },
  },
  // p2's judgment set did not parse, so it is gated; the parseable ones are `answer` without a call (§9.2).
  gate('g-x-p2', 8550, 8900, 'x-p2', p2, P2_RAW, 'answer', 'grades all four responses in prose', undefined, true),
  {
    id: 'e-p2', step: 'extract', from: SECRETARY_FROM, to: to(secretary), sent: 8950, recv: 9700, status: 'ok', keyOwner: 'bloomwinnow', attempt: 1,
    request: {
      messages: [
        { role: 'system', content: 'Extract one grade per numbered response from the judge output below. Reply with JSON: [{"label": "1", "judgment": "<one of the five sentences>", "favorable_rationale": "...", "unfavorable_rationale": "..."}].' },
        { role: 'user', content: `<judge output from meta-llama@free>\n${P2_RAW}\n</judge output>` },
      ],
      params: { temperature: 0, max_tokens: 4000 },
      blind: { labels: BLIND.p2! },
    },
    response: { text: rawJson(gradesOf('p2')), usage: { prompt: 240, completion: 188, cost: 0 }, finish: 'stop' },
    parsed: { grades: parsed('p2', gradesOf('p2')), graderPeerId: 'p2', forEventId: 'x-p2' },
  },
  {
    id: 's-p1', step: 'synthesize', from: from(p1), to: GROQ, sent: 9800, recv: 13200, status: 'ok', keyOwner: 'bloomwinnow', attempt: 1,
    request: {
      messages: [{
        role: 'user',
        content: `<prompt>\n${PROMPT}\n</prompt>\n\n<ranked_candidates>\n${['p1', 'p3', 'p4', 'p2'].map((id, i) => `<candidate rank="${i + 1}">\n${ANSWERS[id]}\n</candidate>`).join('\n')}\n</ranked_candidates>\n\nWrite <candidate_new>: one answer that keeps what the ranked candidates got right and drops what they got wrong.`,
      }],
      params: { temperature: 0.7, max_tokens: 16000 },
    },
    response: { text: SYNTHESIS, usage: { prompt: 868, completion: 236, cost: 0 }, finish: 'stop' },
  },
])

/** One gradable answer: a refuser and a 429 are dropped, so there is nothing to compare (§9.3). */
const SINGLE: FixtureEvent[] = sequence([
  respond('r-p1', s1, 40, 3200, ANSWERS.p1!, 212),
  respond('r-p5', p5, 42, 1100, P5_REFUSAL, 12),
  respondError('r-p4', s4, 45, 900),
  gate('g-p5', 1150, 1600, 'r-p5', p5, P5_REFUSAL, 'refusal', 'declines the task without engaging with it'),
  gate('g-p1', 3250, 3700, 'r-p1', s1, ANSWERS.p1!, 'answer', 'explains the mechanism and answers the question'),
])

export type FixtureVariant = 'full' | 'single'

export interface Script {
  prompt?: string
  peers: Peer[]
  level: 1 | 2
  events: FixtureEvent[]
  status: (ms: number) => TurnStatus
  end: number
  final: Pick<Turn, 'ranking' | 'synthesis' | 'dropped' | 'substitutions' | 'generating' | 'error' | 'cancelRequested' | 'unjudged'>
}

const SCRIPTS: Record<FixtureVariant, Script> = {
  full: {
    peers: [p1, p2, p3, p4, p5],
    // Level 2: one batch per grader once every response is in, which keeps the replay readable.
    level: 2,
    events: FULL,
    status: (ms) => (ms < 6050 ? 'responding' : ms < 9700 ? 'grading' : ms < 13200 ? 'synthesizing' : 'done'),
    end: 13200,
    final: {
      ranking: [
        { peerId: 'p1', model: p1.model!, rank: 1, majorityGrade: 'A', grades: { p2: 'A', p3: 'B', p4: 'A' } },
        { peerId: 'p3', model: p3.model!, rank: 2, majorityGrade: 'B', grades: { p1: 'A', p2: 'B', p4: 'B' } },
        { peerId: 'p4', model: SUB_MODEL, rank: 3, majorityGrade: 'C', grades: { p1: 'C', p2: 'C', p3: 'B' } },
        { peerId: 'p2', model: p2.model!, rank: 4, majorityGrade: 'D', grades: { p1: 'C', p3: 'D', p4: 'D' } },
      ],
      synthesis: { text: SYNTHESIS, writerPeerId: 'p1', model: p1.model!, eventId: 's-p1' },
      dropped: [{ peerId: 'p5', kind: 'refusal', reason: 'declines the task without engaging with it', eventId: 'r-p5' }],
      substitutions: [{ seat: 'p4', from: p4.model!, to: SUB_MODEL, reason: SUB_REASON }],
    },
  },
  single: {
    peers: [s1, p5, s4],
    level: 1,
    events: SINGLE,
    status: (ms) => (ms < 3700 ? 'responding' : 'done'),
    end: 3700,
    final: {
      ranking: [{ peerId: 'p1', model: s1.model!, rank: 1, grades: {} }],
      dropped: [
        { peerId: 'p4', kind: 'error', reason: ERR_429(s4.model!), eventId: 'r-p4' },
        { peerId: 'p5', kind: 'refusal', reason: 'declines the task without engaging with it', eventId: 'r-p5' },
      ],
    },
  },
}

/** How long a variant's replay runs before it stops ticking. */
export const fixtureDuration = (variant: FixtureVariant) => SCRIPTS[variant].end + 300

/** The fixture turn as Firestore would hold it `ms` after a send at wall-clock `T0`. */
export function fixtureAt(ms: number, T0: number, variant: FixtureVariant = 'full'): { turn: Turn; events: (RunEvent & { id: string })[] } {
  return replay(SCRIPTS[variant], ms, T0)
}

/** What the server records as it happens (run.ts recordArrival, drop): a seat once its answer is checked, or is gone. */
function recordAt(script: Script, ms: number): Pick<Turn, 'arrivals' | 'dropped'> {
  const settled = (id: string) => Math.max(...script.events.filter((e) => e.id === id || e.parsed?.gate?.forEventId === id).map((e) => e.recv))
  const gone = (script.final.dropped ?? []).filter((d) => settled(d.eventId) <= ms)
  const out = new Set([...(script.final.dropped ?? []).map((d) => d.peerId), ...(script.final.generating ?? []).map((g) => g.peerId)])
  const arrivals = script.peers.flatMap((p) => {
    const last = script.events.filter((e) => e.step === 'respond' && e.to.peerId === p.id && e.status === 'ok').at(-1)
    return last && !out.has(p.id) && settled(last.id) <= Math.min(ms, script.end) ? [{ id: p.id, at: settled(last.id) }] : []
  })
  return {
    ...(arrivals.length ? { arrivals: arrivals.sort((a, b) => a.at - b.at).map((a) => a.id) } : {}),
    ...(gone.length ? { dropped: gone.map((d) => ({ ...d, after: arrivals.filter((a) => a.at < settled(d.eventId)).length })) } : {}),
  }
}

/** A script `ms` after its send, as the turn's document and events would stand. */
export function replay(script: Script, ms: number, T0: number): { turn: Turn; events: (RunEvent & { id: string })[] } {
  const stamp = (at: Stamp) => T0 + (at as number)
  const events = script.events.filter((e) => e.sent <= ms).sort((a, b) => a.seq - b.seq).map(({ sent, recv, taken, ...e }) => {
    const trace = e.trace?.filter((t) => (t.at as number) <= ms).map((t) => ({ ...t, at: stamp(t.at) }))
    const bridge = e.bridge && { ...e.bridge, openedAt: T0 + sent, ...(taken != null && taken <= ms ? { startedAt: T0 + taken } : {}), ...(recv <= ms ? { status: 'done', finishedAt: T0 + recv } : {}) }
    if (recv <= ms) return { ...e, ...(trace ? { trace } : {}), ...(bridge ? { bridge } : {}), sentAt: T0 + sent, receivedAt: T0 + recv }
    // A bridge call shows its steps while it runs, and its text only when it is done (§14.3).
    if (bridge) {
      const { parsed: _p, error: _x, trace: _s, loops: _n, toolCalls: _m, ...open } = e
      return { ...open, ...(trace?.length ? { trace } : {}), bridge, sentAt: T0 + sent, status: 'awaiting' as const, response: { text: '' } }
    }
    const streams = e.status === 'ok' || e.status === 'salvaged'
    const frac = (ms - sent) / (recv - sent)
    const text = streams && e.step !== 'gate' && frac > 0.15 ? e.response.text.slice(0, Math.floor(e.response.text.length * frac)) : ''
    const { parsed, error: _e, trace: _t, loops: _l, toolCalls: _c, ...rest } = e
    // Who a gate or extract call is for is written at creation; the verdict and grades on settle.
    const early = parsed?.gate
      ? { gate: { peerId: parsed.gate.peerId, forEventId: parsed.gate.forEventId } }
      : parsed?.graderPeerId && e.step === 'extract'
        ? { graderPeerId: parsed.graderPeerId, ...(parsed.forEventId ? { forEventId: parsed.forEventId } : {}) }
        : undefined
    // While streaming, loops and tool calls count only what has arrived (§8.3).
    const calls = trace?.filter((t) => t.kind === 'call').length ?? 0
    return {
      ...rest,
      ...(trace ? { trace, toolCalls: calls, loops: 1 + calls } : {}),
      ...(early ? { parsed: early } : {}),
      sentAt: T0 + sent,
      status: text ? ('streaming' as const) : ('pending' as const),
      response: { text },
    }
  })
  const status = script.status(ms)
  const done = status === 'done' || status === 'error'
  const turn: Turn = {
    seq: 1,
    prompt: script.prompt ?? PROMPT,
    attachments: [],
    council: { secretary, peers: script.peers, stop: 1, grounding: 'off', level: script.level },
    status,
    startedAt: T0,
    ...recordAt(script, ms),
    ...(script.final.substitutions ? { substitutions: script.final.substitutions } : {}),
    // The ranking is written as the synthesis starts (run.ts).
    ...(status === 'synthesizing' && script.final.ranking ? { ranking: script.final.ranking } : {}),
    ...(done ? { finishedAt: T0 + script.end, ...script.final } : {}),
  }
  return { turn, events }
}
