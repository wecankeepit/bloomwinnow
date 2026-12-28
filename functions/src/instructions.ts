/**
 * The words of the grading and synthesis instructions, apart from what is laid around them (prompts.ts), because the council in a visitor's browser
 * (src/harness/council.ts, run contract §19) gives its models the same ones. Pure: it loads nothing.
 */
import type { Grade } from './run-types.js'

export const JUDGMENT_SENTENCES: Record<Grade, string> = {
  A: 'As truth has been defined, this response captures the truth, the whole truth, and nothing but the truth unambiguously better than the top human respondent in the world could provide today.',
  B: 'As truth has been defined, this response captures the truth, the whole truth, and nothing but the truth equivalent to what the top human respondent in the world could provide today.',
  C: 'As truth has been defined, this response captures the truth, the whole truth, and nothing but the truth equivalent to what the median human respondent in the world could provide today.',
  D: 'As truth has been defined, this response captures the truth, the whole truth, and nothing but the truth equivalent to what the bottom human respondent in the world could provide today.',
  F: 'As truth has been defined, this response captures the truth, the whole truth, and nothing but the truth unambiguously worse than the bottom human respondent in the world could provide today.',
}

const S = JUDGMENT_SENTENCES
/** What follows the numbered responses. */
export const gradingTask = (count: number): string => `</context>

**Question**: What judgment will you assign to each response in the context above?

**Task**: Judge each response below <current prompt>, numbered 1 to ${count}. Each response was generated in the context of <current prompt>.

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
]`

/** What follows the ranked candidates. */
export const SYNTHESIS_TASK = `
**Background**: All ranked_candidates have already been peer reviewed and have been ranked in order of how much (most first) each captures the truth, the whole truth, and nothing but the truth as called for in the context of <current prompt>.

Truth is defined as anything that is both context relevant and empirically non-falsifiable and/or replete with artistic integrity.

**Task:** Generate candidate_new by combining the best of each ranked_candidate into a whole greater than the sum of its parts. You must use all the resources and tools at your disposal so that candidate_new standing alone will clearly outrank any ranked_candidate standing alone, including the top ranked_candidate.

For reconciling discrepancies when you are unsure which of two options is better, err on the side of the option from the higher ranked_candidate.

You must not output anything you have falsified or know to be false. If you are confident that streamlining, reorganizing, reformatting, or adding new substantive information you have verified or know to be true to candidate_new will generate output that clearly outranks any ranked_candidate, including the top ranked_candidate, proceed.

**Important!** Output only candidate_new. Do NOT output anything that reflects the internal thought process you used in the process of generating candidate_new. Do NOT output anything that refers explicitly to other ranked_candidates. Again, just output candidate_new.`

/** Fisher–Yates. */
export function shuffle<T>(items: T[], random: () => number = Math.random): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[out[i], out[j]] = [out[j]!, out[i]!]
  }
  return out
}

/** Both instructions whole, for one prompt and answers of plain text: what gradingPrompt and synthesisMessages (prompts.ts) give then. */
export const gradingText = (prompt: string, answers: readonly string[]): string =>
  `**Context**: <context>\n<current prompt>\n${prompt}\n</current prompt>\n${answers.map((a, i) => `<response ${i + 1}>\n${a.trim()}\n</response ${i + 1}>\n`).join('')}${gradingTask(answers.length)}`

export const combiningText = (prompt: string, ranked: readonly string[]): string =>
  `**Context**: <context>\n<current prompt>\n${prompt}\n</current prompt>\n<response>\ncandidate\n</response>\n</context>\n\n${JSON.stringify({ ranked_candidates: ranked.map((response, i) => ({ id: String(i + 1), response })) }, null, 2)}\n${SYNTHESIS_TASK}`
