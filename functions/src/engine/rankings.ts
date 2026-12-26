/**
 * Ordinal position of each majority grade, best first.
 *
 * Five entries, not fifteen. A majority grade is always one of the five words
 * a judge can say: Balinski & Laraki admit no blended value, so there is
 * nothing between B and C to rank. The fifteen-entry table this replaces
 * ordered blends by their average, which put `A/C` (3) ahead of `B` (4) — and
 * under the lower-of-two rule the panel that said {A, C} has majority grade C,
 * which loses to the panel that said {B, B}.
 */
export const K3_RANKINGS: Record<string, number> = {
  A: 1, B: 2, C: 3, D: 4, F: 5,
};

/**
 * Look up a majority grade's ordinal, REFUSING BY NAME anything the table does
 * not hold.
 *
 * The call sites previously wrote `rankings[g] ?? 9`, which ranked an
 * unrecognised value as C — an average-looking answer to a broken input. With
 * the table collapsed to five entries that default would have quietly ranked
 * every legacy blend as C (or, worse than F, as 9 against a 1-5 scale). A
 * value outside the table means the caller computed something that is not a
 * majority grade, which is worth stopping for rather than averaging away.
 */
export function rankOf(table: Record<string, number>, grade: string): number {
  const rank = table[grade];
  if (rank === undefined) {
    throw new Error(
      `rankOf: "${grade}" is not a rankable majority grade. A majority grade is ` +
        `always one of ${Object.keys(table).join(", ")} — blended values such as ` +
        `"B/C" were removed when the even-count rule became lower-of-two.`,
    );
  }
  return rank;
}
