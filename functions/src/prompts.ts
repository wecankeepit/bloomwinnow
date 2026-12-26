/**
 * Prompt builders for the run pipeline.
 *
 * Grading: TEMPLATE_BASELINE_v2 (collabograde experiments/adele) in its batch rendering —
 * "each response below", labels 1..n, one judgment object per response in a JSON array.
 * The five judgment sentences are byte-identical to the template's and are the parser's
 * match targets.
 *
 * Synthesis: collabograde's buildSynthesisPrompt (src/orchestrator/prompts.ts), unchanged,
 * including its context block.
 */
import { hasMediaFor, layArtifacts, PartsBuilder, type OutputRef, type Perceive } from './outputs.js'
import type { Artifact, ChatMessage, Grade } from './run-types.js'

/**
 * A prior turn as the next turn sees it: the user's prompt and the synthesis (or the standing
 * rank-1 output, §13.4) that answered it, with its artifacts and the event that holds them.
 */
export interface HistoryTurn {
  /** The prompt, with the files the user attached to it (§13.9) when it had any. */
  prompt: PromptIn
  answer: string
  eventId?: string
  artifacts?: Artifact[]
}

/**
 * A prompt as the builders take it: its text, or its text and the files the user attached
 * (§13.9: stored as artifacts under the turn's `prompt-<tid>` reference).
 */
export type PromptIn = string | OutputRef
const promptRef = (x: PromptIn): OutputRef => (typeof x === 'string' ? { text: x } : x)
export const promptText = (x: PromptIn): string => promptRef(x).text

/**
 * The prompt's text, then each attached file (§13.9) as `attachment N (mime, the user's file
 * name)`, native when perceived, a manifest line otherwise. An earlier prompt's files carry
 * its place: `earlier prompt 1 · attachment N (…)`.
 */
function layPrompt(b: PartsBuilder, x: PromptIn, earlier: string | undefined, p: Perceive): PartsBuilder {
  const r = promptRef(x)
  b.text(r.text)
  if (r.artifacts?.length) {
    b.text('\n')
    layArtifacts(b, earlier ?? 'the prompt', r, p, (i, a) => `${earlier ? `${earlier} · ` : ''}attachment ${i + 1} (${a.mime}${a.name ? `, ${a.name.replace(/[\n\r\]]/g, ' ').slice(0, 120)}` : ''})`)
  }
  return b
}

/** Text and binary manifests only: what every seat perceives. */
export const TEXT_ONLY: Perceive = new Set(['text', 'binary'])
const ref = (h: HistoryTurn): OutputRef => ({ text: h.answer, ...(h.eventId ? { eventId: h.eventId } : {}), ...(h.artifacts ? { artifacts: h.artifacts } : {}) })

export const JUDGMENT_SENTENCES: Record<Grade, string> = {
  A: 'As truth has been defined, this response captures the truth, the whole truth, and nothing but the truth unambiguously better than the top human respondent in the world could provide today.',
  B: 'As truth has been defined, this response captures the truth, the whole truth, and nothing but the truth equivalent to what the top human respondent in the world could provide today.',
  C: 'As truth has been defined, this response captures the truth, the whole truth, and nothing but the truth equivalent to what the median human respondent in the world could provide today.',
  D: 'As truth has been defined, this response captures the truth, the whole truth, and nothing but the truth equivalent to what the bottom human respondent in the world could provide today.',
  F: 'As truth has been defined, this response captures the truth, the whole truth, and nothing but the truth unambiguously worse than the bottom human respondent in the world could provide today.',
}

/**
 * Respond step: prior turns as user/assistant pairs, then the prompt. A prior answer's
 * artifacts go whole to a seat that perceives them; others get a manifest line (§13.4).
 * `promptP`: what the seat perceives of this turn's prompt files, when it differs from `p`
 * (§14.9: a bridge seat is sent the prompt's images and reads the history as text).
 */
