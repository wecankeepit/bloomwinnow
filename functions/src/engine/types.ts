export type Grade = "A" | "B" | "C" | "D" | "F";

export interface GradeCounts {
  A: number;
  B: number;
  C: number;
  D: number;
  F: number;
}

/** A grader whose call produced NO usable judgments (threw, or returned text
 * the extractor could not parse). Its column in `grades` is EMPTY — recorded
 * here so an empty column is never read as "all equal" or as a grade. */
export interface GraderFailure {
  grader: string;
  error: string;
  /** Every failed attempt, when the call was retried before giving up. */
  attempts?: Array<{ at: string; error: string; kind: string }>;
}

export interface GradingMatrix {
  candidates: string[];
  graders: string[];
  grades: Record<string, Record<string, Grade>>;
  /** Graders that failed this round (their columns are empty). Optional so a
   * matrix built before this field existed still ranks; `rank()` ignores it. */
  failedGraders?: GraderFailure[];
}

export interface MajorityJudgment {
  medianGrade: Grade;
  gradeCounts: GradeCounts;
  totalGrades: number;
}

export interface RankedCandidate {
  candidateId: string;
  rank: number;
  majorityJudgment: MajorityJudgment;
  gradesReceived: Array<{ graderId: string; grade: Grade }>;
}

export interface EngineResult {
  rankings: RankedCandidate[];
  tieBreaksApplied: number;
}
