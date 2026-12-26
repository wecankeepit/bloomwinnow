import type { Grade, GradeCounts } from "./types.js";
import { balinskiGaugeTieBreaker } from "./balinski.js";
import { rankOf } from "./rankings.js";

interface ResponseForComparison {
  medianGrade: Grade;
  gradeCounts: GradeCounts;
  gradesReceived: Array<{ graderId: string; grade: Grade }>;
}

export function compareResponsesByGrades(
  a: ResponseForComparison,
  b: ResponseForComparison,
  gradeRankings: Record<string, number>,
): number {
  const rankA = rankOf(gradeRankings, a.medianGrade);
  const rankB = rankOf(gradeRankings, b.medianGrade);

  if (rankA < rankB) return 1;
  if (rankA > rankB) return -1;

  const balinski = balinskiGaugeTieBreaker(
    a.gradeCounts,
    b.gradeCounts,
    gradeRankings,
  );
  if (balinski !== 0) return balinski;

  const nDiff = a.gradesReceived.length - b.gradesReceived.length;
  if (nDiff !== 0) return nDiff;

  return 0;
}

interface MJForComparison {
  medianGrade: Grade;
  gradeCounts: GradeCounts;
  N: number;
}

export function compareMajorityJudgments(
  a: MJForComparison,
  b: MJForComparison,
  gradeRankings: Record<string, number>,
): number {
  const rankA = rankOf(gradeRankings, a.medianGrade);
  const rankB = rankOf(gradeRankings, b.medianGrade);

  if (rankA < rankB) return -1;
  if (rankA > rankB) return 1;

  const balinski = balinskiGaugeTieBreaker(
    a.gradeCounts,
    b.gradeCounts,
    gradeRankings,
  );
  if (balinski !== 0) return -balinski;

  return b.N - a.N;
}
