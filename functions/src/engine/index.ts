// Ported from collabograde (src/engine, branch main) unchanged.
export type {
  Grade,
  GradeCounts,
  GradingMatrix,
  MajorityJudgment,
  RankedCandidate,
  EngineResult,
} from "./types.js";

export { K3_RANKINGS, rankOf } from "./rankings.js";
export {
  isGrade,
  buildGradeCounts,
  calculateMedianFromGrades,
  calculateMedianFromCounts,
  gradeToNumericDisplay,
} from "./median.js";
export { balinskiGaugeTieBreaker } from "./balinski.js";
export { compareResponsesByGrades, compareMajorityJudgments } from "./compare.js";
export { rank } from "./rank.js";
