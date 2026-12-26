import type { Grade, GradeCounts } from "./types.js";

const GRADE_ORDER: Grade[] = ["A", "B", "C", "D", "F"];

/**
 * The judgments a judge can actually cast. Balinski & Laraki's grades are a
 * common language of a fixed number of words — here five — and there is no
 * sixth word meaning "between B and C". Anything else in a column is malformed
 * and is dropped by BOTH `buildGradeCounts` and `calculateMedianFromGrades`,
 * so the count vector and the majority grade always describe the same judges.
 */
export function isGrade(g: string): g is Grade {
  return (GRADE_ORDER as string[]).includes(g);
}

export function buildGradeCounts(grades: string[]): GradeCounts {
  const counts: GradeCounts = { A: 0, B: 0, C: 0, D: 0, F: 0 };

  for (const grade of grades) {
    if (isGrade(grade)) counts[grade]++;
  }

  return counts;
}

/**
 * The majority grade: the highest grade an absolute majority of judges assign
 * AT LEAST (Balinski & Laraki, *Majority Judgment*).
 *
 * With the judgments sorted best-to-worst that is always `sorted[floor(n/2)]`.
 * For an odd count it is the middle judgment. For an even count it is the
 * LOWER of the two middle judgments, because half a panel is not a majority:
 * two judges saying A and C have a majority grade of C, since only one of them
 * says "at least A" while both say "at least C". There is no third case and no
 * blended value — the majority grade is always one of the five letters.
 */
export function calculateMedianFromGrades(grades: string[]): Grade {
  const valid = grades.filter(isGrade);

  if (valid.length === 0) return "C";

  // Lexicographic sort IS best-to-worst for A, B, C, D, F.
  const sorted = [...valid].sort();

  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * Same rule, read off a count vector instead of a list. `cumulative > mid`
 * with `mid = floor(total / 2)` selects the judgment at index `floor(total/2)`
 * of the sorted list, which is the middle one when `total` is odd and the
 * lower middle one when it is even — so this needs no parity branch at all.
 */
export function calculateMedianFromCounts(
  counts: GradeCounts,
  total: number,
): Grade {
  if (total === 0) return "C";

  const mid = Math.floor(total / 2);

  let cumulative = 0;
  for (const grade of GRADE_ORDER) {
    cumulative += counts[grade];
    if (cumulative > mid) return grade;
  }

  // Unreachable while the vector sums to `total`. It is reachable only if a
  // caller decrements one without the other, and the old code answered "F" —
  // the worst grade — to a caller bug. Name the disagreement instead.
  throw new Error(
    `calculateMedianFromCounts: the count vector sums to ${cumulative} but total ` +
      `says ${total}. They describe different panels, so there is no majority ` +
      `grade to name.`,
  );
}

export function gradeToNumericDisplay(grade: string): number {
  const map: Record<string, number> = { A: 5, B: 4, C: 3, D: 2, F: 1 };
  return map[grade] ?? 3;
}