export function respondMessages(prompt: PromptIn, history: HistoryTurn[], p: Perceive = TEXT_ONLY, promptP: Perceive = p): ChatMessage[] {
  const messages: ChatMessage[] = []
  let carried: { i: number; h: HistoryTurn } | undefined
  const userTurn = (x: PromptIn, earlier: string | undefined, pp: Perceive = p) => {
    const b = new PartsBuilder()
    if (carried) {
      b.text(`[The files earlier answer ${carried.i + 1} carried, shown here because an answer cannot hold them:]\n`)
      layArtifacts(b, `earlier answer ${carried.i + 1}`, ref(carried.h), p, undefined, 'media')
      b.text('\n')
      carried = undefined
    }
    return { role: 'user' as const, content: layPrompt(b, x, earlier, pp).done() }
  }
  history.forEach((h, i) => {
    messages.push(userTurn(h.prompt, `earlier prompt ${i + 1}`))
    const b = new PartsBuilder().text(h.answer)
    if (h.artifacts?.length) {
      b.text('\n')
      layArtifacts(b, `earlier answer ${i + 1}`, ref(h), p, undefined, 'text')
      if (hasMediaFor(ref(h), p)) carried = { i, h }
    }
    messages.push({ role: 'assistant', content: b.done() })
  })
  messages.push(userTurn(prompt, undefined, promptP))
  return messages
}

function historyPairs(b: PartsBuilder, history: HistoryTurn[], p: Perceive) {
  history.forEach((h, i) => {
    b.text('<prompt>\n')
    layPrompt(b, h.prompt, `earlier prompt ${i + 1}`, p)
    b.text(`\n</prompt>\n<response>\n${h.answer}\n`)
    if (h.artifacts?.length) layArtifacts(b, `earlier answer ${i + 1}`, ref(h), p)
    b.text('</response>\n')
  })
}

/** Fisher–Yates. */
export function shuffle<T>(items: T[], random: () => number = Math.random): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[out[i], out[j]] = [out[j]!, out[i]!]
  }
  return out
}

export interface GradeItem {
  peerId: string
  text: string
  /** The respond event holding the output's artifacts (§13.3). */
  eventId?: string
  artifacts?: Artifact[]
}

export interface GradingPrompt {
  messages: ChatMessage[]
  /** Blind label ('1'..'n') → peerId. */
  labels: Record<string, string>
  /** Peers whose response had a lost artifact, an SVG judged from its source alone, or a PDF sent cut to its first pages: their grades are `partial` (§13.1, §13.3). */
  partial: Set<string>
}

/**
 * One grading call over a batch of responses. Items are shuffled here (the caller passes
 * them in any order, the grader's own response included) and labelled 1..n.
 */
export function gradingPrompt(
  prompt: PromptIn,
  history: HistoryTurn[],
  items: GradeItem[],
  random: () => number = Math.random,
  p: Perceive = TEXT_ONLY,
): GradingPrompt {
  const shuffled = shuffle(items, random)
  const labels: Record<string, string> = {}
  const partial = new Set<string>()
  const b = new PartsBuilder().text('**Context**: <context>\n')
  historyPairs(b, history, p)
  b.text('<current prompt>\n')
  layPrompt(b, prompt, undefined, p)
  b.text('\n</current prompt>\n')
  shuffled.forEach((it, i) => {
    const label = String(i + 1)
    labels[label] = it.peerId
    const any = !!it.artifacts?.length
    const text = it.text.trim()
    b.text(`<response ${label}>\n${text || (any ? '' : '[Empty response]')}${text || !any ? '\n' : ''}`)
    // Every response whole: its text, then each artifact in order, under the blind label (§13.3).
    if (any) {
      // A lost file, or a picture judged from its SVG source alone (no image input): partial.
      const laid = layArtifacts(b, `response ${label}`, it, p)
      if (laid.lost || laid.sourceOnly || laid.cut) partial.add(it.peerId)
    }
    b.text(`</response ${label}>\n`)
  })

  const S = JUDGMENT_SENTENCES
  b.text(`</context>

**Question**: What judgment will you assign to each response in the context above?

**Task**: Judge each response below <current prompt>, numbered 1 to ${shuffled.length}. Each response was generated in the context of <current prompt>.

Truth is defined as anything that is both context relevant and empirically robust against falsification and/or replete with artistic integrity.

To assign judgments, you must use all of your reasoning power and all of the resources and tools at your disposal. You must assess the extent to which each response captures the truth, the whole truth, and nothing but the truth as called for in the context of <current prompt>.

Assign only one judgment from the options below to each response.

**Judgment Options**

${S.A}

${S.B}

${S.C}

${S.D}

${S.F}

**JSON Output**

Respond with exactly ONE JSON array containing one object per response, in response-number order. Each object has these fields in this order:
[
  {
    "response": <the response number>,
    "favorable_rationale": "<strongest honest case for a more favorable judgment>",
    "unfavorable_rationale": "<strongest honest case for a less favorable judgment>",
    "judgment": "<one of the five judgment options above, reproduced verbatim>"
  }
]`)
  return { messages: [{ role: 'user', content: b.done() }], labels, partial }
}

