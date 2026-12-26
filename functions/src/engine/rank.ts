import type {
  Grade,
  GradingMatrix,
  EngineResult,
  RankedCandidate,
} from "./types.js";
import { K3_RANKINGS, rankOf } from "./rankings.js";
import { buildGradeCounts, calculateMedianFromGrades } from "./median.js";
import { compareResponsesByGrades } from "./compare.js";

export function rank(matrix: GradingMatrix): EngineResult {
  let tieBreaksApplied = 0;

  const candidateData = matrix.candidates.map((candidateId) => {
    const gradesReceived: Array<{ graderId: string; grade: Grade }> = [];

    for (const graderId of matrix.graders) {
      if (graderId === candidateId) continue;
      const grade = matrix.grades[candidateId]?.[graderId];
      if (grade) {
        gradesReceived.push({ graderId, grade });
      }
    }

    const gradeValues = gradesReceived.map((g) => g.grade);
    const medianGrade = calculateMedianFromGrades(gradeValues);
    const gradeCounts = buildGradeCounts(gradeValues);

    return {
      candidateId,
      medianGrade,
      gradeCounts,
      gradesReceived,
    };
  });

  const sorted = [...candidateData].sort((a, b) => {
    const cmp = compareResponsesByGrades(a, b, K3_RANKINGS);
    if (cmp !== 0) return -cmp;
    return matrix.candidates.indexOf(a.candidateId) - matrix.candidates.indexOf(b.candidateId);
  });

  // Count tie-breaks: cases where medians were equal but Balinski resolved it
  for (let i = 0; i < sorted.length - 1; i++) {
    const curr = sorted[i];
    const next = sorted[i + 1];
    const rankCurr = rankOf(K3_RANKINGS, curr.medianGrade);
    const rankNext = rankOf(K3_RANKINGS, next.medianGrade);
    if (rankCurr === rankNext) tieBreaksApplied++;
  }

  const rankings: RankedCandidate[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const c = sorted[i];
    let assignedRank = i + 1;
    if (i > 0) {
      const cmp = compareResponsesByGrades(sorted[i - 1], c, K3_RANKINGS);
      if (cmp === 0) {
        assignedRank = rankings[i - 1].rank;
      }
    }

    rankings.push({
      candidateId: c.candidateId,
      rank: assignedRank,
      majorityJudgment: {
        medianGrade: c.medianGrade,
        gradeCounts: c.gradeCounts,
        totalGrades: c.gradesReceived.length,
      },
      gradesReceived: c.gradesReceived,
    });
  }

  return { rankings, tieBreaksApplied };
}
