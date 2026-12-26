import type { GradeCounts } from "./types.js";
import { calculateMedianFromCounts } from "./median.js";
import { rankOf } from "./rankings.js";

export function balinskiGaugeTieBreaker(
  countsA: GradeCounts,
  countsB: GradeCounts,
  gradeRankings: Record<string, number>,
): number {
  const workingA = { ...countsA };
  const workingB = { ...countsB };

  let totalA = Object.values(workingA).reduce((s, c) => s + c, 0);
  let totalB = Object.values(workingB).reduce((s, c) => s + c, 0);

  while (totalA > 0 && totalB > 0) {
    const medA = calculateMedianFromCounts(workingA, totalA);
    const medB = calculateMedianFromCounts(workingB, totalB);

    const rankA = rankOf(gradeRankings, medA);
    const rankB = rankOf(gradeRankings, medB);

    if (rankA < rankB) return 1;
    if (rankA > rankB) return -1;

    // B&L's majority-value procedure: drop one vote AT the majority grade from
    // each and recompute. The grade itself is what we remove — there is no
    // blend to take a base letter from any more.
    if (workingA[medA] > 0) { workingA[medA]--; totalA--; }
    if (workingB[medB] > 0) { workingB[medB]--; totalB--; }

    if (totalA === 0 && totalB === 0) return 0;
    if (totalA === 0 || totalB === 0) break;
  }

  if (totalA > totalB) return 1;
  if (totalB > totalA) return -1;

  return 0;
}