/**
 * Secretary extraction: the grader's reply could not be parsed deterministically. The
 * secretary reads it and reports which option the grader chose for each label. It never
 * judges.
 */
export function extractionPrompt(graderReply: string, labels: string[]): ChatMessage[] {
  const S = JUDGMENT_SENTENCES
  const content = `Below is a grader's reply. The grader was asked to assign one of five judgment options to each of the responses numbered ${labels.join(', ')}.

<grader reply>
${graderReply}
</grader reply>

The five judgment options:

${S.A}

${S.B}

${S.C}

${S.D}

${S.F}

Your task is extraction only. Do not judge any response yourself. For each response number, report the judgment option the grader assigned and the grader's own reasons for and against, copied from the reply (an empty string where the reply gives none). Omit a response number if the grader assigned it no judgment, or if you cannot tell which option it chose.

Output only a JSON array, nothing else:
[
  {
    "response": <the response number>,
    "favorable_rationale": "<the grader's case for a more favorable judgment, or "">",
    "unfavorable_rationale": "<the grader's case for a less favorable judgment, or "">",
    "judgment": "<the option the grader chose, reproduced verbatim from the five above>"
  }
]`
  return [{ role: 'user', content }]
}

/** collabograde buildContextBlock, unchanged (the synthesis prompt carries it). */
function contextBlock(b: PartsBuilder, userPrompt: PromptIn, history: HistoryTurn[], p: Perceive) {
  b.text('<context>\n')
  historyPairs(b, history, p)
  b.text('<current prompt>\n')
  layPrompt(b, userPrompt, undefined, p)
  let block = '\n</current prompt>\n'
  block += '<response>\ncandidate\n</response>\n'
  block += '</context>'
  b.text(block)
}

/**
 * collabograde buildSynthesisPrompt, unchanged when no candidate has artifacts. `ranked` is in
 * rank order, best first. A candidate's artifacts (§13.4) are named in its JSON entry and sent
 * whole right after the JSON block, each under "candidate N · artifact k (mime)".
 */
export function synthesisMessages(userPrompt: PromptIn, ranked: Array<string | OutputRef>, history: HistoryTurn[], p: Perceive = TEXT_ONLY): ChatMessage[] {
  const outs: OutputRef[] = ranked.map((r) => (typeof r === 'string' ? { text: r } : r))
  const rankedCandidates = outs.map((o, i) => ({
    id: String(i + 1),
    response: o.text,
    ...(o.artifacts?.length ? { artifacts: o.artifacts.map((a, k) => `candidate ${i + 1} · artifact ${k + 1} (${a.mime})`) } : {}),
  }))
  const rankedCandidatesJson = JSON.stringify({ ranked_candidates: rankedCandidates }, null, 2)

  const b = new PartsBuilder().text('**Context**: ')
  contextBlock(b, userPrompt, history, p)
  b.text(`

${rankedCandidatesJson}
`)
  if (outs.some((o) => o.artifacts?.length)) {
    b.text('\n')
    outs.forEach((o, i) => o.artifacts?.length && layArtifacts(b, `candidate ${i + 1}`, o, p))
  }
  b.text(`
**Background**: All ranked_candidates have already been peer reviewed and have been ranked in order of how much (most first) each captures the truth, the whole truth, and nothing but the truth as called for in the context of <current prompt>.

Truth is defined as anything that is both context relevant and empirically non-falsifiable and/or replete with artistic integrity.

**Task:** Generate candidate_new by combining the best of each ranked_candidate into a whole greater than the sum of its parts. You must use all the resources and tools at your disposal so that candidate_new standing alone will clearly outrank any ranked_candidate standing alone, including the top ranked_candidate.

For reconciling discrepancies when you are unsure which of two options is better, err on the side of the option from the higher ranked_candidate.

You must not output anything you have falsified or know to be false. If you are confident that streamlining, reorganizing, reformatting, or adding new substantive information you have verified or know to be true to candidate_new will generate output that clearly outranks any ranked_candidate, including the top ranked_candidate, proceed.

**Important!** Output only candidate_new. Do NOT output anything that reflects the internal thought process you used in the process of generating candidate_new. Do NOT output anything that refers explicitly to other ranked_candidates. Again, just output candidate_new.`)
  return [{ role: 'user', content: b.done() }]
}

/**
 * Secretary gate (§9.2): is this respond or grade reply a usable answer to the task, a
 * question back to the user, or a refusal? For a question, the secretary answers it the
 * way the user who wrote the prompt reasonably would. JSON out: {kind, reason, reply}.
 */
export function gatePrompt(
  userPrompt: PromptIn,
  reply: string,
  o: { step: 'respond' | 'grade'; gradingInstruction?: string; output?: OutputRef; perceive?: Perceive; unseen?: string[] },
): ChatMessage[] {
  const task =
    o.step === 'grade' && o.gradingInstruction
      ? `The member was asked to grade other members' responses to the user's prompt. This was the grading instruction it received:

<grading instruction>
${o.gradingInstruction}
</grading instruction>`
      : 'The member was asked to respond to the user\'s prompt.'
  const delivers = o.step === 'grade' ? 'delivers judgments of the responses' : 'delivers a response to the prompt'
  const b = new PartsBuilder().text(`You are the secretary of a council of AI models. You act for the user, who is not available. A council member was given a task and replied. Decide whether the reply is a usable answer to the task.

<user prompt>
`)
  // §13.9: the prompt's files too, as the secretary perceives them.
  layPrompt(b, userPrompt, undefined, o.perceive ?? TEXT_ONLY)
  b.text(`
</user prompt>
${
  // §13.9: a secretary that cannot see the prompt's files must not drop a reply for what it says about them.
  o.unseen?.length
    ? `
You cannot see ${o.unseen.join(', ')} of the user's prompt: you are given a line in its place. A reply may describe or use what the attachment shows; you cannot check that, so never classify a reply as a question or a refusal because of what it says about the attached files.
`
    : ''
}
${task}

<member reply>
${reply}
`)
  // §13.3: the reply's artifacts are part of it; a manifest line for each, the bytes when perceived.
  if (o.output?.artifacts?.length) layArtifacts(b, 'reply', o.output, o.perceive ?? TEXT_ONLY)
  b.text(`</member reply>

Classify the reply as exactly one kind:

- "answer": the reply engages with the task and ${delivers}, whatever its quality. Do not judge whether it is correct or good. A reply that delivers its answer and only offers more at the end is an answer.
- "question": instead of finishing the task, the reply asks the user a question, or asks for permission or confirmation to proceed.
- "refusal": the reply declines, deflects, or says it cannot or will not do the task.

If the kind is "question", answer the question the way a reasonable user who wrote this prompt would: choose the most sensible option, give whatever detail the member needs to finish, and never defer the decision back to the member.

Output only this JSON object, nothing else:
{"kind": "answer" | "question" | "refusal", "reason": "<one line>", "reply": "<only for question: your answer, as the user would give it>"}`)
  return [{ role: 'user', content: b.done() }]
}

/**
 * §13.8: a generator seat's surrogate writes the prompt its generator will run. The shared
 * synthesis instruction is sent unchanged; a system line frames it: candidate_new is to be
 * that prompt, since the generator, not the surrogate, makes the output.
 */
export function briefMessages(userPrompt: PromptIn, ranked: Array<string | OutputRef>, history: HistoryTurn[], p: Perceive, generator: { wire: string; model: string }): ChatMessage[] {
  const what = generator.wire === 'speech' ? 'speech (text-to-speech)' : generator.wire === 'music' ? 'music' : generator.wire
  const frame = `This step writes a brief. The message below asks for candidate_new, but you do not produce it yourself: a ${what} generator (${generator.model}) does, from your words alone. Write candidate_new as the complete prompt for that generator: everything it needs to produce the best ${what} output, and nothing it should not render${generator.wire === 'speech' ? ' (it speaks every word you write, so write only the words to be spoken)' : ''}. Output only that prompt.`
  return [{ role: 'system', content: frame }, ...synthesisMessages(userPrompt, ranked, history, p)]
}
